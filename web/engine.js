// 웹 엔진: 서버 없이 브라우저 안에서만 처리한다. public/engine.js와 같은 모양이다.
// 흔한 포맷은 WebCodecs(하드웨어 가속)로, 나머지는 ffmpeg(WebAssembly)로 처리한다.
import * as MB from '/vendor/mediabunny.js';
import { ffmpeg, FF_MAX } from '/ffmpeg.js';
import { planExport, FORMATS } from '/encode.js';
import { parseProbe, playPlan, proxyArgs, frameArgs, peakReader, peakArgs, sizeLimit, cleanName, even } from '/media.js';

let emit = () => {};
const jobs = new Map();
const uid = () => crypto.randomUUID().slice(0, 8);
const NAMES = { avc: 'h264' };              // mediabunny 이름 → ffmpeg 이름
const WC = { h264: 'avc', hevc: 'hevc', av1: 'av1', vp9: 'vp9' };

/* ---------- 임시 파일 ---------- */

// 결과를 메모리 대신 브라우저 전용 디스크(OPFS)에 쓴다. 안 되는 브라우저면 메모리에 담는다.
async function tempFile() {
  try {
    const dir = await navigator.storage.getDirectory(), name = `cut-${Date.now()}-${uid()}`;
    const h = await dir.getFileHandle(name, { create: true });
    const w = await h.createWritable();
    return { target: new MB.StreamTarget(w, { chunked: true }), file: () => h.getFile(), drop: () => dir.removeEntry(name).catch(() => {}) };
  } catch {
    const target = new MB.BufferTarget();
    return { target, file: async () => new Blob([target.buffer]), drop: async () => {} };
  }
}
(async () => {
  const dir = await navigator.storage.getDirectory();
  for await (const name of dir.keys()) if (/^cut-\d+/.test(name) && Date.now() - Number(name.split('-')[1]) > 864e5) dir.removeEntry(name).catch(() => {});
})().catch(() => {});

/* ---------- 열기 ---------- */

// 브라우저가 직접 풀 수 있는 파일이면 정보와 트랙을 돌려준다.
async function openNative(file) {
  const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(file) });
  try {
    if (!(await input.canRead())) return null;
    const v = await input.getPrimaryVideoTrack();
    if (!v || !(await v.canDecode())) return null;
    const a = await input.getPrimaryAudioTrack();
    const [format, codec, str, hdr, rate, meta, w, h, first] = await Promise.all([
      input.getFormat(), v.getCodec(), v.getCodecParameterString(), v.hasHighDynamicRange(), v.computeFrameRateMetrics({ targetPacketCount: 200 }),
      input.getDurationFromMetadata(), v.getDisplayWidth(), v.getDisplayHeight(), input.getFirstTimestamp(),
    ]);
    const end = meta ?? await input.computeDuration();
    const fps = rate.underlyingFrameRate || rate.bestGuessFrameRate || rate.averageFrameRate;
    // High 10, 4:2:2 같은 특수 규격은 재생 태그가 틀지 못한다.
    const odd = /^avc1\.(6e|7a|f4)/i.test(str || '') || /^h(vc|ev)1\.[^12]/.test(str || '');
    const t0 = Math.max(0, first);
    return {
      input, v, a, t0, audioOK: !!a && await a.canDecode(), noLength: meta === null,
      info: {
        duration: end - t0, container: /mp4|quicktime/i.test(format.name) ? 'mov,mp4' : format.name.toLowerCase(),
        width: w, height: h, square: true, fps: fps > .5 && fps <= 480 ? fps : 30,
        vindex: 0, vcodec: NAMES[codec] || codec, pixFmt: odd ? 'other' : 'yuv420p', tenbit: false, hdr, interlaced: false,
        aindex: a ? 1 : null, acodec: a ? await a.getCodec() || 'other' : null,
      },
    };
  } catch (e) { console.warn(e); return null; }
}

async function probe(m) {
  const text = await ffmpeg.probe(m);
  const info = text && parseProbe(JSON.parse(text));
  if (!info) throw new Error('영상으로 읽을 수 없는 파일이에요. 파일이 손상됐거나 영상이 아닐 수 있어요.');
  return info;
}
// ffmpeg를 쓸 때 필요한 정확한 정보. 한 번만 읽는다.
const forFF = m => (m.ff ??= m.nat ? probe(m).then(i => ({ ...m, ...i, duration: m.duration })) : Promise.resolve(m));

async function openFile(file, caps, loading) {
  const ext = (/\.(\w{1,5})$/.exec(file.name)?.[1] || 'bin').toLowerCase();
  const m = { id: uid(), name: file.name, size: file.size, file, ext, src: `/in/input.${ext}`, dir: '', wc: {} };
  m.nat = await openNative(file);
  if (m.nat) Object.assign(m, m.nat.info);
  else {
    loading('이 포맷을 여는 데 필요한 도구를 받고 있어요. 처음 한 번만 받아요.');
    Object.assign(m, await probe(m));
    if (!m.duration) throw new Error('영상 길이를 알 수 없는 파일이에요.');
  }
  if (m.nat) {
    const size = { width: even(m.width), height: even(m.height), bitrate: 8e6 };
    await Promise.all(Object.entries(WC).map(async ([k, c]) => { m.wc[k] = await MB.canEncodeVideo(c, size).catch(() => false); }));
    const rate = { numberOfChannels: 2, sampleRate: 48000, bitrate: 128000 };
    m.wcAAC = await MB.canEncodeAudio('aac', rate).catch(() => false);
    m.wcOpus = await MB.canEncodeAudio('opus', rate).catch(() => false);
  }
  let plan = playPlan(m, caps, ext);
  if (plan === 'direct' && m.nat?.noLength) plan = 'remux';
  m.play = { mode: 'direct', ready: plan === 'direct', progress: plan === 'direct' ? 1 : 0, error: null };
  if (plan === 'direct') { m.url = URL.createObjectURL(file); if (m.nat) m.nat.t0 = 0; }
  else makeProxy(m, plan);
  return m;
}

/* ---------- 미리보기 ---------- */

function makeProxy(m, plan) {
  m.play = { mode: 'proxy', ready: false, progress: 0, error: null };
  const progress = p => { m.play.progress = p; emit('play', { id: m.id, play: m.play }); };
  m.proxied = (async () => {
    let blob;
    try {
      if (plan === 'remux' && m.nat && (!m.nat.a || m.nat.audioOK)) blob = await remux(m, progress);
      else {
        const f = await forFF(m);
        try { blob = await ffmpeg.run(m, proxyArgs(f, plan, 'proxy.mp4', 540), { out: 'proxy.mp4', duration: m.duration, onProgress: progress }); }
        catch (e) { if (plan !== 'remux') throw e; blob = await ffmpeg.run(m, proxyArgs(f, 'encode', 'proxy.mp4', 540), { out: 'proxy.mp4', duration: m.duration, onProgress: progress }); }
      }
      m.url = URL.createObjectURL(blob);
      const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(blob) });
      m.proxy = { v: await input.getPrimaryVideoTrack(), a: await input.getPrimaryAudioTrack() };
      m.play = { mode: 'proxy', ready: true, progress: 1, error: null };
    } catch (e) {
      console.error(e);
      m.play = { mode: 'proxy', ready: false, progress: 0, error: '이 브라우저에서는 미리보기를 만들지 못했어요. 파일이 너무 크거나 손상됐을 수 있어요.' };
    }
    emit('play', { id: m.id, play: m.play });
  })();
}

// 화면은 그대로 두고 그릇만 mp4로 바꾼다. 다시 인코딩하지 않아 빠르다.
async function remux(m, onProgress) {
  const tmp = await tempFile();
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: false }), target: tmp.target });
  const c = await MB.Conversion.init({ input: m.nat.input, output, tracks: 'primary', trim: { start: m.nat.t0 } });
  if (!c.isValid) throw new Error('remux');
  let last = 0;
  c.onProgress = p => { if (performance.now() - last > 200) { last = performance.now(); onProgress(p); } };
  await c.execute();
  return new Blob([await tmp.file()], { type: 'video/mp4' });
}

// 썸네일: 최근 요청부터, 취소된 건 건너뛰며 두 개씩 처리한다.
const wants = [];
let busy = 0;
function pump() {
  while (busy < 2 && wants.length) {
    const w = wants.pop();
    if (w.signal?.aborted) { w.no(new Error('abort')); continue; }
    busy++;
    snap(w).then(w.ok, w.no).finally(() => { busy--; pump(); });
  }
}
async function snap({ m, t, h, exact }) {
  const track = m.nat ? m.nat.v : m.proxy.v, at = t + (m.nat ? m.nat.t0 : 0);
  let when = at + .001;
  if (!exact) {
    const key = await new MB.EncodedPacketSink(track).getKeyPacket(when, { metadataOnly: true });
    if (key) when = key.timestamp;
  }
  const s = await new MB.VideoSampleSink(track).getSample(when);
  if (!s) return null;
  const c = document.createElement('canvas');
  c.height = Math.min(h, m.height); c.width = Math.max(1, Math.round(c.height * m.width / m.height));
  s.draw(c.getContext('2d'), 0, 0, c.width, c.height);
  s.close();
  return c;
}
async function thumb(m, t, h, exact, signal) {
  if (!m.nat && !m.proxy) { await m.proxied; if (!m.proxy) return null; }
  return new Promise((ok, no) => { wants.push({ m, t, h, exact, signal, ok, no }); pump(); });
}

// 원본 크기 그대로의 프레임 하나(PNG)
async function frame(m, t) {
  if (m.nat) {
    const s = await new MB.VideoSampleSink(m.nat.v).getSample(t + m.nat.t0 + .001);
    if (s) {
      const c = new OffscreenCanvas(m.width, m.height);
      s.draw(c.getContext('2d'), 0, 0, m.width, m.height);
      s.close();
      return c.convertToBlob({ type: 'image/png' });
    }
  }
  const f = await forFF(m);
  for (const back of [0, 1 / m.fps, 2 / m.fps, 3 / m.fps, .2, .5, 2]) {
    const blob = await ffmpeg.run(m, frameArgs(f, Math.max(0, t - back), 'frame.png'), { out: 'frame.png' });
    if (blob.size) return new Blob([blob], { type: 'image/png' });
  }
  throw new Error('이 위치의 장면을 읽지 못했어요. 조금 옮겨서 다시 해보세요.');
}

async function peaks(m) {
  if (m.nat && !m.nat.audioOK) await m.proxied;
  const a = m.nat?.audioOK ? m.nat.a : m.proxy?.a, t0 = m.nat?.audioOK ? m.nat.t0 : 0;
  if (a && await a.canDecode()) {
    const out = new Uint8Array(Math.ceil(m.duration * 100));
    for await (const { buffer, timestamp } of new MB.AudioBufferSink(a).buffers()) {
      const d = buffer.getChannelData(0), k = 100 / buffer.sampleRate, base = (timestamp - t0) * 100;
      for (let i = 0; i < d.length; i++) {
        const j = Math.floor(base + i * k), v = Math.min(255, Math.abs(d[i]) * 255);
        if (v > out[j]) out[j] = v;
      }
    }
    return out;
  }
  const f = await forFF(m), r = peakReader();
  const pcm = new Int16Array(await (await ffmpeg.run(m, peakArgs(f, 'peaks.raw'), { out: 'peaks.raw' })).arrayBuffer());
  for (const v of pcm) r.push(v);
  return new Uint8Array(r.out);
}

/* ---------- 내보내기 ---------- */

// WebCodecs로 인코딩할 수 있는 조합인지
const fast = (m, codec) => !!m.nat && !!m.wc[codec];
const canFast = (m, opt) => !!FORMATS[opt.format].codecs && fast(m, opt.codec) &&
  (opt.audio === false || m.aindex === null || (opt.format === 'webm' ? m.wcOpus : m.wcAAC));

// ffmpeg(wasm)에 없는 인코더는 WebCodecs가 될 때만 보여준다.
const codecs = (m, list) => list && list.filter(c => !['hevc', 'av1'].includes(c) || fast(m, c));

const BPP = { h264: [.3, .16, .08, .04], hevc: [.19, .1, .05, .025], av1: [.16, .085, .045, .022], vp9: [.2, .105, .055, .027] };

function rates(m, segs, opt, w, h, fps) {
  const total = segs.reduce((n, [a, b]) => n + b - a, 0), hasAudio = opt.audio !== false && m.aindex !== null;
  let audio = Number(opt.audioRate) || 192, video;
  if (opt.rate === 'bitrate') video = Math.min(200, Math.max(.1, Number(opt.bitrate) || 8)) * 1000;
  else if (opt.rate === 'size') {
    const all = (Number(opt.sizeMB) || 25) * 8000 * .95 / total;
    if (hasAudio) audio = Math.min(audio, Math.max(48, Math.round(all * .2)));
    video = Math.max(30, (all - (hasAudio ? audio : 0)) * (opt.shrink || 1));
  } else {
    video = w * h * Math.min(fps, 60) ** .75 * 30 ** .25 * BPP[opt.codec][Number(opt.quality) || 0] / 1000;
    // 원본보다 훨씬 큰 파일이 나오지 않게 한다.
    const source = m.size * 8 / m.duration / 1000;
    video = Math.min(video, Math.max(300, source * [2, 1.4, 1, .6][Number(opt.quality) || 0]));
  }
  return { video: Math.round(video * 1000), audio: audio * 1000, total, hasAudio };
}

async function encodeFast(m, segs, opt, onProgress, signal) {
  const { nat } = m, stop = () => { if (signal.aborted) throw new Error('cancel'); };
  const k = opt.height && opt.height !== 'source' ? Number(opt.height) / Math.min(m.width, m.height) : 1;
  const w = even(m.width * k), h = even(m.height * k);
  const fps = opt.fps && opt.fps !== 'source' ? Number(opt.fps) : null;
  const r = rates(m, segs, opt, w, h, fps || m.fps);
  const tmp = await tempFile();
  const small = (r.video + r.audio) * r.total / 8 < 3e8;
  const Format = { mp4: MB.Mp4OutputFormat, mov: MB.MovOutputFormat, mkv: MB.MkvOutputFormat, webm: MB.WebMOutputFormat }[opt.format];
  const output = new MB.Output({ target: tmp.target, format: new Format(['mp4', 'mov'].includes(opt.format) ? { fastStart: small ? 'in-memory' : false } : {}) });
  try {
    const vs = new MB.VideoSampleSource({ codec: WC[opt.codec], bitrate: r.video, keyFrameInterval: 2, latencyMode: 'quality' });
    output.addVideoTrack(vs, fps ? { frameRate: fps } : {});
    let as = null, track = null, at0 = 0;
    if (r.hasAudio) {
      // 브라우저가 못 푸는 소리(AC-3 등)는 미리보기용으로 바꿔둔 소리를 쓴다.
      if (!nat.audioOK) { await m.proxied; stop(); }
      track = nat.audioOK ? nat.a : m.proxy?.a;
      if (!track) throw new Error('이 영상의 소리를 읽지 못했어요. 소리 넣기를 끄고 다시 해보세요.');
      at0 = nat.audioOK ? nat.t0 : 0;
      as = new MB.AudioBufferSource({ codec: opt.format === 'webm' ? 'opus' : 'aac', bitrate: r.audio });
      output.addAudioTrack(as);
    }
    await output.start();
    const same = w === m.width && h === m.height && !m.hdr && (await nat.v.getRotation()) === 0;
    const canvas = same ? null : new OffscreenCanvas(w, h), g = canvas?.getContext('2d', { alpha: false });

    const video = async () => {
      const sink = new MB.VideoSampleSink(nat.v);
      const put = async (s, timestamp, duration) => {
        let frame;
        if (canvas) { s.draw(g, 0, 0, w, h); frame = new MB.VideoSample(canvas, { timestamp, duration }); }
        else { const f = s.toVideoFrame(); frame = new MB.VideoSample(f, { timestamp, duration }); }
        await vs.add(frame);
        frame.close();
      };
      let base = 0, last = 0;
      for (const [a, b] of segs) {
        const from = a + nat.t0, to = b + nat.t0, eps = .002;
        const tell = t => { if (performance.now() - last > 150) { last = performance.now(); onProgress(Math.min(1, t / r.total)); } };
        if (fps) {
          const n = Math.max(1, Math.round((b - a) * fps)), times = Array.from({ length: n }, (_, i) => from + i / fps + eps);
          let i = 0;
          for await (const s of sink.samplesAtTimestamps(times)) {
            stop();
            if (s) { await put(s, base + i / fps, 1 / fps); s.close(); }
            tell(base + ++i / fps);
          }
        } else {
          for await (const s of sink.samples(from + eps, to - eps)) {
            stop();
            const t = Math.max(s.timestamp, from), end = Math.min(s.timestamp + s.duration, to);
            // 첫 조각의 시작 프레임이 살짝 앞에 걸려 있으면 다음 프레임부터 쓴다.
            if (end - t > eps) await put(s, base + t - from, end - t);
            s.close();
            tell(base + t - from);
          }
        }
        base += b - a;
      }
      vs.close();
    };
    // 소리는 1초씩 끊어 샘플 단위로 정확히 채운다. 빈 곳은 무음이 된다.
    const audio = async () => {
      const sink = new MB.AudioBufferSink(track), src = await track.getSampleRate();
      const rate = opt.format === 'webm' || ![44100, 48000].includes(src) ? 48000 : src;
      const ch = Math.min(2, await track.getNumberOfChannels());
      let written = 0, base = 0;
      for (const [a, b] of segs) {
        for (let t = a; t < b - 1e-6; t += 1) {
          stop();
          const e = Math.min(b, t + 1), end = Math.round((base + e - a) * rate), n = end - written;
          if (n <= 0) continue;
          const ctx = new OfflineAudioContext(ch, n, rate);
          for await (const { buffer, timestamp } of sink.buffers(t + at0, e + at0)) {
            const node = ctx.createBufferSource();
            node.buffer = buffer;
            node.connect(ctx.destination);
            const d = timestamp - at0 - t;
            if (d >= 0) node.start(d); else if (-d < buffer.duration) node.start(0, -d);
          }
          await as.add(await ctx.startRendering());
          written = end;
        }
        base += b - a;
      }
      as.close();
    };
    await Promise.all([video(), as && audio()]);
    await output.finalize();
    return { blob: await tmp.file(), drop: tmp.drop };
  } catch (e) {
    await output.cancel().catch(() => {});
    await tmp.drop();
    throw e;
  }
}

async function encodeSlow(m, segs, opt, onProgress, signal) {
  const f = await forFF(m), out = `out.${FORMATS[opt.format].ext}`;
  const steps = planExport(f, segs, opt, out);
  let blob;
  for (const [i, s] of steps.entries()) {
    if (signal.aborted) throw new Error('cancel');
    const final = i === steps.length - 1;
    blob = await ffmpeg.run(m, s.args, { files: s.files, out: final ? out : null, duration: s.duration, signal, keep: !final, onProgress: p => onProgress((i + p) / steps.length) });
  }
  return { blob, drop: async () => {} };
}

const queue = [];
let running = false;
async function pumpJobs() {
  if (running) return;
  running = true;
  while (queue.length) {
    const { job, m, opt, outs } = queue.shift();
    if (job.status === 'cancel') continue;
    job.status = 'run';
    emit('job', job);
    const total = outs.reduce((n, o) => n + o.len, 0);
    const mode = canFast(m, opt) ? encodeFast : encodeSlow;
    let done = 0;
    try {
      for (const o of outs) {
        let shrink = 1, r;
        const limit = sizeLimit(FORMATS[opt.format], opt);
        // 용량을 넘기면 비트레이트를 낮춰 최대 세 번까지 다시 맞춘다.
        for (let i = 0; i < 4; i++) {
          r = await mode(m, o.segs, { ...opt, shrink }, p => { job.progress = (done + o.len * p) / total; emit('job', job); }, job.stop.signal);
          if (r.blob.size <= limit || i === 3) break;
          await r.drop();
          shrink *= limit / r.blob.size * .94;
          job.retry = true;
        }
        job.retry = false;
        const file = { name: `${o.base}.${FORMATS[opt.format].ext}`, blob: new Blob([r.blob], { type: TYPES[opt.format] }) };
        job.files.push(file);
        job.size += file.blob.size;
        done += o.len;
        download(file);
        if (outs.length > 1) await new Promise(ok => setTimeout(ok, 300));
      }
      job.status = 'done';
      job.progress = 1;
    } catch (e) {
      if (job.status !== 'cancel') {
        console.error(e);
        job.status = 'fail';
        job.error = /memory|allocation|out of bounds/i.test(e.message) || m.size > FF_MAX && mode === encodeSlow
          ? '브라우저 메모리가 부족해요. 구간을 나누거나 해상도를 낮춰보세요.'
          : opt.codec === 'copy' && FORMATS[opt.format].codecs ? '이 영상은 원본 그대로 저장할 수 없어요. 코덱을 H.264로 바꿔보세요.'
          : /[가-힣]/.test(e.message) ? e.message : '변환 중에 멈췄어요. 형식이나 코덱을 바꿔서 다시 해보세요.';
      }
    }
    emit('job', job);
  }
  running = false;
}
const TYPES = { mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', gif: 'image/gif', webp: 'image/webp', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac' };

function download({ name, blob }) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

async function exportVideo(m, body) {
  const opt = { ...body.options };
  const list = codecs(m, FORMATS[opt.format].codecs);
  if (list && !list.includes(opt.codec)) opt.codec = list[0];
  const segs = body.segments, name = cleanName(body.name), len = s => s.reduce((n, [a, b]) => n + b - a, 0);
  const outs = body.separate ? segs.map((s, i) => ({ segs: [s], base: `${name}-${i + 1}`, len: len([s]) })) : [{ segs, base: name, len: len(segs) }];
  // 옵션 문제는 시작하기 전에 바로 알려준다. 원본 그대로는 실제 코덱 정보가 있어야 판단할 수 있다.
  const check = opt.codec === 'copy' && list ? await forFF(m) : m;
  for (const o of outs) planExport(check, o.segs, opt, 'check');
  const job = { id: uid(), name: `${outs[0].base}.${FORMATS[opt.format].ext}`, count: outs.length, status: 'wait', progress: 0, files: [], size: 0, error: null, stop: new AbortController() };
  jobs.set(job.id, job);
  queue.push({ job, m, opt, outs });
  emit('job', job);
  pumpJobs();
  return job;
}

/* ---------- 바깥에 보이는 것 ---------- */

export const engine = {
  web: true,
  note: 'MP4, MOV, MKV, AVI, WMV, WebM 등 대부분의 영상을 열 수 있어요. 영상은 서버로 올라가지 않고 이 브라우저 안에서만 처리돼요.',
  // 상태가 바뀐 걸 비교할 수 있게 복사본을 넘긴다.
  listen(fn) { emit = (type, d) => fn(type, type === 'job' ? { ...d } : d); },
  pick: (caps, loading) => new Promise((ok, no) => {
    // 페이지에 붙여두지 않으면 고르는 사이에 브라우저가 요소를 정리해 선택이 사라질 수 있다.
    document.querySelector('#picker')?.remove();
    const i = document.createElement('input');
    i.id = 'picker';
    i.type = 'file';
    i.hidden = true;
    document.body.append(i);
    i.accept = 'video/*,.mkv,.avi,.wmv,.flv,.ts,.mts,.m2ts,.vob,.mxf,.rm,.rmvb,.asf,.ogv,.mpg,.gif';
    i.oncancel = () => ok(null);
    i.onchange = () => { if (!i.files[0]) return ok(null); loading('영상을 읽고 있어요'); openFile(i.files[0], caps, loading).then(ok, no); };
    i.click();
  }),
  openPath: async () => null,
  openFile,
  restore: async () => { throw new Error('restore'); },
  videoURL: m => m.url,
  fallback: async m => makeProxy(m, 'encode'),
  thumb, frame, peaks, codecs, fast,
  export: exportVideo,
  async cancel(id) {
    const job = jobs.get(id);
    if (!job || !['wait', 'run'].includes(job.status)) return;
    job.status = 'cancel';
    job.stop.abort();
    emit('job', job);
  },
  async reveal(id) { jobs.get(id)?.files.forEach((f, i) => setTimeout(() => download(f), i * 300)); },
  pickSave: async () => null,
};

import { Timeline } from '/timeline.js';
import { engine } from '/engine.js'; // 로컬은 서버, 웹 배포판은 브라우저 안에서 처리한다

const $ = s => document.querySelector(s);
const video = $('#video'), still = $('#still');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };

const caps = {
  hevc: !!video.canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"'),
  av1: !!video.canPlayType('video/mp4; codecs="av01.0.08M.08"'),
};

// segs: 영상 전체를 빈틈없이 나눈 조각들. cut이면 지운 부분이다.
const S = { m: null, segs: [], range: null, t: 0, target: 'seg', undo: [], redo: [], stopAt: null, dest: null };

/* ---------- 알림 ---------- */

let toastTimer;
function toast(msg, ms = 3200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), Math.max(ms, msg.length * 90));
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

function loading(text, p) {
  $('#loading').hidden = !text;
  if (!text) return;
  $('#loading span').textContent = text;
  $('#loading .bar').hidden = p === undefined;
  $('#loading i').style.width = `${(p || 0) * 100}%`;
}

engine.listen((type, data) => {
  if (type === 'jobs') { jobs.clear(); data.forEach(j => jobs.set(j.id, j)); renderJobs(); }
  if (type === 'job') {
    const old = jobs.get(data.id);
    jobs.set(data.id, data);
    renderJobs();
    if (old && old.status !== data.status) {
      if (data.status === 'done') toast(`${engine.web ? '다운로드 폴더에 저장했어요' : '저장했어요'}: ${data.name}`);
      if (data.status === 'fail') { toast(data.error); openPanel(); }
    }
  }
  if (type === 'play' && S.m?.id === data.id) { S.m.play = data.play; applyPlay(); }
  if (type === 'loading') loading(data.text, data.progress);
});

/* ---------- 시간 표시 ---------- */

const pad = n => String(n).padStart(2, '0');
function fmt(t) {
  const c = Math.round(Math.max(0, t) * 100);
  const s = Math.floor(c / 100), h = Math.floor(s / 3600);
  return `${h ? `${h}:${pad(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${pad(s % 60)}.${pad(c % 100)}`;
}
function parse(str) {
  const p = str.trim().replace(/[초s]\s*$/, '').replace(/\s*[시분hm]\s*/g, ':').replace(/,/g, '.').split(':');
  if (p.length > 3 || p.some(x => !/^\d*\.?\d*$/.test(x)) || !/\d/.test(str)) return null;
  return p.reduce((a, x) => a * 60 + (Number(x) || 0), 0);
}
function bytes(n) {
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1000 && i < 3) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)}${u[i]}`;
}
const frame = () => 1 / S.m.fps;
const snapFrame = t => clamp(Math.round(t * S.m.fps) / S.m.fps, 0, S.m.duration);

/* ---------- 열기 ---------- */

const openPick = guard(async () => {
  if (openPick.busy) return;
  openPick.busy = true;
  try { const m = await engine.pick(caps, loading); if (m) load(m); }
  finally { openPick.busy = false; loading(); }
});

const openPath = guard(async p => {
  loading('영상을 읽고 있어요');
  try { load(await engine.openPath(p, caps)); } finally { loading(); }
});

const openDrop = guard(async file => {
  loading('영상을 읽고 있어요');
  try { load(await engine.openFile(file, caps, loading)); } finally { loading(); }
});

const CODEC = { h264: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', prores: 'ProRes', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', wmv3: 'WMV', vc1: 'VC-1', mjpeg: 'MJPEG' };

function load(m) {
  video.pause();
  const saved = store.get('cut:edit', null);
  const back = saved?.id === m.id ? saved : null;
  Object.assign(S, { m, segs: back?.segs || [{ s: 0, e: m.duration, cut: false }], range: back?.range || null, t: 0, target: 'seg', undo: [], redo: [], stopAt: null, dest: null });
  document.body.classList.remove('empty');
  document.title = `${m.name} - ssackduk`;
  $('#name').textContent = m.name;
  $('#name').title = m.name;
  $('#meta').textContent = `${m.width}×${m.height}, ${+m.fps.toFixed(2)}fps, ${CODEC[m.vcodec] || m.vcodec.toUpperCase()}, ${bytes(m.size)}`;
  if (!engine.web) history.replaceState(null, '', `#${m.id}`);
  video.removeAttribute('src');
  applyPlay.src = null;
  tl.open(m);
  setupExport();
  applyPlay();
  seek(back?.t || 0);
  changed();
}

// 미리보기 상태에 맞춰 영상이나 정지 화면을 보여준다.
function applyPlay() {
  const p = S.m.play;
  const prep = $('#prep');
  prep.hidden = p.ready;
  still.hidden = p.ready;
  video.hidden = !p.ready;
  if (p.ready) {
    const src = engine.videoURL(S.m);
    if (applyPlay.src !== src) { applyPlay.src = src; video.src = src; seek(S.t); }
  } else {
    prep.querySelector('span').textContent = p.error || `재생 준비 중 ${Math.round(p.progress * 100)}%. 자르기와 내보내기는 지금 바로 할 수 있어요.`;
    prep.querySelector('.bar').hidden = !!p.error;
    prep.querySelector('i').style.width = `${p.progress * 100}%`;
    showStill();
  }
}
video.addEventListener('error', () => {
  if (S.m?.play.mode === 'direct' && video.getAttribute('src')) {
    S.m.play = { mode: 'proxy', ready: false, progress: 0 };
    applyPlay();
    engine.fallback(S.m).catch(e => toast(e.message));
  }
});

let stillBusy = false, stillNext = false;
async function showStill() {
  if (stillBusy) { stillNext = true; return; }
  const m = S.m, key = `${m.id}/${S.t}`;
  if (still.dataset.key === key) return;
  stillBusy = true;
  still.dataset.key = key;
  const img = await engine.thumb(m, Math.max(0, Math.min(S.t, m.duration - .05)), 540, 1).catch(() => null);
  if (img && S.m === m) {
    still.width = img.naturalWidth || img.width;
    still.height = img.naturalHeight || img.height;
    still.getContext('2d').drawImage(img, 0, 0);
  }
  stillBusy = false;
  if (stillNext) { stillNext = false; if (!S.m.play.ready) showStill(); }
}

/* ---------- 재생 ---------- */

const segAt = t => S.segs.find(s => t < s.e - 1e-6) || S.segs.at(-1);
const kept = () => S.segs.filter(s => !s.cut);

let wanted = null;
function seek(t) {
  S.t = clamp(t, 0, S.m.duration);
  wanted = S.t;
  flushSeek();
  if (!S.m.play.ready) showStill();
  paint();
}
// 탐색이 밀리지 않게 마지막 위치만 따라간다.
function flushSeek() {
  if (wanted === null || !S.m.play.ready || video.seeking) return;
  const t = Math.min(wanted + frame() * .25, Math.max(0, (video.duration || S.m.duration) - .001));
  wanted = null;
  video.currentTime = t;
}
video.addEventListener('seeked', flushSeek);
video.addEventListener('loadedmetadata', () => { if (S.m) { wanted ??= S.t; flushSeek(); } });

function play(from, to = null) {
  if (!S.m.play.ready) return toast(S.m.play.error || '재생 준비가 끝나면 재생할 수 있어요.');
  let t = from ?? S.t;
  const end = to ?? kept().at(-1).e;
  if (from === undefined && t >= end - frame() * 1.5) t = kept()[0].s;
  const seg = segAt(t);
  if (seg.cut) t = S.segs.find(s => !s.cut && s.s >= seg.e - 1e-6)?.s ?? kept()[0].s;
  S.stopAt = to;
  if (t !== S.t || from !== undefined) seek(t);
  video.play().catch(() => {});
}
function pause() {
  if (video.paused) return;
  video.pause();
  S.stopAt = null;
  seek(Math.min(Math.floor(video.currentTime * S.m.fps + .01) / S.m.fps, S.m.duration));
}
video.addEventListener('play', () => { $('#playIcon').setAttribute('href', '#i-pause'); requestAnimationFrame(tick); });
video.addEventListener('pause', () => $('#playIcon').setAttribute('href', '#i-play'));

function tick() {
  if (video.paused || !S.m) return;
  if (!video.seeking && wanted === null) {
    S.t = clamp(video.currentTime, 0, S.m.duration);
    const lead = frame() * .5;
    const seg = segAt(S.t + lead);
    const stop = S.stopAt ?? kept().at(-1).e;
    if (S.t + lead >= stop) { video.pause(); S.stopAt = null; seek(stop >= S.m.duration - 1e-3 ? stop : snapFrame(stop)); return; }
    if (seg.cut) {
      const next = S.segs.find(s => !s.cut && s.s >= seg.e - 1e-6);
      if (next && (S.stopAt === null || next.s < S.stopAt)) seek(next.s);
      else { video.pause(); S.stopAt = null; seek(seg.s); return; }
    }
    tl.follow(S.t);
    paint();
  }
  requestAnimationFrame(tick);
}
video.addEventListener('ended', () => { S.stopAt = null; seek(S.m.duration); });

/* ---------- 장면 복사 ---------- */

// 지금 보이는 프레임을 원본 크기 PNG로 만든다.
async function grabFrame() {
  const m = S.m, last = Math.max(0, m.duration - frame());
  // 원본을 바로 틀고 있으면 화면에 보이는 그 프레임을 그대로 쓴다.
  if (m.play.ready && m.play.mode === 'direct') {
    while (wanted !== null || video.seeking || video.readyState < 2) await new Promise(ok => setTimeout(ok, 15));
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    return new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('장면을 읽지 못했어요.'))), 'image/png'));
  }
  const t = video.paused ? S.t : Math.floor(video.currentTime * m.fps + .01) / m.fps;
  return engine.frame(m, Math.min(t, last));
}
async function capture() {
  if (capture.busy) return;
  if (!navigator.clipboard?.write || !window.ClipboardItem) return toast('이 브라우저는 이미지 복사를 지원하지 않아요. Chrome이나 Edge에서 열어주세요.');
  capture.busy = true;
  const stage = $('#stage');
  stage.classList.remove('shot');
  void stage.offsetWidth;
  stage.classList.add('shot');
  let failed = null;
  const png = grabFrame().catch(e => { failed = e; throw e; });
  png.catch(() => {});
  try {
    // 누른 순간의 권한이 유지되도록 완성된 이미지 대신 약속(Promise)을 넘긴다.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast('장면을 복사했어요. 원하는 곳에 붙여넣으세요.');
  } catch (e) {
    console.warn(e);
    toast(failed?.message || '클립보드에 넣지 못했어요. 이 창을 한 번 클릭한 뒤 다시 해보세요.');
  } finally { capture.busy = false; }
}

/* ---------- 편집 ---------- */

const snap = () => JSON.stringify({ segs: S.segs, range: S.range });
function commit(fn) {
  const before = snap();
  if (fn() === false) return;
  S.segs = tidy(S.segs);
  if (snap() === before) return;
  S.undo.push(before);
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  changed();
}
// 지운 조각이 나란히 있으면 하나로 합치고, 길이 0인 조각은 없앤다.
function tidy(segs) {
  const out = [];
  for (const s of segs) {
    if (s.e - s.s < 1e-4) continue;
    const p = out.at(-1);
    if (p?.cut && s.cut) p.e = s.e; else out.push({ ...s });
  }
  return out;
}
function travel(from, to) {
  if (!from.length) return;
  to.push(snap());
  Object.assign(S, JSON.parse(from.pop()));
  changed();
}

function splitAt(t) {
  t = snapFrame(t);
  const i = S.segs.findIndex(s => t > s.s + frame() * .5 && t < s.e - frame() * .5);
  if (i < 0) return false;
  const s = S.segs[i];
  S.segs.splice(i, 1, { ...s, e: t }, { ...s, s: t });
}
function markCut(a, b, cut) {
  splitAt(a); splitAt(b);
  const mid = s => (s.s + s.e) / 2;
  const next = S.segs.map(s => (mid(s) > a && mid(s) < b ? { ...s, cut } : s));
  if (!next.some(s => !s.cut)) { toast('영상을 모두 지울 수는 없어요. 한 조각은 남겨두세요.'); return false; }
  S.segs = next;
}

function split() {
  pause();
  const n = S.segs.length;
  if (segAt(S.t).cut) return toast('지운 부분은 자를 수 없어요. 먼저 되살리세요.');
  commit(() => splitAt(S.t));
  S.target = 'seg';
  if (S.segs.length === n) toast('여기는 이미 잘려 있어요. 재생 위치를 옮겨보세요.');
  paint();
}
function remove() {
  pause();
  if (S.target === 'range' && S.range) {
    const { a, b } = S.range;
    commit(() => { if (markCut(a, b, true) === false) { return false; } S.range = null; S.target = 'seg'; });
    return;
  }
  const seg = segAt(S.t);
  if (S.segs.length === 1) return toast('먼저 S로 자르거나, 타임라인 위쪽을 끌어 지울 구간을 고르세요.');
  commit(() => markCut(seg.s, seg.e, !seg.cut));
}
function keepRange() {
  const { a, b } = S.range;
  commit(() => {
    if (!S.segs.some(s => !s.cut && s.e > a + 1e-4 && s.s < b - 1e-4)) { toast('이 구간은 이미 모두 지운 부분이에요.'); return false; }
    if (a > 0) markCut(0, a, true);
    if (b < S.m.duration) markCut(b, S.m.duration, true);
    S.range = null; S.target = 'seg';
  });
}
function setRange(a, b) {
  a = snapFrame(a); b = snapFrame(b);
  if (b - a < frame() * .5) b = Math.min(S.m.duration, a + frame());
  if (b - a < frame() * .5) a = Math.max(0, b - frame());
  S.range = { a, b };
  S.target = 'range';
  changed();
}
function clearRange() { S.range = null; S.target = 'seg'; changed(); }
function markIn() { const b = S.range?.b; setRange(Math.min(S.t, S.m.duration - frame()), b > S.t ? b : S.m.duration); }
function markOut() {
  const a = S.range?.a ?? 0;
  if (S.t < frame()) return toast('구간 끝은 시작보다 뒤여야 해요. 재생 위치를 옮겨보세요.');
  setRange(a < S.t ? a : 0, S.t);
}

const picked = scope => {
  const [a, b] = scope === 'range' && S.range ? [S.range.a, S.range.b] : [0, S.m.duration];
  const out = [];
  for (const s of kept()) {
    const x = Math.max(a, s.s), y = Math.min(b, s.e);
    if (y - x <= 1e-4) continue;
    // 자르기만 하고 지우지 않은 이웃 조각은 이어서 내보낸다.
    out.push([x, y]);
  }
  return out;
};
const joined = list => list.reduce((o, [a, b]) => { const p = o.at(-1); if (p && Math.abs(p[1] - a) < 1e-4) p[1] = b; else o.push([a, b]); return o; }, []);
const len = list => list.reduce((n, [a, b]) => n + b - a, 0);

function changed() {
  store.set('cut:edit', { id: S.m.id, segs: S.segs, range: S.range, t: S.t });
  const n = kept().length;
  const cutAny = S.segs.some(s => s.cut);
  $('#summary').textContent = S.segs.length === 1 ? '' : `조각 ${n}개${cutAny ? `, 편집본 길이 ${fmt(len(picked('all')))}` : ''}`;
  $('[data-act=undo]').disabled = !S.undo.length;
  $('[data-act=redo]').disabled = !S.redo.length;
  $('#rangeEdit').hidden = !S.range;
  if (S.range) for (const [id, v] of [['#rIn', S.range.a], ['#rOut', S.range.b], ['#rLen', S.range.b - S.range.a]]) if (document.activeElement !== $(id)) $(id).value = fmt(v);
  updateExport();
  paint();
}

let painted = false;
function paint() {
  if (painted) return;
  painted = true;
  requestAnimationFrame(() => {
    painted = false;
    if (!S.m) return;
    const seg = segAt(S.t);
    if (document.activeElement !== $('#now')) $('#now').value = fmt(S.t);
    $('#total').textContent = fmt(S.m.duration);
    $('#stage').classList.toggle('cut', seg.cut);
    $('#cutNote').hidden = !seg.cut;
    const range = S.target === 'range' && S.range;
    const label = range ? '구간 지우기' : seg.cut ? '되살리기' : '조각 지우기';
    const btn = $('#removeBtn');
    if (btn.lastChild.textContent !== label) {
      btn.lastChild.textContent = label;
      btn.querySelector('use').setAttribute('href', !range && seg.cut ? '#i-back' : '#i-trash');
    }
    tl.cv.setAttribute('aria-valuetext', fmt(S.t));
    tl.draw();
  });
}

const tl = new Timeline($('#cv'), S, {
  fmt, snapFrame, frame, seek, paint, setRange, clearRange, pause, segAt,
  // 끌기 시작 때의 상태를 기준으로 경계를 옮기고, 놓을 때 한 번만 기록한다.
  grab: () => snap(),
  release: before => {
    S.segs = tidy(S.segs);
    if (snap() !== before) { S.undo.push(before); S.redo = []; }
    changed();
  },
  changed,
}, engine);

/* ---------- 내보내기 ---------- */

const FORMATS = {
  mp4: ['MP4', ['h264', 'hevc', 'av1', 'copy']], mov: ['MOV', ['h264', 'hevc', 'prores', 'copy']],
  webm: ['WebM', ['vp9', 'av1', 'copy']], mkv: ['MKV', ['h264', 'hevc', 'av1', 'vp9', 'copy']], gif: ['GIF'],
  webp: ['WebP'], mp3: ['MP3', 0, 1], m4a: ['M4A', 0, 1], wav: ['WAV', 0, 1], flac: ['FLAC', 0, 1],
};
const CODECS = { h264: 'H.264, 어디서나 재생', hevc: 'H.265, 더 작은 용량', av1: 'AV1, 가장 작은 용량', vp9: 'VP9', prores: 'ProRes, 편집용', copy: '원본 그대로' };
const form = $('#form'), F = form.elements;
const jobs = new Map();

$('#formats').innerHTML = Object.entries(FORMATS).map(([k, [n]]) => `<label><input type="radio" name="format" value="${k}">${n}</label>`).join('');

// 형식마다 마지막에 쓴 옵션을 기억한다.
const DEFAULT = { format: 'mp4', codec: 'h264', height: 'source', fps: 'source', rate: 'quality', quality: '1', sizeMB: 25, bitrate: 8, speed: 'fast', audio: true, audioRate: '192', loop: true, separate: false };
let opt = { ...DEFAULT, ...store.get('cut:options', {}) };
const isImage = () => ['gif', 'webp'].includes(opt.format);

function fill(select, items, value) {
  select.innerHTML = items.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  select.value = items.some(([v]) => String(v) === String(value)) ? value : items[0][0];
}

function setupExport() {
  const m = S.m;
  if (m.aindex === null && FORMATS[opt.format][2]) opt.format = 'mp4';
  for (const r of F.format) r.disabled = m.aindex === null && !!FORMATS[r.value][2];
  F.format.value = opt.format;
  F.scope.value = 'all';
  F.fname.value = `${m.name.replace(/\.[^.]+$/, '')} 편집`;
  S.dest = m.dir;
  for (const k of ['rate', 'quality', 'sizeMB', 'bitrate', 'speed', 'audioRate']) F[k].value = opt[k];
  for (const k of ['audio', 'loop', 'separate']) F[k].checked = opt[k];
  formatChanged();
}
function formatChanged() {
  const m = S.m, short = Math.min(m.width, m.height);
  const codecs = engine.codecs(m, FORMATS[opt.format][1]);
  if (codecs) fill(F.codec, codecs.map(c => [c, CODECS[c]]), opt.codec);
  const image = isImage();
  const sizes = [2160, 1440, 1080, 720, 480, 360, 240].filter(h => h < short && (!image || h <= 720));
  const label = h => `${h}p (${Math.round(m.width * h / short / 2) * 2}×${Math.round(m.height * h / short / 2) * 2})`;
  fill(F.height, [['source', `원본 (${m.width}×${m.height})`], ...sizes.map(h => [h, label(h)])], image ? opt.imgHeight ?? (short > 480 ? 480 : 'source') : opt.height);
  const rates = (image ? [30, 25, 20, 15, 10] : [120, 60, 50, 30, 25, 24, 15]).filter(f => f < m.fps - .5);
  fill(F.fps, [['source', `원본 (${+m.fps.toFixed(2)})`], ...rates.map(f => [f, `${f}fps`])], image ? opt.imgFps ?? (m.fps > 15.5 ? 15 : 'source') : opt.fps);
  updateExport();
}
function readForm() {
  opt.format = F.format.value;
  if (FORMATS[opt.format][1]) opt.codec = F.codec.value;
  const image = isImage();
  opt[image ? 'imgHeight' : 'height'] = F.height.value;
  opt[image ? 'imgFps' : 'fps'] = F.fps.value;
  for (const k of ['rate', 'quality', 'sizeMB', 'bitrate', 'speed', 'audioRate']) opt[k] = F[k].value;
  for (const k of ['audio', 'loop', 'separate']) opt[k] = F[k].checked;
  store.set('cut:options', opt);
}
function updateExport() {
  if (!S.m) return;
  const hasRange = !!S.range;
  if (updateExport.had !== hasRange) { F.scope.value = hasRange ? 'range' : 'all'; updateExport.had = hasRange; }
  F.scope[1].disabled = !hasRange;
  $('#lenAll').textContent = fmt(len(picked('all')));
  $('#lenRange').textContent = hasRange ? fmt(len(picked('range'))) : '먼저 구간을 정하세요';

  const [name, codecs, audioOnly] = FORMATS[opt.format];
  const codec = codecs && F.codec.value, image = isImage();
  const copy = codec === 'copy', prores = codec === 'prores', hasAudio = S.m.aindex !== null;
  const enc = !!codecs && !copy;
  const list = picked(F.scope.value);
  const show = {
    codec: !!codecs, copyNote: copy, height: enc || image, fps: enc || image,
    rate: enc && !prores, quality: image || prores || (enc && opt.rate === 'quality'),
    sizeMB: enc && !prores && opt.rate === 'size', bitrate: enc && !prores && opt.rate === 'bitrate',
    speed: enc && !prores && !engine.fast(S.m, codec), slowNote: engine.web && (enc || image) && !engine.fast(S.m, codec), audio: !!codecs && hasAudio,
    audioRate: hasAudio && ((enc && !prores && opt.audio) || ['mp3', 'm4a'].includes(opt.format)),
    loop: image, separate: list.length > 1, hdrNote: S.m.hdr && (enc || image),
  };
  for (const el of form.querySelectorAll('[data-for]')) el.hidden = !show[el.dataset.for];
  $('#ext').textContent = `.${opt.format}`;
  $('.where').hidden = engine.web;
  $('#dir').textContent = S.dest;
  $('#dir').title = S.dest;
  const n = opt.separate && list.length > 1 ? list.length : 1;
  $('#go').disabled = !list.length;
  $('#go').textContent = !list.length ? '남은 부분이 없는 구간이에요' : n > 1 ? `${name} ${n}개로 내보내기` : `${fmt(len(list))} ${name}로 내보내기`;
}
form.addEventListener('input', e => {
  if (e.target.name === 'fname') return;
  const f = opt.format;
  if (e.target.name === 'format') { opt.format = F.format.value; formatChanged(); readForm(); updateExport(); return; }
  readForm();
  updateExport(f);
});
form.addEventListener('submit', guard(async e => {
  e.preventDefault();
  readForm();
  const list = picked(F.scope.value);
  const separate = opt.separate && list.length > 1;
  const image = isImage();
  const job = await engine.export(S.m, { segments: separate ? list : joined(list), separate, name: F.fname.value, dir: S.dest,
    options: { ...opt, height: image ? F.height.value : opt.height, fps: F.fps.value, height: F.height.value },
  });
  if (!jobs.has(job.id)) jobs.set(job.id, job);
  renderJobs();
  $('#jobs').scrollIntoView({ block: 'nearest' });
}));

function renderJobs() {
  const ul = $('#jobs');
  const list = [...jobs.values()].filter(j => j.status !== 'cancel').reverse();
  for (const li of [...ul.children]) if (!list.some(j => j.id === li.dataset.id)) li.remove();
  list.forEach((j, i) => {
    let li = [...ul.children].find(x => x.dataset.id === j.id);
    if (!li) {
      li = document.createElement('li');
      li.dataset.id = j.id;
      li.innerHTML = '<div class="row"><div><strong></strong><small></small></div><button type="button" class="btn"></button></div><div class="bar"><i></i></div>';
      ul.insertBefore(li, ul.children[i] || null);
    }
    const on = ['wait', 'run'].includes(j.status);
    li.querySelector('strong').textContent = j.name;
    li.querySelector('strong').title = engine.web ? j.name : j.files[0] || j.name;
    li.querySelector('small').textContent = { wait: '앞의 작업을 기다리는 중', run: `${j.retry ? '용량을 다시 맞추는 중 ' : ''}${Math.floor(j.progress * 100)}%`, done: `${j.count > 1 ? `파일 ${j.count}개, ` : ''}${bytes(j.size)}`, fail: j.error }[j.status];
    const b = li.querySelector('button');
    b.hidden = j.status === 'fail';
    b.textContent = on ? '취소' : engine.web ? '다시 받기' : '폴더에서 보기';
    b.onclick = guard(() => (on ? engine.cancel(j.id) : engine.reveal(j.id)));
    li.querySelector('.bar').hidden = !on;
    li.querySelector('i').style.width = `${j.progress * 100}%`;
  });
  const run = list.find(j => j.status === 'run');
  $('#exportBtn').textContent = run ? `내보내는 중 ${Math.floor(run.progress * 100)}%` : '내보내기';
}

function openPanel() { if (!S.m) return; $('#panel').hidden = false; updateExport(); }
function togglePanel() { $('#panel').hidden ? openPanel() : ($('#panel').hidden = true); }

/* ---------- 조작 ---------- */

function jump(dir) {
  const pts = [...new Set([0, S.m.duration, ...S.segs.flatMap(s => [s.s, s.e]), ...(S.range ? [S.range.a, S.range.b] : [])])].sort((a, b) => a - b);
  const e = frame() * .4;
  pause();
  seek((dir > 0 ? pts.find(p => p > S.t + e) : pts.findLast(p => p < S.t - e)) ?? S.t);
  tl.follow(S.t);
}
const step = d => { pause(); seek(snapFrame(S.t + d)); tl.follow(S.t); };
const setVol = (v, muted) => {
  video.volume = v; video.muted = muted;
  $('#volume').value = muted ? 0 : v;
  $('#volume').style.setProperty('--v', `${(muted ? 0 : v) * 100}%`);
  $('#volIcon').setAttribute('href', muted || !v ? '#i-mute' : '#i-vol');
  store.set('cut:volume', { v, muted });
};
$('#volume').addEventListener('input', e => setVol(Number(e.target.value), false));
{ const v = store.get('cut:volume', { v: 1, muted: false }); setVol(v.v, v.muted); }

const ACT = {
  open: openPick, export: togglePanel, closePanel: togglePanel, keys: () => $('#keys').showModal(),
  play: () => (video.paused ? play() : pause()), stepBack: () => step(-frame()), stepFwd: () => step(frame()),
  split, remove, capture, undo: () => travel(S.undo, S.redo), redo: () => travel(S.redo, S.undo),
  mute: () => setVol(video.volume || 1, !video.muted), zoomIn: () => tl.zoom(1.6), zoomOut: () => tl.zoom(1 / 1.6), fit: () => tl.fit(),
  markIn, markOut, clearRange, keepRange, playRange: () => S.range && play(S.range.a, S.range.b),
  where: guard(async () => {
    const r = await engine.pickSave({ dir: S.dest, name: F.fname.value, format: opt.format });
    if (r) { S.dest = r.dir; F.fname.value = r.name; updateExport(); }
  }),
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  if (e.detail) b.blur(); // 마우스로 누른 뒤 Space가 버튼 대신 재생으로 가게
  ACT[b.dataset.act]();
});
$('#stage').addEventListener('click', () => ACT.play());

for (const [id, use] of [
  ['#now', t => { pause(); seek(snapFrame(t)); tl.follow(S.t); }],
  ['#rIn', t => (t < S.range.b ? setRange(t, S.range.b) : false)],
  ['#rOut', t => (t > S.range.a ? setRange(S.range.a, t) : false)],
  ['#rLen', t => (t > 0 ? setRange(S.range.a, S.range.a + t) : false)],
]) {
  const el = $(id);
  const apply = () => {
    if (!el.dataset.dirty) return true;
    const t = parse(el.value);
    if (t === null || use(t) === false) return false;
    delete el.dataset.dirty;
    return true;
  };
  const reset = () => { delete el.dataset.dirty; el.classList.remove('bad'); if (S.m) changed(); };
  el.addEventListener('focus', () => el.select());
  el.addEventListener('input', () => { el.dataset.dirty = 1; el.classList.remove('bad'); });
  el.addEventListener('blur', () => { apply(); setTimeout(reset); });
  el.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { delete el.dataset.dirty; el.blur(); }
    if (e.key === 'Enter') {
      if (apply()) el.blur();
      else { el.classList.add('bad'); toast(parse(el.value) === null ? '1:23.5처럼 분:초로 입력하세요.' : '끝은 시작보다 뒤여야 해요.'); }
    }
  });
}

document.addEventListener('keydown', e => {
  if ($('#keys').open || !$('#loading').hidden) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.code === 'KeyO') { e.preventDefault(); return openPick(); }
  if (!S.m) return;
  if (ctrl && e.code === 'KeyE') { e.preventDefault(); return togglePanel(); }
  const el = e.target;
  if (el.matches('input:not([type=radio]):not([type=checkbox]):not([type=range]), select')) { if (e.key === 'Escape') el.blur(); return; }
  const onControl = el.matches('button, input');
  const map = ctrl
    ? { KeyZ: () => (e.shiftKey ? ACT.redo() : ACT.undo()), KeyY: ACT.redo, ...(String(getSelection()) ? {} : { KeyC: capture }) }
    : {
      KeyS: split, Delete: remove, Backspace: remove, KeyI: markIn, KeyO: markOut, KeyM: ACT.mute, KeyK: ACT.play,
      ArrowUp: () => jump(-1), ArrowDown: () => jump(1),
      ArrowLeft: () => step(e.shiftKey ? -1 : -frame()), ArrowRight: () => step(e.shiftKey ? 1 : frame()),
      Home: () => { pause(); seek(0); tl.follow(0); }, End: () => { pause(); seek(S.m.duration); tl.follow(S.t); },
      Equal: ACT.zoomIn, NumpadAdd: ACT.zoomIn, Minus: ACT.zoomOut, NumpadSubtract: ACT.zoomOut, Digit0: ACT.fit, Numpad0: ACT.fit,
      Space: () => (e.shiftKey && S.range ? ACT.playRange() : ACT.play()),
      Escape: () => (S.range ? clearRange() : !$('#panel').hidden && togglePanel()),
      Slash: () => e.shiftKey && ACT.keys(),
    };
  if (onControl && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
  // 한글 입력 상태에서도 되도록 글자가 아니라 키 위치(code)로 확인한다.
  if (map[e.code]) { e.preventDefault(); if (!(e.repeat && ['Space', 'KeyS', 'Delete', 'Backspace', 'KeyM', 'KeyK', 'KeyC'].includes(e.code))) map[e.code](); }
});

// 끌어다 놓기
let depth = 0;
const dragUI = on => { document.body.classList.toggle('dragging', on); $('#drop').hidden = !on || document.body.classList.contains('empty'); };
addEventListener('dragenter', e => { e.preventDefault(); if (++depth === 1) dragUI(true); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dragUI(false); } });
addEventListener('dragover', e => { e.preventDefault(); moveFilm(e); });
addEventListener('drop', e => { e.preventDefault(); depth = 0; dragUI(false); const f = e.dataTransfer.files[0]; if (f) openDrop(f); });
const moveFilm = e => { if (!S.m) document.body.style.setProperty('--x', `${e.clientX}px`); };
addEventListener('pointermove', moveFilm);

// 도움말 풍선
{
  const tip = $('#tip'); let timer;
  const hide = () => { clearTimeout(timer); tip.classList.remove('on'); };
  document.addEventListener('pointerover', e => {
    const b = e.target.closest?.('[data-tip]');
    hide();
    if (!b) return;
    timer = setTimeout(() => {
      const [text, key] = b.dataset.tip.split('|');
      tip.textContent = text;
      if (key) { const s = document.createElement('span'); s.textContent = key; tip.append(s); }
      const r = b.getBoundingClientRect();
      const top = r.top > 60 ? r.top - tip.offsetHeight - 8 : r.bottom + 8;
      tip.style.left = `${clamp(r.left + r.width / 2 - tip.offsetWidth / 2, 8, innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${top}px`;
      tip.classList.add('on');
    }, 450);
  });
  document.addEventListener('pointerdown', hide);
}
if (engine.note) $('#startNote').textContent = engine.note;
addEventListener('beforeunload', e => {
  // 웹에서는 새로고침하면 영상을 다시 열어야 하니 한 번 확인한다.
  if (engine.web && S.m && (S.undo.length || [...jobs.values()].some(j => ['wait', 'run'].includes(j.status)))) e.preventDefault();
  if (S.m) store.set('cut:edit', { id: S.m.id, segs: S.segs, range: S.range, t: S.t });
});

// 새로고침해도 하던 작업을 이어간다.
{
  const h = engine.web ? '' : location.hash.slice(1);
  if (h.startsWith('open=')) openPath(decodeURIComponent(h.slice(5)));
  else if (h) engine.restore(h).then(load, () => history.replaceState(null, '', '/'));
}

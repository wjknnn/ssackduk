// ssackduk 서버: 파일 열기, 미리보기 준비, 썸네일/파형, 내보내기를 ffmpeg로 처리한다.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { planExport, FORMATS } from './encode.ts';
import { parseProbe, playPlan, proxyArgs, frameArgs, peakReader, peakArgs, sizeLimit, cleanName, even, TONEMAP } from './media.ts';
import { toBrowser } from './strip.ts';
import { MAC, macPath, openArgs, folderArgs } from './mac.ts';
import type { Caps, EngineEvent, ExportOptions, ExportRequest, Format, Job, Media, PlayPlan, Probe, SaveTarget, Source, Span } from './types.ts';

type Req = http.IncomingMessage;
type Res = http.ServerResponse;
/** 화면에 보내지 않는 것까지 담은 영상 */
interface ServerMedia extends Media, Source {
  thumbs: Map<string, Buffer>;
  peaks: Promise<Buffer> | null;
  proxy?: string;
}
interface ServerJob extends Job { kill?: () => void }
interface Output { segs: Span[]; base: string }
interface RunOptions {
  onStdout?: (d: Buffer) => void;
  onSpawn?: (p: ChildProcess) => void;
  cwd?: string;
  env?: Record<string, string>;
}

const PORT = Number(process.env.CUT_PORT || 4717);
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TMP = path.join(os.tmpdir(), `cut-${PORT}`);
const IDLE_EXIT_MS = 3 * 60_000;
if (MAC) process.env.PATH = macPath(process.env.PATH);

const media = new Map<string, ServerMedia>();
const jobs = new Map<string, ServerJob>();
const clients = new Set<Res>();
const children = new Set<ChildProcess>();

class UserError extends Error {}
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;
// 사용자가 직접 풀 수 있는 문제면 방법을 알려준다.
function hint(why: string): string {
  if (MAC && /Operation not permitted/i.test(why)) return 'macOS가 이 폴더에 접근하지 못하게 막았어요. 시스템 설정의 개인정보 보호 및 보안, 파일 및 폴더에서 터미널을 허용하세요.';
  if (/No such filter|Unknown encoder|Filter not found/i.test(why)) return `설치된 ffmpeg에 이 기능이 빠져 있어요.${MAC ? ' 터미널에서 brew install ffmpeg-full 로 설치한 뒤 다시 해보세요.' : ' 전체 기능이 든 ffmpeg로 바꿔 설치하세요.'}`;
  return '';
}

/* ---------- 프로세스 ---------- */

function run(cmd: string, args: string[], { onStdout, onSpawn, cwd, env }: RunOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, cwd, env: env ? { ...process.env, ...env } : process.env });
    children.add(p);
    onSpawn?.(p);
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => (onStdout ? onStdout(d) : out.push(d)));
    p.stderr.on('data', (d: Buffer) => { err = (err + d).slice(-6000); });
    p.on('error', e => { children.delete(p); reject(e); });
    p.on('close', code => {
      children.delete(p);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(Object.assign(new Error(err.trim() || `${cmd} 종료 코드 ${code}`), { code }));
    });
  });
}

// ffmpeg를 돌리면서 0~1 진행률을 알려준다.
function ffmpeg(args: string[], { duration = 0, onProgress, onSpawn, cwd }: Omit<RunOptions, 'onStdout'> & { duration?: number; onProgress?: (p: number) => void } = {}): Promise<Buffer> {
  let buf = '';
  return run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', ...args], {
    cwd, onSpawn,
    onStdout: d => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        const m = /^out_time_us=(\d+)/.exec(l);
        if (m && duration) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / duration));
      }
    },
  });
}

/* ---------- 영상 정보 ---------- */

async function probe(file: string): Promise<Probe> {
  let info;
  try {
    info = JSON.parse((await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])).toString('utf8'));
  } catch (e) {
    if (codeOf(e) === 'ENOENT') throw new UserError('ffmpeg를 찾을 수 없어요. 터미널에서 ' + (MAC ? 'brew install ffmpeg-full' : 'winget install Gyan.FFmpeg') + ' 로 설치한 뒤 다시 실행하세요.');
    throw new UserError(hint(messageOf(e)) || '영상으로 읽을 수 없는 파일이에요. 파일이 손상됐거나 영상이 아닐 수 있어요.');
  }
  const m = parseProbe(info);
  if (!m) throw new UserError('이 파일에는 영상이 없어요.');
  return m;
}

async function openFile(file: string, { caps = {}, uploaded = false, name }: { caps?: Caps; uploaded?: boolean; name?: string } = {}): Promise<ServerMedia> {
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile()) throw new UserError('파일을 찾을 수 없어요. 옮겨졌거나 이름이 바뀌지 않았는지 확인하세요.');
  const id = randomUUID().slice(0, 8);
  let src = file;
  let info = await probe(file);
  if (!info.duration) {
    // 화면 녹화 webm처럼 길이 정보가 없는 파일은 한 번 다시 담아서 길이를 만든다.
    src = path.join(TMP, `${id}-fixed.mkv`);
    await ffmpeg(['-fflags', '+genpts', '-i', file, '-map', `0:${info.vindex}`,
      ...(info.aindex !== null ? ['-map', `0:${info.aindex}`] : []), '-c', 'copy', src]);
    info = await probe(src);
    if (!info.duration) throw new UserError('영상 길이를 알 수 없는 파일이에요.');
  }
  const videos = path.join(os.homedir(), MAC ? 'Movies' : 'Videos');
  const m: ServerMedia = {
    id, src, name: (name || path.basename(file)).normalize('NFC'), size: st.size,
    dir: uploaded ? (fs.existsSync(videos) ? videos : os.homedir()) : path.dirname(file),
    ...info, thumbs: new Map(), peaks: null,
    play: { mode: 'direct', ready: true, progress: 1, error: null },
  };
  media.set(id, m);
  const plan = playPlan(m, caps, src === file ? path.extname(m.name).slice(1).toLowerCase() : 'mkv');
  if (plan !== 'direct') makeProxy(m, plan);
  return m;
}

const publicMedia = (m: ServerMedia): Media => {
  const { thumbs: _t, peaks: _p, src: _s, proxy: _x, ...rest } = m;
  return rest;
};

/* ---------- 미리보기 ---------- */

async function makeProxy(m: ServerMedia, plan: PlayPlan): Promise<void> {
  const out = path.join(TMP, `${m.id}-${plan}.mp4`);
  m.play = { mode: 'proxy', ready: false, progress: 0, error: null };
  let last = 0;
  try {
    await ffmpeg(proxyArgs(m, plan, out), {
      duration: m.duration,
      onProgress: p => {
        m.play.progress = p;
        if (Date.now() - last > 200) { last = Date.now(); emit({ type: 'play', data: { id: m.id, play: m.play } }); }
      },
    });
    m.proxy = out;
    m.play = { mode: 'proxy', ready: true, progress: 1, error: null };
  } catch (e) {
    if (plan === 'remux') return makeProxy(m, 'encode');
    console.error(messageOf(e));
    m.play = { mode: 'proxy', ready: false, progress: 0, error: hint(messageOf(e)) || '미리보기를 만들지 못했어요. 파일 일부가 손상됐을 수 있어요.' };
  }
  emit({ type: 'play', data: { id: m.id, play: m.play } });
}

// 썸네일: 최근에 요청한 것부터 처리하고, 요청이 취소되면 건너뛴다.
const thumbQueue: { dead: () => boolean; work: () => Promise<void> }[] = [];
let thumbActive = 0;
function pumpThumbs() {
  while (thumbActive < 5) {
    const job = thumbQueue.pop();
    if (!job) break;
    if (job.dead()) continue;
    thumbActive++;
    job.work().finally(() => { thumbActive--; pumpThumbs(); });
  }
}

function thumb(m: ServerMedia, t: number, h: number, exact: boolean, res: Res): void {
  const key = `${t.toFixed(3)}/${h}/${exact}`;
  const send = (buf?: Buffer | null) => {
    if (res.destroyed) return;
    if (!buf?.length) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' }).end(buf);
  };
  const hit = m.thumbs.get(key);
  if (hit) return send(hit);
  thumbQueue.push({
    dead: () => res.destroyed,
    work: async () => {
      const src = m.proxy || m.src;
      const vf = [`scale=${even(h * m.width / m.height)}:${h}`, m.hdr && !m.proxy && TONEMAP, 'format=yuvj420p'].filter(Boolean).join(',');
      const buf = await run('ffmpeg', ['-v', 'error', '-nostdin', ...(exact ? [] : ['-noaccurate_seek']), '-ss', t.toFixed(3), '-i', src,
        '-map', m.proxy ? '0:v:0' : `0:${m.vindex}`, '-frames:v', '1', '-vf', vf, '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe', 'pipe:1']).catch(() => null);
      if (buf?.length) {
        if (m.thumbs.size > 1500) for (const old of m.thumbs.keys()) { m.thumbs.delete(old); break; }
        m.thumbs.set(key, buf);
      }
      send(buf);
    },
  });
  pumpThumbs();
}

// 파형: 1초에 100칸, 칸마다 최대 음량(0~255)
function peaks(m: ServerMedia): Promise<Buffer> {
  m.peaks ??= (async () => {
    const reader = peakReader();
    let carry: Buffer | null = null;
    await run('ffmpeg', ['-v', 'error', '-nostdin', ...peakArgs(m, 'pipe:1')], {
      onStdout: d => {
        if (carry) { d = Buffer.concat([carry, d]); carry = null; }
        const end = d.length & ~1;
        if (end < d.length) carry = d.subarray(end);
        for (let i = 0; i < end; i += 2) reader.push(d.readInt16LE(i));
      },
    });
    return Buffer.from(reader.out);
  })().catch(e => { m.peaks = null; throw e; });
  return m.peaks;
}

/* ---------- 내보내기 ---------- */

const queue: { job: ServerJob; m: ServerMedia; opt: ExportOptions; outs: Output[]; dir: string }[] = [];
let running = false;

const freePath = (dir: string, base: string, ext: string): string => {
  for (let i = 0; ; i++) {
    const p = path.join(dir, `${base}${i ? ` (${i})` : ''}.${ext}`);
    if (!fs.existsSync(p)) return p;
  }
};

// 요청 내용은 믿을 수 없으니 쓰기 전에 하나씩 확인한다.
function addJob(body: Partial<ExportRequest> & { media?: string }): Job {
  const m = getMedia(String(body.media));
  const opt = body.options;
  if (!opt || !FORMATS[opt.format]) throw new UserError('지원하지 않는 형식이에요.');
  const segs = (body.segments || [])
    .map(([s, e]): Span => [Math.max(0, Number(s)), Math.min(m.duration, Number(e))])
    .filter(([s, e]) => e - s > 0.001);
  if (!segs.length) throw new UserError('내보낼 부분이 없어요. 남겨둔 조각이 있는지 확인하세요.');
  const name = cleanName(body.name);
  const dir = String(body.dir || m.dir);
  if (!fs.existsSync(dir)) throw new UserError('저장할 폴더를 찾을 수 없어요. 저장 위치를 다시 골라주세요.');
  const outs: Output[] = body.separate && segs.length > 1
    ? segs.map((s, i) => ({ segs: [s], base: `${name}-${i + 1}` }))
    : [{ segs, base: name }];
  const job: ServerJob = { id: randomUUID().slice(0, 8), name: `${name}.${FORMATS[opt.format].ext}`, count: outs.length, status: 'wait', progress: 0, files: [], size: 0, error: null };
  // 옵션 문제는 시작하기 전에 바로 알려준다.
  try { for (const o of outs) planExport(m, o.segs, opt, 'check'); } catch (e) { throw new UserError(messageOf(e)); }
  jobs.set(job.id, job);
  queue.push({ job, m, opt, outs, dir });
  emitJob(job);
  pumpJobs();
  return job;
}

async function pumpJobs(): Promise<void> {
  if (running) return;
  running = true;
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { job, m, opt, outs, dir } = next;
    if (job.status === 'cancel') continue;
    job.status = 'run';
    emitJob(job);
    const work = await fsp.mkdtemp(path.join(TMP, 'job-'));
    const total = outs.reduce((a, o) => a + o.segs.reduce((b, [s, e]) => b + e - s, 0), 0);
    let done = 0, last = 0, part: string | null = null;
    try {
      for (const o of outs) {
        const ext = FORMATS[opt.format].ext;
        part = path.join(dir, `.cut-${job.id}.part.${ext}`);
        const len = o.segs.reduce((b, [s, e]) => b + e - s, 0);
        const limit = sizeLimit(FORMATS[opt.format], opt);
        let shrink = 1;
        // 용량을 넘기면 비트레이트를 낮춰 최대 세 번까지 다시 맞춘다.
        for (let attempt = 0; attempt < 4; attempt++) {
          const steps = planExport(m, o.segs, { ...opt, shrink }, part);
          for (const [i, step] of steps.entries()) {
            for (const [f, text] of Object.entries(step.files || {})) await fsp.writeFile(path.join(work, f), text);
            await ffmpeg(step.args, {
              cwd: work, duration: step.duration,
              onSpawn: p => { job.kill = () => p.kill(); if (cancelled(job)) p.kill(); },
              onProgress: p => {
                job.progress = (done + len * (i + p) / steps.length) / total;
                if (Date.now() - last > 150) { last = Date.now(); emitJob(job); }
              },
            });
            if (cancelled(job)) throw new Error('cancel');
          }
          const got = (await fsp.stat(part)).size;
          if (got <= limit) break;
          shrink *= limit / got * 0.94;
          job.retry = true;
        }
        job.retry = false;
        const final = freePath(dir, o.base, ext);
        await fsp.rename(part, final);
        part = null;
        job.files.push(final);
        job.size += (await fsp.stat(final)).size;
        done += len;
      }
      job.status = 'done';
      job.progress = 1;
      job.name = path.basename(job.files[0]);
    } catch (e) {
      if (part) await fsp.rm(part, { force: true }).catch(() => {});
      const why = messageOf(e);
      if (!cancelled(job)) {
        console.error(why);
        job.status = 'fail';
        job.error = /No space left/i.test(why) ? '디스크 공간이 부족해요. 공간을 비우거나 다른 위치에 저장하세요.'
          : /Permission denied/i.test(why) ? '이 폴더에는 저장할 수 없어요. 다른 위치를 골라주세요.'
          : hint(why) ? hint(why)
          : FORMATS[opt.format].codecs && opt.codec === 'copy' ? '이 영상은 원본 그대로 저장할 수 없어요. 코덱을 H.264로 바꿔보세요.'
          : `인코딩 중에 멈췄어요. ${why.split('\n')[0].slice(0, 160)}`;
      }
    }
    delete job.kill;
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    emitJob(job);
  }
  running = false;
}

/* ---------- 파일 창 ---------- */

const PS_HEAD = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true;ShowInTaskbar=$false;Opacity=0;StartPosition='CenterScreen';Width=1;Height=1}
$o.Show();$o.Activate()
`;
let dialogOpen = false;
async function dialog(cmd: string, args: string[], env?: Record<string, string>): Promise<string> {
  if (dialogOpen) throw new UserError(`이미 파일 창이 열려 있어요. ${MAC ? '다른 창 뒤에 있는지' : '작업 표시줄을'} 확인하세요.`);
  dialogOpen = true;
  try {
    return (await run(cmd, args, { env })).toString('utf8').replace(/[\r\n]+$/, '');
  } finally { dialogOpen = false; }
}
function winDialog(script: string, env: Record<string, string>): Promise<string> {
  if (process.platform !== 'win32') throw new UserError('이 기능은 Windows와 Mac에서만 쓸 수 있어요. 파일을 창에 끌어다 놓으세요.');
  return dialog('powershell.exe', ['-NoProfile', '-STA', '-Command', PS_HEAD + script], env);
}
const EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp', 'vob', 'ogv', 'mxf', 'asf', 'rm', 'rmvb', 'divx', 'dv', 'gif', 'f4v'];
const pickOpen = async () => MAC ? dialog('osascript', openArgs()) : winDialog(`$d=New-Object System.Windows.Forms.OpenFileDialog
$d.Title='영상 열기';$d.Filter=$env:CUT_FILTER
if($d.ShowDialog($o) -eq 'OK'){[Console]::Write($d.FileName)}`, { CUT_FILTER: `영상|${EXT.map(e => '*.' + e).join(';')}|모든 파일|*.*` });
async function pickSave(dir: string, name: string, ext: string): Promise<SaveTarget | null> {
  // Mac의 저장 창은 같은 이름이 있으면 덮어쓸지 묻는데, 여기서는 덮어쓰지 않으니 폴더만 고르게 한다.
  if (MAC) {
    const to = await dialog('osascript', folderArgs(dir));
    return to ? { dir: path.resolve(to), name } : null;
  }
  const file = await winDialog(`$d=New-Object System.Windows.Forms.SaveFileDialog
$d.Title='저장 위치';$d.OverwritePrompt=$false;$d.InitialDirectory=$env:CUT_DIR;$d.FileName=$env:CUT_NAME
$d.Filter=$env:CUT_EXT.ToUpper()+'|*.'+$env:CUT_EXT
if($d.ShowDialog($o) -eq 'OK'){[Console]::Write($d.FileName)}`, { CUT_DIR: dir, CUT_NAME: name, CUT_EXT: ext });
  return file ? { dir: path.dirname(file), name: path.basename(file, path.extname(file)) } : null;
}

/* ---------- HTTP ---------- */

const line = (e: EngineEvent): string => `data: ${JSON.stringify(e)}\n\n`;
function emit(e: EngineEvent): void {
  const text = line(e);
  for (const c of clients) c.write(text);
}
const publicJob = ({ kill: _k, ...job }: ServerJob): Job => job;
const emitJob = (job: ServerJob) => emit({ type: 'job', data: publicJob(job) });
// 기다리는 동안 다른 요청이 상태를 바꿀 수 있어 매번 새로 읽는다.
const cancelled = (job: ServerJob): boolean => job.status === 'cancel';
const getMedia = (id: string): ServerMedia => { const m = media.get(id); if (!m) throw new UserError('영상을 다시 열어주세요.'); return m; };
const json = (res: Res, data: unknown, code = 200): void => { if (!res.destroyed) res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(data)); };
async function readJson<T>(req: Req): Promise<Partial<T>> {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 2e6) throw new UserError('요청이 너무 커요.'); }
  return s ? JSON.parse(s) : {};
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm' };

async function sendFile(req: Req, res: Res, file: string, headers: http.OutgoingHttpHeaders = {}): Promise<void> {
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile()) { res.writeHead(404).end(); return; }
  const h: http.OutgoingHttpHeaders = { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'accept-ranges': 'bytes', ...headers };
  let start = 0, end = st.size - 1, code = 200;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = Number(r[1]); if (r[2]) end = Math.min(end, Number(r[2])); }
    else start = Math.max(0, st.size - Number(r[2]));
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end(); return; }
    code = 206;
    h['content-range'] = `bytes ${start}-${end}/${st.size}`;
  }
  h['content-length'] = st.size ? end - start + 1 : 0;
  res.writeHead(code, h);
  if (req.method === 'HEAD' || !st.size) { res.end(); return; }
  await pipeline(fs.createReadStream(file, { start, end }), res).catch(() => {});
}

// 화면 코드는 TypeScript라서 보낼 때 타입을 지운다. 파일이 바뀌면 다시 만든다.
const SCRIPTS: Record<string, string> = {
  '/app.js': path.join(PUBLIC, 'app.ts'),
  '/engine.js': path.join(PUBLIC, 'engine.ts'),
  '/timeline.js': path.join(PUBLIC, 'timeline.ts'),
  '/keys.js': path.join(PUBLIC, 'keys.ts'),
};
const scripts = new Map<string, { at: number; code: string }>();
async function sendScript(res: Res, file: string): Promise<void> {
  const at = (await fsp.stat(file)).mtimeMs;
  let hit = scripts.get(file);
  if (hit?.at !== at) scripts.set(file, hit = { at, code: toBrowser(await fsp.readFile(file, 'utf8')) });
  res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' }).end(hit.code);
}

async function route(req: Req, res: Res): Promise<void> {
  const host = req.headers.host || '';
  // 다른 웹사이트가 이 서버를 몰래 부르지 못하게 막는다.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(host)) { res.writeHead(403).end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403).end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-cut'] !== '1') { res.writeHead(403).end(); return; }

  const url = new URL(req.url || '/', `http://${host}`);
  const p = url.pathname, q = url.searchParams;
  const key = `${req.method} ${p}`;

  if (!p.startsWith('/api/')) {
    if (Object.hasOwn(SCRIPTS, p)) return sendScript(res, SCRIPTS[p]);
    const file = path.join(PUBLIC, p === '/' ? 'index.html' : path.normalize(decodeURIComponent(p)));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404).end(); return; }
    return sendFile(req, res, file, { 'cache-control': p.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache' });
  }
  if (key === 'GET /api/health') return json(res, { app: 'cut' });
  if (key === 'GET /api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(line({ type: 'jobs', data: [...jobs.values()].map(publicJob) }));
    clients.add(res);
    res.on('close', () => clients.delete(res));
    return;
  }
  if (key === 'POST /api/pick') {
    const { caps } = await readJson<{ caps: Caps }>(req);
    const file = await pickOpen();
    return json(res, file ? publicMedia(await openFile(file, { caps })) : null);
  }
  if (key === 'POST /api/open') {
    const { path: file, caps } = await readJson<{ path: string; caps: Caps }>(req);
    return json(res, publicMedia(await openFile(String(file), { caps })));
  }
  if (key === 'PUT /api/upload') {
    const name = path.basename(q.get('name') || 'video');
    const file = path.join(TMP, `${randomUUID().slice(0, 8)}${path.extname(name)}`);
    try { await pipeline(req, fs.createWriteStream(file)); }
    catch (e) {
      await fsp.rm(file, { force: true });
      throw codeOf(e) === 'ENOSPC' ? new UserError('디스크 공간이 부족해요. 끌어다 놓는 대신 ‘파일 고르기’로 열면 복사하지 않아요.') : e;
    }
    try { return json(res, publicMedia(await openFile(file, { uploaded: true, name, caps: JSON.parse(q.get('caps') || '{}') }))); }
    catch (e) { await fsp.rm(file, { force: true }); throw e; }
  }
  if (key === 'POST /api/pick-save') {
    const b = await readJson<{ dir: string; name: string; format: Format }>(req);
    return json(res, await pickSave(String(b.dir), String(b.name), (b.format && FORMATS[b.format]?.ext) || 'mp4'));
  }
  if (key === 'POST /api/export') return json(res, addJob(await readJson<ExportRequest & { media: string }>(req)));

  let m = /^\/api\/jobs\/(\w+)\/(cancel|reveal)$/.exec(p);
  if (m && req.method === 'POST') {
    const job = jobs.get(m[1]);
    if (!job) throw new UserError('작업을 찾을 수 없어요.');
    if (m[2] === 'cancel' && ['wait', 'run'].includes(job.status)) { job.status = 'cancel'; job.kill?.(); emitJob(job); }
    if (m[2] === 'reveal' && job.files[0]) {
      if (!fs.existsSync(job.files[0])) throw new UserError('파일이 그 위치에 없어요. 옮겼거나 지운 것 같아요.');
      const [cmd, args] = MAC ? ['open', ['-R', job.files[0]]] as const : ['explorer.exe', [`/select,"${job.files[0]}"`]] as const;
      spawn(cmd, args, { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    }
    return json(res, {});
  }
  m = /^\/api\/media\/(\w+)(?:\/(video|thumb|frame|peaks|proxy))?$/.exec(p);
  if (m) {
    const item = getMedia(m[1]);
    if (!m[2]) return json(res, publicMedia(item));
    if (m[2] === 'video') return sendFile(req, res, q.get('v') === 'proxy' && item.proxy ? item.proxy : item.src);
    if (m[2] === 'thumb') {
      const t = Math.max(0, Math.min(item.duration, Number(q.get('t')) || 0));
      return thumb(item, t, even(Math.max(40, Math.min(720, Number(q.get('h')) || 90))), q.get('exact') === '1', res);
    }
    if (m[2] === 'frame') {
      const t = Math.max(0, Math.min(item.duration, Number(q.get('t')) || 0));
      let buf: Buffer = Buffer.alloc(0);
      // 소리가 더 긴 영상의 끝처럼 프레임이 없는 위치면 조금씩 앞으로 가며 찾는다.
      for (const back of [0, 1 / item.fps, 2 / item.fps, 3 / item.fps, 0.2, 0.5, 2]) {
        buf = await run('ffmpeg', ['-v', 'error', '-nostdin', ...frameArgs(item, Math.max(0, t - back), 'pipe:1')]);
        if (buf.length) break;
      }
      if (!buf.length) throw new UserError('이 위치의 장면을 읽지 못했어요. 조금 옮겨서 다시 해보세요.');
      if (!res.destroyed) res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(buf);
      return;
    }
    if (m[2] === 'peaks') {
      if (item.aindex === null) { res.writeHead(204).end(); return; }
      const buf = await peaks(item);
      if (!res.destroyed) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(buf);
      return;
    }
    if (m[2] === 'proxy' && req.method === 'POST') {
      if (item.play.mode === 'direct' || item.play.ready) makeProxy(item, 'encode');
      return json(res, publicMedia(item));
    }
  }
  res.writeHead(404).end();
}

const server = http.createServer((req, res) => {
  route(req, res).catch(e => {
    if (!(e instanceof UserError)) console.error(e);
    if (res.headersSent) res.destroy();
    else json(res, { error: e instanceof UserError ? e.message : hint(messageOf(e)) || '문제가 생겼어요. 다시 시도해주세요.' }, e instanceof UserError ? 400 : 500);
  });
});
server.requestTimeout = 0; // 큰 파일을 끌어다 놓을 때 끊기지 않게

/* ---------- 시작과 종료 ---------- */

function shutdown() {
  for (const c of children) c.kill();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 창을 닫고 3분이 지나면 스스로 꺼진다. 내보내는 중이면 끝날 때까지 기다린다.
let lastSeen = Date.now();
setInterval(() => {
  if (clients.size || running) lastSeen = Date.now();
  else if (Date.now() - lastSeen > IDLE_EXIT_MS) shutdown();
  for (const c of clients) c.write(':\n\n');
}, 10_000);

server.on('error', e => { console.error(e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  console.log(`http://localhost:${PORT}`);
});

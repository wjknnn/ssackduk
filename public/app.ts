import * as E from './edit.ts';
import { Film, sizeOf } from './film.ts';
import { SourceView } from './source.ts';
import { Timeline } from './timeline.ts';
import { MAC, macKeys } from './keys.ts';
import { engine } from './engine.ts'; // 로컬은 서버, 웹 배포판은 브라우저 안에서 처리한다
import type { Caps, Clip, Codec, ExportOptions, Format, Job, JobStatus, Media, RateMode, Span, Speed, State } from '../types.ts';

// 화면에 늘 있는 요소만 찾는다.
const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = document): T => from.querySelector<T>(s)!;
const video = $<HTMLVideoElement>('#video'), still = $<HTMLCanvasElement>('#still');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const store = {
  get<T>(k: string, d: T): T { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } },
  set: (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v)),
};
interface SavedEdit { id: string; clips: Clip[]; range: State['range']; t: number }

const caps: Caps = {
  hevc: !!video.canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"'),
  av1: !!video.canPlayType('video/mp4; codecs="av01.0.08M.08"'),
};

const EMPTY = { range: null, t: 0, sel: null, open: false, peek: null, target: 'clip', stopAt: null, dest: null } satisfies Partial<State>;
const S: State = { m: null, clips: [], undo: [], redo: [], ...EMPTY };
/** 열려 있는 영상. 영상이 있을 때만 쓸 수 있는 기능에서 부른다. */
const media = (): Media => S.m!;

/* ---------- 알림 ---------- */

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string, ms = 3200): void {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), Math.max(ms, msg.length * 90));
}
const guard = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A): Promise<void> => { try { await fn(...a); } catch (e) { toast(messageOf(e)); } };

function loading(text?: string, p?: number): void {
  $('#loading').hidden = !text;
  if (!text) return;
  $('#loading span').textContent = text;
  $('#loading .bar').hidden = p === undefined;
  $('#loading i').style.width = `${(p || 0) * 100}%`;
}

engine.listen(e => {
  if (e.type === 'jobs') { jobs.clear(); e.data.forEach(j => jobs.set(j.id, j)); renderJobs(); }
  if (e.type === 'job') {
    const { data } = e;
    const old = jobs.get(data.id);
    jobs.set(data.id, data);
    renderJobs();
    if (old && old.status !== data.status) {
      if (data.status === 'done') toast(`${engine.web ? '다운로드 폴더에 저장했어요' : '저장했어요'}: ${data.name}`);
      if (data.status === 'fail') { toast(data.error || '저장하지 못했어요.'); openPanel(); }
    }
  }
  if (e.type === 'play' && S.m?.id === e.data.id) { S.m.play = e.data.play; applyPlay(); }
});

/* ---------- 시간 표시 ---------- */

const pad = (n: number) => String(n).padStart(2, '0');
function fmt(t: number): string {
  const c = Math.round(Math.max(0, t) * 100);
  const s = Math.floor(c / 100), h = Math.floor(s / 3600);
  return `${h ? `${h}:${pad(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${pad(s % 60)}.${pad(c % 100)}`;
}
function parse(str: string): number | null {
  const p = str.trim().replace(/[초s]\s*$/, '').replace(/\s*[시분hm]\s*/g, ':').replace(/,/g, '.').split(':');
  if (p.length > 3 || p.some(x => !/^\d*\.?\d*$/.test(x)) || !/\d/.test(str)) return null;
  return p.reduce((a, x) => a * 60 + (Number(x) || 0), 0);
}
function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (n >= 1000 && i < 3) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)}${u[i]}`;
}
const frame = () => 1 / media().fps;
// 원본 시각을 프레임에 맞춘다. 길이가 프레임 단위로 떨어지지 않아도 맨 끝은 정확히 끝이 된다.
const snapFrame = (t: number) => { const { fps, duration } = media(); return t > duration - .5 / fps ? duration : Math.max(0, Math.round(t * fps) / fps); };
const total = () => E.total(S.clips);
// 편집본 시각을 그 자리에 있는 원본 프레임에 맞춘다.
function snap(t: number): number {
  if (t > total() - frame() * .5) return total();
  const i = E.indexAt(S.clips, t), c = S.clips[i];
  return E.startOf(S.clips, i) + clamp(snapFrame(E.sourceAt(S.clips, t)), c.s, c.e) - c.s;
}

/* ---------- 열기 ---------- */

let picking = false;
const openPick = guard(async () => {
  if (picking) return;
  picking = true;
  try { const m = await engine.pick(caps, loading); if (m) load(m); }
  finally { picking = false; loading(); }
});

const openPath = guard(async (p: string) => {
  loading('영상을 읽고 있어요');
  try { const m = await engine.openPath(p, caps); if (m) load(m); } finally { loading(); }
});

const openDrop = guard(async (file: File) => {
  loading('영상을 읽고 있어요');
  try { load(await engine.openFile(file, caps, loading)); } finally { loading(); }
});

const CODEC: Record<string, string> = { h264: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', prores: 'ProRes', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', wmv3: 'WMV', vc1: 'VC-1', mjpeg: 'MJPEG' };

function load(m: Media): void {
  video.pause();
  const saved = store.get<SavedEdit | null>('cut:edit', null);
  const back = saved?.id === m.id && saved.clips?.length ? saved : null;
  Object.assign(S, { ...EMPTY, m, clips: back?.clips || [{ s: 0, e: m.duration }], range: back?.range || null, undo: [], redo: [] } satisfies State);
  document.body.classList.remove('empty');
  document.title = `${m.name} - ssackduk`;
  $('#name').textContent = m.name;
  $('#name').title = m.name;
  $('#meta').textContent = `${m.width}×${m.height}, ${+m.fps.toFixed(2)}fps, ${CODEC[m.vcodec] || m.vcodec.toUpperCase()}, ${bytes(m.size)}`;
  if (!engine.web) history.replaceState(null, '', `#${m.id}`);
  video.removeAttribute('src');
  playing = null;
  film.open(m);
  source.choose(null);
  tl.open();
  setupExport();
  applyPlay();
  seek(back?.t || 0);
  changed();
}

// 미리보기 상태에 맞춰 영상이나 정지 화면을 보여준다.
let playing: string | null = null; // 지금 재생기에 걸린 주소
function applyPlay(): void {
  const p = media().play;
  const prep = $('#prep');
  prep.hidden = p.ready;
  still.hidden = p.ready;
  video.hidden = !p.ready;
  if (p.ready) {
    const src = engine.videoURL(media());
    if (playing !== src) { playing = src; video.src = src; seek(S.t); }
  } else {
    $('span', prep).textContent = p.error || `재생 준비 중 ${Math.round(p.progress * 100)}%. 자르기와 내보내기는 지금 바로 할 수 있어요.`;
    $('.bar', prep).hidden = !!p.error;
    $('i', prep).style.width = `${p.progress * 100}%`;
    showStill();
  }
}
video.addEventListener('error', () => {
  if (S.m?.play.mode === 'direct' && video.getAttribute('src')) {
    S.m.play = { mode: 'proxy', ready: false, progress: 0, error: null };
    applyPlay();
    engine.fallback(S.m).catch(e => toast(messageOf(e)));
  }
});

let stillBusy = false, stillNext = false;
async function showStill(): Promise<void> {
  if (stillBusy) { stillNext = true; return; }
  const m = media(), t = shown(), key = `${m.id}/${t}`;
  if (still.dataset.key === key) return;
  stillBusy = true;
  still.dataset.key = key;
  const img = await engine.thumb(m, Math.max(0, Math.min(t, m.duration - .05)), 540, true).catch(() => null);
  if (img && S.m === m) {
    [still.width, still.height] = sizeOf(img);
    still.getContext('2d')!.drawImage(img, 0, 0);
    if (S.open) paint();
  }
  stillBusy = false;
  if (stillNext) { stillNext = false; if (!media().play.ready) showStill(); }
}

/* ---------- 재생 ---------- */

/** 지우기 같은 동작이 적용될 컷 */
const current = (): number => S.sel ?? E.indexAt(S.clips, S.t);
/** 지금 화면에 보여야 하는 원본 시각. 편집본 맨 끝에서는 마지막 프레임을 보여준다. */
function shown(): number {
  if (S.peek !== null) return S.peek;
  const c = S.clips.at(-1)!;
  return S.t >= total() - 1e-6 ? Math.max(c.s, c.e - frame()) : E.sourceAt(S.clips, S.t);
}

let wanted: number | null = null;
let at = 0; // 재생 중인 컷
function show(): void {
  wanted = shown();
  flushSeek();
  if (!media().play.ready) showStill();
  paint();
}
function seek(t: number): void {
  S.t = clamp(t, 0, total());
  S.peek = null;
  at = E.indexAt(S.clips, S.t);
  show();
}
/** 편집본은 그대로 두고 원본의 한 장면을 보여준다. */
function peek(src: number): void { S.peek = clamp(src, 0, media().duration); show(); }
// 탐색이 밀리지 않게 마지막 위치만 따라간다.
function flushSeek(): void {
  if (wanted === null || !media().play.ready || video.seeking) return;
  const t = Math.min(wanted + frame() * .25, Math.max(0, (video.duration || media().duration) - .001));
  wanted = null;
  video.currentTime = t;
}
video.addEventListener('seeked', () => { flushSeek(); if (S.open) paint(); });
video.addEventListener('loadedmetadata', () => { if (S.m) { wanted ??= shown(); flushSeek(); } });

function play(from?: number, to: number | null = null): void {
  if (!media().play.ready) return toast(media().play.error || '재생 준비가 끝나면 재생할 수 있어요.');
  closeSource();
  let t = from ?? S.t;
  if (from === undefined && t >= total() - frame() * 1.5) t = 0;
  S.stopAt = to;
  if (t !== S.t || from !== undefined || S.peek !== null) seek(t);
  video.play().catch(() => {});
}
function pause(): void {
  if (video.paused) return;
  video.pause();
  S.stopAt = null;
  seek(snap(playedTo() - frame() * .49));
}
/** 재생기 위치를 편집본 시각으로 바꾼다. */
function playedTo(): number {
  const c = S.clips[at];
  return wanted !== null || video.seeking ? S.t : E.startOf(S.clips, at) + clamp(video.currentTime - c.s, 0, E.lengthOf(c));
}
video.addEventListener('play', () => { $('#playIcon').setAttribute('href', '#i-pause'); $('#fullIcon').setAttribute('href', '#i-pause'); awake(); startWatch(); requestAnimationFrame(tick); });
video.addEventListener('pause', () => { $('#playIcon').setAttribute('href', '#i-play'); $('#fullIcon').setAttribute('href', '#i-play'); awake(); });

// 다른 곳으로 건너뛰는 동안 마지막 장면을 덮어 둔다. 브라우저가 미리 준비한 뒤쪽 장면(지운 부분)이 잠깐 보이는 걸 막는다.
let holding = 0;
function hold(): void {
  const { hdr } = media();
  // HDR은 캔버스에 옮기면 색이 달라져서 오히려 깜빡인다.
  if (hdr || video.readyState < 2) return;
  still.dataset.key = '';
  if (still.width !== video.videoWidth || still.height !== video.videoHeight) { still.width = video.videoWidth; still.height = video.videoHeight; }
  still.getContext('2d')!.drawImage(video, 0, 0);
  still.hidden = false;
  const id = ++holding, done = () => { if (id === holding && S.m?.play.ready) still.hidden = true; };
  video.addEventListener('seeked', () => { video.requestVideoFrameCallback?.(done); setTimeout(done, 120); }, { once: true });
  setTimeout(done, 1500);
}

// 실제로 화면에 뜬 프레임을 보고, 컷의 마지막 프레임이면 바로 넘어간다. 재생 시계는 화면보다 늦어서 그것만 보면 다음 장면이 스친다.
let watching = false;
function watch(_: number, { mediaTime }: { mediaTime: number }): void {
  watching = false;
  if (video.paused || !S.m) return;
  if (!video.seeking && wanted === null) {
    const c = S.clips[at], from = E.startOf(S.clips, at), end = S.stopAt ?? total(), out = Math.min(c.e, c.s + end - from);
    if (mediaTime > c.s - frame() && mediaTime < c.e && mediaTime + frame() * 1.5 > out) {
      if (at === S.clips.length - 1 || out < c.e - 1e-4 || end <= from + E.lengthOf(c) + 1e-4) return finish(end);
      if (Math.abs(S.clips[at + 1].s - c.e) > 1e-4) nextClip();
    }
  }
  startWatch();
}
function startWatch(): void {
  if (watching || !video.requestVideoFrameCallback) return;
  watching = true;
  video.requestVideoFrameCallback(watch);
}

function tick(): void {
  if (video.paused || !S.m) return;
  if (!video.seeking && wanted === null) {
    // 보통은 watch가 먼저 넘긴다. 여기서는 놓친 경우와 원본에서 이어지는 컷을 처리한다.
    const c = S.clips[at], lead = frame() * .5, end = S.stopAt ?? total();
    S.t = playedTo();
    if (S.t + lead >= end) return finish(end);
    if (video.currentTime + lead >= c.e) nextClip();
    tl.follow(S.t);
    paint();
  }
  requestAnimationFrame(tick);
}
function finish(end: number): void { hold(); video.pause(); S.stopAt = null; seek(end >= total() - 1e-3 ? end : snap(end)); }
// 다음 컷으로 넘어간다. 원본에서도 이어지는 컷이면 끊지 않고 계속 튼다.
function nextClip(): void {
  const c = S.clips[at++], next = S.clips[at];
  S.t = E.startOf(S.clips, at);
  if (Math.abs(next.s - c.e) > 1e-4) { hold(); wanted = next.s; flushSeek(); }
}
// 원본의 맨 끝이 편집본에서는 중간일 수 있다.
video.addEventListener('ended', () => {
  if (!S.m) return;
  if (at < S.clips.length - 1 && (S.stopAt ?? Infinity) > E.startOf(S.clips, at + 1) + frame() * .5) { nextClip(); video.play().catch(() => {}); } else finish(S.stopAt ?? total());
});

/* ---------- 장면 복사 ---------- */

// 지금 보이는 프레임을 원본 크기 PNG로 만든다.
async function grabFrame(): Promise<Blob> {
  const m = media(), last = Math.max(0, m.duration - frame());
  // 원본을 바로 틀고 있으면 화면에 보이는 그 프레임을 그대로 쓴다.
  if (m.play.ready && m.play.mode === 'direct') {
    while (wanted !== null || video.seeking || video.readyState < 2) await new Promise(ok => setTimeout(ok, 15));
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')!.drawImage(video, 0, 0);
    return new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('장면을 읽지 못했어요.'))), 'image/png'));
  }
  const t = video.paused ? shown() : Math.floor(video.currentTime * m.fps + .01) / m.fps;
  return engine.frame(m, Math.min(t, last));
}
let capturing = false;
async function capture(): Promise<void> {
  if (capturing) return;
  if (!navigator.clipboard?.write || !window.ClipboardItem) return toast('이 브라우저는 이미지 복사를 지원하지 않아요. Chrome이나 Edge에서 열어주세요.');
  capturing = true;
  const stage = $('#stage');
  stage.classList.remove('shot');
  void stage.offsetWidth;
  stage.classList.add('shot');
  let failed = '';
  const png = grabFrame().catch(e => { failed = messageOf(e); throw e; });
  png.catch(() => {});
  try {
    // 누른 순간의 권한이 유지되도록 완성된 이미지 대신 약속(Promise)을 넘긴다.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast('장면을 복사했어요. 원하는 곳에 붙여넣으세요.');
  } catch (e) {
    console.warn(e);
    toast(failed || '클립보드에 넣지 못했어요. 이 창을 한 번 클릭한 뒤 다시 해보세요.');
  } finally { capturing = false; }
}

/* ---------- 편집 ---------- */

const keyOf = () => JSON.stringify({ clips: S.clips, range: S.range });
const grab = () => ({ clips: S.clips, range: S.range && { ...S.range }, key: keyOf() });
type Before = ReturnType<typeof grab>;
// 컷이 바뀌면 재생 위치와 구간이 같은 장면을 가리키도록 옮긴다.
function carry(before: Before, t: number): void {
  const { range } = before;
  if (range && S.range) {
    const a = E.remap(before.clips, S.clips, range.a, 1), b = E.remap(before.clips, S.clips, range.b, -1);
    if (b - a > frame() * .5) S.range = { a, b }; else { S.range = null; S.target = 'clip'; }
  }
  S.t = E.remap(before.clips, S.clips, t, 1);
}
function record(before: Before): void {
  if (keyOf() !== before.key) {
    S.undo.push(before.key);
    if (S.undo.length > 200) S.undo.shift();
    S.redo = [];
  }
  changed();
  seek(S.t);
}
function commit(clips: Clip[]): void {
  pause();
  const before = grab();
  S.clips = clips;
  carry(before, S.t);
  record(before);
}
function travel(from: string[], to: string[]): void {
  pause();
  const last = from.pop();
  if (last === undefined) return;
  const before = grab(), open = S.open && S.sel !== null ? S.clips[S.sel] : null;
  to.push(before.key);
  const back = JSON.parse(last) as Pick<State, 'clips' | 'range'>;
  S.clips = back.clips;
  S.t = E.remap(before.clips, S.clips, S.t, 1);
  S.range = back.range;
  if (!S.range) S.target = 'clip';
  // 보고 있던 컷이 남아 있으면 원본 타임라인을 닫지 않는다.
  const i = open ? S.clips.findIndex(c => c.s < open.e && c.e > open.s) : -1;
  if (i < 0) deselect(); else S.sel = i;
  source.choose(null);
  changed();
  seek(S.t);
}

function deselect(): void { S.sel = null; S.open = false; source.choose(null); }
/** 컷을 누르면 그 자리로 가고, 지운 부분이 있으면 원본 타임라인을 펼친다. */
function pick(i: number, t: number): void {
  const other = !S.open || S.sel !== i;
  Object.assign(S, { sel: i, open: true, target: 'clip' });
  if (other) { source.choose(null); source.home(); }
  seek(t);
  changed();
}
// 재생 위치를 직접 옮겨 누른 컷에서 벗어나면 선택을 푼다.
function go(t: number): void {
  pause();
  seek(snap(t));
  tl.follow(S.t);
  if (S.sel !== null && E.indexAt(S.clips, S.t) !== S.sel) { deselect(); changed(); }
}

function split(): void {
  pause();
  const i = E.indexAt(S.clips, S.t), c = S.clips[i], src = snapFrame(E.sourceAt(S.clips, S.t)), f = frame() * .5;
  if (src < c.s + f || src > c.e - f) return toast('여기는 이미 잘려 있어요. 재생 위치를 옮겨보세요.');
  deselect();
  S.target = 'clip';
  commit([...S.clips.slice(0, i), { s: c.s, e: src }, { s: src, e: c.e }, ...S.clips.slice(i + 1)]);
}
function remove(): void {
  pause();
  const range = S.target === 'range' ? S.range : null;
  const left = range ? E.without(S.clips, range.a, range.b) : S.clips.filter((_, i) => i !== current());
  if (!left.length) return toast(range || S.clips.length > 1 ? '영상을 모두 지울 수는 없어요. 컷 하나는 남겨두세요.' : '먼저 S로 자르거나, 타임라인 위쪽을 끌어 지울 구간을 고르세요.');
  deselect();
  const before = grab(), t = range ? range.a : S.t;
  S.clips = left;
  if (range) { S.range = null; S.target = 'clip'; }
  carry(before, t);
  record(before);
}
function keepRange(): void {
  if (!S.range) return;
  pause();
  const before = grab(), { a, b } = S.range;
  deselect();
  S.clips = E.slice(S.clips, a, b);
  S.range = null;
  S.target = 'clip';
  carry(before, clamp(S.t, a, b));
  record(before);
}
function moveClip(from: number, to: number): void {
  if (from === to) return paint();
  // 뒤에 있던 컷들은 옮긴 컷의 길이만큼 자동으로 밀린다.
  if (S.sel !== from) { S.open = false; source.choose(null); }
  S.sel = to;
  S.target = 'clip';
  commit(E.move(S.clips, from, to));
}
/** 원본 타임라인에서 고른 부분을 되살린다. */
function restore(): void {
  if (S.sel === null || !source.sel) return;
  const r = E.restore(S.clips, S.sel, source.sel.a, source.sel.b, media().duration);
  if (!r.fresh.length) return toast('고른 부분에는 지운 곳이 없어요. 흐린 부분을 골라보세요.');
  // 살린 결과가 보이도록 막을 걷는다.
  deselect();
  commit(r.clips);
  tl.flash(r.fresh);
  seek(E.editAt(S.clips, r.fresh[0][0]) ?? S.t);
  tl.follow(S.t);
}
function setRange(a: number, b: number): void {
  closeSource();
  a = snap(a); b = snap(b);
  if (b - a < frame() * .5) b = Math.min(total(), a + frame());
  if (b - a < frame() * .5) a = Math.max(0, b - frame());
  S.range = { a, b };
  S.target = 'range';
  changed();
}
function clearRange(): void { S.range = null; S.target = 'clip'; changed(); }
function markIn(): void { const b = S.range?.b ?? 0; setRange(Math.min(S.t, total() - frame()), b > S.t ? b : total()); }
function markOut(): void {
  const a = S.range?.a ?? 0;
  if (S.t < frame()) return toast('구간 끝은 시작보다 뒤여야 해요. 재생 위치를 옮겨보세요.');
  setRange(a < S.t ? a : 0, S.t);
}

const picked = (scope: string): Span[] => (scope === 'range' && S.range ? E.slice(S.clips, S.range.a, S.range.b) : S.clips).map(c => [c.s, c.e]);
// 원본에서도 바로 이어지는 컷은 하나로 이어서 내보낸다.
const joined = (list: Span[]) => list.reduce<Span[]>((o, [a, b]) => { const p = o.at(-1); if (p && Math.abs(p[1] - a) < 1e-4) p[1] = b; else o.push([a, b]); return o; }, []);
const len = (list: Span[]) => list.reduce((n, [a, b]) => n + b - a, 0);

const saveEdit = () => store.set('cut:edit', { id: media().id, clips: S.clips, range: S.range, t: S.t } satisfies SavedEdit);
function changed(): void {
  saveEdit();
  const gone = media().duration - total();
  $('#summary').textContent = [S.clips.length > 1 && `컷 ${S.clips.length}개`, gone > 1e-3 && `지운 부분 ${fmt(gone)}`].filter(Boolean).join(', ');
  if (gone <= 1e-3) S.open = false; // 되살릴 부분이 없으면 원본을 펼칠 필요가 없다
  $<HTMLButtonElement>('[data-act=undo]').disabled = !S.undo.length;
  $<HTMLButtonElement>('[data-act=redo]').disabled = !S.redo.length;
  $('#rangeEdit').hidden = !S.range;
  if (S.range) for (const [id, v] of [['#rIn', S.range.a], ['#rOut', S.range.b], ['#rLen', S.range.b - S.range.a]] as const) {
    const el = $<HTMLInputElement>(id);
    if (document.activeElement !== el) el.value = fmt(v);
  }
  updateExport();
  paint();
}

let painted = false;
function paint(): void {
  if (painted) return;
  painted = true;
  requestAnimationFrame(() => {
    painted = false;
    if (!S.m) return;
    const now = $<HTMLInputElement>('#now'), end = total();
    if (document.activeElement !== now) now.value = fmt(S.t);
    $('#total').textContent = fmt(end);
    $('#peekNote').hidden = S.peek === null;
    if (S.peek !== null) $('#peekNote').textContent = `원본 ${fmt(S.peek)}`;
    const label = S.target === 'range' && S.range ? '구간 지우기' : '컷 지우기';
    if ($('#removeBtn span').textContent !== label) $('#removeBtn span').textContent = label;
    if (document.body.classList.contains('full')) {
      const bar = $<HTMLInputElement>('#fullSeek');
      bar.value = String(S.t / end);
      bar.style.setProperty('--v', `${S.t / end * 100}%`);
      $('#fullTime').textContent = `${fmt(S.t)} / ${fmt(end)}`;
    }
    tl.cv.setAttribute('aria-valuetext', fmt(S.t));
    tl.draw();
    popover();
  });
}

// 누른 컷 바로 위에 원본을 띄우고, 그 컷만 남기고 나머지를 어둡게 덮는다.
function popover(): void {
  const spot = S.open && S.sel !== null ? tl.spot(S.sel) : null, box = $('#source');
  for (const id of ['#source', '#veil', '#blocker']) $(id).hidden = !spot;
  if (!spot) return film.leave(source);
  const { left, right, top, bottom, mid } = spot, w = right - left, r = Math.min(5, w / 2);
  $('#veil').style.clipPath = `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0ZM${left + r} ${top}h${w - r * 2}a${r} ${r} 0 0 1 ${r} ${r}V${bottom - r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - r * 2)}a${r} ${r} 0 0 1 ${-r} ${-r}V${top + r}a${r} ${r} 0 0 1 ${r} ${-r}Z")`;
  const x = clamp(mid - box.offsetWidth / 2, 16, Math.max(16, innerWidth - box.offsetWidth - 16));
  box.style.left = `${x}px`;
  box.style.bottom = `${innerHeight - top + 14}px`;
  $('#srcArrow').style.left = `${clamp(mid - x, 18, box.offsetWidth - 18)}px`;
  // 뒤의 미리보기는 어두워지니 지금 장면을 popover 안에도 보여준다.
  const m = media(), view = $<HTMLCanvasElement>('#srcView'), from = m.play.ready ? video : still;
  const h = Math.min(m.height, Math.round(view.parentElement!.clientHeight * devicePixelRatio)), vw = Math.round(h * m.width / m.height);
  if (view.height !== h || view.width !== vw) { view.height = h; view.width = vw; }
  if (from === still ? still.width : video.readyState >= 2) view.getContext('2d')!.drawImage(from, 0, 0, vw, h);
  source.draw();
}
addEventListener('resize', () => { if (S.m) paint(); });
function closeSource(): void { if (!S.open) return; deselect(); changed(); seek(S.t); }

const film = new Film(engine, paint);
const source = new SourceView($<HTMLCanvasElement>('#srcCv'), S, {
  fmt, snapFrame, frame, paint, peek,
  chosen: () => {
    const n = len(source.pieces);
    $<HTMLButtonElement>('#restoreBtn').disabled = !n;
    $('#restoreBtn').textContent = n ? `${fmt(n)} 살리기` : '살리기';
  },
}, film);
const tl = new Timeline($<HTMLCanvasElement>('#cv'), S, {
  fmt, snap, snapFrame, frame, seek: t => { seek(t); if (S.sel !== null && E.indexAt(S.clips, S.t) !== S.sel) { deselect(); changed(); } },
  paint, setRange, clearRange, pause, current, pick, outside: closeSource, move: moveClip, grab,
  // 끌기 시작 때의 컷을 기준으로 끝을 옮기고, 놓을 때 한 번만 기록한다.
  trim: (before, i, side, v) => {
    S.clips = before.clips.map((c, j) => (j !== i ? c : side === 'head' ? { s: v, e: c.e } : { s: c.s, e: v }));
    if (before.range) { S.range = { ...before.range }; carry(before, 0); }
    if (S.sel !== i) { S.open = false; source.choose(null); }
    S.sel = i;
    S.target = 'clip';
    const start = E.startOf(S.clips, i);
    seek(side === 'head' ? start : start + E.lengthOf(S.clips[i]) - frame());
    changed();
  },
  release: before => record(before),
}, film);

/* ---------- 전체 화면 ---------- */

// 브라우저가 전체 화면을 막으면 창 안에서라도 영상만 크게 보여준다.
const fullUI = (on: boolean) => { document.body.classList.toggle('full', on); awake(); if (S.m) paint(); };
function toggleFull(): void {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.body.classList.contains('full')) fullUI(false);
  else (document.documentElement.requestFullscreen?.() ?? Promise.reject()).catch(() => fullUI(true));
}
document.addEventListener('fullscreenchange', () => fullUI(!!document.fullscreenElement));
let idle: ReturnType<typeof setTimeout> | undefined;
// 재생 중에 마우스를 가만히 두면 조작 막대와 커서를 숨긴다.
function awake(): void {
  document.body.classList.remove('idle');
  clearTimeout(idle);
  if (document.body.classList.contains('full')) idle = setTimeout(() => { if (!video.paused) document.body.classList.add('idle'); }, 2000);
}
addEventListener('pointermove', awake);
$('#fullSeek').addEventListener('input', e => { pause(); seek(snap(Number((e.target as HTMLInputElement).value) * total())); });
$('#fullSeek').addEventListener('change', e => (e.target as HTMLElement).blur());

/* ---------- 내보내기 ---------- */

// 코덱이 없으면 움직이는 그림이거나(GIF, WebP) 소리만 있는 형식이다.
const FORMATS: Record<Format, { name: string; codecs?: Codec[]; audioOnly?: boolean }> = {
  mp4: { name: 'MP4', codecs: ['h264', 'hevc', 'av1', 'copy'] }, mov: { name: 'MOV', codecs: ['h264', 'hevc', 'prores', 'copy'] },
  webm: { name: 'WebM', codecs: ['vp9', 'av1', 'copy'] }, mkv: { name: 'MKV', codecs: ['h264', 'hevc', 'av1', 'vp9', 'copy'] },
  gif: { name: 'GIF' }, webp: { name: 'WebP' },
  mp3: { name: 'MP3', audioOnly: true }, m4a: { name: 'M4A', audioOnly: true }, wav: { name: 'WAV', audioOnly: true }, flac: { name: 'FLAC', audioOnly: true },
};
const CODECS: Record<Codec, string> = { h264: 'H.264, 어디서나 재생', hevc: 'H.265, 더 작은 용량', av1: 'AV1, 가장 작은 용량', vp9: 'VP9', prores: 'ProRes, 편집용', copy: '원본 그대로' };
const TEXT_FIELDS = ['rate', 'quality', 'sizeMB', 'bitrate', 'speed', 'audioRate'] as const;
const SWITCHES = ['audio', 'loop', 'separate'] as const;
type Fields = HTMLFormControlsCollection
  & Record<'codec' | 'height' | 'fps' | 'rate' | 'quality' | 'speed' | 'audioRate', HTMLSelectElement>
  & Record<'sizeMB' | 'bitrate' | 'fname' | (typeof SWITCHES)[number], HTMLInputElement>
  & Record<'format' | 'scope', RadioNodeList>;
const form = $<HTMLFormElement>('#form'), F = form.elements as Fields;
const jobs = new Map<string, Job>();

$('#formats').innerHTML = Object.entries(FORMATS).map(([k, { name }]) => `<label><input type="radio" name="format" value="${k}">${name}</label>`).join('');

// 형식마다 마지막에 쓴 옵션을 기억한다.
type Options = Required<Omit<ExportOptions, 'shrink'>> & {
  /** GIF, WebP는 크기와 프레임을 따로 기억한다 */
  imgHeight?: string;
  imgFps?: string;
};
const DEFAULT: Options = { format: 'mp4', codec: 'h264', height: 'source', fps: 'source', rate: 'quality', quality: '1', sizeMB: 25, bitrate: 8, speed: 'fast', audio: true, audioRate: '192', loop: true, separate: false };
const opt: Options = { ...DEFAULT, ...store.get<Partial<Options>>('cut:options', {}) };
const isImage = () => opt.format === 'gif' || opt.format === 'webp';
// 형식 라디오 버튼의 값은 모두 FORMATS에서 만든 것이다.
const chosenFormat = () => F.format.value as Format;

function fill(select: HTMLSelectElement, items: (readonly [value: string | number, text: string])[], value: string | number): void {
  select.innerHTML = items.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  select.value = String(items.some(([v]) => String(v) === String(value)) ? value : items[0][0]);
}

function setupExport(): void {
  const m = media();
  if (m.aindex === null && FORMATS[opt.format].audioOnly) opt.format = 'mp4';
  for (const r of F.format as Iterable<Node> as Iterable<HTMLInputElement>) r.disabled = m.aindex === null && !!FORMATS[r.value as Format].audioOnly;
  F.format.value = opt.format;
  F.scope.value = 'all';
  F.fname.value = `${m.name.replace(/\.[^.]+$/, '')} 편집`;
  S.dest = m.dir;
  for (const k of TEXT_FIELDS) F[k].value = String(opt[k]);
  for (const k of SWITCHES) F[k].checked = opt[k];
  formatChanged();
}
function formatChanged(): void {
  const m = media(), short = Math.min(m.width, m.height);
  const { codecs } = FORMATS[opt.format];
  if (codecs) fill(F.codec, engine.codecs(m, codecs).map(c => [c, CODECS[c]] as const), opt.codec);
  const image = isImage();
  const sizes = [2160, 1440, 1080, 720, 480, 360, 240].filter(h => h < short && (!image || h <= 720));
  const label = (h: number) => `${h}p (${Math.round(m.width * h / short / 2) * 2}×${Math.round(m.height * h / short / 2) * 2})`;
  fill(F.height, [['source', `원본 (${m.width}×${m.height})`], ...sizes.map(h => [h, label(h)] as const)], image ? opt.imgHeight ?? (short > 480 ? 480 : 'source') : opt.height);
  const rates = (image ? [30, 25, 20, 15, 10] : [120, 60, 50, 30, 25, 24, 15]).filter(f => f < m.fps - .5);
  fill(F.fps, [['source', `원본 (${+m.fps.toFixed(2)})`], ...rates.map(f => [f, `${f}fps`] as const)], image ? opt.imgFps ?? (m.fps > 15.5 ? 15 : 'source') : opt.fps);
  updateExport();
}
function readForm(): void {
  opt.format = chosenFormat();
  if (FORMATS[opt.format].codecs) opt.codec = F.codec.value as Codec;
  const image = isImage();
  opt[image ? 'imgHeight' : 'height'] = F.height.value;
  opt[image ? 'imgFps' : 'fps'] = F.fps.value;
  opt.rate = F.rate.value as RateMode;
  opt.speed = F.speed.value as Speed;
  for (const k of ['quality', 'sizeMB', 'bitrate', 'audioRate'] as const) opt[k] = F[k].value;
  for (const k of SWITCHES) opt[k] = F[k].checked;
  store.set('cut:options', opt);
}
let hadRange: boolean | null = null;
function updateExport(): void {
  if (!S.m) return;
  const hasRange = !!S.range;
  if (hadRange !== hasRange) { F.scope.value = hasRange ? 'range' : 'all'; hadRange = hasRange; }
  (F.scope[1] as HTMLInputElement).disabled = !hasRange;
  $('#lenAll').textContent = fmt(len(picked('all')));
  $('#lenRange').textContent = hasRange ? fmt(len(picked('range'))) : '먼저 구간을 정하세요';

  const { name, codecs } = FORMATS[opt.format];
  const codec = codecs ? F.codec.value as Codec : null, image = isImage();
  const copy = codec === 'copy', prores = codec === 'prores', hasAudio = S.m.aindex !== null;
  const enc = !!codecs && !copy;
  const list = picked(F.scope.value);
  const quick = !!codec && engine.fast(S.m, codec);
  const show: Record<string, boolean> = {
    codec: !!codecs, copyNote: copy, height: enc || image, fps: enc || image,
    rate: enc && !prores, quality: image || prores || (enc && opt.rate === 'quality'),
    sizeMB: enc && !prores && opt.rate === 'size', bitrate: enc && !prores && opt.rate === 'bitrate',
    speed: enc && !prores && !quick, slowNote: engine.web && (enc || image) && !quick, audio: !!codecs && hasAudio,
    audioRate: hasAudio && ((enc && !prores && opt.audio) || ['mp3', 'm4a'].includes(opt.format)),
    loop: image, separate: list.length > 1, hdrNote: S.m.hdr && (enc || image),
  };
  for (const el of form.querySelectorAll<HTMLElement>('[data-for]')) el.hidden = !show[el.dataset.for!];
  $('#ext').textContent = `.${opt.format}`;
  $('.where').hidden = engine.web;
  $('#dir').textContent = S.dest;
  $('#dir').title = S.dest ?? '';
  const n = opt.separate && list.length > 1 ? list.length : 1;
  $<HTMLButtonElement>('#go').disabled = !list.length;
  $('#go').textContent = !list.length ? '남은 부분이 없는 구간이에요' : n > 1 ? `${name} ${n}개로 내보내기` : `${fmt(len(list))} ${name}로 내보내기`;
}
form.addEventListener('input', e => {
  const { name } = e.target as HTMLInputElement | HTMLSelectElement;
  if (name === 'fname') return;
  if (name === 'format') { opt.format = chosenFormat(); formatChanged(); }
  readForm();
  updateExport();
});
form.addEventListener('submit', guard(async (e: SubmitEvent) => {
  e.preventDefault();
  readForm();
  const list = picked(F.scope.value);
  const separate = opt.separate && list.length > 1;
  const job = await engine.export(media(), { segments: separate ? list : joined(list), separate, name: F.fname.value, dir: S.dest,
    options: { ...opt, fps: F.fps.value, height: F.height.value },
  });
  if (!jobs.has(job.id)) jobs.set(job.id, job);
  renderJobs();
  $('#jobs').scrollIntoView({ block: 'nearest' });
}));

function renderJobs(): void {
  const ul = $('#jobs');
  const list = [...jobs.values()].filter(j => j.status !== 'cancel').reverse();
  for (const li of [...ul.children] as HTMLElement[]) if (!list.some(j => j.id === li.dataset.id)) li.remove();
  list.forEach((j, i) => {
    let li = ([...ul.children] as HTMLElement[]).find(x => x.dataset.id === j.id);
    if (!li) {
      li = document.createElement('li');
      li.dataset.id = j.id;
      li.innerHTML = '<div class="row"><div><strong></strong><small></small></div><button type="button" class="btn"></button></div><div class="bar"><i></i></div>';
      ul.insertBefore(li, ul.children[i] || null);
    }
    const on = ['wait', 'run'].includes(j.status);
    const name = $('strong', li);
    name.textContent = j.name;
    name.title = engine.web ? j.name : j.files[0] || j.name;
    const notes: Record<JobStatus, string | null> = { cancel: '', wait: '앞의 작업을 기다리는 중', run: `${j.retry ? '용량을 다시 맞추는 중 ' : ''}${Math.floor(j.progress * 100)}%`, done: `${j.count > 1 ? `파일 ${j.count}개, ` : ''}${bytes(j.size)}`, fail: j.error };
    $('small', li).textContent = notes[j.status];
    const b = $<HTMLButtonElement>('button', li);
    b.hidden = j.status === 'fail';
    b.textContent = on ? '취소' : engine.web ? '다시 받기' : '폴더에서 보기';
    b.onclick = guard(() => (on ? engine.cancel(j.id) : engine.reveal(j.id)));
    $('.bar', li).hidden = !on;
    $('i', li).style.width = `${j.progress * 100}%`;
  });
  const run = list.find(j => j.status === 'run');
  $('#exportBtn').textContent = run ? `내보내는 중 ${Math.floor(run.progress * 100)}%` : '내보내기';
}

function openPanel(): void { if (!S.m) return; closeSource(); $('#panel').hidden = false; updateExport(); }
function togglePanel(): void { if ($('#panel').hidden) openPanel(); else $('#panel').hidden = true; }

/* ---------- 조작 ---------- */

function jump(dir: 1 | -1): void {
  const pts = [...new Set([0, total(), ...S.clips.map((_, i) => E.startOf(S.clips, i)), ...(S.range ? [S.range.a, S.range.b] : [])])].sort((a, b) => a - b);
  const e = frame() * .4;
  pause();
  go((dir > 0 ? pts.find(p => p > S.t + e) : pts.findLast(p => p < S.t - e)) ?? S.t);
}
const step = (d: number) => { pause(); go(S.t + d); };
const setVol = (v: number, muted: boolean) => {
  video.volume = v; video.muted = muted;
  const bar = $<HTMLInputElement>('#volume');
  bar.value = String(muted ? 0 : v);
  bar.style.setProperty('--v', `${(muted ? 0 : v) * 100}%`);
  $('#volIcon').setAttribute('href', muted || !v ? '#i-mute' : '#i-vol');
  store.set('cut:volume', { v, muted });
};
$('#volume').addEventListener('input', e => setVol(Number((e.target as HTMLInputElement).value), false));
{ const v = store.get('cut:volume', { v: 1, muted: false }); setVol(v.v, v.muted); }

const ACT = {
  open: openPick, export: togglePanel, closePanel: togglePanel, keys: () => $<HTMLDialogElement>('#keys').showModal(),
  play: () => (video.paused ? play() : pause()), stepBack: () => step(-frame()), stepFwd: () => step(frame()),
  split, remove, capture, restore, full: toggleFull, closeSource, undo: () => travel(S.undo, S.redo), redo: () => travel(S.redo, S.undo),
  mute: () => setVol(video.volume || 1, !video.muted), zoomIn: () => tl.zoomAt(1.6), zoomOut: () => tl.zoomAt(1 / 1.6), fit: () => tl.fit(),
  markIn, markOut, clearRange, keepRange, playRange: () => { if (S.range) play(S.range.a, S.range.b); },
  where: guard(async () => {
    const r = await engine.pickSave({ dir: S.dest, name: F.fname.value, format: opt.format });
    if (r) { S.dest = r.dir; F.fname.value = r.name; updateExport(); }
  }),
} satisfies Record<string, () => unknown>;
document.addEventListener('click', e => {
  const b = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
  if (!b || b.disabled) return;
  if (e.detail) b.blur(); // 마우스로 누른 뒤 Space가 버튼 대신 재생으로 가게
  ACT[b.dataset.act as keyof typeof ACT]();
});
$('#stage').addEventListener('click', e => { if (!(e.target as Element).closest('#fullBar')) ACT.play(); });
$('#stage').addEventListener('dblclick', e => { if (!(e.target as Element).closest('#fullBar')) toggleFull(); });

// 입력한 시간을 쓴다. 쓸 수 없는 값이면 false를 돌려준다.
const TIME_FIELDS: [id: string, use: (t: number) => boolean | void][] = [
  ['#now', t => go(t)],
  ['#rIn', t => (S.range && t < S.range.b ? setRange(t, S.range.b) : false)],
  ['#rOut', t => (S.range && t > S.range.a ? setRange(S.range.a, t) : false)],
  ['#rLen', t => (S.range && t > 0 ? setRange(S.range.a, S.range.a + t) : false)],
];
for (const [id, use] of TIME_FIELDS) {
  const el = $<HTMLInputElement>(id);
  const apply = () => {
    if (!el.dataset.dirty) return true;
    const t = parse(el.value);
    if (t === null || use(t) === false) return false;
    delete el.dataset.dirty;
    return true;
  };
  const reset = () => { delete el.dataset.dirty; el.classList.remove('bad'); if (S.m) changed(); };
  el.addEventListener('focus', () => el.select());
  el.addEventListener('input', () => { el.dataset.dirty = '1'; el.classList.remove('bad'); });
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

const toStart = () => go(0);
const toEnd = () => go(total());
document.addEventListener('keydown', e => {
  if ($<HTMLDialogElement>('#keys').open || !$('#loading').hidden) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.code === 'KeyO') { e.preventDefault(); return openPick(); }
  if (!S.m) return;
  if (ctrl && e.code === 'KeyE') { e.preventDefault(); return togglePanel(); }
  const el = e.target as HTMLElement;
  if (el.matches('input:not([type=radio]):not([type=checkbox]):not([type=range]), select')) { if (e.key === 'Escape') el.blur(); return; }
  const onControl = el.matches('button, input');
  const map: Record<string, () => unknown> = ctrl
    ? {
      KeyZ: () => (e.shiftKey ? ACT.redo() : ACT.undo()), KeyY: ACT.redo, ...(String(getSelection()) ? {} : { KeyC: capture }),
      // MacBook에는 Home, End 키가 없고, 그대로 두면 브라우저가 이전 페이지로 가버린다.
      ...(MAC && { ArrowLeft: toStart, ArrowRight: toEnd }),
    }
    : {
      KeyS: split, Delete: remove, Backspace: remove, KeyI: markIn, KeyO: markOut, KeyM: ACT.mute, KeyK: ACT.play, KeyF: toggleFull,
      Enter: () => S.open && restore(), NumpadEnter: () => S.open && restore(),
      ArrowUp: () => jump(-1), ArrowDown: () => jump(1),
      ArrowLeft: () => step(e.shiftKey ? -1 : -frame()), ArrowRight: () => step(e.shiftKey ? 1 : frame()),
      Home: toStart, End: toEnd,
      Equal: ACT.zoomIn, NumpadAdd: ACT.zoomIn, Minus: ACT.zoomOut, NumpadSubtract: ACT.zoomOut, Digit0: ACT.fit, Numpad0: ACT.fit,
      Space: () => (e.shiftKey && S.range ? ACT.playRange() : ACT.play()),
      Escape: () => {
        if (document.body.classList.contains('full')) return toggleFull();
        if (source.sel) { source.choose(null); return seek(S.t); }
        if (S.open) return closeSource();
        if (S.range) clearRange(); else if (!$('#panel').hidden) togglePanel();
      },
      Slash: () => e.shiftKey && ACT.keys(),
    };
  if (onControl && ['Enter', 'NumpadEnter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
  // 한글 입력 상태에서도 되도록 글자가 아니라 키 위치(code)로 확인한다.
  if (map[e.code]) { e.preventDefault(); if (!(e.repeat && ['Space', 'KeyS', 'Delete', 'Backspace', 'KeyM', 'KeyK', 'KeyC', 'KeyF', 'Enter', 'NumpadEnter'].includes(e.code))) map[e.code](); }
});

// 끌어다 놓기
let depth = 0;
const dragUI = (on: boolean) => { document.body.classList.toggle('dragging', on); $('#drop').hidden = !on || document.body.classList.contains('empty'); };
addEventListener('dragenter', e => { e.preventDefault(); if (++depth === 1) dragUI(true); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dragUI(false); } });
addEventListener('dragover', e => { e.preventDefault(); moveFilm(e); });
addEventListener('drop', e => { e.preventDefault(); depth = 0; dragUI(false); const f = e.dataTransfer?.files[0]; if (f) openDrop(f); });
const moveFilm = (e: MouseEvent) => { if (!S.m) document.body.style.setProperty('--x', `${e.clientX}px`); };
addEventListener('pointermove', moveFilm);

if (MAC) macKeys();

// 도움말 풍선
{
  const tip = $('#tip'); let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = () => { clearTimeout(timer); tip.classList.remove('on'); };
  document.addEventListener('pointerover', e => {
    const b = (e.target as Element).closest?.<HTMLElement>('[data-tip]');
    hide();
    if (!b) return;
    timer = setTimeout(() => {
      const [text, key] = b.dataset.tip!.split('|');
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
  if (S.m) saveEdit();
});

// 새로고침해도 하던 작업을 이어간다.
{
  const h = engine.web ? '' : location.hash.slice(1);
  if (h.startsWith('open=')) openPath(decodeURIComponent(h.slice(5)));
  else if (h) engine.restore(h).then(load, () => history.replaceState(null, '', '/'));
}

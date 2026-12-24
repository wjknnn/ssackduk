// 타임라인: 눈금, 구간 막대, 필름, 파형을 캔버스 하나에 그리고 마우스 조작을 받는다.
import { MAC } from './keys.ts';
import type { Engine, Media, Segment, State, Thumb } from '../types.ts';

const RULER = 26, LANE = 22, GAP = 8, SIDE = 16, GRIP = 7;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** 타임라인이 편집 화면에 부탁하는 일 */
export interface TimelineApi {
  fmt(t: number): string;
  snapFrame(t: number): number;
  /** 한 프레임의 길이(초) */
  frame(): number;
  seek(t: number): void;
  paint(): void;
  setRange(a: number, b: number): void;
  clearRange(): void;
  pause(): void;
  segAt(t: number): Segment;
  /** 끌기 전 상태를 기억하고(grab), 놓을 때 되돌리기 기록에 남긴다(release) */
  grab(): string;
  release(before: string): void;
  changed(): void;
}

type Hit =
  | { type: 'scrub' | 'film' | 'range' | 'slide' | 'a' | 'b' }
  | { type: 'edge'; t: number; i: number; d: number };
type Drag = Hit & { x: number; t0: number; moved: boolean; range: State['range']; segs: Segment[]; before: string };
interface Picture { img: Thumb | null; ok: boolean; stop: AbortController }

export const sizeOf = (img: Thumb): [w: number, h: number] => (img instanceof HTMLImageElement ? [img.naturalWidth, img.naturalHeight] : [img.width, img.height]);

export class Timeline {
  readonly cv: HTMLCanvasElement;
  private readonly S: State;
  private readonly api: TimelineApi;
  private readonly engine: Engine;
  private readonly g: CanvasRenderingContext2D;
  /** 1초가 차지하는 픽셀 */
  private pps = 1;
  private left = 0;
  private w = 0;
  private h = 0;
  private thumbs = new Map<string, Picture>();
  /** 이번에 그리면서 필요했던 썸네일 */
  private pic = new Set<string>();
  private tile = { s: 1, w: 1 };
  private peaks: Uint8Array | null = null;
  private hover: { x: number; y: number } | null = null;
  private drag: Drag | null = null;
  private loadTimer?: ReturnType<typeof setTimeout>;

  constructor(cv: HTMLCanvasElement, S: State, api: TimelineApi, engine: Engine) {
    this.cv = cv; this.S = S; this.api = api; this.engine = engine;
    this.g = cv.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(cv);
    cv.addEventListener('pointerdown', e => this.down(e));
    cv.addEventListener('pointermove', e => this.move(e));
    cv.addEventListener('pointerup', e => this.up(e));
    cv.addEventListener('pointercancel', e => this.up(e));
    cv.addEventListener('pointerleave', () => { this.hover = null; api.paint(); });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      if (!S.m) return;
      // Mac 트랙패드로 벌리고 오므리면 ctrlKey가 켜진 아주 작은 휠 값이 온다.
      if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(MAC ? clamp(-e.deltaY * 0.01, -0.2, 0.2) : -e.deltaY * (e.deltaMode ? 0.05 : 0.002)), e.offsetX);
      else { this.left += (e.deltaX || e.deltaY) * (e.deltaMode ? 30 : 1); this.bound(); api.paint(); }
    }, { passive: false });
    // Safari는 벌리고 오므리기를 휠 대신 따로 알려준다.
    let scale = 1;
    cv.addEventListener('gesturestart', e => { e.preventDefault(); scale = 1; });
    cv.addEventListener('gesturechange', e => {
      e.preventDefault();
      const g = e as MouseEvent & { scale: number };
      if (S.m) this.zoom(g.scale / scale, g.clientX - cv.getBoundingClientRect().left);
      scale = g.scale;
    });
    document.fonts.ready.then(() => api.paint());
  }

  /** 열려 있는 영상. 영상이 있을 때만 부른다. */
  private get m(): Media { return this.S.m!; }

  async open(m: Media) {
    this.thumbs = new Map();
    this.peaks = null;
    this.drag = this.hover = null;
    this.fit();
    if (m.aindex === null) return;
    const peaks = await this.engine.peaks(m).catch(() => null);
    if (peaks && this.S.m === m) { this.peaks = peaks; this.api.paint(); }
  }

  /* 좌표 */
  x(t: number) { return SIDE + t * this.pps - this.left; }
  t(x: number) { return clamp((x - SIDE + this.left) / this.pps, 0, this.m.duration); }
  get min() { return Math.max(1, this.w - SIDE * 2) / this.m.duration; }
  bound() { this.left = clamp(this.left, 0, Math.max(0, this.m.duration * this.pps - (this.w - SIDE * 2))); }
  resize() {
    const r = this.cv.getBoundingClientRect(), d = devicePixelRatio || 1;
    if (!r.width) return;
    const fitted = this.S.m && this.w && this.pps <= this.min * 1.001;
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * d); this.cv.height = Math.round(r.height * d);
    this.g.setTransform(d, 0, 0, d, 0, 0);
    if (!this.S.m) return;
    if (fitted || this.pps < this.min) this.pps = this.min;
    this.bound();
    this.draw();
  }
  fit() { if (!this.w) this.resize(); this.pps = this.min; this.left = 0; this.api.paint(); }
  zoom(k: number, at?: number) {
    const px = at ?? clamp(this.x(this.S.t), 0, this.w);
    const t = (px - SIDE + this.left) / this.pps;
    this.pps = clamp(this.pps * k, this.min, Math.max(this.min, this.m.fps * 24));
    this.left = t * this.pps - px + SIDE;
    this.bound();
    this.api.paint();
  }
  follow(t: number) {
    const x = this.x(t);
    if (x < SIDE || x > this.w - SIDE) { this.left = t * this.pps - this.w * (x < SIDE ? .8 : .15); this.bound(); }
  }

  /* 조작 */
  edges() {
    const { S: { segs }, m } = this;
    return [{ t: 0, i: -1 }, ...segs.slice(0, -1).map((s, i) => ({ t: s.e, i })), { t: m.duration, i: segs.length - 1 }];
  }
  hit(x: number, y: number): Hit {
    const { range } = this.S;
    if (y < RULER) return { type: 'scrub' };
    if (range && y < this.film.y + this.film.h) {
      const da = Math.abs(x - this.x(range.a) + 3), db = Math.abs(x - this.x(range.b) - 3);
      if (Math.min(da, db) <= GRIP) return { type: da < db ? 'a' : 'b' };
    }
    if (y < this.film.y - 2) {
      if (range && x > this.x(range.a) && x < this.x(range.b)) return { type: 'slide' };
      return { type: 'range' };
    }
    let best: Extract<Hit, { type: 'edge' }> | null = null;
    for (const e of this.edges()) { const d = Math.abs(x - this.x(e.t)); if (d <= 6 && (!best || d < best.d)) best = { type: 'edge', ...e, d }; }
    return best || { type: 'film' };
  }
  // 재생 위치, 자른 곳, 구간 끝에 자석처럼 붙는다.
  magnet(t: number, skip: number[] = []): number {
    const pts = [0, this.m.duration, ...this.S.segs.map(s => s.e), ...(this.S.range ? [this.S.range.a, this.S.range.b] : []), this.S.t];
    let best: { p: number; d: number } | null = null;
    for (const p of pts) { if (skip.some(s => Math.abs(s - p) < 1e-6)) continue; const d = Math.abs(p - t) * this.pps; if (d < 7 && (!best || d < best.d)) best = { p, d }; }
    return best ? best.p : this.api.snapFrame(t);
  }
  down(e: PointerEvent) {
    if (e.button || !this.S.m) return;
    e.preventDefault(); // 캔버스가 포커스를 가져가지 않게 하고, 입력 중이던 칸은 마무리한다
    (document.activeElement as HTMLElement | null)?.blur();
    this.cv.setPointerCapture(e.pointerId);
    this.api.pause();
    const h = this.hit(e.offsetX, e.offsetY), t = this.t(e.offsetX);
    this.drag = { ...h, x: e.offsetX, t0: t, moved: false, range: this.S.range && { ...this.S.range }, segs: this.S.segs.map(s => ({ ...s })), before: this.api.grab() };
    if (h.type === 'scrub' || h.type === 'film') {
      if (h.type === 'film') this.S.target = 'seg';
      this.api.seek(this.api.snapFrame(Math.min(t, this.m.duration - this.api.frame() * .6)));
    }
  }
  move(e: PointerEvent): void {
    if (!this.S.m) return;
    this.hover = { x: e.offsetX, y: e.offsetY };
    const d = this.drag;
    if (!d) {
      const type = this.hit(e.offsetX, e.offsetY).type;
      const cursors: Partial<Record<Hit['type'], string>> = { a: 'ew-resize', b: 'ew-resize', edge: 'ew-resize', range: 'crosshair', slide: 'grab' };
      this.cv.style.cursor = cursors[type] || 'default';
      return this.api.paint();
    }
    if (!d.moved && Math.abs(e.offsetX - d.x) < 3) return;
    d.moved = true;
    const { S, api, m } = this;
    // 가장자리로 끌면 화면이 따라 움직인다.
    if (e.offsetX < 12) this.left -= 14; else if (e.offsetX > this.w - 12) this.left += 14;
    this.bound();
    const t = this.t(e.offsetX);
    if (d.type === 'scrub' || d.type === 'film') return api.seek(api.snapFrame(t));
    if (d.type === 'range') {
      const a = this.magnet(d.t0), b = this.magnet(t);
      api.setRange(Math.min(a, b), Math.max(a, b));
      return api.seek(b);
    }
    if (d.type === 'slide' && d.range) {
      this.cv.style.cursor = 'grabbing';
      const len = d.range.b - d.range.a, a = clamp(d.range.a + t - d.t0, 0, m.duration - len);
      api.setRange(a, a + len);
      return api.seek(S.range?.a ?? a);
    }
    if ((d.type === 'a' || d.type === 'b') && d.range) {
      const v = this.magnet(t, S.range ? [S.range[d.type]] : []);
      // 반대쪽 손잡이를 넘어가면 역할을 바꾼다.
      const other = d.type === 'a' ? d.range.b : d.range.a;
      api.setRange(Math.min(v, other), Math.max(v, other));
      return api.seek(v);
    }
    if (d.type === 'edge') {
      const f = api.frame(), base = d.segs, n = base.length, i = d.i;
      let v = this.magnet(t, [S.segs[i]?.e ?? 0, d.t, S.t]);
      let next = base.map(s => ({ ...s }));
      if (i < 0 || i === n - 1) {
        // 맨 앞이나 맨 뒤를 안쪽으로 끌면 그만큼 지운 부분이 된다.
        const head = i < 0, s = next[head ? 0 : n - 1];
        if (s.cut) return;
        if (head) { v = clamp(v, 0, s.e - f); next = [{ s: 0, e: v, cut: true }, { ...s, s: v }, ...next.slice(1)]; }
        else { v = clamp(v, s.s + f, m.duration); next = [...next.slice(0, -1), { ...s, e: v }, { s: v, e: m.duration, cut: true }]; }
      } else {
        const a = next[i], b = next[i + 1];
        v = clamp(v, a.cut ? a.s : a.s + f, b.cut ? b.e : b.e - f);
        a.e = b.s = v;
      }
      S.segs = next.filter(s => s.e - s.s > 1e-6);
      S.target = 'seg';
      api.seek(v);
      api.changed();
    }
  }
  up(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.type === 'edge' && d.moved) this.api.release(d.before);
    if (!d.moved) {
      // 클릭만 했을 때
      if (d.type === 'range') { if (this.S.range) this.api.clearRange(); else this.api.seek(this.api.snapFrame(d.t0)); }
      if (d.type === 'a' || d.type === 'b' || d.type === 'slide') this.S.target = 'range';
      if (d.type === 'edge') { this.S.target = 'seg'; this.api.seek(Math.min(d.t, this.m.duration)); }
    }
    if (e.type !== 'pointercancel') this.move(e);
    this.api.paint();
  }

  /* 그리기 */
  get film() {
    const room = this.h - RULER - LANE - GAP - 10;
    const audio = this.S.m?.aindex !== null;
    const h = Math.round(audio ? room * .62 : room);
    return { y: RULER + LANE, h, wy: RULER + LANE + h + GAP, wh: audio ? room - h : 0 };
  }

  draw() {
    const { g, w, h, S } = this;
    if (!S.m || !w) return;
    g.clearRect(0, 0, w, h);
    this.ruler();
    this.pic = new Set();
    this.step();
    const sel = S.target === 'seg' && S.segs.length > 1 ? this.api.segAt(S.t) : null;
    for (const s of S.segs) {
      const a = this.x(s.s), b = this.x(s.e);
      if (b < 0 || a > w) continue;
      this.segment(s, a, b, s === sel);
    }
    this.range();
    this.playhead();
    this.load();
  }

  ruler() {
    const { g, w, m } = this;
    const steps = [.1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
    const big = steps.find(s => s * this.pps >= 84) || 14400;
    const small = big / 5;
    g.font = '450 11px "Wanted Sans", sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    for (let i = Math.max(0, Math.floor((this.left - SIDE) / this.pps / small)); ; i++) {
      const t = i * small, x = Math.round(this.x(t)) + .5;
      if (x > w || t > m.duration + 1e-6) break;
      const major = i % 5 === 0;
      g.fillStyle = major ? '#777' : '#444';
      g.fillRect(x - .5, major ? RULER - 9 : RULER - 6, 1, major ? 6 : 3);
      if (major && x < w - 30) {
        g.fillStyle = '#a3a3a3';
        const f = this.api.fmt(t);
        g.fillText(big < 1 ? f.slice(0, -1) : f.slice(0, -3), x + 5, RULER - 12);
      }
    }
  }

  // 확대 정도에 맞는 썸네일 간격. 2배씩 바뀌어서 이미 받은 그림을 다시 쓸 수 있다.
  step() {
    const tw = this.film.h * this.m.width / this.m.height;
    let s = .125;
    while (s * 2 * this.pps <= tw) s *= 2;
    this.tile = { s, w: tw };
  }

  segment(s: Segment, a: number, b: number, selected: boolean) {
    const { g, film, w } = this;
    const cut = s.cut, gapL = s.s > 0 ? 1 : 0, gapR = s.e < this.m.duration ? 1 : 0;
    const x = a + gapL, width = Math.max(1, b - a - gapL - gapR);
    // 지운 부분은 납작해지고 색이 빠진다.
    const hh = cut ? Math.round(film.h * .3) : film.h, y = film.y + (film.h - hh) / 2;
    g.save();
    g.beginPath();
    g.roundRect(x, y, width, hh, Math.min(cut ? 3 : 5, width / 2));
    g.clip();
    g.fillStyle = '#2b2b2b';
    g.fillRect(x, y, width, hh);
    if (cut) { g.filter = 'grayscale(1)'; g.globalAlpha = .38; }
    const { s: st } = this.tile, cw = st * this.pps;
    for (let i = Math.floor(this.t(Math.max(0, a)) / st); ; i++) {
      const t = i * st, tx = this.x(t);
      if (tx > Math.min(b, w) || t >= this.m.duration) break;
      const img = this.picture(t);
      if (!img) continue;
      const [iw, ih] = sizeOf(img), k = film.h / ih;
      const sw = Math.min(iw, cw / k);
      g.drawImage(img, (iw - sw) / 2, cut ? ih * .35 : 0, sw, cut ? ih * .3 : ih, tx, y, cw + .6, hh);
    }
    g.restore();
    if (selected) {
      g.strokeStyle = cut ? '#999' : '#fff';
      g.lineWidth = 2;
      g.beginPath();
      g.roundRect(x + 1, y + 1, Math.max(1, width - 2), hh - 2, Math.min(4, width / 2));
      g.stroke();
    }
    this.wave(Math.max(0, x), Math.min(w, x + width), cut);
  }

  picture(t: number): Thumb | null {
    const key = t.toFixed(3), hit = this.thumbs.get(key);
    this.pic.add(key);
    if (hit?.ok) return hit.img;
    // 아직 없으면 가까운 앞쪽 그림으로 채워둔다.
    for (let s = this.tile.s * 2; s <= this.m.duration * 2; s *= 2) {
      const near = this.thumbs.get((Math.floor(t / s) * s).toFixed(3));
      if (near?.ok) return near.img;
    }
    return null;
  }
  load() {
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => {
      const { m } = this;
      for (const [k, v] of this.thumbs) if (!v.ok && !this.pic.has(k)) { v.stop.abort(); this.thumbs.delete(k); } // 화면 밖 요청은 취소
      if (this.thumbs.size > 1200) for (const k of this.thumbs.keys()) { if (!this.pic.has(k)) this.thumbs.delete(k); if (this.thumbs.size < 800) break; }
      const exact = this.tile.s <= 2;
      for (const k of this.pic) {
        if (this.thumbs.has(k)) continue;
        const it: Picture = { img: null, ok: false, stop: new AbortController() };
        this.thumbs.set(k, it);
        this.engine.thumb(m, Number(k), 120, exact, it.stop.signal).then(img => {
          if (img) { it.img = img; it.ok = true; this.api.paint(); }
        }, () => {});
      }
    }, 90);
  }

  wave(a: number, b: number, cut: boolean) {
    const { g, film, peaks } = this;
    if (!film.wh) return;
    const mid = film.wy + film.wh / 2;
    g.fillStyle = cut ? '#444' : '#9a9a9a';
    if (!peaks) { g.fillRect(a, mid, b - a, 1); return; }
    const per = 100 / this.pps;
    g.beginPath();
    for (let x = Math.ceil(a / 2) * 2; x < b; x += 2) {
      const i = Math.floor((x - SIDE + this.left) * per), j = Math.max(i + 1, Math.ceil((x + 2 - SIDE + this.left) * per));
      let v = 0;
      for (let k = Math.max(0, i); k < j && k < peaks.length; k++) if (peaks[k] > v) v = peaks[k];
      const h = Math.max(1, Math.sqrt(v / 255) * film.wh * (cut ? .5 : 1));
      g.rect(x, mid - h / 2, 1.2, h);
    }
    g.fill();
  }

  range() {
    const { g, w, film, S, m } = this, y = RULER + 3, h = LANE - 8;
    const r = S.range;
    if (!r) {
      g.fillStyle = '#262626';
      g.beginPath(); g.roundRect(this.x(0), y, m.duration * this.pps, h, 4); g.fill();
      g.fillStyle = '#8c8c8c';
      g.font = '450 11px "Wanted Sans", sans-serif';
      g.textAlign = 'center';
      g.fillText('여기를 끌어서 구간 선택', w / 2, y + h / 2 + .5);
      return;
    }
    const a = this.x(r.a), b = this.x(r.b), bottom = film.y + film.h;
    g.fillStyle = '#262626';
    g.beginPath(); g.roundRect(this.x(0), y, m.duration * this.pps, h, 4); g.fill();
    // 구간 밖은 어둡게
    g.fillStyle = 'rgb(26 26 26 / .62)';
    g.fillRect(0, film.y - 1, Math.max(0, a), h + film.h + film.wh + GAP);
    g.fillRect(b, film.y - 1, Math.max(0, w - b), h + film.h + film.wh + GAP);
    const on = S.target === 'range';
    g.fillStyle = on ? '#fff' : '#a8a8a8';
    g.beginPath(); g.roundRect(a - 6, y, b - a + 12, h, 4); g.fill();
    g.beginPath(); g.roundRect(a - 6, y, 6, bottom - y, [4, 0, 0, 4]); g.fill();
    g.beginPath(); g.roundRect(b, y, 6, bottom - y, [0, 4, 4, 0]); g.fill();
    g.fillRect(a - 2, bottom - 2, b - a + 4, 2);
    const label = this.api.fmt(r.b - r.a);
    g.font = '650 11px "Wanted Sans", sans-serif';
    if (b - a > g.measureText(label).width + 8) {
      g.fillStyle = '#000'; g.textAlign = 'center';
      g.fillText(label, clamp((Math.max(a, 0) + Math.min(b, w)) / 2, 0, w), y + h / 2 + .5);
    }
  }

  playhead() {
    const { g, h, w, S, hover, drag } = this, x = Math.round(this.x(S.t));
    if (hover && !drag && hover.y > 0) {
      const t = this.t(hover.x), hx = Math.round(this.x(t));
      g.fillStyle = 'rgb(255 255 255 / .35)';
      g.fillRect(hx, RULER, 1, h - RULER);
      if (Math.abs(hx - x) > 36) this.badge(hx, this.api.fmt(this.api.snapFrame(t)), '#3a3a3a', '#fff');
    }
    if (x < -10 || x > w + 10) return;
    g.fillStyle = '#000';
    g.fillRect(x - 2, RULER - 6, 4, h - RULER + 2);
    g.fillStyle = '#fff';
    g.fillRect(x - 1, 8, 2, h - 12);
    if (drag?.moved) this.badge(x, this.api.fmt(S.t), '#fff', '#000');
    else { g.beginPath(); g.roundRect(x - 5, 4, 10, 13, [3, 3, 5, 5]); g.fill(); }
  }
  badge(x: number, text: string, bg: string, fg: string) {
    const { g, w } = this;
    g.font = '600 11px "Wanted Sans", sans-serif';
    const tw = g.measureText(text).width + 12, bx = clamp(x - tw / 2, 2, w - tw - 2);
    g.fillStyle = bg; g.beginPath(); g.roundRect(bx, 2, tw, 18, 4); g.fill();
    g.fillStyle = fg; g.textAlign = 'center'; g.fillText(text, bx + tw / 2, 11.5);
  }
}

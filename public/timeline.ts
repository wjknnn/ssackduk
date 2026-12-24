// 편집 타임라인: 눈금, 구간 막대, 남은 컷들, 파형을 캔버스 하나에 그리고 마우스 조작을 받는다.
import { lengthOf, limits, startOf, total } from './edit.ts';
import { clamp, FONT, SIDE, View, type Film } from './film.ts';
import type { Clip, State } from '../types.ts';

const RULER = 26, LANE = 22, GAP = 8, GRIP = 7;
const still = matchMedia('(prefers-reduced-motion: reduce)');

/** 타임라인이 편집 화면에 부탁하는 일 */
export interface TimelineApi {
  fmt(t: number): string;
  /** 편집본 시각을 프레임에 맞춘다 */
  snap(t: number): number;
  /** 원본 시각을 프레임에 맞춘다 */
  snapFrame(t: number): number;
  /** 한 프레임의 길이(초) */
  frame(): number;
  seek(t: number): void;
  paint(): void;
  setRange(a: number, b: number): void;
  clearRange(): void;
  pause(): void;
  /** 지우기 같은 동작이 적용될 컷 */
  current(): number;
  /** 컷이 아닌 곳을 눌렀을 때 */
  outside(): void;
  /** 컷을 눌렀을 때 */
  pick(i: number, t: number): void;
  move(from: number, to: number): void;
  /** i번째 컷의 앞(head)이나 뒤(tail)를 원본의 v로 옮긴다. 끄는 동안 계속 부른다. */
  trim(before: Grabbed, i: number, side: 'head' | 'tail', v: number): void;
  /** 끌기 전 상태를 기억하고(grab), 놓을 때 되돌리기 기록에 남긴다(release) */
  grab(): Grabbed;
  release(before: Grabbed): void;
}
export interface Grabbed { clips: Clip[]; range: State['range']; key: string }

type Hit = { type: 'scrub' | 'range' | 'slide' | 'a' | 'b' } | { type: 'clip' | 'head' | 'tail'; i: number };
type Drag = Hit & {
  x: number; px: number; left: number; t0: number; moved: boolean; before: Grabbed;
  /** 옮기는 컷이 지금 놓인 위치(초)와 들어갈 순서 */
  at: number; to: number;
};

export class Timeline extends View {
  private readonly api: TimelineApi;
  private hover: { x: number; y: number } | null = null;
  private drag: Drag | null = null;
  /** 지난번에 그린 컷들의 위치. 컷이 밀려날 때 부드럽게 움직이는 데 쓴다. */
  private shown: { s: number; e: number; t: number }[] = [];
  /** 지난번에 그린 시각 */
  private last = 0;
  /** 화면을 부드럽게 옮길 목표 */
  private glide: number | null = null;
  /** 방금 살린 부분을 잠깐 밝게 */
  private fresh: { spans: [number, number][]; at: number } | null = null;

  constructor(cv: HTMLCanvasElement, S: State, api: TimelineApi, film: Film) {
    super(cv, S, film, () => { this.glide = null; api.paint(); });
    this.api = api;
    cv.addEventListener('pointerdown', e => this.down(e));
    cv.addEventListener('pointermove', e => this.move(e));
    cv.addEventListener('pointerup', e => this.up(e));
    cv.addEventListener('pointercancel', e => this.up(e));
    cv.addEventListener('pointerleave', () => { this.hover = null; api.paint(); });
  }

  get length() { return total(this.S.clips); }
  open() {
    this.drag = this.hover = this.fresh = null;
    this.shown = [];
    this.fit();
  }
  flash(spans: [number, number][]) { this.fresh = { spans, at: performance.now() }; }
  zoomAt(k: number) { this.zoom(k, clamp(this.x(this.S.t), 0, this.w)); }
  follow(t: number) {
    const x = this.x(t);
    if (x < SIDE || x > this.w - SIDE) { this.glide = null; this.left = t * this.pps - this.w * (x < SIDE ? .8 : .15); this.bound(); }
  }

  /** i번째 컷이 화면에 보이는 자리. 끌어서 옮기는 중이거나 화면 밖이면 null. mid는 움직임이 끝났을 때의 가운데다. */
  spot(i: number): { left: number; right: number; top: number; bottom: number; mid: number } | null {
    const c = this.S.clips[i], it = this.shown.find(p => p.s === c.s), { band } = this;
    if (!it || this.lifted) return null;
    const box = this.cv.getBoundingClientRect(), a = this.x(it.t), b = a + lengthOf(c) * this.pps;
    if (b < 2 || a > this.w - 2) return null;
    const goal = this.x(startOf(this.S.clips, i)), mid = (Math.max(0, goal) + Math.min(this.w, goal + b - a)) / 2;
    return { mid: box.left + mid, left: box.left + Math.max(0, a), right: box.left + Math.min(this.w, b), top: box.top + band.y, bottom: box.top + band.wy + band.wh };
  }

  /* 조작 */
  hit(x: number, y: number): Hit {
    const { range, clips } = this.S, { band } = this;
    if (y < RULER) return { type: 'scrub' };
    if (range && y < band.y + band.h) {
      const da = Math.abs(x - this.x(range.a) + 3), db = Math.abs(x - this.x(range.b) - 3);
      if (Math.min(da, db) <= GRIP) return { type: da < db ? 'a' : 'b' };
    }
    if (y < band.y - 2) return { type: range && x > this.x(range.a) && x < this.x(range.b) ? 'slide' : 'range' };
    let a = this.x(0);
    for (const [i, c] of clips.entries()) {
      const b = a + lengthOf(c) * this.pps, grip = Math.min(GRIP + 2, (b - a) / 4);
      // 양 끝은 바깥으로 조금 벗어나도 잡힌다.
      if (x >= (i ? a : a - GRIP) && x < a + grip) return { type: 'head', i };
      if (x >= b - grip && x < (i < clips.length - 1 ? b : b + GRIP)) return { type: 'tail', i };
      if (x >= a && x < b) return { type: 'clip', i };
      a = b;
    }
    return { type: 'scrub' };
  }
  // 재생 위치, 자른 곳, 구간 끝에 자석처럼 붙는다.
  private magnet(t: number, skip?: number): number {
    const { S } = this, pts = [0, this.length, ...S.clips.map((_, i) => startOf(S.clips, i)), ...(S.range ? [S.range.a, S.range.b] : []), S.t];
    let best: { p: number; d: number } | null = null;
    for (const p of pts) { if (skip !== undefined && Math.abs(skip - p) < 1e-6) continue; const d = Math.abs(p - t) * this.pps; if (d < 7 && (!best || d < best.d)) best = { p, d }; }
    return best ? best.p : this.api.snap(t);
  }
  private down(e: PointerEvent) {
    if (e.button || !this.S.m) return;
    e.preventDefault(); // 캔버스가 포커스를 가져가지 않게 하고, 입력 중이던 칸은 마무리한다
    (document.activeElement as HTMLElement | null)?.blur();
    this.cv.setPointerCapture(e.pointerId);
    this.api.pause();
    if (this.glide !== null) { this.left = this.glide; this.glide = null; }
    const h = this.hit(e.offsetX, e.offsetY);
    const t = this.t(e.offsetX);
    this.drag = { ...h, x: e.offsetX, px: e.offsetX, left: this.left, t0: t, moved: false, before: this.api.grab(), at: 0, to: 'i' in h ? h.i : 0 };
    if (!('i' in h)) this.api.outside();
    if (h.type === 'scrub') this.api.seek(this.api.snap(t));
  }
  private move(e: PointerEvent): void {
    if (!this.S.m) return;
    this.hover = { x: e.offsetX, y: e.offsetY };
    const d = this.drag;
    if (!d) {
      const cursors: Record<Hit['type'], string> = { a: 'ew-resize', b: 'ew-resize', head: 'ew-resize', tail: 'ew-resize', range: 'crosshair', slide: 'grab', clip: this.S.clips.length > 1 ? 'grab' : 'default', scrub: 'default' };
      this.cv.style.cursor = cursors[this.hit(e.offsetX, e.offsetY).type];
      return this.api.paint();
    }
    if (!d.moved && Math.abs(e.offsetX - d.x) < 4) return;
    d.px = e.offsetX;
    if (!d.moved) { d.moved = true; this.edgeScroll(); }
    this.apply(d);
  }
  // 가장자리로 끌고 있으면 화면이 계속 따라 움직인다.
  private edgeScroll() {
    const d = this.drag;
    if (!d) return;
    const over = d.px < 24 ? d.px - 24 : d.px > this.w - 24 ? d.px - this.w + 24 : 0;
    if (over && d.type !== 'head') {
      const was = this.left;
      this.left += clamp(over * .4, -18, 18);
      this.bound();
      if (this.left !== was) this.apply(d);
    }
    requestAnimationFrame(() => this.edgeScroll());
  }
  private apply(d: Drag): void {
    const { S, api } = this, t = this.t(d.px), { range } = d.before;
    // 처음 누른 곳에서 움직인 시간. 컷 앞을 끌 때는 화면 이동이 끌기의 결과라서 빼고 센다.
    const dt = (d.px - d.x + (d.type === 'head' ? 0 : this.left - d.left)) / this.pps;
    if (d.type === 'scrub' || (d.type === 'clip' && S.clips.length === 1)) return api.seek(api.snap(t));
    if (d.type === 'range') {
      const a = this.magnet(d.t0), b = this.magnet(t);
      api.setRange(Math.min(a, b), Math.max(a, b));
      return api.seek(b);
    }
    if (d.type === 'slide' && range) {
      this.cv.style.cursor = 'grabbing';
      const size = range.b - range.a, a = clamp(range.a + dt, 0, this.length - size);
      api.setRange(a, a + size);
      return api.seek(S.range?.a ?? a);
    }
    if ((d.type === 'a' || d.type === 'b') && range) {
      const v = this.magnet(t, S.range?.[d.type]);
      // 반대쪽 손잡이를 넘어가면 역할을 바꾼다.
      const other = d.type === 'a' ? range.b : range.a;
      api.setRange(Math.min(v, other), Math.max(v, other));
      return api.seek(v);
    }
    if (d.type === 'clip') {
      this.cv.style.cursor = 'grabbing';
      const { clips } = S, size = lengthOf(clips[d.i]);
      d.at = startOf(clips, d.i) + dt;
      // 끄는 컷의 앞쪽 끝이 이웃 컷의 가운데를 넘으면 자리를 바꾼다.
      const mid = (j: number) => startOf(clips, j) + lengthOf(clips[j]) / 2;
      d.to = d.i;
      while (d.to < clips.length - 1 && d.at + size > mid(d.to + 1)) d.to++;
      while (d.to > 0 && d.at < mid(d.to - 1)) d.to--;
      return api.paint();
    }
    if (d.type === 'head' || d.type === 'tail') {
      const { clips } = d.before, c = clips[d.i], [lo, hi] = limits(clips, d.i, this.m.duration), f = api.frame();
      const v = d.type === 'head' ? clamp(api.snapFrame(c.s + dt), lo, Math.max(lo, c.e - f)) : clamp(api.snapFrame(c.e + dt), Math.min(hi, c.s + f), hi);
      api.trim(d.before, d.i, d.type, v);
      // 앞을 끌 때는 컷의 뒤쪽을 제자리에 두고, 앞의 컷들이 손을 따라 움직이게 한다.
      if (d.type === 'head') this.left = d.left + (c.s - v) * this.pps;
    }
  }
  private up(e: PointerEvent) {
    const d = this.drag, { api } = this;
    if (!d) return;
    this.drag = null;
    if (d.moved) {
      if (d.type === 'clip' && this.S.clips.length > 1 && e.type !== 'pointercancel') api.move(d.i, d.to);
      if (d.type === 'head' || d.type === 'tail') {
        api.release(d.before);
        const was = this.left;
        this.bound();
        if (this.left !== was) { this.glide = this.left; this.left = was; }
      }
    } else {
      // 클릭만 했을 때
      if (d.type === 'range') { if (this.S.range) api.clearRange(); else api.seek(api.snap(d.t0)); }
      if (d.type === 'a' || d.type === 'b' || d.type === 'slide') this.S.target = 'range';
      if (d.type === 'clip' || d.type === 'head' || d.type === 'tail') api.pick(d.i, api.snap(d.t0));
    }
    this.move(e);
    api.paint();
  }

  /* 그리기 */
  /** 필름과 파형이 놓일 자리 */
  private get band() {
    const room = this.h - RULER - LANE - GAP - 10;
    const audio = this.S.m?.aindex !== null;
    const h = Math.round(audio ? room * .62 : room);
    return { y: RULER + LANE, h, wy: RULER + LANE + h + GAP, wh: audio ? room - h : 0 };
  }
  private get lifted() { const d = this.drag; return d?.type === 'clip' && d.moved && this.S.clips.length > 1 ? d : null; }

  // 컷마다 그릴 위치를 정한다. 자리가 바뀌면 원래 있던 곳에서 조금씩 다가간다.
  private layout(): { c: Clip; i: number; t: number }[] {
    const { S: { clips }, lifted: up, drag, shown } = this;
    const order = clips.map((_, i) => i);
    if (up) { order.splice(up.i, 1); order.splice(up.to, 0, up.i); }
    const jump = still.matches || drag?.type === 'head' || drag?.type === 'tail';
    // 화면 갱신이 느리거나 빠른 컴퓨터에서도 같은 시간 안에 도착한다.
    const now = performance.now(), pull = 1 - Math.exp(-Math.min(200, Math.max(8, now - this.last)) / 48);
    this.last = now;
    let at = 0, moving = false;
    const out = order.map(i => {
      const c = clips[i], goal = at;
      at += lengthOf(c);
      if (up?.i === i) return { c, i, t: up.at };
      // 원본에서 겹치는 부분이 있으면 같은 컷이다.
      const old = shown.find(p => p.s < c.e - 1e-6 && p.e > c.s + 1e-6);
      if (!old || jump) return { c, i, t: goal };
      const from = old.t + c.s - old.s;
      if (Math.abs(goal - from) * this.pps < .5) return { c, i, t: goal };
      moving = true;
      return { c, i, t: from + (goal - from) * pull };
    });
    this.shown = out.map(({ c, t }) => ({ s: c.s, e: c.e, t }));
    if (this.glide !== null) {
      this.left += (this.glide - this.left) * pull;
      if (Math.abs(this.glide - this.left) < .5) { this.left = this.glide; this.glide = null; }
      moving = true;
    }
    if (moving) this.api.paint();
    return out;
  }

  draw() {
    const { g, w, h, S, lifted: up, band } = this;
    if (!S.m || !w) return;
    const items = this.layout();
    g.clearRect(0, 0, w, h);
    this.ruler();
    this.film.begin(this);
    const cur = S.target === 'clip' && (S.clips.length > 1 || S.sel !== null) ? this.api.current() : -1;
    for (const it of items) if (it.i !== up?.i) this.clip(it.c, it.t, it.i === cur && !up, it.i);
    if (up) {
      const slot = startOf(items.map(it => it.c), up.to), c = S.clips[up.i], size = lengthOf(c) * this.pps;
      g.strokeStyle = '#777';
      g.setLineDash([4, 4]);
      g.lineWidth = 1;
      g.beginPath(); g.roundRect(this.x(slot) + 1.5, band.y + .5, Math.max(1, size - 3), band.h - 1, 5); g.stroke();
      g.setLineDash([]);
      g.save();
      g.globalAlpha = .92;
      g.shadowColor = '#000'; g.shadowBlur = 18;
      g.fillStyle = '#000';
      g.beginPath(); g.roundRect(this.x(up.at), band.y - 4, size, band.h, 5); g.fill();
      g.shadowBlur = 0;
      this.clip(c, up.at, true, up.i, -4);
      g.restore();
    }
    this.range();
    if (!up) this.playhead();
    this.film.load();
  }

  private ruler() {
    const { g, w } = this;
    const steps = [.1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
    const big = steps.find(s => s * this.pps >= 84) || 14400;
    const small = big / 5;
    g.font = `450 11px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    for (let i = Math.max(0, Math.floor((this.left - SIDE) / this.pps / small)); ; i++) {
      const t = i * small, x = Math.round(this.x(t)) + .5;
      if (x > w || t > this.length + 1e-6) break;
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

  private clip(c: Clip, t: number, selected: boolean, i: number, dy = 0) {
    const { g, band, w, S, drag, hover } = this, last = S.clips.length - 1;
    const a = this.x(t), b = a + lengthOf(c) * this.pps;
    if (b < 0 || a > w) return;
    const x = a + (i > 0 ? 1 : 0), width = Math.max(1, b - x - (i < last ? 1 : 0)), y = band.y + dy, h = band.h;
    g.save();
    g.beginPath();
    g.roundRect(x, y, width, h, Math.min(5, width / 2));
    g.clip();
    this.film.strip(this, { ...c, x: a, y, h });
    if (this.fresh) {
      const k = 1 - (performance.now() - this.fresh.at) / 700;
      if (k <= 0) this.fresh = null;
      else {
        g.fillStyle = `rgb(255 255 255 / ${k * .55})`;
        for (const [s, e] of this.fresh.spans) if (s < c.e && e > c.s) g.fillRect(a + (Math.max(s, c.s) - c.s) * this.pps, y, (Math.min(e, c.e) - Math.max(s, c.s)) * this.pps, h);
        this.api.paint();
      }
    }
    g.restore();
    const near = !drag && hover && hover.y > band.y ? this.hit(hover.x, hover.y) : drag;
    const grab = near && 'i' in near && near.i === i ? near.type : null;
    if (selected) {
      g.strokeStyle = '#fff';
      g.lineWidth = 2;
      g.beginPath();
      g.roundRect(x + 1, y + 1, Math.max(1, width - 2), h - 2, Math.min(4, width / 2));
      g.stroke();
    }
    // 양 끝 손잡이
    if (width > 26) for (const side of ['head', 'tail'] as const) {
      if (!selected && grab !== side) continue;
      const hx = side === 'head' ? x : x + width - 7;
      g.fillStyle = '#fff';
      g.beginPath(); g.roundRect(hx, y, 7, h, side === 'head' ? [5, 0, 0, 5] : [0, 5, 5, 0]); g.fill();
      g.fillStyle = grab === side ? '#000' : '#8c8c8c';
      g.fillRect(hx + 3, y + h / 2 - 7, 1.5, 14);
    }
    this.film.wave(this, { s: c.s + (x - a) / this.pps, e: c.s + (x + width - a) / this.pps, x, y: band.wy, h: band.wh, dim: !!this.lifted && this.lifted.i !== i });
  }

  private range() {
    const { g, w, band, S } = this, y = RULER + 3, h = LANE - 8;
    const r = this.lifted ? null : S.range;
    g.fillStyle = '#262626';
    g.beginPath(); g.roundRect(this.x(0), y, this.length * this.pps, h, 4); g.fill();
    g.font = `450 11px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    if (!r) {
      const text = '여기를 끌어서 구간 선택', a = Math.max(0, this.x(0)), b = Math.min(w, this.x(this.length));
      g.fillStyle = '#8c8c8c';
      if (!S.range && b - a > g.measureText(text).width + 16) g.fillText(text, (a + b) / 2, y + h / 2 + .5);
      return;
    }
    const a = this.x(r.a), b = this.x(r.b), bottom = band.y + band.h;
    // 구간 밖은 어둡게
    g.fillStyle = 'rgb(26 26 26 / .62)';
    g.fillRect(0, band.y - 1, Math.max(0, a), h + band.h + band.wh + GAP);
    g.fillRect(b, band.y - 1, Math.max(0, w - b), h + band.h + band.wh + GAP);
    g.fillStyle = S.target === 'range' ? '#fff' : '#a8a8a8';
    g.beginPath(); g.roundRect(a - 6, y, b - a + 12, h, 4); g.fill();
    g.beginPath(); g.roundRect(a - 6, y, 6, bottom - y, [4, 0, 0, 4]); g.fill();
    g.beginPath(); g.roundRect(b, y, 6, bottom - y, [0, 4, 4, 0]); g.fill();
    g.fillRect(a - 2, bottom - 2, b - a + 4, 2);
    const label = this.api.fmt(r.b - r.a);
    g.font = `650 11px ${FONT}`;
    if (b - a > g.measureText(label).width + 8) {
      g.fillStyle = '#000';
      g.fillText(label, clamp((Math.max(a, 0) + Math.min(b, w)) / 2, 0, w), y + h / 2 + .5);
    }
  }

  private playhead() {
    const { g, h, w, S, hover, drag } = this, x = Math.round(this.x(S.t));
    if (hover && !drag && hover.y > 0) {
      const t = this.t(hover.x), hx = Math.round(this.x(t));
      g.fillStyle = 'rgb(255 255 255 / .35)';
      g.fillRect(hx, RULER, 1, h - RULER);
      if (Math.abs(hx - x) > 36) this.badge(hx, this.api.fmt(this.api.snap(t)), '#3a3a3a', '#fff');
    }
    if (x < -10 || x > w + 10) return;
    g.fillStyle = '#000';
    g.fillRect(x - 2, RULER - 6, 4, h - RULER + 2);
    g.fillStyle = '#fff';
    g.fillRect(x - 1, 8, 2, h - 12);
    if (drag?.moved) this.badge(x, this.api.fmt(S.t), '#fff', '#000');
    else { g.beginPath(); g.roundRect(x - 5, 4, 10, 13, [3, 3, 5, 5]); g.fill(); }
  }
  private badge(x: number, text: string, bg: string, fg: string) {
    const { g, w } = this;
    g.font = `600 11px ${FONT}`;
    g.textBaseline = 'middle';
    const tw = g.measureText(text).width + 12, bx = clamp(x - tw / 2, 2, w - tw - 2);
    g.fillStyle = bg; g.beginPath(); g.roundRect(bx, 2, tw, 18, 4); g.fill();
    g.fillStyle = fg; g.textAlign = 'center'; g.fillText(text, bx + tw / 2, 11.5);
  }
}

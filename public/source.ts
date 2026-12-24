// 원본 타임라인: 누른 컷을 기준으로 자르기 전 영상 전체를 보여주고, 되살릴 부분을 고르게 한다.
import { gaps, lost } from './edit.ts';
import { clamp, FONT, View, type Film } from './film.ts';
import type { State } from '../types.ts';

const TOP = 6, GRIP = 8;

export interface SourceApi {
  fmt(t: number): string;
  snapFrame(t: number): number;
  frame(): number;
  paint(): void;
  /** 원본의 t초 장면을 보여준다 */
  peek(t: number): void;
  /** 고른 부분이 바뀌었을 때 */
  chosen(): void;
}
type Drag = { type: 'new' | 'a' | 'b'; x: number; px: number; t0: number; moved: boolean };

export class SourceView extends View {
  private readonly api: SourceApi;
  /** 고른 부분(원본 시각) */
  sel: { a: number; b: number } | null = null;
  private drag: Drag | null = null;
  private hover: number | null = null;

  constructor(cv: HTMLCanvasElement, S: State, api: SourceApi, film: Film) {
    super(cv, S, film, api.paint);
    this.api = api;
    cv.addEventListener('pointerdown', e => this.down(e));
    cv.addEventListener('pointermove', e => this.move(e));
    cv.addEventListener('pointerup', () => this.up());
    cv.addEventListener('pointercancel', () => this.up());
    cv.addEventListener('pointerleave', () => { this.hover = null; api.paint(); });
  }

  get length() { return this.m.duration; }
  /** 고른 부분 중에서 실제로 지워져 있는 부분 */
  get pieces() { return this.sel ? lost(this.S.clips, this.length, this.sel.a, this.sel.b) : []; }
  // 전체를 한눈에 보여준다. 누른 컷이 너무 작아지는 긴 영상이면 그 컷을 가운데 두고 확대한다.
  home() {
    if (!this.w || this.S.sel === null) return;
    const c = this.S.clips[this.S.sel];
    this.pps = Math.max(this.room / this.length, Math.min(48 / (c.e - c.s), this.m.fps * 4));
    this.left = (c.s + c.e) / 2 * this.pps - this.room / 2;
    this.bound();
    this.api.paint();
  }
  choose(sel: SourceView['sel']) { this.sel = sel; this.api.chosen(); this.api.paint(); }

  private grip(x: number): 'a' | 'b' | null {
    if (!this.sel) return null;
    const a = Math.abs(x - this.x(this.sel.a) + 3), b = Math.abs(x - this.x(this.sel.b) - 3);
    return Math.min(a, b) > GRIP ? null : a < b ? 'a' : 'b';
  }
  // 지운 부분의 끝에 자석처럼 붙는다.
  private magnet(t: number): number {
    const pts = [0, this.length, ...this.S.clips.flatMap(c => [c.s, c.e])];
    const near = pts.reduce((p, q) => (Math.abs(q - t) < Math.abs(p - t) ? q : p));
    return Math.abs(near - t) * this.pps < 7 ? near : this.api.snapFrame(t);
  }
  private down(e: PointerEvent) {
    if (e.button || !this.S.m) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    this.cv.setPointerCapture(e.pointerId);
    const t = this.t(e.offsetX);
    this.drag = { type: this.grip(e.offsetX) ?? 'new', x: e.offsetX, px: e.offsetX, t0: t, moved: false };
    if (this.drag.type === 'new') this.api.peek(this.api.snapFrame(t));
  }
  private move(e: PointerEvent) {
    if (!this.S.m) return;
    this.hover = e.offsetX;
    const d = this.drag;
    if (!d) { this.cv.style.cursor = this.grip(e.offsetX) ? 'ew-resize' : 'crosshair'; return this.api.paint(); }
    d.px = e.offsetX;
    if (!d.moved && Math.abs(d.px - d.x) < 4) return;
    if (!d.moved) { d.moved = true; this.edgeScroll(); }
    this.apply(d);
  }
  private edgeScroll() {
    const d = this.drag;
    if (!d) return;
    const over = d.px < 24 ? d.px - 24 : d.px > this.w - 24 ? d.px - this.w + 24 : 0, was = this.left;
    if (over) { this.left += clamp(over * .4, -18, 18); this.bound(); if (this.left !== was) this.apply(d); }
    requestAnimationFrame(() => this.edgeScroll());
  }
  private apply(d: Drag) {
    const v = this.magnet(this.t(d.px)), { sel } = this;
    if (d.type === 'new') {
      const from = this.magnet(d.t0);
      if (Math.abs(v - from) > 1e-6) this.choose({ a: Math.min(from, v), b: Math.max(from, v) });
    } else if (sel) {
      if (d.type === 'a' && v < sel.b) this.choose({ a: v, b: sel.b });
      if (d.type === 'b' && v > sel.a) this.choose({ a: sel.a, b: v });
    }
    const end = d.type === 'b' || (d.type === 'new' && d.px > d.x);
    this.api.peek(end ? Math.max(0, v - this.api.frame()) : v);
  }
  private up() {
    const d = this.drag;
    this.drag = null;
    if (!d || d.moved || d.type !== 'new') return;
    // 지운 부분을 누르기만 하면 그 덩어리를 통째로 고른다.
    const gap = gaps(this.S.clips, this.length).find(([a, b]) => d.t0 >= a && d.t0 < b);
    this.choose(gap ? { a: gap[0], b: gap[1] } : null);
  }

  draw() {
    const { g, w, h, S, film, sel } = this;
    if (!S.m || !w || S.sel === null) return;
    const y = TOP, fh = h - TOP * 2 - 8, x0 = this.x(0), me = S.clips[S.sel];
    g.clearRect(0, 0, w, h);
    film.begin(this);
    g.save();
    g.beginPath(); g.roundRect(x0, y, this.length * this.pps, fh, 5); g.clip();
    film.strip(this, { s: 0, e: this.length, x: x0, y, h: fh, dim: true });
    for (const c of S.clips) {
      g.save();
      g.beginPath(); g.rect(this.x(c.s), y, (c.e - c.s) * this.pps, fh); g.clip();
      film.strip(this, { ...c, x: this.x(c.s), y, h: fh });
      g.restore();
    }
    g.fillStyle = '#1a1a1a';
    for (const [a, b] of gaps(S.clips, this.length)) for (const t of [a, b]) if (t > 0 && t < this.length) g.fillRect(this.x(t) - 1, y, 2, fh);
    g.restore();
    // 살아 있는 컷은 아래에 흰 선을 긋고, 누른 컷은 테두리까지 두른다.
    for (const c of S.clips) {
      const a = this.x(c.s), len = Math.max(2, (c.e - c.s) * this.pps - 2);
      g.fillStyle = c === me ? '#fff' : '#777';
      g.fillRect(a + 1, y + fh + 4, len, 3);
      if (c !== me) continue;
      g.strokeStyle = '#fff'; g.lineWidth = 2;
      g.beginPath(); g.roundRect(a + 1, y + 1, len, fh - 2, 4); g.stroke();
    }
    if (sel) {
      const a = this.x(sel.a), b = this.x(sel.b);
      g.fillStyle = 'rgb(255 255 255 / .22)';
      g.fillRect(a, y, b - a, fh);
      g.fillStyle = '#fff';
      g.beginPath(); g.roundRect(a - 6, y, 6, fh, [4, 0, 0, 4]); g.fill();
      g.beginPath(); g.roundRect(b, y, 6, fh, [0, 4, 4, 0]); g.fill();
      g.fillRect(a - 1, y, b - a + 2, 2);
      g.fillRect(a - 1, y + fh - 2, b - a + 2, 2);
    }
    const at = S.peek === null ? null : this.x(S.peek);
    if (at !== null) { g.fillStyle = '#000'; g.fillRect(at - 2, y, 4, fh); g.fillStyle = '#fff'; g.fillRect(at - 1, y - 3, 2, fh + 6); }
    if (this.hover !== null) this.badge(this.drag?.moved && at !== null ? at : this.hover);
    film.load();
  }
  private badge(x: number) {
    const { g, w } = this, text = this.api.fmt(this.api.snapFrame(this.t(x)));
    g.font = `550 11px ${FONT}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const bw = g.measureText(text).width + 12, bx = clamp(x, bw / 2 + 2, w - bw / 2 - 2);
    g.fillStyle = '#000';
    g.beginPath(); g.roundRect(bx - bw / 2, TOP + 4, bw, 18, 4); g.fill();
    g.fillStyle = '#fff';
    g.fillText(text, bx, TOP + 13.5);
  }
}

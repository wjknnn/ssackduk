// 편집 타임라인과 원본 타임라인이 함께 쓰는 부품: 확대와 이동, 썸네일, 파형
import { MAC } from './keys.ts';
import type { Engine, Media, State, Thumb } from '../types.ts';

export const SIDE = 16;
export const FONT = '"Wanted Sans", "Apple SD Gothic Neo", sans-serif';
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const sizeOf = (img: Thumb): [w: number, h: number] => (img instanceof HTMLImageElement ? [img.naturalWidth, img.naturalHeight] : [img.width, img.height]);

interface Picture { img: Thumb | null; ok: boolean; stop: AbortController }
/** 원본의 s~e초를 화면의 x부터 그린다. */
export interface Strip { s: number; e: number; x: number; y: number; h: number; dim?: boolean }

/** 영상 하나의 썸네일과 파형. 두 타임라인이 같이 써서 한 번만 읽는다. */
export class Film {
  private readonly engine: Engine;
  private readonly paint: () => void;
  private m: Media | null = null;
  private pics = new Map<string, Picture>();
  /** 타임라인마다 이번에 그리면서 필요했던 썸네일. 값은 정확한 프레임이 필요한지. */
  private wants = new Map<View, Map<string, boolean>>();
  private peaks: Uint8Array | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(engine: Engine, paint: () => void) { this.engine = engine; this.paint = paint; }

  async open(m: Media) {
    for (const p of this.pics.values()) p.stop.abort();
    this.m = m;
    this.pics = new Map();
    this.peaks = null;
    if (m.aindex === null) return;
    const peaks = await this.engine.peaks(m).catch(() => null);
    if (peaks && this.m === m) { this.peaks = peaks; this.paint(); }
  }

  begin(v: View) { this.wants.set(v, new Map()); }
  leave(v: View) { this.wants.delete(v); }

  strip(v: View, { s, e, x, y, h, dim }: Strip) {
    const { g, w, pps } = v, m = this.m!;
    const from = Math.max(0, x), to = Math.min(w, x + (e - s) * pps);
    if (to <= from) return;
    g.fillStyle = '#2b2b2b';
    g.fillRect(from, y, to - from, h);
    // 확대 정도에 맞는 썸네일 간격. 2배씩 바뀌어서 이미 받은 그림을 다시 쓸 수 있다.
    let st = .125;
    while (st * 2 * pps <= h * m.width / m.height) st *= 2;
    const cw = st * pps;
    for (let i = Math.floor((s + (from - x) / pps) / st); ; i++) {
      const t = i * st, tx = x + (t - s) * pps;
      if (tx > to || t >= m.duration) break;
      const img = this.picture(v, t, st);
      if (!img) continue;
      const [iw, ih] = sizeOf(img), sw = Math.min(iw, cw / (h / ih));
      g.drawImage(img, (iw - sw) / 2, 0, sw, ih, tx, y, cw + .6, h);
    }
    if (!dim) return;
    // 지운 부분은 색을 빼고 어둡게
    g.globalCompositeOperation = 'saturation';
    g.fillStyle = '#000';
    g.fillRect(from, y, to - from, h);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = 'rgb(26 26 26 / .66)';
    g.fillRect(from, y, to - from, h);
  }

  private picture(v: View, t: number, st: number): Thumb | null {
    const key = t.toFixed(3), hit = this.pics.get(key);
    this.wants.get(v)?.set(key, st <= 2);
    if (hit?.ok) return hit.img;
    // 아직 없으면 가까운 앞쪽 그림으로 채워둔다.
    for (let s = st * 2; s <= this.m!.duration * 2; s *= 2) {
      const near = this.pics.get((Math.floor(t / s) * s).toFixed(3));
      if (near?.ok) return near.img;
    }
    return null;
  }

  wave(v: View, { s, e, x, y, h, dim }: Strip) {
    const { g, w, pps } = v, { peaks } = this, mid = y + h / 2;
    const from = Math.max(0, x), to = Math.min(w, x + (e - s) * pps);
    if (h <= 0 || to <= from) return;
    g.fillStyle = dim ? '#555' : '#9a9a9a';
    if (!peaks) { g.fillRect(from, mid, to - from, 1); return; }
    const per = 100 / pps, base = s * 100;
    g.beginPath();
    for (let px = x + Math.ceil((from - x) / 2) * 2; px < to; px += 2) {
      const i = Math.floor(base + (px - x) * per), j = Math.max(i + 1, Math.ceil(base + (px + 2 - x) * per));
      let top = 0;
      for (let k = Math.max(0, i); k < j && k < peaks.length; k++) if (peaks[k] > top) top = peaks[k];
      const bar = Math.max(1, Math.sqrt(top / 255) * h);
      g.rect(px, mid - bar / 2, 1.2, bar);
    }
    g.fill();
  }

  load() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const m = this.m!, need = new Map([...this.wants.values()].flatMap(w => [...w]));
      for (const [k, v] of this.pics) if (!v.ok && !need.has(k)) { v.stop.abort(); this.pics.delete(k); } // 화면 밖 요청은 취소
      if (this.pics.size > 1200) for (const k of this.pics.keys()) { if (!need.has(k)) this.pics.delete(k); if (this.pics.size < 800) break; }
      for (const [k, exact] of need) {
        if (this.pics.has(k)) continue;
        const it: Picture = { img: null, ok: false, stop: new AbortController() };
        this.pics.set(k, it);
        this.engine.thumb(m, Number(k), 120, exact, it.stop.signal).then(img => {
          if (img) { it.img = img; it.ok = true; this.paint(); }
        }, () => {});
      }
    }, 90);
  }
}

/** 확대하고 옆으로 밀 수 있는 캔버스 */
export abstract class View {
  readonly cv: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;
  protected readonly S: State;
  protected readonly film: Film;
  private readonly repaint: () => void;
  /** 1초가 차지하는 픽셀 */
  pps = 1;
  left = 0;
  w = 0;
  h = 0;

  constructor(cv: HTMLCanvasElement, S: State, film: Film, repaint: () => void) {
    this.cv = cv; this.S = S; this.film = film; this.repaint = repaint;
    this.g = cv.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(cv);
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      if (!S.m) return;
      // Mac 트랙패드로 벌리고 오므리면 ctrlKey가 켜진 아주 작은 휠 값이 온다.
      if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(MAC ? clamp(-e.deltaY * 0.01, -0.2, 0.2) : -e.deltaY * (e.deltaMode ? 0.05 : 0.002)), e.offsetX);
      else { this.left += (e.deltaX || e.deltaY) * (e.deltaMode ? 30 : 1); this.bound(); repaint(); }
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
    document.fonts.ready.then(repaint);
  }

  /** 보여줄 전체 길이(초) */
  abstract get length(): number;
  abstract draw(): void;

  /** 열려 있는 영상. 영상이 있을 때만 부른다. */
  protected get m(): Media { return this.S.m!; }
  protected get room() { return Math.max(1, this.w - SIDE * 2); }
  x(t: number) { return SIDE + t * this.pps - this.left; }
  t(x: number) { return clamp((x - SIDE + this.left) / this.pps, 0, this.length); }
  bound() { this.left = clamp(this.left, 0, Math.max(0, this.length * this.pps - this.room)); }
  resize() {
    const r = this.cv.getBoundingClientRect(), d = devicePixelRatio || 1;
    if (!r.width) return;
    const first = !this.w, fitted = this.S.m && this.w && Math.abs(this.pps * this.length / this.room - 1) < .001;
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * d); this.cv.height = Math.round(r.height * d);
    this.g.setTransform(d, 0, 0, d, 0, 0);
    if (!this.S.m) return;
    if (first) this.home(); // 숨어 있다가 처음 보일 때
    if (fitted) this.pps = this.room / this.length;
    this.bound();
    this.draw();
  }
  /** 처음 열었을 때의 화면 */
  home() { this.fit(); }
  fit() { if (!this.w) return this.resize(); this.pps = this.room / this.length; this.left = 0; this.repaint(); }
  zoom(k: number, at: number) {
    const t = (at - SIDE + this.left) / this.pps, min = this.room / this.m.duration;
    this.pps = clamp(this.pps * k, min, Math.max(min, this.m.fps * 24));
    this.left = t * this.pps - at + SIDE;
    this.bound();
    this.repaint();
  }
}

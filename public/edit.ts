// 컷 목록 계산. 컷은 원본의 한 부분이고, 배열 순서가 곧 편집본의 순서다.
// 컷끼리는 원본에서 겹치지 않는다. 그래서 원본의 한 순간은 편집본에 많아야 한 번 나온다.
import type { Clip, Span } from '../types.ts';

const EPS = 1e-6;
/** 이보다 가까우면 원본에서 바로 붙어 있는 것으로 본다. */
const TOUCH = 1e-4;

export const lengthOf = (c: Clip): number => c.e - c.s;
export const total = (clips: Clip[]): number => clips.reduce((n, c) => n + lengthOf(c), 0);
/** i번째 컷이 편집본에서 시작하는 시각 */
export const startOf = (clips: Clip[], i: number): number => total(clips.slice(0, i));

/** 편집본 시각 t에 있는 컷. 경계에서는 뒤 컷이다. */
export function indexAt(clips: Clip[], t: number): number {
  let end = 0;
  for (const [i, c] of clips.entries()) { end += lengthOf(c); if (t < end - EPS) return i; }
  return clips.length - 1;
}
/** 편집본 시각 → 원본 시각 */
export function sourceAt(clips: Clip[], t: number): number {
  const i = indexAt(clips, t), c = clips[i];
  return Math.min(c.e, c.s + Math.max(0, t - startOf(clips, i)));
}
/** 원본 시각 → 편집본 시각. 지운 부분이면 null. */
export function editAt(clips: Clip[], src: number): number | null {
  const i = clips.findIndex(c => src >= c.s - EPS && src < c.e - EPS);
  return i < 0 ? null : startOf(clips, i) + Math.max(0, src - clips[i].s);
}

/** 편집본의 a~b만 남긴 컷들 */
export function slice(clips: Clip[], a: number, b: number): Clip[] {
  const out: Clip[] = [];
  let t = 0;
  for (const c of clips) {
    const from = Math.max(a, t) - t, to = Math.min(b, t + lengthOf(c)) - t;
    if (to - from > TOUCH) out.push({ s: c.s + from, e: c.s + to });
    t += lengthOf(c);
  }
  return out;
}
export const without = (clips: Clip[], a: number, b: number): Clip[] => [...slice(clips, 0, a), ...slice(clips, b, Infinity)];

export function move(clips: Clip[], from: number, to: number): Clip[] {
  const out = clips.filter((_, i) => i !== from);
  out.splice(to, 0, clips[from]);
  return out;
}

/** 원본에서 지워진 부분들 */
export function gaps(clips: Clip[], duration: number): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const c of [...clips].sort((a, b) => a.s - b.s)) { if (c.s - at > TOUCH) out.push([at, c.s]); at = c.e; }
  if (duration - at > TOUCH) out.push([at, duration]);
  return out;
}
/** 원본의 a~b에서 지워진 부분만 */
export const lost = (clips: Clip[], duration: number, a: number, b: number): Span[] =>
  gaps(clips, duration).map(([s, e]): Span => [Math.max(s, a), Math.min(e, b)]).filter(([s, e]) => e - s > TOUCH);

/** i번째 컷을 늘릴 수 있는 원본 범위. 다른 컷이 쓰는 부분은 넘지 않는다. */
export function limits(clips: Clip[], i: number, duration: number): Span {
  const me = clips[i], others = clips.filter((_, j) => j !== i);
  return [
    Math.max(0, ...others.filter(c => c.e <= me.s + TOUCH).map(c => c.e)),
    Math.min(duration, ...others.filter(c => c.s >= me.e - TOUCH).map(c => c.s)),
  ];
}

/**
 * 원본의 a~b에서 지워진 부분을 되살린다.
 * i번째 컷과 바로 붙은 부분은 그 컷에 합치고, 나머지는 새 컷으로 만들어 그 컷의 앞이나 뒤에 원본 순서대로 넣는다.
 */
export function restore(clips: Clip[], i: number, a: number, b: number, duration: number): { clips: Clip[]; fresh: Span[] } {
  const me = clips[i], grown = { ...me }, before: Clip[] = [], after: Clip[] = [];
  const fresh = lost(clips, duration, a, b);
  for (const [s, e] of fresh) {
    if (Math.abs(e - me.s) < TOUCH) grown.s = s;
    else if (Math.abs(s - me.e) < TOUCH) grown.e = e;
    else (e <= me.s ? before : after).push({ s, e });
  }
  return { clips: [...clips.slice(0, i), ...before, grown, ...after, ...clips.slice(i + 1)], fresh };
}

/**
 * 컷이 바뀐 뒤에도 같은 장면을 가리키도록 편집본 시각을 옮긴다.
 * 그 장면이 지워졌으면 dir 쪽(1: 뒤, -1: 앞)으로 가장 가까운 남은 장면을 찾는다.
 */
export function remap(old: Clip[], now: Clip[], t: number, dir: 1 | -1): number {
  let i = indexAt(old, dir > 0 ? t : t - EPS * 2);
  let src = old[i].s + t - startOf(old, i);
  for (; i >= 0 && i < old.length; i += dir) {
    const c = old[i];
    let best: { src: number; at: number } | null = null;
    for (const [j, n] of now.entries()) {
      const p = dir > 0 ? Math.max(n.s, src) : Math.min(n.e, src);
      if (dir > 0 ? p >= Math.min(n.e, c.e) - EPS : p <= Math.max(n.s, c.s) + EPS) continue;
      if (!best || (dir > 0 ? p < best.src : p > best.src)) best = { src: p, at: startOf(now, j) + p - n.s };
    }
    if (best) return best.at;
    src = dir > 0 ? old[i + 1]?.s : old[i - 1]?.e;
  }
  return dir > 0 ? total(now) : 0;
}

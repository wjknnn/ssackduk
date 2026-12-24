// 로컬 엔진: 모든 처리를 이 PC의 서버(server.ts)와 ffmpeg에 맡긴다.
import { MAC } from './keys.ts';
import type { Engine, EngineEvent, Job, Media, SaveTarget } from '../types.ts';

const LOST = `프로그램과 연결이 끊겼어요. ssackduk.${MAC ? 'command' : 'cmd'}를 다시 실행하세요.`;

async function api<T>(url: string, body?: unknown, method = 'POST'): Promise<T> {
  const r = await fetch(url, method === 'GET' ? {} : { method, headers: { 'x-cut': '1' }, body: JSON.stringify(body || {}) }).catch(() => null);
  if (!r) throw new Error(LOST);
  const d: unknown = await r.json().catch(() => null);
  if (!r.ok) throw new Error(errorOf(d) || '문제가 생겼어요. 다시 시도해주세요.');
  return d as T;
}

const errorOf = (d: unknown): string => (d as { error?: string } | null)?.error || '';

export const engine: Engine = {
  web: false,
  listen(fn) { new EventSource('/api/events').onmessage = e => fn(JSON.parse(e.data) as EngineEvent); },
  pick(caps, loading) { loading('열 영상을 고르세요'); return api<Media | null>('/api/pick', { caps }); },
  openPath: (path, caps) => api<Media>('/api/open', { path, caps }),
  openFile: (file, caps, loading) => new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `/api/upload?name=${encodeURIComponent(file.name)}&caps=${encodeURIComponent(JSON.stringify(caps))}`);
    x.setRequestHeader('x-cut', '1');
    x.upload.onprogress = e => loading(e.loaded === e.total ? '영상을 읽고 있어요' : '영상을 가져오고 있어요', e.loaded / e.total);
    x.onload = () => {
      let d: unknown = null;
      try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 200) ok(d as Media); else no(new Error(errorOf(d) || '영상을 가져오지 못했어요.'));
    };
    x.onerror = () => no(new Error(LOST));
    x.send(file);
  }),
  restore: id => api<Media>(`/api/media/${id}`, null, 'GET'),
  videoURL: m => `/api/media/${m.id}/video?v=${m.play.mode}`,
  fallback: m => api<Media>(`/api/media/${m.id}/proxy`),
  thumb: (m, t, h, exact, signal) => new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => no(new Error('thumb'));
    signal?.addEventListener('abort', () => { img.src = ''; });
    img.src = `/api/media/${m.id}/thumb?t=${t.toFixed(3)}&h=${h}&exact=${exact ? 1 : 0}`;
  }),
  async frame(m, t) {
    const r = await fetch(`/api/media/${m.id}/frame?t=${t.toFixed(4)}`).catch(() => null);
    if (!r) throw new Error(LOST);
    if (!r.ok) throw new Error(errorOf(await r.json().catch(() => null)) || '장면을 읽지 못했어요. 프로그램을 껐다 켠 뒤 다시 해보세요.');
    return r.blob();
  },
  async peaks(m) { const r = await fetch(`/api/media/${m.id}/peaks`); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; },
  codecs: (_m, list) => list,
  fast: () => false,
  export: (m, body) => api<Job>('/api/export', { media: m.id, ...body }),
  cancel: id => api(`/api/jobs/${id}/cancel`),
  reveal: id => api(`/api/jobs/${id}/reveal`),
  pickSave: body => api<SaveTarget | null>('/api/pick-save', body),
};

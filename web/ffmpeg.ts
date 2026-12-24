// 브라우저용 ffmpeg. 하나만 띄워두고 요청을 차례로 처리한다.
import { FFmpeg, type FFFSType } from '@ffmpeg/ffmpeg';

/** ffmpeg가 읽을 원본 파일 */
export interface Input { id: string; ext: string; file: File; src: string }
interface RunOptions {
  files?: Record<string, string>;
  /** 끝나고 읽어 올 결과 파일 이름 */
  out?: string | null;
  duration?: number;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  /** 다음 단계에서 쓸 파일을 지우지 않는다 */
  keep?: boolean;
}

export const FF_MAX = 2e9; // 이보다 큰 결과물은 메모리에 담기 어렵다

let ff: FFmpeg | null = null, mounted: string | null = null;
let tail: Promise<unknown> = Promise.resolve();
let log: (line: string) => void = () => {};

async function ready(m: Input): Promise<FFmpeg> {
  if (!ff) {
    const f = new FFmpeg();
    // 여러 코어를 쓰려면 COOP/COEP 헤더가 필요하다(vercel.json).
    const core = self.crossOriginIsolated ? '/vendor/core-mt/' : '/vendor/core/';
    f.on('log', e => log(e.message));
    await f.load({ coreURL: new URL(`${core}ffmpeg-core.js`, location.href).href, wasmURL: new URL(`${core}ffmpeg-core.wasm`, location.href).href });
    await f.createDir('/in');
    ff = f;
    mounted = null;
  }
  if (mounted !== m.id) {
    if (mounted) await ff.unmount('/in');
    // 파일을 통째로 메모리에 올리지 않고 필요한 부분만 읽는다.
    await ff.mount('WORKERFS' as FFFSType.WORKERFS, { blobs: [{ name: `input.${m.ext}`, data: m.file }] }, '/in');
    mounted = m.id;
  }
  return ff;
}
function reset() { ff?.terminate(); ff = null; mounted = null; }

const inOrder = <T>(fn: () => Promise<T>): Promise<T> => { const p = tail.then(fn); tail = p.catch(() => {}); return p; };

export const ffmpeg = {
  probe: (m: Input) => inOrder(async (): Promise<string | null> => {
    const f = await ready(m);
    await f.ffprobe(['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-o', 'probe.json', m.src]);
    const text = await f.readFile('probe.json', 'utf8').catch(() => null) as string | null;
    await f.deleteFile('probe.json').catch(() => {});
    return text;
  }),

  /** 한 번 실행하고 결과 파일을 Blob으로 돌려준다. signal이 끊기면 바로 멈춘다. */
  run: (m: Input, args: string[], { files = {}, out = null, duration = 0, onProgress, signal, keep }: RunOptions) => inOrder(async (): Promise<Blob> => {
    if (signal?.aborted) throw new Error('cancel');
    const f = await ready(m);
    // 필터는 파일 대신 인자로 바로 넘긴다.
    const list = [...args], at = list.indexOf('-/filter_complex'), left = { ...files };
    if (at >= 0) { const name = list[at + 1]; list.splice(at, 2, '-filter_complex', files[name]); delete left[name]; }
    for (const [name, text] of Object.entries(left)) await f.writeFile(name, text);

    let err = '', last = 0;
    log = line => {
      const t = /^out_time_us=(\d+)/.exec(line);
      if (t) { if (duration && performance.now() - last > 150) { last = performance.now(); onProgress?.(Math.min(1, Number(t[1]) / 1e6 / duration)); } }
      else if (!/^\w+=/.test(line)) err = `${err}\n${line}`.slice(-3000);
    };
    let halt = () => {};
    const halted = new Promise<never>((_, no) => { halt = () => { reset(); no(new Error('cancel')); }; });
    signal?.addEventListener('abort', halt);
    halted.catch(() => {});
    try {
      const code = await Promise.race([halted, f.exec(['-hide_banner', '-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', ...list])]);
      if (code !== 0) throw new Error(err.trim() || `ffmpeg ${code}`);
      return new Blob(out ? [await f.readFile(out) as Uint8Array<ArrayBuffer>] : []);
    } catch (e) {
      // 메모리가 꼬였을 수 있으니 다음 작업은 새로 띄워서 한다.
      reset();
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      signal?.removeEventListener('abort', halt);
      log = () => {};
      if (ff && !keep) for (const n of await ff.listDir('.').catch(() => [])) if (!n.isDir) await ff.deleteFile(n.name).catch(() => {});
    }
  }),
};

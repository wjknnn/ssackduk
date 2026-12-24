// 로컬 서버와 웹 버전이 함께 쓰는 영상 정보 해석.
import type { Caps, ExportOptions, PlayPlan, Probe, Source } from './types.ts';

/** ffprobe가 돌려주는 JSON 중에서 쓰는 부분 */
interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  color_transfer?: string;
  field_order?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number | string }[];
}
export interface ProbeJSON { streams?: ProbeStream[]; format: { duration?: string; format_name?: string } }

export const TONEMAP = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';
export const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

const ratio = (s?: string): number => { const [a, b] = String(s || '').split(/[/:]/).map(Number); return a && b ? a / b : 0; };

/** ffprobe 결과(JSON)에서 필요한 것만 뽑는다. 영상이 없으면 null. */
export function parseProbe(info: ProbeJSON): Probe | null {
  const v = info.streams?.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v) return null;
  const a = info.streams?.find(s => s.codec_type === 'audio');
  const rot = Math.abs(Number(v.side_data_list?.find(d => d.rotation !== undefined)?.rotation || 0)) % 180 === 90;
  const sar = ratio(v.sample_aspect_ratio) || 1;
  let w = Math.round((v.width ?? 0) * sar), h = v.height ?? 0;
  if (rot) [w, h] = [h, w];
  const avg = ratio(v.avg_frame_rate), raw = ratio(v.r_frame_rate);
  let fps = avg || raw;
  if (!(fps > 0.5 && fps <= 480)) fps = 30;
  return {
    duration: Number(info.format.duration) || 0,
    container: info.format.format_name || '',
    width: w, height: h, square: sar === 1, fps,
    vindex: v.index, vcodec: v.codec_name || 'unknown', pixFmt: v.pix_fmt || '',
    tenbit: /1[02]le|1[02]be|p010/.test(v.pix_fmt || ''),
    hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer || ''),
    interlaced: ['tt', 'bb', 'tb', 'bt'].includes(v.field_order || ''),
    aindex: a ? a.index : null, acodec: a?.codec_name || null,
  };
}

/**
 * 브라우저에서 어떻게 틀지 정한다.
 * direct: 원본 그대로 / remux: 화면은 복사하고 그릇만 mp4로 / encode: 가벼운 미리보기를 새로 만든다
 */
export function playPlan(m: Probe, caps: Caps, ext: string): PlayPlan {
  const okVideo =
    (m.vcodec === 'h264' && ['yuv420p', 'yuvj420p'].includes(m.pixFmt)) ||
    ['vp8', 'vp9'].includes(m.vcodec) || (m.vcodec === 'av1' && caps.av1) ||
    (m.vcodec === 'hevc' && caps.hevc && /^yuvj?420p/.test(m.pixFmt));
  if (!okVideo || m.interlaced) return 'encode';
  const okAudio = !m.acodec || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(m.acodec);
  const okBox = /mp4|mov/.test(m.container) || ext === 'webm';
  if (okBox && okAudio) return 'direct';
  return m.vcodec === 'vp8' ? 'encode' : 'remux';
}

/** 미리보기 파일을 만드는 ffmpeg 인자 */
export function proxyArgs(m: Source, plan: PlayPlan, out: string, short = 720): string[] {
  const k = Math.min(m.height, m.width, short) / Math.min(m.width, m.height);
  const vf = [m.interlaced && 'bwdif=mode=send_frame', `scale=${even(m.width * k)}:${even(m.height * k)}`, 'setsar=1', m.hdr && TONEMAP, 'format=yuv420p'];
  const video = plan === 'remux'
    ? ['-c:v', 'copy', ...(m.vcodec === 'hevc' ? ['-tag:v', 'hvc1'] : [])]
    : ['-vf', vf.filter(Boolean).join(','), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-g', '24'];
  const audio = m.aindex !== null ? ['-map', `0:${m.aindex}`, '-c:a', 'aac', '-b:a', '160k', '-ac', '2'] : [];
  return ['-i', m.src, '-map', `0:${m.vindex}`, ...video, ...audio, '-sn', '-dn', '-map_chapters', '-1', '-movflags', '+faststart', out];
}

/** t초의 프레임 하나를 원본 크기 PNG로 뽑는 ffmpeg 인자 */
export function frameArgs(m: Source, t: number, out: string): string[] {
  const at = Math.max(0, t - 0.002);
  const pre = /mpeg/.test(m.container) ? Math.min(at, 8) : 0; // TS, VOB는 탐색이 정확하지 않아 앞에서부터 읽는다
  const vf = [pre && `trim=start=${pre.toFixed(4)}`, m.interlaced && 'bwdif=mode=send_frame', !m.square && `scale=${m.width}:${m.height},setsar=1`, m.hdr && TONEMAP, 'format=rgb24'];
  return ['-ss', (at - pre).toFixed(4), '-i', m.src, '-map', `0:${m.vindex}`, '-frames:v', '1', '-vf', vf.filter(Boolean).join(','), '-c:v', 'png', '-f', 'image2pipe', out];
}

/** 파형: 8000Hz 16비트 모노 소리를 1초에 100칸으로 줄인다. */
export function peakReader() {
  const out: number[] = [];
  let max = 0, n = 0;
  return {
    push(v: number) { v = Math.abs(v); if (v > max) max = v; if (++n === 80) { out.push(Math.min(255, max >> 7)); max = 0; n = 0; } },
    out,
  };
}
export const peakArgs = (m: Source, out: string): string[] => ['-i', m.src, '-map', `0:${m.aindex}`, '-ac', '1', '-ar', '8000', '-af', 'aresample=async=1:first_pts=0', '-f', 's16le', out];

/** 용량에 맞춰야 하는 작업이면 넘으면 안 되는 바이트 수, 아니면 Infinity */
export function sizeLimit(format: { codecs?: unknown }, opt: ExportOptions): number {
  return opt.rate === 'size' && format.codecs && !['copy', 'prores'].includes(opt.codec) ? Number(opt.sizeMB) * 1e6 : Infinity;
}

export const cleanName = (s: unknown): string => String(s || '').normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim() || '내보낸 영상';

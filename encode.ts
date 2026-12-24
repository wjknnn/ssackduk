// 내보내기 옵션을 ffmpeg 명령으로 바꾼다. 로컬 서버와 웹 버전이 함께 쓴다.
import { even, TONEMAP } from './media.ts';
import type { Codec, ExportOptions, Format, Source, Span, Speed } from './types.ts';

interface FormatInfo { ext: string; codecs?: Codec[]; image?: boolean; audio?: boolean }
/** 한 번의 ffmpeg 실행. files는 실행 전에 작업 폴더에 써 둘 텍스트 파일이다. */
export interface Step { args: string[]; duration: number; files?: Record<string, string> }
type Quad<T> = [T, T, T, T];
type Encoded = Exclude<Codec, 'prores' | 'copy'>;

export const FORMATS: Record<Format, FormatInfo> = {
  mp4: { ext: 'mp4', codecs: ['h264', 'hevc', 'av1', 'copy'] },
  mov: { ext: 'mov', codecs: ['h264', 'hevc', 'prores', 'copy'] },
  mkv: { ext: 'mkv', codecs: ['h264', 'hevc', 'av1', 'vp9', 'copy'] },
  webm: { ext: 'webm', codecs: ['vp9', 'av1', 'copy'] },
  gif: { ext: 'gif', image: true },
  webp: { ext: 'webp', image: true },
  mp3: { ext: 'mp3', audio: true },
  m4a: { ext: 'm4a', audio: true },
  wav: { ext: 'wav', audio: true },
  flac: { ext: 'flac', audio: true },
};

// 화질 4단계(최고, 높음, 보통, 낮음)
const CRF: Record<Encoded, Quad<number>> = { h264: [16, 20, 24, 29], hevc: [18, 23, 27, 32], av1: [22, 30, 38, 48], vp9: [20, 30, 36, 44] };
const SPEED: Partial<Record<Codec, Record<Speed, string>>> = {
  h264: { fast: 'veryfast', normal: 'medium', slow: 'slow' },
  hevc: { fast: 'superfast', normal: 'fast', slow: 'medium' },
  av1: { fast: '10', normal: '8', slow: '5' },
  vp9: { fast: '6', normal: '4', slow: '2' },
};
const COPY_VIDEO: Partial<Record<Format, string[]>> = {
  mp4: ['h264', 'hevc', 'av1', 'vp9', 'mpeg4', 'mpeg2video'],
  mov: ['h264', 'hevc', 'prores', 'mpeg4', 'mjpeg', 'dnxhd'],
  webm: ['vp8', 'vp9', 'av1'],
};
const COPY_AUDIO: Partial<Record<Format, string[]>> = {
  mp4: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'opus', 'flac'],
  mov: ['aac', 'mp3', 'ac3', 'alac', 'pcm_s16le', 'pcm_s24le'],
  webm: ['opus', 'vorbis'],
};
const MANY = 20;

const num = (v: unknown, min: number, max: number, def: number): number => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const sec = (t: number): string => t.toFixed(4);

/** 실행할 ffmpeg 단계 목록 [{ args, duration, files }] 을 돌려준다. */
export function planExport(m: Source, segs: Span[], opt: ExportOptions, out: string): Step[] {
  const f = FORMATS[opt.format];
  const duration = segs.reduce((a, [s, e]) => a + e - s, 0);
  const hasAudio = m.aindex !== null && !f.image && (f.audio || opt.audio !== false);
  if (f.audio && m.aindex === null) throw new Error('이 영상에는 소리가 없어서 소리 파일로 저장할 수 없어요.');

  // 프레임 경계에서 앞뒤 프레임이 섞이지 않게 아주 조금 당겨서 읽는다.
  const cuts = segs.map(([s, e]): Span => [Math.max(0, s - 0.002), e >= m.duration - 0.002 ? e + 0.5 : e - 0.002]);

  const codec = f.codecs ? (f.codecs.includes(opt.codec) ? opt.codec : f.codecs[0]) : null;
  if (codec === 'copy') return copySteps(m, cuts, duration, opt.format, hasAudio, out);

  const abr = num(opt.audioRate, 32, 320, 192);
  if (f.audio) {
    const g = graph(m, cuts, { audio: true });
    const encoders: Partial<Record<Format, string[]>> = { mp3: ['-c:a', 'libmp3lame', '-b:a', `${abr}k`], m4a: ['-c:a', 'aac', '-b:a', `${abr}k`, '-movflags', '+faststart'], wav: ['-c:a', 'pcm_s16le'], flac: ['-c:a', 'flac'] };
    const enc = encoders[opt.format] ?? [];
    return [{ duration, files: g.files, args: [...g.args, '-map', '[a]', ...enc, out] }];
  }

  const chain: string[] = [];
  if (m.interlaced) chain.push('bwdif=mode=send_frame');
  const fps = opt.fps && opt.fps !== 'source' ? num(opt.fps, 1, 240, 30) : null;
  if (fps) chain.push(`fps=${fps}`);
  const want = opt.height && opt.height !== 'source' ? num(opt.height, 16, 4320, 720) : null;
  const k = want ? want / Math.min(m.width, m.height) : 1;
  const w = even(m.width * k), h = even(m.height * k);
  if (!m.square || w !== m.width || h !== m.height) chain.push(`scale=${w}:${h}:flags=lanczos`, 'setsar=1');
  if (m.hdr) chain.push(TONEMAP);
  const q = num(opt.quality, 0, 3, 1) as 0 | 1 | 2 | 3;
  const tail = ['-map_chapters', '-1'];

  if (opt.format === 'gif') {
    const one = graph(m, cuts, { video: [...chain, `palettegen=stats_mode=diff:max_colors=${[256, 256, 160, 96][q]}`] });
    const two = graph(m, cuts, { video: chain, palette: ['bayer:bayer_scale=2', 'bayer:bayer_scale=3', 'bayer:bayer_scale=4', 'bayer:bayer_scale=5'][q] });
    return [
      { duration, files: one.files, args: [...one.args, '-map', '[v]', '-update', '1', '-frames:v', '1', 'palette.png'] },
      { duration, files: two.files, args: [...two.args, '-map', '[v]', '-loop', opt.loop === false ? '-1' : '0', out] },
    ];
  }
  if (opt.format === 'webp') {
    const g = graph(m, cuts, { video: [...chain, 'format=yuv420p'] });
    return [{ duration, files: g.files, args: [...g.args, '-map', '[v]', '-c:v', 'libwebp_anim', '-q:v', String([92, 80, 65, 45][q]), '-compression_level', '4', '-loop', opt.loop === false ? '1' : '0', out] }];
  }

  chain.push(`format=${codec === 'prores' ? 'yuv422p10le' : m.tenbit && !m.hdr && (codec === 'hevc' || codec === 'av1') ? 'yuv420p10le' : 'yuv420p'}`);
  const speed: Speed = opt.speed === 'fast' || opt.speed === 'slow' ? opt.speed : 'normal';

  let aRate = abr, vRate = 0;
  if (codec !== 'prores' && opt.rate === 'bitrate') vRate = num(opt.bitrate, 0.1, 200, 8) * 1000;
  if (codec !== 'prores' && opt.rate === 'size') {
    const total = num(opt.sizeMB, 0.1, 1e6, 25) * 8000 * 0.965 / duration;
    if (hasAudio) aRate = Math.min(abr, Math.max(48, Math.round(total * 0.2)));
    vRate = total - (hasAudio ? aRate : 0);
    const floor = vRate < 60;
    if (floor) {
      const need = (60 + (hasAudio ? 48 : 0)) * 1.25 * duration / 8000 / 0.965;
      throw new Error(`이 길이를 담기에는 용량이 너무 작아요. ${Math.ceil(need * 10) / 10}MB 이상으로 정해주세요.`);
    }
    vRate = Math.max(30, vRate * (opt.shrink || 1));
  }

  const audio = !hasAudio ? ['-an'] : ['-map', '[a]', ...(codec === 'prores' ? ['-c:a', 'pcm_s16le']
    : opt.format === 'webm' ? ['-c:a', 'libopus', '-b:a', `${aRate}k`] : ['-c:a', 'aac', '-b:a', `${aRate}k`])];
  const box = ['mp4', 'mov'].includes(opt.format) ? ['-movflags', '+faststart'] : [];
  const color = m.hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : [];

  // pass: 0 = 한 번에, 1·2 = 용량을 맞추기 위한 두 번 인코딩
  const venc = (pass: 0 | 1 | 2): string[] => {
    const r = vRate ? ['-b:v', `${Math.round(vRate)}k`] : null;
    const p = pass ? ['-pass', String(pass), '-passlogfile', 'pass'] : [];
    const preset = (codec && SPEED[codec]?.[speed]) || '';
    if (codec === 'h264') return ['-c:v', 'libx264', '-preset', preset, ...(r ? [...r, '-maxrate', `${Math.round(vRate * 1.5)}k`, '-bufsize', `${Math.round(vRate * 2)}k`] : ['-crf', String(CRF.h264[q])]), ...p];
    if (codec === 'hevc') return ['-c:v', 'libx265', '-preset', preset, '-tag:v', 'hvc1', '-x265-params', `log-level=error${pass ? `:pass=${pass}:stats=x265.log` : ''}`, ...(r || ['-crf', String(CRF.hevc[q])])];
    if (codec === 'av1') return ['-c:v', 'libsvtav1', '-preset', preset, ...(r || ['-crf', String(CRF.av1[q])])];
    if (codec === 'vp9') return ['-c:v', 'libvpx-vp9', '-deadline', 'good', '-cpu-used', preset, '-row-mt', '1', ...(r || ['-crf', String(CRF.vp9[q]), '-b:v', '0']), ...p];
    return ['-c:v', 'prores_ks', '-profile:v', String([3, 2, 1, 0][q]), '-vendor', 'apl0'];
  };

  const full = graph(m, cuts, { video: chain, audio: hasAudio });
  const last = (pass: 0 | 1 | 2): Step => ({ duration, files: full.files, args: [...full.args, '-map', '[v]', ...venc(pass), ...color, ...audio, ...tail, ...box, out] });
  if (opt.rate === 'size' && (codec === 'h264' || codec === 'hevc' || codec === 'vp9')) {
    const g = graph(m, cuts, { video: chain });
    return [{ duration, files: g.files, args: [...g.args, '-map', '[v]', ...venc(1), '-an', '-f', 'null', '-'] }, last(2)];
  }
  return [last(0)];
}

// 컷들을 이어 붙이는 필터. 컷이 적으면 컷마다 바로 찾아가서 읽고, 많으면 한 번에 읽으며 나눈다.
// 순서를 바꾼 컷은 앞에서부터 한 번에 읽을 수 없으니, 원본 순서가 뒤로 돌아가는 곳마다 파일을 새로 연다.
function graph(m: Source, cuts: Span[], { video, audio, palette }: { video?: string[]; audio?: boolean; palette?: string }): { args: string[]; files: Record<string, string> } {
  const n = cuts.length, args: string[] = [], lines: string[] = [];
  const A = 'aresample=async=1:first_pts=0';
  let inputs = n;
  if (n <= MANY) {
    cuts.forEach(([s, e], i) => {
      // TS, VOB는 탐색이 정확하지 않아서 넉넉히 앞에서 읽고 필터로 자른다.
      const pre = /mpeg/.test(m.container) ? Math.min(s, 8) : 0;
      const r = `start=${sec(pre)}`, p = `PTS-${sec(pre)}/TB`;
      args.push('-ss', sec(s - pre), '-t', sec(e - s + pre), '-i', m.src);
      if (video) lines.push(`[${i}:${m.vindex}]${pre ? `trim=${r},setpts=${p}` : 'null'}[v${i}]`);
      if (audio) lines.push(`[${i}:${m.aindex}]${A}${pre ? `,atrim=${r},asetpts=${p}` : ''}[a${i}]`);
    });
  } else {
    const runs: number[][] = [];
    cuts.forEach(([s], i) => { if (i && s >= cuts[i - 1][0]) runs.at(-1)!.push(i); else runs.push([i]); });
    inputs = runs.length;
    runs.forEach((run, k) => {
      const base = cuts[run[0]][0];
      args.push('-ss', sec(base), '-t', sec(cuts[run.at(-1)!][1] - base), '-i', m.src);
      const list = (p: string) => run.map(i => `[${p}${i}]`).join('');
      if (video) lines.push(`[${k}:${m.vindex}]split=${run.length}${list('sv')}`);
      if (audio) lines.push(`[${k}:${m.aindex}]${A},asplit=${run.length}${list('sa')}`);
      for (const i of run) {
        const [s, e] = cuts[i], r = `start=${sec(s - base)}:end=${sec(e - base)}`;
        if (video) lines.push(`[sv${i}]trim=${r},setpts=PTS-${sec(s - base)}/TB[v${i}]`);
        if (audio) lines.push(`[sa${i}]atrim=${r},asetpts=PTS-${sec(s - base)}/TB[a${i}]`);
      }
    });
  }
  lines.push(`${cuts.map((_, i) => (video ? `[v${i}]` : '') + (audio ? `[a${i}]` : '')).join('')}concat=n=${n}:v=${video ? 1 : 0}:a=${audio ? 1 : 0}${video ? '[vc]' : ''}${audio ? '[ac]' : ''}`);
  if (video) {
    const c = video.length ? video.join(',') : 'null';
    if (palette) {
      args.push('-i', 'palette.png');
      lines.push(`[vc]${c}[vp]`, `[vp][${inputs}:v]paletteuse=dither=${palette}:diff_mode=rectangle[v]`);
    } else lines.push(`[vc]${c}[v]`);
  }
  if (audio) lines.push('[ac]aformat=channel_layouts=stereo|mono[a]');
  const file = `graph-${video ? 'v' : ''}${audio ? 'a' : ''}${palette ? 'p' : ''}.txt`;
  return { args: [...args, '-/filter_complex', file], files: { [file]: lines.join(';\n') } };
}

// 다시 인코딩하지 않고 잘라 붙인다. 시작점은 바로 앞 키프레임으로 맞춰진다.
function copySteps(m: Source, cuts: Span[], duration: number, format: Format, hasAudio: boolean, out: string): Step[] {
  const okCodecs = COPY_VIDEO[format];
  if (okCodecs && !okCodecs.includes(m.vcodec)) {
    throw new Error(`이 영상은 ${format.toUpperCase()}에 원본 그대로 담을 수 없어요. MKV를 고르거나 코덱을 바꿔주세요.`);
  }
  const okAudio = COPY_AUDIO[format]?.includes(m.acodec || '') ?? true;
  const audio = !hasAudio ? ['-an'] : okAudio ? ['-c:a', 'copy'] : ['-c:a', format === 'webm' ? 'libopus' : 'aac', '-b:a', '192k'];
  const end = [...(m.vcodec === 'hevc' && format !== 'mkv' ? ['-tag:v', 'hvc1'] : []), '-map_chapters', '-1', ...(['mp4', 'mov'].includes(format) ? ['-movflags', '+faststart'] : []), out];
  const maps = ['-map', `0:${m.vindex}`, ...(hasAudio ? ['-map', `0:${m.aindex}`] : [])];
  const read = ([s, e]: Span) => ['-ss', sec(s), '-t', sec(e - s), '-i', m.src, ...maps];
  if (cuts.length === 1) return [{ duration, args: [...read(cuts[0]), '-c:v', 'copy', ...audio, '-avoid_negative_ts', 'make_zero', ...end] }];
  return [
    ...cuts.map((c, i) => ({ duration: c[1] - c[0], args: [...read(c), '-c', 'copy', '-avoid_negative_ts', 'make_zero', `part${i}.mkv`] })),
    { duration, files: { 'list.txt': cuts.map((_, i) => `file 'part${i}.mkv'`).join('\n') },
      args: ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-map', '0', '-c:v', 'copy', ...audio, ...end] },
  ];
}

// 화면, PC 서버, 웹 엔진이 함께 쓰는 타입.

export type Codec = 'h264' | 'hevc' | 'av1' | 'vp9' | 'prores' | 'copy';
export type Format = 'mp4' | 'mov' | 'mkv' | 'webm' | 'gif' | 'webp' | 'mp3' | 'm4a' | 'wav' | 'flac';
export type Speed = 'fast' | 'normal' | 'slow';
export type RateMode = 'quality' | 'size' | 'bitrate';

/** [시작, 끝] 초 */
export type Span = [start: number, end: number];

/** 브라우저가 바로 틀 수 있는 코덱 */
export interface Caps { hevc?: boolean; av1?: boolean }

/** 파일에서 읽어낸 영상 정보 */
export interface Probe {
  duration: number;
  container: string;
  width: number;
  height: number;
  /** 픽셀이 정사각형인지 */
  square: boolean;
  fps: number;
  vindex: number;
  vcodec: string;
  pixFmt: string;
  tenbit: boolean;
  hdr: boolean;
  interlaced: boolean;
  /** 소리가 없으면 null */
  aindex: number | null;
  acodec: string | null;
}
/** ffmpeg 명령을 만드는 데 필요한 정보 */
export interface Source extends Probe { src: string }

/** direct: 원본 그대로 / remux: 그릇만 mp4로 / encode: 가벼운 미리보기를 새로 만든다 */
export type PlayPlan = 'direct' | 'remux' | 'encode';
export interface Play {
  mode: 'direct' | 'proxy';
  ready: boolean;
  progress: number;
  error: string | null;
}

/** 화면이 다루는, 열려 있는 영상 하나 */
export interface Media extends Probe {
  id: string;
  name: string;
  size: number;
  dir: string;
  play: Play;
}

/** 내보내기 옵션. 입력칸과 저장된 설정에서 오는 숫자는 문자열일 수 있다. */
export interface ExportOptions {
  format: Format;
  codec: Codec;
  height?: string | number;
  fps?: string | number;
  rate?: RateMode;
  quality?: string | number;
  sizeMB?: string | number;
  bitrate?: string | number;
  speed?: Speed;
  audio?: boolean;
  audioRate?: string | number;
  loop?: boolean;
  separate?: boolean;
  /** 목표 용량을 넘겼을 때 비트레이트를 줄이는 비율 */
  shrink?: number;
}

export interface ExportRequest {
  segments: Span[];
  separate: boolean;
  name: string;
  dir: string | null;
  options: ExportOptions;
}

/** 남아 있는 컷 하나. 원본의 s초부터 e초까지다. */
export interface Clip { s: number; e: number }
/** 편집 화면의 상태. 따로 적지 않은 시각은 모두 편집본(남은 컷을 이어 붙인 영상) 기준이다. */
export interface State {
  m: Media | null;
  /** 남은 컷들. 배열 순서대로 이어진다. */
  clips: Clip[];
  range: { a: number; b: number } | null;
  /** 재생 위치(초) */
  t: number;
  /** 직접 누른 컷. 없으면 재생 위치에 있는 컷이 대상이다. */
  sel: number | null;
  /** 누른 컷의 원본 타임라인을 펼칠지 */
  open: boolean;
  /** 편집본 대신 보여주고 있는 원본 시각 */
  peek: number | null;
  /** Delete를 눌렀을 때 지울 대상 */
  target: 'clip' | 'range';
  undo: string[];
  redo: string[];
  /** 구간 재생을 멈출 위치 */
  stopAt: number | null;
  /** 저장할 폴더 */
  dest: string | null;
}

export type JobStatus = 'wait' | 'run' | 'done' | 'fail' | 'cancel';
export interface Job {
  id: string;
  name: string;
  count: number;
  status: JobStatus;
  progress: number;
  files: string[];
  size: number;
  error: string | null;
  /** 목표 용량에 맞추려고 다시 인코딩하는 중 */
  retry?: boolean;
}

export type EngineEvent =
  | { type: 'jobs'; data: Job[] }
  | { type: 'job'; data: Job }
  | { type: 'play'; data: { id: string; play: Play } };

export type Loading = (text?: string, progress?: number) => void;
export type Thumb = HTMLImageElement | HTMLCanvasElement;
export interface SaveTarget { dir: string; name: string }

/** 화면과 처리 엔진 사이의 약속. public/engine.ts(PC)와 web/engine.ts(웹)가 똑같이 구현한다. */
export interface Engine {
  readonly web: boolean;
  readonly note?: string;
  listen(fn: (e: EngineEvent) => void): void;
  pick(caps: Caps, loading: Loading): Promise<Media | null>;
  openPath(path: string, caps: Caps): Promise<Media | null>;
  openFile(file: File, caps: Caps, loading: Loading): Promise<Media>;
  restore(id: string): Promise<Media>;
  videoURL(m: Media): string;
  fallback(m: Media): Promise<unknown>;
  thumb(m: Media, t: number, height: number, exact: boolean, signal?: AbortSignal): Promise<Thumb | null>;
  frame(m: Media, t: number): Promise<Blob>;
  peaks(m: Media): Promise<Uint8Array | null>;
  codecs(m: Media, list: Codec[]): Codec[];
  /** 하드웨어로 빠르게 인코딩하는지 */
  fast(m: Media, codec: Codec): boolean;
  export(m: Media, body: ExportRequest): Promise<Job>;
  cancel(id: string): Promise<unknown>;
  reveal(id: string): Promise<unknown>;
  pickSave(body: { dir: string | null; name: string; format: Format }): Promise<SaveTarget | null>;
}

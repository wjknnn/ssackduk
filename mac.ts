// Mac에서만 다른 부분: ffmpeg 위치, 파일 창, Finder에서 보기
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAC = process.platform === 'darwin';

// Homebrew의 기본 ffmpeg에는 HDR 변환과 WebP가 빠져 있어 ffmpeg-full을 먼저 찾는다.
// ffmpeg-full은 PATH에 연결되지 않고, 앱에서 띄우면 Homebrew 폴더 자체가 PATH에 없을 수도 있다.
export const macPath = (current = ''): string => [
  '/opt/homebrew/opt/ffmpeg-full/bin', '/usr/local/opt/ffmpeg-full/bin',
  ...current.split(':').filter(Boolean),
  '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin',
].join(':');

// 취소(-128)는 빈 값으로 돌려준다. 경로는 명령에 섞지 않고 인자로 넘긴다.
const script = (choose: string): string => `on run argv
  activate
  try
    return POSIX path of (${choose})
  on error number -128
    return ""
  end try
end run`;

export const openArgs = (): string[] => ['-e', script('choose file with prompt "열 영상을 고르세요"')];

export function folderArgs(dir: string): string[] {
  const start = [dir, path.join(os.homedir(), 'Movies'), os.homedir()].find(d => fs.existsSync(d)) ?? '/';
  return ['-e', script('choose folder with prompt "저장할 폴더를 고르세요" default location (POSIX file (item 1 of argv) as alias)'), start];
}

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

// Mac 기본 파일 창을 띄운다. 브라우저 앞으로 나와 키보드 입력을 바로 받게 하고, 취소하면 빈 값을 돌려준다.
const PANEL = `function run([kind, message, dir]) {
  ObjC.import('AppKit');
  const app = $.NSApplication.sharedApplication, p = $.NSOpenPanel.openPanel;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  p.canChooseFiles = kind === 'file';
  p.canChooseDirectories = kind === 'folder';
  p.canCreateDirectories = true;
  p.message = $(message);
  if (dir) p.directoryURL = $.NSURL.fileURLWithPath($(dir));
  app.activateIgnoringOtherApps(true);
  return p.runModal == $.NSModalResponseOK ? ObjC.unwrap(p.URL.path) : '';
}`;
const panel = (...args: string[]): string[] => ['-l', 'JavaScript', '-e', PANEL, ...args];

export const openArgs = (): string[] => panel('file', '열 영상을 고르세요');

export function folderArgs(dir: string): string[] {
  const start = [dir, path.join(os.homedir(), 'Movies'), os.homedir()].find(d => fs.existsSync(d)) ?? '/';
  return panel('folder', '저장할 폴더를 고르세요', start);
}

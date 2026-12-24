// 서버를 (없으면) 띄우고 앱 창을 연다. 영상 경로를 넘기면 바로 그 영상으로 연다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAC } from './mac.ts';

const PORT = Number(process.env.CUT_PORT || 4717);
const base = `http://localhost:${PORT}`;
const here = path.dirname(fileURLToPath(import.meta.url));
const alive = () => fetch(`${base}/api/health`).then(r => r.json() as Promise<{ app?: string }>).then(j => j.app === 'cut').catch(() => false);

if (!(await alive())) {
  spawn(process.execPath, [path.join(here, 'server.ts')], { detached: true, stdio: 'ignore', windowsHide: true, cwd: here }).unref();
  let ok = false;
  for (let i = 0; i < 50 && !ok; i++) { await new Promise(r => setTimeout(r, 100)); ok = await alive(); }
  if (!ok) {
    console.error(`서버를 시작하지 못했어요. 다른 프로그램이 ${PORT} 포트를 쓰고 있을 수 있어요.`);
    process.exit(1);
  }
}

const file = process.argv[2] ? path.resolve(process.argv[2]) : '';
const url = base + (file ? `/#open=${encodeURIComponent(file)}` : '/');

// Mac: Chrome이 이미 떠 있어도 앱 창이 열리도록 open으로 띄운다. 없으면 기본 브라우저(Safari 등)로 연다.
function openMac(): void {
  const app = ['Google Chrome', 'Microsoft Edge'].find(a => ['/Applications', path.join(os.homedir(), 'Applications')].some(d => fs.existsSync(path.join(d, `${a}.app`))));
  spawn('open', app ? ['-na', app, '--args', `--app=${url}`, '--window-size=1320,860'] : [url], { detached: true, stdio: 'ignore' }).unref();
}

const browser = [
  [process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'],
  [process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'],
  [process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
  [process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'],
  [process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'],
].flatMap(([dir, exe]) => (dir && exe ? [path.join(dir, exe)] : [])).find(p => fs.existsSync(p));

if (MAC) openMac();
else if (browser) spawn(browser, [`--app=${url}`, '--window-size=1320,860'], { detached: true, stdio: 'ignore' }).unref();
else console.log(`브라우저에서 여세요: ${url}`);

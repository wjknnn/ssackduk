// 웹 배포용 파일을 dist/에 모은다. 화면은 public/을 그대로 쓰고 엔진만 갈아 끼운다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(root, ...p);
const dist = at('dist'), mod = p => at('node_modules', p);
const copy = (from, to) => fs.cpSync(from, path.join(dist, to), { recursive: true });

fs.rmSync(dist, { recursive: true, force: true });
copy(at('public'), '.');
for (const f of ['engine.js', 'ffmpeg.js']) copy(at('web', f), f);
for (const f of ['encode.js', 'media.js']) {
  fs.writeFileSync(path.join(dist, f), fs.readFileSync(at(f), 'utf8').replaceAll("from './", "from '/"));
}
copy(mod('mediabunny/dist/bundles/mediabunny.min.mjs'), 'vendor/mediabunny.js');
copy(mod('mediabunny/LICENSE'), 'vendor/mediabunny-LICENSE.txt');
fs.mkdirSync(path.join(dist, 'vendor/ffmpeg'), { recursive: true });
for (const f of fs.readdirSync(mod('@ffmpeg/ffmpeg/dist/esm'))) if (f.endsWith('.js')) copy(mod(`@ffmpeg/ffmpeg/dist/esm/${f}`), `vendor/ffmpeg/${f}`);
copy(mod('@ffmpeg/ffmpeg/LICENSE'), 'vendor/ffmpeg/LICENSE.txt');
for (const c of ['core', 'core-mt']) for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) copy(mod(`@ffmpeg/${c}/dist/esm/${f}`), `vendor/${c}/${f}`);
console.log('dist 준비 완료');

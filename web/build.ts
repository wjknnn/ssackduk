// 웹 배포용 파일을 dist/에 모은다. 화면은 public/을 그대로 쓰고 엔진만 갈아 끼운다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toBrowser } from '../strip.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p: string[]) => path.join(root, ...p);
const dist = at('dist'), mod = (p: string) => at('node_modules', p);
const copy = (from: string, to: string) => fs.cpSync(from, path.join(dist, to), { recursive: true });
const compile = (from: string) => fs.writeFileSync(path.join(dist, path.basename(from).replace(/\.ts$/, '.js')), toBrowser(fs.readFileSync(from, 'utf8')));

fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(at('public'), dist, { recursive: true, filter: f => !f.endsWith('.ts') });
for (const f of ['public/app.ts', 'public/timeline.ts', 'public/keys.ts', 'public/edit.ts', 'public/film.ts', 'public/source.ts', 'web/engine.ts', 'web/ffmpeg.ts', 'encode.ts', 'media.ts']) compile(at(f));
copy(mod('mediabunny/dist/bundles/mediabunny.min.mjs'), 'vendor/mediabunny.js');
copy(mod('mediabunny/LICENSE'), 'vendor/mediabunny-LICENSE.txt');
fs.mkdirSync(path.join(dist, 'vendor/ffmpeg'), { recursive: true });
for (const f of fs.readdirSync(mod('@ffmpeg/ffmpeg/dist/esm'))) if (f.endsWith('.js')) copy(mod(`@ffmpeg/ffmpeg/dist/esm/${f}`), `vendor/ffmpeg/${f}`);
copy(mod('@ffmpeg/ffmpeg/LICENSE'), 'vendor/ffmpeg/LICENSE.txt');
for (const c of ['core', 'core-mt']) for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) copy(mod(`@ffmpeg/${c}/dist/esm/${f}`), `vendor/${c}/${f}`);
console.log('dist 준비 완료');

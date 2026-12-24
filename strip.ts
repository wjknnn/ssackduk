// 브라우저는 TypeScript를 모르므로 타입만 지우고 import 주소를 바꿔 준다. PC 서버와 웹 빌드가 함께 쓴다.
import { stripTypeScriptTypes } from 'node:module';

const VENDOR: Record<string, string> = { mediabunny: '/vendor/mediabunny.js', '@ffmpeg/ffmpeg': '/vendor/ffmpeg/index.js' };

export const toBrowser = (source: string): string => stripTypeScriptTypes(source)
  .replace(/ from '\.{1,2}\/([\w-]+)\.ts'/g, " from '/$1.js'")
  .replace(/ from '([\w@][\w@/-]*)'/g, (all, name: string) => (VENDOR[name] ? ` from '${VENDOR[name]}'` : all));

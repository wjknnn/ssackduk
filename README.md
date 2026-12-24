# ssackduk

영상을 열고, 자르고, 내보내는 것만 하는 가벼운 편집기.

화면(`public/`)은 하나이고 처리 엔진만 두 가지입니다.

| | 로컬 | 웹 |
|---|---|---|
| 실행 | `ssackduk.cmd` 더블클릭 (또는 `npm start`) | https://ssackduk.seungwoo.me |
| 엔진 | `server.js` + PC에 설치된 ffmpeg | `web/engine.js` (WebCodecs + ffmpeg WebAssembly) |
| 영상 위치 | 내 PC | 브라우저 안에서만 처리, 업로드 없음 |
| 큰 파일, 특이한 포맷 | 빠름 | AVI, WMV, ProRes 등은 느리고 결과물 약 2GB까지 |

## 로컬 실행

Node.js 20 이상과 ffmpeg 7 이상이 필요합니다.

```
winget install OpenJS.NodeJS Gyan.FFmpeg
```

## 웹 빌드

```
npm install
npm run build:web   # dist/ 생성
```

여러 코어를 쓰려면 `vercel.json`의 COOP/COEP 헤더가 필요합니다.

## 구조

- `public/` 화면, 타임라인, 로컬 엔진(`engine.js`)
- `web/` 웹 엔진과 빌드 스크립트. 빌드할 때 `engine.js`를 갈아 끼웁니다.
- `encode.js`, `media.js` 두 엔진이 함께 쓰는 ffmpeg 명령과 영상 정보 해석

## 라이선스 참고

`@ffmpeg/core`는 GPL-2.0-or-later, `mediabunny`는 MPL-2.0, Wanted Sans는 OFL입니다.

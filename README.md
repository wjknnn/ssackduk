# ssackduk

영상을 열고, 자르고, 내보내는 것만 하는 가벼운 컷 편집기입니다.

**https://ssackduk.seungwoo.me**

![편집 화면](docs/editor.png)

기본 앱은 기능이 모자라고 전문 편집 프로그램은 너무 무거울 때 쓰려고 만들었습니다. 웹에서 바로 쓸 수 있고, 영상은 서버로 올라가지 않습니다.

## 할 수 있는 것

- **열기:** MP4, MOV, MKV, AVI, WMV, TS, WebM, ProRes, HDR 등 ffmpeg가 읽는 영상 대부분
- **자르기:** 재생 위치에서 나누고, 필요 없는 조각을 지우고, 언제든 되살리기
- **구간 내보내기:** 원하는 시간만 골라 저장. 프레임 단위로 정확하게 잘립니다.
- **형식:** MP4, MOV, WebM, MKV, GIF, WebP, MP3, M4A, WAV, FLAC
- **옵션:** 코덱, 해상도, 프레임, 화질, 비트레이트, 목표 용량, 조각마다 따로 저장
- **장면 복사:** 지금 보이는 프레임을 원본 해상도로 클립보드에 복사

코덱에서 "원본 그대로"를 고르면 화질 손실 없이 금방 끝나지만, 시작점이 몇 초 앞당겨질 수 있습니다.

## 단축키

| 키 | 동작 |
|---|---|
| `Space` | 재생, 멈춤 |
| `←` `→` | 한 프레임씩 이동 (`Shift`와 함께 누르면 1초) |
| `S` | 재생 위치에서 자르기 |
| `Delete` | 조각이나 구간 지우기, 되살리기 |
| `I` `O` | 구간 시작, 끝 정하기 |
| `Ctrl` `C` | 장면 복사 |
| `Ctrl` `Z` | 되돌리기 |
| `Ctrl` `E` | 내보내기 |

전체 목록은 편집 화면에서 `?`를 누르면 나옵니다.

## 웹 버전과 PC 버전

화면은 같고 영상을 처리하는 엔진만 다릅니다.

| | 웹 | PC (Windows) |
|---|---|---|
| 엔진 | WebCodecs + ffmpeg WebAssembly | PC에 설치된 ffmpeg |
| 흔한 영상 | 빠름 | 빠름 |
| AVI, WMV, ProRes 등 | 느림 | 빠름 |
| 결과물 크기 | 일부 형식은 약 2GB까지 | 제한 없음 |
| 저장 위치 | 다운로드 폴더 | 원하는 폴더 |

웹 버전은 데스크톱 Chrome에서 확인했습니다. Safari, Firefox, 모바일은 아직 확인하지 못했습니다.

### PC에서 실행하기

Node.js 20 이상과 ffmpeg 7 이상이 필요합니다.

```
winget install OpenJS.NodeJS Gyan.FFmpeg
```

저장소를 내려받아 `ssackduk.cmd`를 더블클릭하세요. 영상 파일을 이 파일 위에 끌어다 놓아도 열립니다. `npm install`은 필요 없습니다.

## 개발

```
npm start           # PC 버전 실행
npm install
npm run build:web   # 웹 버전을 dist/에 만들기
```

- `public/`: 화면, 타임라인, PC용 엔진 연결(`engine.js`)
- `server.js`: PC 버전 서버. 내 컴퓨터(127.0.0.1)에서만 접속할 수 있습니다.
- `web/`: 웹용 엔진과 빌드 스크립트. 빌드할 때 `engine.js`를 갈아 끼웁니다.
- `encode.js`, `media.js`: 두 엔진이 함께 쓰는 ffmpeg 명령과 영상 정보 해석

웹 버전을 직접 배포한다면 `vercel.json`처럼 COOP/COEP 헤더를 넣어야 여러 코어로 빠르게 변환합니다.

## 라이선스

이 저장소의 코드는 [MIT](LICENSE) 라이선스입니다.

함께 쓰는 오픈소스는 FFmpeg WebAssembly(GPL-2.0-or-later), ffmpeg.wasm(MIT), Mediabunny(MPL-2.0), Wanted Sans(OFL-1.1)이며, 각자의 라이선스를 따릅니다. 자세한 내용은 [licenses](public/licenses/index.txt)에 있습니다.

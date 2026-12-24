# ssackduk

한국어 | [English](README.en.md)

영상을 싹둑 잘라서 저장하는 가벼운 편집기입니다. 설치 없이 브라우저에서 바로 쓸 수 있습니다.

**https://ssackduk.seungwoo.me**

![ssackduk 편집 화면](docs/editor.png)

영상 앞뒤만 조금 자르고 싶은데 기본 앱으로는 부족하고, 프리미어 프로를 켜자니 너무 무거워서 만들었습니다. 그래서 컷 편집과 내보내기만 있습니다. 영상은 서버에 올리지 않고 내 컴퓨터 안에서만 처리합니다.

## 기능

- **웬만한 영상은 다 열립니다.** MP4, MOV, MKV, AVI, WMV, TS, WebM은 물론 ProRes와 HDR 영상도 됩니다.
- **자르고, 지우고, 옮기기 쉽습니다.** 컷을 끌어 순서를 바꾸면 뒤쪽 컷이 알아서 자리를 비켜줍니다. 양 끝을 끌면 끈 만큼 잘리거나 되살아납니다.
- **지운 부분을 되살릴 수 있습니다.** 컷을 누르면 자르기 전 원본이 펼쳐집니다. 흐리게 보이는 지운 부분에서 필요한 만큼만 골라 살리면 됩니다.
- **필요한 구간만 저장할 수 있습니다.** 프레임 단위로 정확하게 잘립니다.
- **다양한 형식으로 내보냅니다.** 영상은 MP4, MOV, WebM, MKV, 움직이는 이미지는 GIF와 WebP, 소리는 MP3, M4A, WAV, FLAC을 지원합니다.
- **세부 설정도 바꿀 수 있습니다.** 코덱, 해상도, 프레임, 화질, 비트레이트를 고르거나 "25MB 이하"처럼 용량에 맞출 수 있습니다.
- **보고 있는 장면을 복사합니다.** 원본 해상도 그대로 클립보드에 들어갑니다.

> 코덱을 "원본 그대로"로 두면 화질 손실 없이 금방 저장되지만, 시작 지점이 몇 초 앞당겨질 수 있습니다. 정확하게 잘라야 한다면 H.264를 고르세요.

## 단축키

| 키 | 동작 |
|---|---|
| `Space` | 재생, 멈춤 |
| `←` `→` | 한 프레임씩 이동 (`Shift`와 함께 누르면 1초씩) |
| `S` | 지금 위치에서 자르기 |
| `Delete` | 선택한 컷이나 구간 지우기 |
| `Enter` | 원본에서 고른 부분 되살리기 |
| `F` | 전체 화면으로 보기 |
| `I` `O` | 구간의 시작과 끝 정하기 |
| `Ctrl` + `C` | 장면 복사 |
| `Ctrl` + `Z` | 되돌리기 |
| `Ctrl` + `E` | 내보내기 |

Mac에서는 `Ctrl` 대신 `⌘`를 누르세요. 나머지 단축키는 편집 화면에서 `?`를 누르면 볼 수 있습니다.

## 웹 버전과 PC 버전

화면은 똑같습니다. 웹 버전은 브라우저가, PC 버전은 컴퓨터에 설치된 ffmpeg가 영상을 처리합니다. 가끔 쓴다면 웹 버전으로 충분하고, 큰 파일이나 AVI, WMV, ProRes를 자주 다룬다면 PC 버전이 빠릅니다.

| | 웹 | PC (Windows, Mac) |
|---|---|---|
| MP4, MOV 등 흔한 영상 | 빠름 | 빠름 |
| AVI, WMV, ProRes 등 | 느림 | 빠름 |
| 저장할 수 있는 크기 | 일부 형식은 약 2GB까지 | 제한 없음 |
| 저장 위치 | 다운로드 폴더 | 원하는 폴더 |

웹 버전은 데스크톱 Chrome과 Mac의 Safari에서 테스트했습니다. Firefox와 모바일에서는 제대로 안 될 수 있습니다.

### PC 버전 실행하기

Node.js(22.18 이상)와 ffmpeg(7 이상)가 필요합니다.

**Windows**

1. 필요한 프로그램을 설치합니다.

   ```
   winget install OpenJS.NodeJS
   winget install Gyan.FFmpeg
   ```

2. 이 저장소를 내려받아 `ssackduk.cmd`를 더블클릭합니다. 영상 파일을 `ssackduk.cmd` 위로 끌어다 놓아도 열립니다.

**Mac**

1. [Homebrew](https://brew.sh)로 필요한 프로그램을 설치합니다. 기본 `ffmpeg`에는 HDR 변환과 WebP 기능이 빠져 있어서 `ffmpeg-full`을 설치해야 합니다.

   ```
   brew install node ffmpeg-full
   ```

2. 터미널에서 이 저장소를 내려받아 실행합니다. 다음부터는 Finder에서 `ssackduk.command`를 더블클릭하면 됩니다.

   ```
   git clone https://github.com/wjknnn/ssackduk.git
   open ssackduk/ssackduk.command
   ```

   ZIP으로 내려받으면 macOS가 실행을 막을 수 있으니 `git clone`을 쓰세요.

## 개발

```
npm install
npm start           # PC 버전 실행
npm run check       # 타입 검사
npm run build:web   # 웹 버전 빌드 (dist/)
```

TypeScript로 만들었고 번들러는 쓰지 않습니다. Node.js가 `.ts` 파일을 바로 실행하고, 브라우저에는 `strip.ts`가 타입만 지워서 보냅니다.

| 경로 | 내용 |
|---|---|
| `public/` | 편집 화면과 타임라인. 컷 계산은 `edit.ts`에 모여 있습니다. |
| `server.ts` | PC 버전 서버. 내 컴퓨터에서만 접속할 수 있습니다. |
| `mac.ts` | Mac에서만 다르게 처리하는 부분 |
| `web/` | 웹 버전 엔진과 빌드 스크립트 |
| `encode.ts`, `media.ts` | 두 버전이 함께 쓰는 ffmpeg 명령과 영상 분석 |
| `types.ts` | 공통 타입 |

웹 버전을 직접 배포할 때는 `vercel.json`에 있는 COOP, COEP 헤더도 함께 설정하세요. 이 헤더가 없으면 ffmpeg가 CPU 코어를 하나만 써서 느려집니다.

## 라이선스

[MIT](LICENSE)

함께 쓰는 FFmpeg WebAssembly(GPL-2.0-or-later), ffmpeg.wasm(MIT), Mediabunny(MPL-2.0), Wanted Sans(OFL-1.1)는 각자의 라이선스를 따릅니다. 자세한 내용은 [오픈소스 고지](public/licenses/index.txt)를 참고하세요.

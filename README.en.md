# ssackduk

[한국어](README.md) | English

A lightweight video cutter that runs in your browser. Nothing to install.

**https://ssackduk.seungwoo.me**

![The ssackduk editor](docs/editor.png)

Sometimes you just want to trim a video. The built-in apps don't do enough, and Premiere Pro is far too much. ssackduk only cuts and exports. Your videos are never uploaded; everything happens on your own computer.

The name comes from *ssakduk* (싹둑), the Korean word for the sound of a clean snip. The interface is currently in Korean only.

## Features

- **Opens almost anything.** MP4, MOV, MKV, AVI, WMV, TS, and WebM, plus ProRes and HDR footage.
- **Easy cutting.** Split, remove, and drag clips into a new order; the clips after them make room. Drag either end of a clip to trim it or bring footage back.
- **Recover what you removed.** Click a clip to see the whole original around it. Removed parts are dimmed, and you can restore just the piece you need.
- **Export just the part you need,** with frame-accurate cuts.
- **Plenty of formats.** MP4, MOV, WebM, and MKV for video, GIF and WebP for animations, and MP3, M4A, WAV, and FLAC for audio.
- **Control when you want it.** Choose the codec, resolution, frame rate, quality, or bitrate, or set a target file size such as 25 MB.
- **Copy the current frame** to the clipboard at full resolution.

> The "원본 그대로" (keep original) codec option saves quickly with no quality loss, but the clip may start a few seconds early. Choose H.264 when you need an exact cut.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` | Play or pause |
| `←` `→` | Move one frame (hold `Shift` to move one second) |
| `S` | Split at the playhead |
| `Delete` | Remove the selected clip or range |
| `Enter` | Restore the part picked in the original |
| `F` | Full-screen preview |
| `I` `O` | Set the start and end of a range |
| `Ctrl` + `C` | Copy the current frame |
| `Ctrl` + `Z` | Undo |
| `Ctrl` + `E` | Export |

On a Mac, use `⌘` instead of `Ctrl`. Press `?` in the editor to see the rest.

## Web and desktop versions

Both versions look the same. The web version processes video in the browser, while the desktop version uses the ffmpeg installed on your computer. The web version is fine for occasional use. If you often work with large files or with AVI, WMV, or ProRes, the desktop version is faster.

| | Web | Desktop (Windows, Mac) |
|---|---|---|
| Common formats such as MP4 and MOV | Fast | Fast |
| AVI, WMV, ProRes, and similar | Slow | Fast |
| Output size | Up to about 2 GB for some formats | No limit |
| Save location | Downloads folder | Any folder |

The web version has been tested in Chrome on desktop and Safari on macOS. It may not work properly in Firefox or mobile browsers.

### Running the desktop version

You need Node.js (22.18 or later) and ffmpeg (7 or later).

**Windows**

1. Install the required programs.

   ```
   winget install OpenJS.NodeJS
   winget install Gyan.FFmpeg
   ```

2. Download this repository and double-click `ssackduk.cmd`. You can also drop a video file onto it.

**Mac**

1. Install the required programs with [Homebrew](https://brew.sh). Use `ffmpeg-full`, because the regular `ffmpeg` formula leaves out HDR conversion and WebP.

   ```
   brew install node ffmpeg-full
   ```

2. Download and start the app from Terminal. After that, you can double-click `ssackduk.command` in Finder.

   ```
   git clone https://github.com/wjknnn/ssackduk.git
   open ssackduk/ssackduk.command
   ```

   Use `git clone` rather than the ZIP download, which macOS may refuse to run.

## Development

```
npm install
npm start           # run the desktop version
npm run check       # type-check
npm run build:web   # build the web version into dist/
```

The project is written in TypeScript and doesn't use a bundler. Node.js runs the `.ts` files directly, and `strip.ts` removes the types before code is sent to the browser.

| Path | Contents |
|---|---|
| `public/` | Editor interface and timeline. Clip calculations live in `edit.ts`. |
| `server.ts` | Desktop server, reachable only from your own computer |
| `mac.ts` | Mac-specific handling |
| `web/` | Web engine and build script |
| `encode.ts`, `media.ts` | ffmpeg commands and video analysis shared by both versions |
| `types.ts` | Shared types |

If you host the web version yourself, also set the COOP and COEP headers from `vercel.json`. Without them, ffmpeg can only use one CPU core and runs slower.

## License

[MIT](LICENSE)

The bundled FFmpeg WebAssembly (GPL-2.0-or-later), ffmpeg.wasm (MIT), Mediabunny (MPL-2.0), and Wanted Sans (OFL-1.1) are covered by their own licenses. See the [open source notices](public/licenses/index.txt) (in Korean).

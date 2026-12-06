# Third-party software in CelLoop

CelLoop bundles the following libraries. Each keeps its own licence.

| Library | Licence | Used for | Source |
|---|---|---|---|
| FFmpeg, as built by ffmpeg.wasm (`@ffmpeg/core` 0.12.10) | GPL-2.0-or-later | Export with FFmpeg (ProRes, AVI, GIF) | https://github.com/ffmpegwasm/ffmpeg.wasm and https://ffmpeg.org/download.html |
| `@ffmpeg/ffmpeg`, `@ffmpeg/util` | MIT | Loading and running FFmpeg in a worker | https://github.com/ffmpegwasm/ffmpeg.wasm |
| PixiJS | MIT | GPU playback | https://github.com/pixijs/pixijs |
| React, React DOM | MIT | Panels | https://github.com/facebook/react |
| Paper.js | MIT | Combine Objects, SVG import | https://github.com/paperjs/paper.js |
| Mediabunny | MPL-2.0 | Video and audio muxing for Export Video | https://github.com/Vanilagy/mediabunny |
| CreateJS (EaselJS, TweenJS, SoundJS, PreloadJS) | MIT | CreateJS publish (copied into published folders) | https://github.com/CreateJS |
| Electron | MIT | Desktop app | https://github.com/electron/electron |

FFmpeg's WebAssembly build is licensed under the GNU General Public License,
version 2 or later. Its complete source code, and the scripts that build it,
are available from the ffmpeg.wasm repository linked above (release 0.12.10 of `@ffmpeg/core`).
The FFmpeg core is a separate file (`ffmpeg-core.wasm`). It is loaded only when
you use Export with FFmpeg.

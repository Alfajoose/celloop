# Third-party software in CelLoop

CelLoop bundles the following libraries. Each keeps its own licence.

| Library | Licence | Used for | Source |
|---|---|---|---|
| FFmpeg 5.1.4 (LGPL build, `vendor/ffmpeg-core/`) | LGPL-2.1-or-later | Export with FFmpeg (ProRes, AVI, GIF) | https://github.com/FFmpeg/FFmpeg/tree/n5.1.4 |
| zlib 1.3.1 (inside the FFmpeg core) | zlib | PNG frames for FFmpeg | https://github.com/madler/zlib/tree/v1.3.1 |
| `@ffmpeg/ffmpeg`, `@ffmpeg/util` | MIT | Loading and running FFmpeg in a worker | https://github.com/ffmpegwasm/ffmpeg.wasm |
| PixiJS | MIT | GPU playback | https://github.com/pixijs/pixijs |
| React, React DOM | MIT | Panels | https://github.com/facebook/react |
| Paper.js | MIT | Combine Objects, Modify › Shape, SVG import | https://github.com/paperjs/paper.js |
| Mediabunny | MPL-2.0 | Video and audio muxing for Export Video | https://github.com/Vanilagy/mediabunny |
| CreateJS (EaselJS, TweenJS, SoundJS, PreloadJS) | MIT | CreateJS publish (copied into published folders) | https://github.com/CreateJS |
| Electron | MIT | Desktop app | https://github.com/electron/electron |

The FFmpeg core is CelLoop's own build of FFmpeg 5.1.4, configured without
`--enable-gpl` or `--enable-nonfree`, so it is licensed under the GNU Lesser
General Public License, version 2.1 or later. `scripts/build-ffmpeg-lgpl.sh`
rebuilds it from the unmodified FFmpeg n5.1.4 and zlib v1.3.1 sources plus the
ffmpeg.wasm v0.12.10 (MIT) glue code. The core is a separate file
(`ffmpeg-core.wasm`) loaded only when you use Export with FFmpeg, so you can
replace it with your own build of FFmpeg.

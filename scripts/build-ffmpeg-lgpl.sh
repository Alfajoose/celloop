#!/bin/bash
# Builds the LGPL-only FFmpeg WebAssembly core CelLoop ships in vendor/ffmpeg-core/.
#
#   FFmpeg n5.1.4, configured without --enable-gpl or --enable-nonfree
#   ("License: LGPL version 2.1 or later"), plus zlib 1.3.1 (zlib licence)
#   for PNG. The JavaScript glue (src/bind, src/fftools) is from ffmpeg.wasm
#   v0.12.10 (MIT), so the result is a drop-in for @ffmpeg/core 0.12.10.
#
# Needs git, python3, make and about 2 GB of disk. Takes 10–20 minutes.
# Usage: scripts/build-ffmpeg-lgpl.sh [work-dir]
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
W=$(realpath -m "${1:-$REPO/.ffmpeg-build}")
mkdir -p "$W" && cd "$W"

[ -d emsdk ] || git clone --depth 1 https://github.com/emscripten-core/emsdk.git
(cd emsdk && ./emsdk install 3.1.40 >/dev/null && ./emsdk activate 3.1.40 >/dev/null)
source emsdk/emsdk_env.sh >/dev/null 2>&1
[ -d ffwasm ] || git clone --depth 1 --branch v0.12.10 https://github.com/ffmpegwasm/ffmpeg.wasm.git ffwasm
[ -d zlib ] || git clone --depth 1 --branch v1.3.1 https://github.com/madler/zlib.git
[ -d FFmpeg ] || git clone --depth 1 --branch n5.1.4 https://github.com/FFmpeg/FFmpeg.git

OPT=$W/opt
mkdir -p "$OPT"
(cd zlib && emconfigure ./configure --static --prefix="$OPT" >/dev/null && emmake make -j4 install >/dev/null)

export CFLAGS="-I$OPT/include -O3" CXXFLAGS="-I$OPT/include -O3" LDFLAGS="-L$OPT/lib -I$OPT/include -O3"
cd FFmpeg
emconfigure ./configure --target-os=none --arch=x86_32 --enable-cross-compile --disable-asm --disable-stripping \
  --disable-programs --disable-doc --disable-debug --disable-runtime-cpudetect --disable-autodetect \
  --disable-pthreads --disable-w32threads --disable-os2threads --disable-postproc --disable-network --enable-zlib \
  --nm=emnm --ar=emar --ranlib=emranlib --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc \
  --extra-cflags="$CFLAGS" --extra-cxxflags="$CXXFLAGS" > ../configure.log
grep -q "^License: LGPL" ../configure.log || { echo "configure did not produce an LGPL build"; exit 1; }
emmake make -j4 > ../make.log 2>&1
rm -rf src && mkdir -p src && cp -r ../ffwasm/src/bind ../ffwasm/src/fftools src/
mkdir -p dist
emcc -I. -I./src/fftools -I"$OPT/include" -L"$OPT/lib" -Llibavcodec -Llibavdevice -Llibavfilter -Llibavformat -Llibavutil -Llibswresample -Llibswscale \
  -lavcodec -lavdevice -lavfilter -lavformat -lavutil -lswresample -lswscale -lz -Wno-deprecated-declarations $LDFLAGS \
  -sWASM_BIGINT -sMODULARIZE -sINITIAL_MEMORY=32MB -sALLOW_MEMORY_GROWTH -sEXPORT_NAME=createFFmpegCore \
  -sEXPORTED_FUNCTIONS=$(node src/bind/ffmpeg/export.js) -sEXPORTED_RUNTIME_METHODS=$(node src/bind/ffmpeg/export-runtime.js) \
  -lworkerfs.js --pre-js src/bind/ffmpeg/bind.js \
  src/fftools/cmdutils.c src/fftools/ffmpeg.c src/fftools/ffmpeg_filter.c src/fftools/ffmpeg_hw.c src/fftools/ffmpeg_mux.c src/fftools/ffmpeg_opt.c src/fftools/opt_common.c \
  -sEXPORT_ES6 -o dist/ffmpeg-core.js
mkdir -p "$REPO/vendor/ffmpeg-core"
cp dist/ffmpeg-core.js dist/ffmpeg-core.wasm "$REPO/vendor/ffmpeg-core/"
echo "Copied to vendor/ffmpeg-core/"

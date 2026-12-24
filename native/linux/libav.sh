#!/usr/bin/env bash
# FFmpeg's libraries for the AppImage, which only read films: built without the parts that are under the GPL, because those
# don't go together with the RAR reader (see "Reading PDFs and archives" in the README). They take the place of Ubuntu's, so
# they have the same version.  libav.sh FOLDER
set -euo pipefail
to="$(mkdir -p "$1" && cd "$1" && pwd)"
[ ! -e "$to/lib/libavcodec.so.60" ] || exit 0
at="$(mktemp -d)"; trap 'rm -rf "$at"' EXIT
cd "$at"
curl -sfL --retry 3 -o ffmpeg.tar.xz https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz
echo "8684f4b00f94b85461884c3719382f1261f0d9eb3d59640a1f4ac0873616f968  ffmpeg.tar.xz" | sha256sum -c --quiet
tar xf ffmpeg.tar.xz --strip-components=1
./configure --prefix="$to" --enable-shared --disable-static --disable-programs --disable-doc --disable-autodetect --enable-zlib \
  --disable-encoders --disable-muxers --disable-network --disable-devices --disable-hwaccels --disable-debug > configured.txt
grep "^License: LGPL" configured.txt
make -s -j"$(nproc)" > made.txt 2>&1 || { tail -30 made.txt; exit 1; }
make -s install > /dev/null

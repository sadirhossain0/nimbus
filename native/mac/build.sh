#!/usr/bin/env bash
# Builds "Nimbus Preview.app" for both kinds of Mac into native/mac/build.  ./build.sh [--features demo]
# ARCHS=x86_64 builds for one kind only.
set -euo pipefail
cd "$(dirname "$0")"
APP="build/Nimbus Preview.app"
rm -rf build && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" build/icon.iconset
export MACOSX_DEPLOYMENT_TARGET=13.0
for arch in ${ARCHS:-arm64 x86_64}; do
  target="${arch/arm64/aarch64}-apple-darwin"
  rustup target add "$target"
  cargo build --release --locked "$@" --target "$target" --manifest-path ../core/Cargo.toml
  swiftc -O -parse-as-library -target "$arch-apple-macos13.0" Sources/*.swift -import-objc-header ../core/include/nimbus_core.h \
    "../core/target/$target/release/libnimbus_core.a" -lc++ -o "build/Nimbus-$arch"
done
lipo -create build/Nimbus-* -output "$APP/Contents/MacOS/Nimbus"
cp Info.plist "$APP/Contents/"
for s in 16 32 128 256 512; do
  sips -z $s $s ../../public/icon-512.png --out "build/icon.iconset/icon_${s}x${s}.png" >/dev/null
  [ $s = 512 ] || sips -z $((s*2)) $((s*2)) ../../public/icon-512.png --out "build/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns build/icon.iconset -o "$APP/Contents/Resources/AppIcon.icns"
# The converter for films a Mac can't play: a program of its own, beside the app's parts.
node ../../desktop/fetch-engine.cjs mac-arm64 mac-x64
lipo -create ../../desktop/engine/mac-{arm64,x64}/ffmpeg -output "$APP/Contents/Resources/ffmpeg"
cp ../../desktop/engine/mac-x64/NOTICE.txt "$APP/Contents/Resources/ffmpeg-NOTICE.txt"
codesign --force --sign - "$APP/Contents/Resources/ffmpeg"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
lipo -archs "$APP/Contents/MacOS/Nimbus"

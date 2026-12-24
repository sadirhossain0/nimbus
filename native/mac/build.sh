#!/usr/bin/env bash
# Builds "Nimbus Preview.app" for both kinds of Mac into native/mac/build.  ./build.sh [--features demo]
# ARCHS=x86_64 builds for one kind only.
set -euo pipefail
cd "$(dirname "$0")"
# With NIMBUS_RELEASE it's Nimbus itself, in the current app's place. VERSION is its number.
NAME="Nimbus Preview"; [ -z "${NIMBUS_RELEASE:-}" ] || NAME="Nimbus"
APP="build/$NAME.app"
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
if [ -n "${NIMBUS_RELEASE:-}" ]; then
  plutil -replace CFBundleIdentifier -string app.nimbus.desktop "$APP/Contents/Info.plist"
  plutil -replace CFBundleName -string "$NAME" "$APP/Contents/Info.plist"
  for k in CFBundleShortVersionString CFBundleVersion; do plutil -replace $k -string "${VERSION:?}" "$APP/Contents/Info.plist"; done
fi
for s in 16 32 128 256 512; do
  sips -z $s $s logo/logo-light.png --out "build/icon.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) logo/logo-light.png --out "build/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns build/icon.iconset -o "$APP/Contents/Resources/AppIcon.icns"
cp logo/logo-{light,dark}.png "$APP/Contents/Resources/"
# From macOS 26 on the system draws the icon itself: light, dark, clear or in the person's colour. Only Xcode 26 and newer can prepare that.
xcode=$(ls -d /Applications/Xcode_26*.app /Applications/Xcode.app 2>/dev/null | head -1 || true)
if [ "$(DEVELOPER_DIR="$xcode" xcrun actool --version 2>/dev/null | grep -A1 short-bundle-version | grep -oE '[0-9]+' | head -1)" -ge 26 ] 2>/dev/null; then
  mkdir -p build/car
  DEVELOPER_DIR="$xcode" xcrun actool AppIcon.icon --compile build/car --app-icon AppIcon --include-all-app-icons --output-partial-info-plist build/icon.plist --output-format human-readable-text \
    --notices --warnings --errors --enable-on-demand-resources NO --development-region en --target-device mac --platform macosx --minimum-deployment-target 26.0
  cp build/car/Assets.car "$APP/Contents/Resources/"
  DEVELOPER_DIR="$xcode" xcrun assetutil --info build/car/Assets.car | grep -E '"(Name|Appearance|AssetType)"' | sort | uniq -c | head -40
else
  echo "No Xcode 26 here: macOS 26 and newer will show the plain icon."
fi
# The converter for films a Mac can't play: a program of its own, beside the app's parts.
node ../../desktop/fetch-engine.cjs mac-arm64 mac-x64
lipo -create ../../desktop/engine/mac-{arm64,x64}/ffmpeg -output "$APP/Contents/Resources/ffmpeg"
cp ../../desktop/engine/mac-x64/NOTICE.txt "$APP/Contents/Resources/ffmpeg-NOTICE.txt"
codesign --force --sign - "$APP/Contents/Resources/ffmpeg"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
lipo -archs "$APP/Contents/MacOS/Nimbus"

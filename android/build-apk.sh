#!/usr/bin/env bash
# Builds android/nimbus.apk: the web app bundled inside a small native Android shell.
# "build-apk.sh tv" builds android/nimbus-tv.apk instead: Nimbus TV (phones, tablets, Android TV),
# signed with the same key.
#
# Needs: Node 18+, a JDK (17 or newer), and the Android SDK with
#   platforms;android-34 and build-tools;35.0.0   (sdkmanager can install both)
# Point ANDROID_HOME at the SDK if it isn't in /opt/android-sdk or ~/Android/Sdk.
#
# The first run creates nimbus-release.jks (your signing key). KEEP IT: Android only
# installs an update over the existing app when it's signed with the same key.
set -euo pipefail
cd "$(dirname "$0")"

FLAVOR="${1:-${FLAVOR:-nimbus}}"
if [ "$FLAVOR" = "tv" ]; then
  MANIFEST=AndroidManifest.tv.xml; RES=res-tv; DIST=../dist-tv; OUT=nimbus-tv.apk; B=build-tv
  WEB_BUILD="npx tsc --noEmit && npx vite build --config vite.tv.config.ts"
else
  MANIFEST=AndroidManifest.xml; RES=res; DIST=../dist; OUT=nimbus.apk; B=build
  WEB_BUILD="npm run build"
fi

# Version comes from package.json: 1.2.3 -> versionCode 10203 (must grow with every update).
VERSION_NAME="$(node -p "require('../package.json').version")"
VERSION_CODE="$(node -p "const [a,b,c]=require('../package.json').version.split('.').map(Number); a*10000+b*100+c")"

for d in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" /opt/android-sdk "$HOME/Android/Sdk"; do
  if [ -n "$d" ] && [ -d "$d/build-tools/35.0.0" ]; then SDK="$d"; break; fi
done
: "${SDK:?Android SDK not found. Set ANDROID_HOME.}"
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-34/android.jar"

echo "1/6 Building the web app ($FLAVOR)"
(cd .. && eval "$WEB_BUILD")

echo "2/6 Packaging resources and the app files"
rm -rf "$B"
mkdir -p "$B/classes" "$B/dex" "$B/assets" "$B/gen" "$B/libs"
cp -r "$DIST" "$B/assets/www"
"$BT/aapt2" compile --dir "$RES" -o "$B/res.zip"
LIB_RES=()
EXTRA_PKGS=""
LIB_JARS=()
SRC_DIRS=(src)
if [ "$FLAVOR" = "tv" ]; then
  # Nimbus TV's native player: Media3 ExoPlayer and the AndroidX pieces it needs.
  ./fetch-libs.sh
  for f in libs-tv/*; do
    name="$(basename "$f")"; name="${name%.*}"
    case "$f" in
      *.jar) LIB_JARS+=("$f") ;;
      *.aar)
        d="$B/libs/$name"; mkdir -p "$d"; unzip -q -o "$f" -d "$d"
        [ -f "$d/classes.jar" ] && LIB_JARS+=("$d/classes.jar")
        if [ -d "$d/res" ] && [ -n "$(ls -A "$d/res")" ]; then
          "$BT/aapt2" compile --dir "$d/res" -o "$B/libs/$name-res.zip"
          LIB_RES+=("$B/libs/$name-res.zip")
          pkg="$(sed -n 's/.*package="\([^"]*\)".*/\1/p' "$d/AndroidManifest.xml" | head -1)"
          EXTRA_PKGS="${EXTRA_PKGS:+$EXTRA_PKGS:}$pkg"
        fi ;;
    esac
  done
  SRC_DIRS+=(src-tv)
fi
"$BT/aapt2" link -o "$B/unsigned.apk" -I "$JAR" --manifest "$MANIFEST" -A "$B/assets" "$B/res.zip" "${LIB_RES[@]}" \
  --auto-add-overlay ${EXTRA_PKGS:+--extra-packages "$EXTRA_PKGS" --java "$B/gen"} \
  --min-sdk-version 24 --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME"

echo "3/6 Compiling Java"
CP="$BT/core-lambda-stubs.jar"
for j in "${LIB_JARS[@]}"; do CP="$CP:$j"; done
javac -nowarn -Xlint:none -source 8 -target 8 -bootclasspath "$JAR" -classpath "$CP" \
  -d "$B/classes" $(find "${SRC_DIRS[@]}" "$B/gen" -name '*.java')

echo "4/6 Converting to Android bytecode"
"$BT/d8" --release --min-api 24 --lib "$JAR" --output "$B/dex" $(find "$B/classes" -name '*.class') "${LIB_JARS[@]}"
(cd "$B/dex" && zip -q ../unsigned.apk classes*.dex)

echo "5/6 Aligning"
"$BT/zipalign" -p -f 4 "$B/unsigned.apk" "$B/aligned.apk"

echo "6/6 Signing"
if [ -n "${ANDROID_KEYSTORE_BASE64:-}" ]; then
  # GitHub Actions: the signing key comes from repository secrets.
  echo "$ANDROID_KEYSTORE_BASE64" | base64 -d > nimbus-release.jks
  printf 'storePassword=%s\nkeyAlias=nimbus\n' "$ANDROID_KEYSTORE_PASSWORD" > keystore.properties
fi
if [ ! -f nimbus-release.jks ]; then
  PASS="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
  keytool -genkeypair -keystore nimbus-release.jks -alias nimbus -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "CN=Nimbus, O=Personal" >/dev/null 2>&1
  printf 'storePassword=%s\nkeyAlias=nimbus\n' "$PASS" > keystore.properties
  echo "   Created nimbus-release.jks and keystore.properties. Back them up!"
fi
PASS="$(sed -n 's/^storePassword=//p' keystore.properties)"
"$BT/apksigner" sign --ks nimbus-release.jks --ks-key-alias nimbus --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "$OUT" "$B/aligned.apk"
"$BT/apksigner" verify "$OUT"
echo "Done: android/$OUT v$VERSION_NAME (code $VERSION_CODE, $(du -h "$OUT" | cut -f1))"

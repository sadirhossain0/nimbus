#!/usr/bin/env bash
# Builds android/nimbus.apk: the web app bundled inside a small native Android shell.
#
# Needs: Node 18+, a JDK (17 or newer), and the Android SDK with
#   platforms;android-34 and build-tools;35.0.0   (sdkmanager can install both)
# Point ANDROID_HOME at the SDK if it isn't in /opt/android-sdk or ~/Android/Sdk.
#
# The first run creates nimbus-release.jks (your signing key). KEEP IT: Android only
# installs an update over the existing app when it's signed with the same key.
# NIMBUS_DEBUGGABLE=1 makes a build for the emulator tests only: its page can be inspected, and it
# comes without the search engines.
set -euo pipefail
cd "$(dirname "$0")"

# Version comes from package.json: 1.2.3 -> versionCode 10203 (must grow with every update).
VERSION_NAME="$(node -p "require('../package.json').version")"
VERSION_CODE="$(node -p "const [a,b,c]=require('../package.json').version.split('.').map(Number); a*10000+b*100+c")"

for d in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" /opt/android-sdk "$HOME/Android/Sdk"; do
  if [ -n "$d" ] && [ -d "$d/build-tools/35.0.0" ]; then SDK="$d"; break; fi
done
: "${SDK:?Android SDK not found. Set ANDROID_HOME.}"
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-34/android.jar"

echo "1/6 Building the web app"
(cd .. && npm run build)

echo "2/6 Packaging resources and the app files"
rm -rf build
mkdir -p build/classes build/dex build/assets
cp -r ../dist build/assets/www
# Photo search, people in photos and reading text come inside the app (about 200 MB).
[ -n "${NIMBUS_DEBUGGABLE:-}" ] || node ../scripts/engines.cjs build/assets/www
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -o build/unsigned.apk -I "$JAR" --manifest AndroidManifest.xml -A build/assets build/res.zip \
  --min-sdk-version 24 --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  ${NIMBUS_DEBUGGABLE:+--debug-mode}

echo "3/6 Compiling Java"
javac -nowarn -Xlint:none -source 8 -target 8 -bootclasspath "$JAR" -classpath "$BT/core-lambda-stubs.jar" \
  -d build/classes $(find src -name '*.java')

echo "4/6 Converting to Android bytecode"
"$BT/d8" --release --min-api 24 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
(cd build/dex && zip -q ../unsigned.apk classes.dex)

echo "5/6 Aligning"
"$BT/zipalign" -p -f 4 build/unsigned.apk build/aligned.apk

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
  --out nimbus.apk build/aligned.apk
"$BT/apksigner" verify nimbus.apk
echo "Done: android/nimbus.apk v$VERSION_NAME (code $VERSION_CODE, $(du -h nimbus.apk | cut -f1))"

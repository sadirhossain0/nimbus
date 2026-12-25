# Developing Nimbus

## Build and run
```bash
npm install
npm run dev      # local dev server
npm run build    # production build in dist/
```
To rename the app, edit `src/config.ts`, `public/manifest.webmanifest` and the `<title>` in `index.html`
(and `android:label` in `android/AndroidManifest.xml` for the APK).

**Building the APK** needs a JDK (17+) and the Android SDK with `platforms;android-34` and
`build-tools;35.0.0` (install them with Android Studio's SDK Manager or `sdkmanager`). Then:
```bash
ANDROID_HOME=/path/to/Android/Sdk android/build-apk.sh
```
It builds the web app, packs it into `android/nimbus.apk` with the small native shell in
`android/src/` (file picker, Downloads, Share menu, fingerprint, full-screen video) and
signs it. The first run creates the signing key; the version comes from `package.json`.

```
src/
  core/            storage engine (no UI)
    telegramBackend.ts   Telegram: chunked upload with resume, range downloads, captions
    demoBackend.ts       demo storage in the browser
    transfers.ts         upload queue, splitting, SHA-256, resume, history
    reader.ts            byte-range reads across split parts, with a cache
    stream.ts            service-worker bridge for streaming and downloads
    library.ts           sync, folders, move/copy/rename/trash
    archive.ts           ZIP/RAR reading and ZIP creation
    security.ts          PIN and fingerprint lock
  ui/              screens, viewers, players
public/sw.js       service worker: streaming, downloads, offline shell, share target
```

## Publishing a new version

1. Raise `"version"` in `package.json` (e.g. `1.3.0`), write what's new under a `**Nimbus <version>**`
   heading in `RELEASE_NOTES.md` (the release text and the app's *What's new* come from it) and commit.
   If anything in `desktop/` or the Android app or its icons changed since the last release, raise the native
   level too (`nativeLevel` in `package.json`, `NATIVE_LEVEL` in `main.js` and `MainActivity.java`, all the same).
   Otherwise installed apps fetch only the new screens and never get that change.
2. Push the commit (or merge it into `main`).
3. The **Release** workflow notices the new version, builds Windows, Mac and Linux installers and, if the Android signing secrets
   are set, the APK, then publishes them as release `v1.3.0`. All installed apps then see it.

For the APK, add two repository secrets once (Settings → Secrets and variables → Actions):
`ANDROID_KEYSTORE_BASE64` (output of `base64 -w0 android/nimbus-release.jks`) and
`ANDROID_KEYSTORE_PASSWORD` (the `storePassword` in `android/keystore.properties`). They must be
from the same key as your installed APK, or Android refuses the update.

To build a Telegram API key into the APK, the installers and the web app, so people sign in with
just their phone number, add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` too (from
[my.telegram.org](https://my.telegram.org)). Anyone with the installer can read them out of it.
Without them, the app asks each person for their own key once.

To stop Macs asking for the password after each update, sign the Mac app with your own free
signing key. Make it once on a Mac:

1. Open **Keychain Access**, then **Keychain Access → Certificate Assistant → Create a Certificate…**.
   Name: `Nimbus Signing`, Identity Type: **Self Signed Root**, Certificate Type: **Code Signing**.
   Click Create.
2. In **My Certificates**, right-click **Nimbus Signing** → **Export…**, save as `nimbus-signing.p12`
   and choose a password.
3. In Terminal: `base64 -i nimbus-signing.p12 | pbcopy`, then add the repository secrets
   `MAC_CERT_P12` (paste) and `MAC_CERT_PASSWORD` (the password from step 2), in **both** the nimbus
   and nimbus-tv repositories.
4. Keep `nimbus-signing.p12` somewhere safe and use the same key for every release. A new key makes
   Macs ask once more. The first update signed with the key asks once too: choose **Always Allow**.

Without these secrets the Mac app is signed ad-hoc, as before. Either way it's not an Apple Developer
ID, so the first launch still needs right-click → Open.

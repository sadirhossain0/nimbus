# Native apps

Nimbus and Nimbus TV written for each system in its own language. **Work in progress: nothing here is
in a release yet.** The apps people use are still the ones in `src/`, `desktop/` and `android/`.

| Part | Language | State |
| --- | --- | --- |
| `core/` | Rust | file format, vault, sign-in, and storing and reading files in Telegram, and the calls for the first apps |
| `android/` | Kotlin (Compose) | first version: sign in, browse, open, upload. Not made for TVs yet |
| `mac/` | Swift (SwiftUI) | the same |
| `windows/` | C# (WPF) | the same |
| `linux/` | Rust (GTK 4) | the same |

LG TVs and the website only run web apps, so the TypeScript app stays and both must read the same files.

## The engine (`core/`)
Everything that isn't a screen belongs here, so it is written and tested once. Apps call it with JSON
text through two C functions (`core/include/nimbus_core.h`; Kotlin goes through `jni_bridge.rs`).
`smoke/` calls it from Kotlin, Swift and C# on the systems they're for.

```bash
cd native/core
cargo test --features demo   # demo: a made-up account that works without Telegram
```

The expected answers in `core/tests/vectors` come from the TypeScript app. When its format changes,
`npm test` fails until they're made again and the engine follows:

```bash
UPDATE_VECTORS=1 npm test
```

## The apps
Each is only screens: calls wait for their answer, so apps make them on another thread and ask for
`progress` meanwhile. They're called "Nimbus Preview", install beside the real Nimbus and keep their own
sign-in, but **they work on your real files in Telegram**.

`.github/workflows/native-apps.yml` builds all four, runs them on a made-up account (`--features demo`)
with a picture of each screen, and leaves test versions to install under the run's Artifacts.

## Before a native app may replace a current one
- Sign-in, vault, settings, saved library, watch progress and downloads carry over on update.
- Same Android package name and signing key, and the file names the update check looks for.
- The Telegram API ID and hash come from repository secrets, as now.
- Android TV and the TV app work fully with a remote.
- Native versions of: the video player and subtitles, photo search and faces, text in pictures,
  the scanner, PDF and archive viewing. Or a decision to leave one out.

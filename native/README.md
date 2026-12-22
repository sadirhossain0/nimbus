# Native apps

Nimbus and Nimbus TV written for each system in its own language. **Work in progress: nothing here is
in a release yet.** The apps people use are still the ones in `src/`, `desktop/` and `android/`.

| Part | Language | State |
| --- | --- | --- |
| `core/` | Rust | file format, vault, sign-in, and storing and reading files in Telegram, and the calls for the first apps |
| Android and Android TV | Kotlin | not started |
| Mac | Swift | not started |
| Windows | C# | not started |
| Linux | Rust | not started |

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

## Before a native app may replace a current one
- Sign-in, vault, settings, saved library, watch progress and downloads carry over on update.
- Same Android package name and signing key, and the file names the update check looks for.
- The Telegram API ID and hash come from repository secrets, as now.
- Android TV and the TV app work fully with a remote.
- Native versions of: the video player and subtitles, photo search and faces, text in pictures,
  the scanner, PDF and archive viewing. Or a decision to leave one out.

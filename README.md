<div align="center">

<img src="public/icon.svg" width="88" alt="">

# Nimbus

**Your Telegram, as a personal cloud drive.**

Files, photos and videos stored in a private channel on your own Telegram account.
Free and unlimited, with no server in between.

[![Latest release](https://img.shields.io/github/v/release/sadirhossain0/nimbus?label=release&color=4f7cff)](https://github.com/sadirhossain0/nimbus/releases/latest)
[![Platforms](https://img.shields.io/badge/Android%20·%20Windows%20·%20Mac%20·%20Linux%20·%20Web-555)](#download)

[Website](https://sadirhossain0.github.io/) · [Download](https://github.com/sadirhossain0/nimbus/releases/latest) · [Open in browser](https://sadirhossain0.github.io/nimbus/) · [Guide](docs/guide.md)

<br>

<img src="docs/screenshots/desktop.webp" alt="Nimbus on a computer: photos grouped by day">

</div>

## Features

- **Files of any size.** Uploads resume after interruptions; files over Telegram's limit are split and joined again for you.
- **Photos and video.** A timeline, places on a map, on-device search by what's in a photo, and a player that streams without downloading first.
- **Private vault.** Files encrypted on your device before upload, with a recovery key.
- **Works offline.** Keep any file on the device; the app opens without internet.
- **Backups.** Camera roll and folder backup with version history, and a second copy of everything on another Telegram account or an external drive.
- **Scan and import.** Turn photos of pages into a PDF, or bring your library over from Google Photos.
- **Shares and links.** Shared spaces, upload links and album links, all inside Telegram.

## Download

| Platform | Get it |
|---|---|
| Android | `Nimbus-<version>.apk` from the [latest release](https://github.com/sadirhossain0/nimbus/releases/latest) |
| Windows | `Nimbus-Setup-<version>.exe` |
| Mac | `Nimbus-<version>-mac-arm64.dmg` (Apple Silicon) or `-mac-x64.dmg` (Intel) |
| Linux | `.deb` or `.AppImage` |
| Web | [sadirhossain0.github.io/nimbus](https://sadirhossain0.github.io/nimbus/) |

In the apps, sign in with just your phone number. The web version asks once for a free Telegram API key
(about two minutes at [my.telegram.org](https://my.telegram.org)). Your first sign-in creates a private channel, **Nimbus Cloud**, where everything is kept.
Install notes for each platform are in the [guide](docs/guide.md).

## How it works

Nimbus talks to Telegram directly from your device. Each file is a message in your private channel, with a small caption that holds its folder, tags and checksum.
Any device signed in to the same account sees the same library. Your login stays on your device, and you can end it anytime in Telegram → Settings → Devices.

## More

- [Guide](docs/guide.md): every feature, install notes and limits
- [Developing](docs/developing.md): building, the APK, and publishing releases
- [Release notes](RELEASE_NOTES.md)
- [Nimbus TV](https://github.com/sadirhossain0/nimbus-tv): your movies and shows from the same Telegram storage

<sub>Nimbus isn't made by or affiliated with Telegram. Only store files you have the right to store.</sub>

#!/usr/bin/env bash
# The published AppImage of the current app, with this checkout's shell (desktop/*.js) in it: what its next version does.  next-appimage.sh OLD.AppImage OUT.AppImage
set -euo pipefail
shell="$(cd "$(dirname "$0")/../../desktop" && pwd)"
at="$(mktemp -d)"; trap 'rm -rf "$at"' EXIT
cp "$1" "$at/old"; chmod +x "$at/old"
(cd "$at" && ./old --appimage-extract > /dev/null)
asar() { npx --yes @electron/asar@4 "$@"; }
asar extract "$at/squashfs-root/resources/app.asar" "$at/app"
# Also the files that are new since then, by the app's own list.
for f in "$shell"/*.js; do n="$(basename "$f")"; if [ -f "$at/app/$n" ] || grep -q "^ *\"$n\",\?$" "$shell/package.json"; then cp "$f" "$at/app/"; fi; done
asar pack "$at/app" "$at/squashfs-root/resources/app.asar"
head -c "$("$at/old" --appimage-offset)" "$at/old" > "$2"
# (The part that starts it reads only this kind.)
mksquashfs "$at/squashfs-root" "$at/packed" -root-owned -noappend -quiet -no-progress -comp gzip > /dev/null
cat "$at/packed" >> "$2"
chmod +x "$2"

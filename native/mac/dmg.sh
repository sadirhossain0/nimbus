#!/usr/bin/env bash
# Puts the app on a disk image, beside a link to Applications, of Nimbus and of Nimbus TV:  dmg.sh "build/NAME.app" OUT.dmg
# Then opens it as someone would, and looks whether the app is whole.
set -euo pipefail
app="$1" out="$2" name="$(basename "$1" .app)"
at="$(mktemp -d)"
ditto "$app" "$at/disk/$name.app"
ln -s /Applications "$at/disk/Applications"
rm -f "$out"
# Now and then the Mac itself still has a hand on the new image.
for n in 1 2 3; do
  hdiutil create -quiet -volname "$name" -srcfolder "$at/disk" -fs HFS+ -format UDZO -ov "$out" && break
  [ $n != 3 ] || exit 1
  sleep 5
done
mkdir "$at/open"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$at/open" "$out"
codesign --verify --strict "$at/open/$name.app"
[ "$(readlink "$at/open/Applications")" = /Applications ]
for n in 1 2 3; do hdiutil detach -quiet "$at/open" && break; sleep 3; done
rm -rf "$at/disk"
ls -l "$out"

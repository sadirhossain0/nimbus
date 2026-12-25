#!/usr/bin/env bash
# Makes the package for Debian and Ubuntu, of Nimbus and of Nimbus TV:
#   deb.sh PROGRAM COMMAND ID NAME VERSION "WHAT IT IS" CATEGORIES PICTURES OUT.deb
# PACKAGE is its name for the system, if that isn't COMMAND. PICTURES is the folder with icon-light.svg and icon-light.png.
set -euo pipefail
program="$1" command="$2" id="$3" name="$4" version="$5" about="$6" categories="$7" pictures="$8" out="$9"
at="$(mktemp -d)"; trap 'rm -rf "$at"' EXIT
root="$at/$command"
install -Dm755 "$program" "$root/usr/bin/$command"
strip --strip-unneeded "$root/usr/bin/$command"
install -Dm644 "$pictures/icon-light.svg" "$root/usr/share/icons/hicolor/scalable/apps/$id.svg"
install -Dm644 "$pictures/icon-light.png" "$root/usr/share/icons/hicolor/512x512/apps/$id.png"
mkdir -p "$root/usr/share/applications" "$root/DEBIAN" "$at/debian"
cat > "$root/usr/share/applications/$id.desktop" <<D
[Desktop Entry]
Type=Application
Name=$name
Comment=$about
Exec=$command
Icon=$id
Categories=$categories
StartupNotify=true
StartupWMClass=$id
D
# What it's linked to says which packages it needs; what plays films is only looked for while it runs.
echo "Source: $command" > "$at/debian/control"
needs="$(cd "$at" && dpkg-shlibdeps --ignore-missing-info -O "$command/usr/bin/$command" 2>/dev/null | sed -n 's/^shlibs:Depends=//p')"
[ -n "$needs" ] || { echo "Couldn't find out what it needs"; exit 1; }
cat > "$root/DEBIAN/control" <<D
Package: ${PACKAGE:-$command}
Version: $version
Architecture: $(dpkg --print-architecture)
Maintainer: Nimbus <noreply@users.noreply.github.com>
Section: utils
Priority: optional
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: $needs, adwaita-icon-theme, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good, gstreamer1.0-libav
Recommends: gstreamer1.0-plugins-bad, gnome-keyring | kwalletmanager
Description: $about
D
dpkg-deb --root-owner-group --build "$root" "$out" >/dev/null
dpkg-deb --info "$out" | grep -E "Version|Depends|Installed"

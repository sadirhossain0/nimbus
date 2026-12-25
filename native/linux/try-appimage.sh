#!/usr/bin/env bash
# Starts the AppImage on systems that have only what every desktop has (a screen, letters, the list of file types, drivers):  try-appimage.sh APP.AppImage
set -euo pipefail
file="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
try() {
  docker run --rm -v "$file:/app.AppImage:ro" -e "GET=$2" "$1" bash -euc '
    eval "$GET" > /dev/null 2>&1
    useradd -m someone
    code=0
    # As the app before this one starts it, with its own libraries first: these cannot be used, so the new one has to leave them alone.
    old=/tmp/.mount_Nimbus/usr/lib; mkdir -p $old; for l in libgtk-4.so.1 libglib-2.0.so.0 libadwaita-1.so.0; do echo no > $old/$l; done; chmod -R a+rX /tmp/.mount_Nimbus
    # A container has no FUSE, so it unpacks itself first.
    su someone -c "cd; APPIMAGE_EXTRACT_AND_RUN=1 timeout 25 dbus-run-session -- xvfb-run -a env LD_LIBRARY_PATH=$old: APPDIR=/tmp/.mount_Nimbus /app.AppImage --no-sandbox" > /tmp/out.txt 2>&1 || code=$?
    grep -v "^$" /tmp/out.txt | head -20 || true
    if [ $code != 124 ]; then echo "It ended by itself, with $code"; exit 1; fi
    if grep -iE "error while loading|cannot open shared|undefined symbol|failed to load (module|icon)|critical" /tmp/out.txt; then exit 1; fi
  '
  echo "It starts on $1"
}
try ubuntu:24.04 'export DEBIAN_FRONTEND=noninteractive; apt-get update; apt-get install -y --no-install-recommends xvfb xauth dbus fonts-dejavu-core shared-mime-info libgl1 libegl1 libgles2 libgbm1 libwayland-client0 libwayland-egl1 libx11-xcb1 libasound2t64 libfontconfig1 libfreetype6'
try fedora:43 'dnf install -y xorg-x11-server-Xvfb xorg-x11-xauth dbus-daemon dejavu-sans-fonts shared-mime-info libglvnd-glx libglvnd-egl libglvnd-gles mesa-libgbm mesa-libEGL mesa-libGL mesa-dri-drivers libwayland-client libwayland-egl libX11-xcb alsa-lib fontconfig freetype libstdc++ util-linux'

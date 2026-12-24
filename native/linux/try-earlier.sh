#!/bin/bash
# The real Electron keeps a made-up sign-in in a new keyring; the app's own code has to open it.
#   dbus-run-session -- ./try-earlier.sh path/to/electron
set -euo pipefail
cd "$(dirname "$0")"

cargo test --locked --features demo --no-run
own="$(mktemp -d)"
trap 'rm -rf "$own"' EXIT
export XDG_CONFIG_HOME="$own/config" XDG_DATA_HOME="$own/data" XDG_CACHE_HOME="$own/cache" XDG_CURRENT_DESKTOP=GNOME
mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
echo -n made-up | gnome-keyring-daemon --unlock --components=secrets >/dev/null
timeout 60 xvfb-run -a "$1" --no-sandbox --password-store=gnome-libsecret ../smoke/earlier "--out=$XDG_CONFIG_HOME/Nimbus"
timeout 120 cargo test --locked --features demo takes_over -- --ignored --exact engine::tests::takes_over | tee "$own/said"
grep -q "1 passed" "$own/said"

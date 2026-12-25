#!/bin/bash
# The real Electron keeps a made-up sign-in in a new keyring, then in a new KWallet; the app's own code has to open it.
#   ./try-earlier.sh path/to/electron ["Nimbus TV" path/to/its/native/linux]
set -euo pipefail
ELECTRON="$(realpath "$1")" NAME="${2:-Nimbus}" SMOKE="$(realpath "$(dirname "$0")/../smoke/earlier")"
export ELECTRON NAME SMOKE
[ "$NAME" != "Nimbus TV" ] || export NIMBUS_FLAVOR=tv
cd "${3:-$(dirname "$0")}"

cargo test --locked --features demo --no-run
try() {
  own="$(mktemp -d)"
  export own XDG_CONFIG_HOME="$own/config" XDG_DATA_HOME="$own/data" XDG_CACHE_HOME="$own/cache"
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
  timeout 240 xvfb-run -a dbus-run-session -- bash -euo pipefail -c "$1"'
    timeout 60 "$ELECTRON" --no-sandbox $STORE "$SMOKE" "--out=$XDG_CONFIG_HOME/$NAME" | tee "$own/kept"
    grep -q "kept with $KEPT" "$own/kept"
    timeout 120 cargo test --locked --features demo takes_over -- --ignored --exact engine::tests::takes_over | tee "$own/said"
    grep -q "1 passed" "$own/said"'
  rm -rf "$own"
}
export XDG_CURRENT_DESKTOP=GNOME STORE=--password-store=gnome-libsecret KEPT=gnome_libsecret
try 'echo -n made-up | gnome-keyring-daemon --unlock --components=secrets > /dev/null'
export XDG_CURRENT_DESKTOP=KDE KDE_SESSION_VERSION=5 STORE= KEPT=kwallet5
# Opened the way signing in to the computer does it, with 56 bytes made of the password: otherwise it asks on the screen.
try '
    printf "[Wallet]\nEnabled=true\nFirst Use=false\nPrompt on Open=false\nDefault Wallet=kdewallet\n" > "$XDG_CONFIG_HOME/kwalletrc"
    kwalletd5 2> /dev/null &
    for _ in $(seq 20); do gdbus introspect --session -d org.kde.kwalletd5 -o /modules/kwalletd5 > /dev/null 2>&1 && break; sleep 0.5; done
    gdbus call --session -d org.kde.kwalletd5 -o /modules/kwalletd5 -m org.kde.KWallet.pamOpen kdewallet "[byte 7$(printf ", 7%.0s" $(seq 55))]" 0'

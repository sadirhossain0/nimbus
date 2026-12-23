#!/usr/bin/env bash
# Goes through the demo account with a real keyboard and mouse on a virtual screen, and saves pictures.
#   cargo build --features demo && ./walk.sh target/debug/nimbus-linux FOLDER
# Needs xvfb, xdotool, imagemagick and dbus.
set -euo pipefail
if [ -z "${WALKING:-}" ]; then export WALKING=1; exec xvfb-run -a -s "-screen 0 820x620x24" dbus-run-session bash "$0" "$@"; fi
mkdir -p "$2"; OUT="$(cd "$2" && pwd)"
export GSK_RENDERER=cairo XDG_CACHE_HOME="$OUT/cache"
OPENED="$XDG_CACHE_HOME/app.nimbus.cloud.Preview/open"
"$1" --demo > "$OUT/log.txt" 2>&1 & APP=$!
trap 'kill $APP 2>/dev/null || true' EXIT
shot() { sleep 1.2; import -window root "$OUT/$1.png"; }
until W=$(xdotool search --onlyvisible --name "Nimbus Preview" | head -1) && [ -n "$W" ]; do sleep 0.3; kill -0 $APP; done
xdotool windowmove "$W" 0 0 windowsize "$W" 820 620; sleep 1; xdotool windowfocus "$W"
shot 1-sign-in
xdotool type "+1 555 0100"; xdotool key Return; sleep 1.2
xdotool type "9"; xdotool key Return; shot 2-wrong-code
xdotool key Return; sleep 0.8; xdotool key ctrl+a; xdotool type "12345"; xdotool key Return; sleep 2
shot 3-files
# Welcome.txt, the last row: opening it fetches it.
xdotool mousemove 400 1000 mousemove 400 363 click 1; sleep 2
grep -q "demo account" "$OPENED"/*/Welcome.txt || { shot failed; echo "Welcome.txt wasn't opened"; exit 1; }
kill -0 $APP
echo "All screens done"

#!/usr/bin/env bash
# Goes through the demo account with a real keyboard and mouse on a virtual screen, and saves pictures, in light and dark.
#   cargo build --features demo && ./walk.sh target/debug/nimbus-linux FOLDER
# Needs xvfb, xdotool, imagemagick and dbus. The window's title says where it is.
set -euo pipefail; ALL=()
if [ -z "${WALKING:-}" ]; then
  # Seventeen parts, each with a computer of its own, so it's done sooner. Eight at once: with more, a small machine can't keep up with the typing.
  for LOOK in light dark; do for HALF in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17; do LOOK=$LOOK HALF=$HALF WALKING=1 xvfb-run -a -s "-screen 0 1080x720x24" dbus-run-session bash "$0" "$@" & ALL+=($!); sleep 1.5; while [ $(jobs -rp | wc -l) -ge 8 ]; do sleep 0.5; done; done; done
  for P in "${ALL[@]}"; do wait "$P" || BAD=1; done
  exit ${BAD:-0}
fi
mkdir -p "$2"; OUT="$(cd "$2" && pwd)"; HOME_DIR=$(mktemp -d /tmp/XXXXXXXXXX) # no two begin alike, or GTK completes them wrongly
export GSK_RENDERER=cairo XDG_CACHE_HOME="$HOME_DIR/cache" XDG_CONFIG_HOME="$HOME_DIR/config" ADW_DEBUG_COLOR_SCHEME="prefer-$LOOK"
mkdir -p "$HOME_DIR/config/app.nimbus.cloud.Preview"
# The third part is someone who just updated, and there's a newer version already.
[ $HALF = 3 ] && LIKES='{"seen":"0.9.0"}' || LIKES='{"autoUpdate":false}'
# The ninth part is someone with a PIN: 2580.
[ $HALF = 9 ] && LIKES=$(python3 -c 'import hashlib,json; print(json.dumps({"autoUpdate": False, "lockOnOpen": True, "protect": True, "pin": {"salt": "ab", "hash": hashlib.pbkdf2_hmac("sha256", b"2580", b"ab", 150000).hex()}}))')
# The eleventh part is someone whose app keeps running with its window closed.
[ $HALF = 11 ] && LIKES='{"autoUpdate":false,"keepRunning":true}'
# The seventeenth part is someone who likes the dashboard.
[ $HALF = 17 ] && LIKES='{"autoUpdate":false,"layout":"dashboard"}'
echo "$LIKES" > "$HOME_DIR/config/app.nimbus.cloud.Preview/settings.json"
# The tenth part has a folder to back up, and a drive.
export NIMBUS_PICK="$HOME_DIR/Papers:$HOME_DIR/Drive"; mkdir -p "$HOME_DIR/Papers/Letters" "$HOME_DIR/Drive"
echo "Dear Sam" > "$HOME_DIR/Papers/Letters/Sam.txt"; echo "1 kg apples" > "$HOME_DIR/Papers/Shopping.txt"
# Parts of it crashed once and never again: where Linux may leave a core file and there's a debugger, it says where it was.
PROGRAM="$1"; ulimit -c unlimited 2>/dev/null || true
"$1" --demo > "$OUT/log-$LOOK-$HALF.txt" 2>&1 & APP=$!
crashed() { local C; C=$(ls /tmp/core.nimbus-linux.$APP 2>/dev/null) && command -v gdb >/dev/null && gdb -q -batch -ex "set debuginfod enabled off" -ex bt -ex "thread apply all bt 30" "$PROGRAM" "$C" 2>&1 | head -400; }
trap 'crashed || true; kill $APP 2>/dev/null || true; rm -rf "$HOME_DIR"' EXIT
gone() { local C=0; wait $APP || C=$?; echo "FAILED: the app ended by itself ($C) before \"$1\" ($LOOK, half $HALF)"; tail -20 "$OUT/log-$LOOK-$HALF.txt"; exit 1; }
shot() { sleep 1.3; import -window root "$OUT/$LOOK-$1.png"; }
at() { for _ in $(seq 40); do xdotool search --onlyvisible --name "^$1" >/dev/null 2>&1 && return; kill -0 $APP 2>/dev/null || gone "$1"; sleep 0.25; done; shot failed-$HALF; echo "FAILED: never got to \"$1\""; exit 1; }
key() { xdotool key "$@"; sleep 0.8; }
at "Nimbus Preview"; W=$(xdotool search --onlyvisible --name "^Nimbus Preview" | head -1)
xdotool windowmove "$W" 0 0 windowsize "$W" 1080 720; sleep 1; xdotool windowfocus "$W"
if [ $HALF = 1 ]; then shot 1-sign-in; fi
if [ $HALF = 3 ]; then key Tab Tab Return; shot 27-qr; key Return; fi
xdotool type "+1 555 0100"; key Return; sleep 0.6
if [ $HALF = 1 ]; then xdotool type "9"; key Return; shot 2-wrong-code; key Return; key ctrl+a; fi
xdotool type "12345"; key Return
if [ $HALF = 9 ]; then at "Nimbus is locked"; xdotool type "1111"; key Return; sleep 1; shot 110-pin-wrong; xdotool type "2580"; key Return; fi
at "Home"
if [ $HALF = 4 ]; then
# One photo: turned, the next one, cropped, adjusted, saved, a slideshow, and back.
shot 50-memories; xdotool mousemove 360 130 click 1; at "Camera"; sleep 1
xdotool mousemove 330 180 click --repeat 2 --delay 80 1; at "IMG"; sleep 1; shot 51-photo
key r; shot 52-turned; key r r r; sleep 1; key Right; shot 53-next; key Left
key e; sleep 2; xdotool mousemove 289 65 mousedown 1 mousemove 340 90 mousemove 400 140; sleep 0.4; xdotool mouseup 1; shot 54-crop
xdotool mousemove 527 569 click 1; shot 55-square; xdotool mousemove 570 660 click 1
xdotool mousemove 650 520 click --repeat 5 1; sleep 0.5; shot 56-adjust
xdotool mousemove 1046 24 click 1; sleep 2; shot 57-saved; key F10; shot 58-menu; key Escape
key F5; sleep 4.3; shot 59-slideshow; key Escape; at "IMG"; key Escape; at "Camera"; shot 60-back
elif [ $HALF = 5 ]; then
# A film runs, jumps, stops and goes on from there. Then music while looking around.
STOPPED="$XDG_CACHE_HOME/app.nimbus.cloud.Preview/stopped.json"
xdotool type "morning walk.mp4"; sleep 1; key Return; at "Morning walk"; sleep 2; shot 70-film
key Right Right; key space; shot 71-further; key Escape; sleep 0.7
python3 -c 'import json,sys; t=str(json.load(open(sys.argv[1]))); print("stopped:", t); import re; sys.exit(not any(20 < float(x) < 44 for x in re.findall(r"\b\d+\.\d+", t)))' "$STOPPED" || { shot failed; echo "The film didn't run"; exit 1; }
key Return; at "Morning walk"; sleep 2; shot 72-goes-on
# In a small window, with the files beside it, and asked from outside the window like a play key does.
M() { gdbus call --session --dest org.mpris.MediaPlayer2.app.nimbus.cloud.Preview --object-path /org/mpris/MediaPlayer2 --method "org.$@"; }
is() { sleep 1; M freedesktop.DBus.Properties.GetAll org.mpris.MediaPlayer2.Player > "$OUT/player-$LOOK.txt"; grep -q "$1" "$OUT/player-$LOOK.txt" || { shot failed-$HALF; echo "FAILED: the player didn't say $1"; cat "$OUT/player-$LOOK.txt"; exit 1; }; }
xdotool windowfocus "$W"; key i; at "Morning walk"; SMALL=$(xdotool search --onlyvisible --name "^Morning walk" | tail -1); xdotool windowmove "$SMALL" 560 380; sleep 0.5; shot 72b-small
is "'Playing'"; is "'xesam:title': <'Morning walk'>"
M mpris.MediaPlayer2.Player.PlayPause; is "'Paused'"; M mpris.MediaPlayer2.Player.Seek 5000000; sleep 1; xdotool mousemove 760 500; shot 72c-small-paused
xdotool windowfocus "$SMALL"; key i; at "Morning walk"; sleep 0.6; shot 72d-back; M mpris.MediaPlayer2.Player.Stop; sleep 1; xdotool windowfocus "$W"
xdotool mousemove 80 408 click 1; at "Music"; sleep 0.6; xdotool mousemove 330 180 click --repeat 2 --delay 80 1; sleep 2.5; shot 73-music
xdotool mousemove 500 690 click 1; sleep 1; shot 74-now-playing; key space; shot 75-paused; key Escape
elif [ $HALF = 6 ]; then
# Reading: a PDF, text, an archive with folders, taking files out of it, a ZIP with a password, and checking a file.
OPENED="$XDG_CACHE_HOME/app.nimbus.cloud.Preview/open"
xdotool type "garden plan"; sleep 1; key Return; sleep 1.5; shot 80-pdf; key Page_Down Page_Down; key ctrl+plus; sleep 0.5; shot 81-pdf-closer; key Escape
key ctrl+a; xdotool type "welcome"; sleep 1; key Return; sleep 0.8; shot 82-text; key Escape
key ctrl+a; xdotool type "project files"; sleep 1; key Return; sleep 0.8; shot 83-archive
key Return; sleep 0.8; shot 84-inside; key Down; key Return; sleep 1.2; shot 85-csv-inside
key Escape; key Escape; sleep 0.5
key ctrl+a; xdotool type "welcome"; sleep 1; xdotool mousemove 330 180 click 1; sleep 0.5; xdotool click 3; sleep 0.8; shot 86-menu
key Down Down Down Down Down Down Down Down Down Return; sleep 0.6; key ctrl+a; xdotool type "Mine"; key Tab; xdotool type "blue"; shot 87-zip; key Return; sleep 1.5
xdotool mousemove 80 80 click 1; at "Home"; xdotool type "mine.zip"; sleep 1; key Return; sleep 1; shot 88-locked; key Return; sleep 1; xdotool type "red"; key Return; sleep 0.8; shot 89-wrong; xdotool type "blue"; key Return; sleep 1.2; shot 90-unlocked
grep -qs "demo account" "$OPENED"/*/inside/*/0/Welcome.txt || { shot failed; echo "The locked ZIP didn't open"; exit 1; }
key Escape; key Escape; sleep 0.5; xdotool mousemove 330 180 click 1; sleep 0.4; key alt+Return; sleep 0.8; shot 91-details
elif [ $HALF = 7 ]; then
# Photos on a map. Two of them only say it themselves.
xdotool mousemove 80 334 click 1; at "Places"; sleep 5; shot 95-map
# A file kept on this computer.
xdotool mousemove 80 80 click 1; at "Home"; xdotool type "welcome"; sleep 1; xdotool mousemove 330 180 click 1; sleep 0.4; xdotool click 3; sleep 0.8; key Down Down Down Down Down Down; shot 95b-menu; key Return; sleep 1.5; shot 95c-kept
[ -s "$XDG_CONFIG_HOME/app.nimbus.cloud.Preview/offline/index.json" ] || [ -s "$XDG_CACHE_HOME/app.nimbus.cloud.Preview/offline/index.json" ] || { shot failed; echo "Nothing is kept offline"; exit 1; }
key Escape Escape; xdotool mousemove 80 520 click 1; at "Offline files"; sleep 0.8; shot 95d-offline; xdotool mousemove 80 334 click 1; at "Places"; sleep 2
python3 -c 'import json,sys; f=json.load(open(sys.argv[1])); sys.exit(len([x for x in f.values() if x]) != 2)' "$XDG_CACHE_HOME/app.nimbus.cloud.Preview/places.json" || { shot failed; echo "The photos weren't read"; exit 1; }
xdotool mousemove 720 180 click 1; sleep 3; shot 96-closer; xdotool mousemove 300 600; key ctrl+f; xdotool type "imgx"; key Escape; key Escape; at "Places"
elif [ $HALF = 8 ]; then
# Scanning: a photo of a page is straightened, a corner moved, looked at in black and white, and two pages become one PDF.
convert -size 900x1200 xc:'#4b3a2e' -fill '#dedacf' -draw 'polygon 180,144 738,240 684,1080 108,960' -fill '#333' -draw 'polygon 250,300 480,340 476,362 246,322' \
  -draw 'polygon 240,420 640,488 638,500 238,432' -draw 'polygon 234,480 620,546 618,558 232,492' -draw 'polygon 228,540 630,608 628,620 226,552' "$HOME_DIR/page.jpg"
# GTK completes the path while it's typed, and on a busy machine can leave a piece of it out: then it says so, and it's chosen again, typed more slowly.
pages() {
  for N in 1 2 3 4 5; do
    xdotool mousemove 540 $1 click 1; at "Choose photos"; xdotool type "/"; sleep 1; key ctrl+a; xdotool type --delay $((80 * N)) "$HOME_DIR/page.jpg"; sleep 1; key shift+End; key Delete; key Return
    for T in $(seq 24); do
      xdotool search --onlyvisible --name "^Check the edges" >/dev/null 2>&1 && { sleep 1; return; }
      # The first Enter can go to the name it was completing.
      [ $T = 10 ] && xdotool search --onlyvisible --name "^Choose photos" >/dev/null 2>&1 && key Return
      sleep 0.25
    done
    # It closes what the app says, or the names in the file window: then that window is closed too. One more would leave the scanner.
    key Escape
    xdotool search --onlyvisible --name "^Choose photos" >/dev/null 2>&1 && key Escape
  done
  at "Check the edges"
}
xdotool mousemove 943 28 click 1; sleep 0.6; key Down Down Return; at "Scan a document"; shot 100-scan; key Tab; pages 525; shot 101-edges
key Tab; key Left Left Left; shot 102-corner; key Return; at "Scan a document"; sleep 0.6; shot 103-page
pages 690; xdotool mousemove 555 690 click 1; sleep 0.4; xdotool mousemove 926 28 click 1; at "Scan a document"; sleep 0.6; shot 104-two
xdotool mousemove 926 28 click 1; at "Home"; sleep 1; shot 105-saved; xdotool type "s"; sleep 1; xdotool type --delay 60 "can 20"; sleep 1; key Return; sleep 1.5; shot 106-pdf
[ "$(cat "$XDG_CACHE_HOME"/app.nimbus.cloud.Preview/open/*/Scan*.pdf | grep -ac "/Type /Page ")" = 2 ] || { shot failed; echo "The scan isn't a PDF of two pages"; exit 1; }
elif [ $HALF = 9 ]; then
# The private vault: set up, looked through, something deleted with the PIN, locked, and opened again.
sleep 1.5; xdotool mousemove 80 483 click 1; at "Private vault"; sleep 0.6; shot 111-vault-new; key Return; sleep 0.6; xdotool type "garden gate"; key Return; xdotool type "garden gate"; shot 112-vault-password; key Return; sleep 7; shot 113-recovery-key
key space; key Tab; key Return; sleep 1.5; shot 114-vault
key ctrl+f; xdotool type "ring"; sleep 1; key Return; at "The ring"; sleep 1; shot 115-private-photo; key F10; shot 116-private-menu; key Escape; key Escape; key Escape
at "Private vault"; sleep 0.6; xdotool mousemove 330 180 click 1; sleep 0.5; xdotool click 3; shot 117-menu; key Escape; key Delete; shot 118-delete; key Tab; key Return; shot 119-pin; xdotool type "2580"; key Return; sleep 1.2; shot 120-gone
xdotool mousemove 829 28 click 1; sleep 0.8; xdotool type "wrong"; key Return; sleep 5; shot 121-locked; xdotool type "garden gate"; key Return; sleep 6; shot 122-open-again
ls "$XDG_CACHE_HOME/app.nimbus.cloud.Preview"; key ctrl+comma; sleep 0.6; xdotool mousemove 540 400 click --repeat 5 5; shot 123-protection; key Escape
fi
if [ $HALF = 9 ]; then :
elif [ $HALF = 10 ]; then
# Settings, Backup: a folder that's kept up to date, and a copy of the library on another drive.
key ctrl+comma; xdotool mousemove 484 63 click 1; shot 120-backup
xdotool mousemove 748 131 click 1; sleep 7; shot 121-backed-up
xdotool mousemove 736 296 click 1; sleep 1.5; shot 122-copy-sure; key Return; sleep 6; shot 123-copied
[ "$(cat "$HOME_DIR/Drive/Nimbus library/Backups/Papers/Letters/Sam.txt")" = "Dear Sam" ] || { shot failed; echo "The backup or the copy isn't there"; exit 1; }
xdotool mousemove 400 230 click 1; shot 124-more
xdotool mousemove 540 400 click --repeat 40 5; shot 125-carry
# The settings as a file, pictures from Google Photos, and a copy on a second account.
xdotool mousemove 540 574 click 1; sleep 0.6; ls "$HOME_DIR"/Drive/Nimbus-settings-*.json || { shot failed; echo "The settings aren't in a file"; exit 1; }
xdotool mousemove 540 519 click 1; sleep 0.5; xdotool mousemove 540 400 click 1; sleep 1.5; shot 126-found
xdotool mousemove 540 500 click 1; sleep 3; shot 127-imported
xdotool mousemove 540 162 click 1; sleep 0.8; shot 128-second; key Return; xdotool type "+1 555 0177"; shot 129-second-phone; key Return; sleep 0.5; xdotool type "12345"; key Return; sleep 4; shot 130-second-on
key Escape
elif [ $HALF = 12 ]; then
# People: turned on, one gets a name, a photo that isn't them. Then photos by what they show, and words written in files.
xdotool mousemove 80 371 click 1; at "People"; sleep 0.6; shot 140-people-off; xdotool mousemove 640 520 click 1; sleep 4; shot 141-people
xdotool mousemove 300 180 click 1; at "No name yet"; sleep 0.8; shot 142-person
xdotool mousemove 330 180 click 3; sleep 0.8; shot 143-person-menu; key Escape
xdotool mousemove 940 27 click 1; sleep 0.6; shot 144-person-acts; key Return; sleep 0.4; xdotool type "Maya"; key Return; at "Maya"; shot 145-named
key ctrl+comma; xdotool mousemove 540 500 click --repeat 14 5; shot 146-settings
xdotool mousemove 765 469 click 1; sleep 0.5; xdotool mousemove 765 256 click 1; sleep 3; shot 147-all-on; key Escape
xdotool mousemove 80 80 click 1; at "Home"; xdotool type "mountains"; sleep 1.5; shot 148-found; key ctrl+a; xdotool type "compost"; sleep 1.5; shot 149-written
elif [ $HALF = 14 ]; then
# Telegram chats: the list, a group with topics, copying all of it, a photo where it is, copying two files, and sending one.
xdotool mousemove 80 655 click 1; at "Telegram chats"; sleep 1; shot 160-chats; xdotool type "street"; sleep 1; shot 161-find-chat
key Return; at "Street recordings"; sleep 1.5; shot 162-topics
xdotool mousemove 990 70 click 1; sleep 0.8; shot 163-copy-all; key Return; sleep 4; shot 164-copying
key alt+Left; at "Telegram chats"; sleep 1; xdotool mousemove 640 238 click 1; at "Film club"; sleep 1.5
xdotool mousemove 530 230 click 1; sleep 0.5; xdotool keydown ctrl; xdotool mousemove 730 230 click 1; xdotool keyup ctrl; shot 165-two-chosen
xdotool mousemove 530 230 click --repeat 2 --delay 80 1; sleep 1.5; shot 166-photo; key F10; shot 167-menu; key Escape Escape; sleep 0.6
key ctrl+a; xdotool mousemove 530 230 click 3; sleep 0.8; key Down Return; sleep 1; shot 168-copy-to; key Down Return; sleep 2; shot 169-copied
key Escape; xdotool mousemove 80 75 click 1; at "Home"; xdotool type "welcome"; sleep 1.2; xdotool mousemove 330 180 click 1; sleep 0.4; xdotool click 3; sleep 0.8; shot 170-menu; key Up Up Up Up Return; sleep 1.5; shot 171-send
xdotool type "alex"; sleep 0.8; key Return; sleep 0.8; shot 172-sure; key Return; sleep 1.2; shot 173-sent
elif [ $HALF = 15 ]; then
# Links: a bot from settings, a link for a folder and what someone sends with it, then an album of the photos.
xdotool mousemove 360 130 click 3; sleep 0.8; shot 180-menu; key Down Down Return; sleep 1; shot 181-no-bot; key Return; sleep 1.5; shot 182-sharing
xdotool mousemove 470 283 click 1; sleep 0.4; xdotool type "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8"; key Return; sleep 2.5; shot 183-bot; key Escape Escape
xdotool mousemove 360 130 click 3; sleep 0.8; key Down Down Return; sleep 1; shot 184-upload-link; xdotool mousemove 540 480 click 1; sleep 1.5; shot 185-made; key Escape
sleep 4; shot 186-arrived
key ctrl+comma; xdotool mousemove 598 68 click 1; sleep 1; shot 187-links; key Escape
xdotool mousemove 360 130 click 3; sleep 0.8; key Down Down Down Return; sleep 1; shot 188-album; key Escape
elif [ $HALF = 16 ]; then
# Shared spaces: the list, one of them and its files, then a new one, joining by link, and adding a file.
xdotool mousemove 80 600 click --repeat 30 5; sleep 0.6; xdotool mousemove 80 440 click 1; at "Shared spaces"; sleep 1; shot 190-spaces
xdotool mousemove 640 272 click 1; at "Summer trip"; sleep 1.5; shot 191-space
key ctrl+a; sleep 0.4; shot 192-chosen; key Escape
xdotool mousemove 778 24 click 1; sleep 0.8; shot 192b-what; key Return; sleep 1; shot 192c-invite; key Escape; xdotool mousemove 778 24 click 1; sleep 0.8; key Down Return; sleep 1; shot 192d-people; key Escape
xdotool mousemove 360 180 click --repeat 2 --delay 80 1; sleep 1.5; shot 193-folder; xdotool mousemove 520 180 click 1; sleep 0.4; xdotool click 3; sleep 0.8; shot 194-menu; key Up Return; sleep 0.8; shot 195-delete; key Escape Escape
key alt+Left; sleep 1; key alt+Left; at "Shared spaces"
xdotool mousemove 640 143 click 1; sleep 0.8; xdotool type "Allotment"; shot 196-new; key Return; at "Allotment"; sleep 1; shot 197-made
key alt+Left; at "Shared spaces"; sleep 0.8; xdotool mousemove 560 200 click 1; sleep 0.4; xdotool type "t.me/+recipes"; key Return; at "Recipes"; sleep 1; shot 198-joined
xdotool mousemove 80 300 click --repeat 60 4; sleep 0.6; xdotool mousemove 80 80 click 1; at "Home"; xdotool type "welcome"; sleep 1.2; xdotool mousemove 330 180 click 1; sleep 0.4; xdotool click 3; sleep 0.8; key Up Up Up Return; sleep 1; shot 199-add; key Return; sleep 1.5; shot 199b-added
elif [ $HALF = 13 ]; then
# Storage: what takes the room. One file is stored twice and goes from there, another is in the trash.
xdotool type "tickets"; sleep 1; xdotool mousemove 330 180 click 1; sleep 0.8; xdotool mousemove 748 696 click 1; sleep 1; key Down Down; shot 150-copy; key Return; sleep 1.5
key ctrl+f; key ctrl+a; xdotool type "budget"; sleep 1; xdotool mousemove 330 180 click 1; sleep 0.5; key Delete; shot 150b-delete; xdotool mousemove 613 418 click 1; sleep 1; key Escape; key Escape
xdotool mousemove 80 594 click 1; at "Storage"; sleep 0.8; shot 151-storage; xdotool mousemove 640 500 click --repeat 10 5; shot 152-kinds; xdotool click --repeat 40 5; shot 153-largest
xdotool click --repeat 60 4; sleep 0.6; xdotool mousemove 640 346 click 1; at "Stored twice"; sleep 0.8; shot 154-twice; xdotool mousemove 1000 64 click 1; shot 155-copies
elif [ $HALF = 11 ]; then
# Settings, Drive: what a file manager gets there. It goes on with the window closed, and a second start brings that back.
key ctrl+comma; xdotool mousemove 730 63 click 1; shot 130-drive
xdotool mousemove 736 120 click 1; sleep 1.5; shot 131-drive-on
# On a busy computer it takes a moment longer until it's there.
for _ in $(seq 40); do [ -s "$XDG_CACHE_HOME/app.nimbus.cloud.Preview/drive.json" ] && break; sleep 0.25; done
DRIVE=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("http://127.0.0.1:%s/%s/" % (d["port"], d["token"]))' "$XDG_CACHE_HOME/app.nimbus.cloud.Preview/drive.json")
reads() { curl -s --noproxy '*' -m 10 "${DRIVE}Welcome.txt" | grep -q "demo account" || { shot failed; echo "The drive doesn't answer ($1)"; exit 1; }; }
reads "window open"; key Escape; key ctrl+w; sleep 1
xdotool search --onlyvisible --name "^Home" >/dev/null 2>&1 && { shot failed; echo "The window is still there"; exit 1; }
reads "window closed"; "$1" --demo; at "Home"; shot 132-back
key ctrl+q; sleep 1.5; kill -0 $APP 2>/dev/null && { shot failed; echo "It didn't quit"; exit 1; }
if grep -E "CRITICAL|panicked" "$OUT/log-$LOOK-$HALF.txt" | grep -v gtk_tree_model_get_iter_first; then exit 1; fi
echo "All screens done ($LOOK, half $HALF)"; exit 0
elif [ $HALF = 3 ]; then
shot 28-updated; key Escape; shot 29-newer-banner
# The newer version is fetched, and "Restart" brings Nimbus back.
xdotool mousemove 1000 64 click 1; sleep 0.8; shot 29a-newer; key Return; sleep 0.5; shot 29b-getting; sleep 3.5; shot 29c-ready
key ctrl+comma; shot 30-settings; xdotool mousemove 655 349 click 1; sleep 0.5; shot 31-green; key Escape
key ctrl+comma; for _ in 1 2 3 4 5 6 7 8 9 10; do xdotool click --repeat 8 5; done; xdotool mousemove 540 400 click --repeat 30 5; shot 32-settings-below; key Escape
key F10; shot 33-menu; key Down Down Down Return; xdotool type "It was slow"; shot 34-report; key Escape
sleep 0.8; xdotool mousemove 1000 64 click 1; sleep 2.5; kill -0 $APP 2>/dev/null && { shot failed; echo "It didn't restart"; exit 1; }
# This part's own: the others run the same program.
APP=""; for P in $(pgrep -u "$(id -u)" -f -- "^$1 --demo|/$(basename "$1") --demo"); do tr '\0' '\n' 2>/dev/null < "/proc/$P/environ" | grep -qxF "XDG_CONFIG_HOME=$XDG_CONFIG_HOME" && APP=$P; done
[ -n "$APP" ] || { echo "It didn't come back"; exit 1; }
at "(Nimbus Preview|Home)"; shot 35-restarted
elif [ $HALF = 1 ]; then
shot 3-home
# The first folder card, and back again.
xdotool mousemove 360 130 click 1; at "Camera"; shot 4-photos
key ctrl+2; shot 5-list
key alt+Left; at "Home"
# Typing anywhere searches; Enter opens the only result.
xdotool type "welcome"; shot 6-search; key Return; sleep 1.5
grep -q "demo account" "$XDG_CACHE_HOME"/app.nimbus.cloud.Preview/open/*/Welcome.txt || { shot failed; echo "Welcome.txt wasn't opened"; exit 1; }
# Upload one with the file window, find it, and open it.
echo "sent from the window" > "$HOME_DIR/Upload test.txt"
# GTK completes the name while it's typed, and can leave a piece behind it: then the window is asked again.
SENT="$XDG_CACHE_HOME/app.nimbus.cloud.Preview/open"
for N in 1 2 3; do
  key Escape; key Escape; key Escape; key alt+Left; at "Home"; key ctrl+o; at "Upload files"; xdotool type "/"; sleep 1; key ctrl+a; xdotool type --delay 60 "$HOME_DIR/Upload test.txt"; sleep 1
  key shift+End; key Delete; key Return; at "Home"; sleep 1; shot 7-uploaded
  xdotool type "upload test"; key Return; sleep 1.5
  grep -qs "sent from" "$SENT"/*/"Upload test.txt" && break
  [ $N = 3 ] && { shot failed; echo "The upload isn't there"; exit 1; }
done
# Change things: a folder, a new name, choosing two, tags, moving, the trash and back.
key Escape; key alt+Left; at "Home"; key ctrl+shift+n; xdotool type "Receipts"; shot 8-new-folder; key Return; sleep 0.6; shot 9-folder-made
xdotool mousemove 360 130 click 1; at "Camera"; key ctrl+1
xdotool mousemove 330 180 click 1; sleep 0.5; key F2; xdotool type "Harbour"; shot 10-rename; key Return; sleep 0.8
xdotool keydown ctrl; xdotool mousemove 530 180 click 1; xdotool keyup ctrl; shot 11-two-chosen
key F2; xdotool type "Holiday"; shot 12-rename-many; key Escape
xdotool click 3; shot 13-menu; key Escape
key Delete; shot 14-trash-sure; key Return; shot 14-in-trash
xdotool mousemove 80 557 click 1; at "Trash"; shot 15-trash
key ctrl+a; shot 16-trash-chosen
# The left button of the bar puts them back.
xdotool mousemove 972 696 click 1; sleep 1.5; shot 17-restored
xdotool mousemove 80 90 click 1; at "Home"; sleep 0.6; xdotool mousemove 360 130 click 1; at "Camera"; xdotool mousemove 530 180 click 1; sleep 0.5; xdotool click 3; sleep 0.8; key Down Down Down Down Return; xdotool type "sea "; shot 18-tags; key Escape
xdotool click 3; sleep 0.8; key Down Down Down Down Down Return; shot 19-move; key Escape
elif [ $HALF = 17 ]; then
# The first page in its other looks, and files kept in Saved Messages.
sleep 1; shot 200-dashboard
key ctrl+comma; sleep 0.6; shot 201-settings
xdotool mousemove 735 402 click 1; sleep 0.6; key Down Down Down Return; key Escape; sleep 0.8; shot 202-types
xdotool mousemove 780 190 click 1; sleep 1.2; shot 203-type
key Escape; xdotool mousemove 80 80 click 1; at "Home"; key ctrl+comma; sleep 0.6; xdotool mousemove 735 402 click 1; sleep 0.6; key Down Down Down Down Return; key Escape; sleep 0.8; shot 204-search
key ctrl+comma; sleep 0.6; xdotool mousemove 600 400; xdotool click --repeat 5 --delay 100 5; sleep 0.8; shot 205-kept
xdotool mousemove 741 535 click 1; sleep 0.8; shot 206-switch; xdotool mousemove 640 439 click 1; sleep 2.5; shot 207-saved-messages
else
# Filters: the chips say what's looked for, typed or picked. Then the details of a file.
sleep 1
key ctrl+f; xdotool type "photos over 5kb"; shot 20-understood; key ctrl+a; key Delete
key ctrl+shift+f; shot 21-filters; key Tab; key Return; key Down Down Return; shot 22-filtered; key Escape
xdotool mousemove 80 80 click 1; at "Home"; sleep 1.2; xdotool mousemove 360 130 click 1; at "Camera"
xdotool mousemove 330 180 click 1; sleep 0.4; key alt+Return; shot 23-details; key Escape
# A whole folder. The second time the names are taken: replacing keeps the older ones.
mkdir -p "$HOME_DIR/Plans/Deep"; echo one > "$HOME_DIR/Plans/first.txt"; echo two > "$HOME_DIR/Plans/Deep/second.txt"
for N in 1 2; do
  key ctrl+shift+o; at "Upload a folder"; xdotool type --delay 60 "$HOME_DIR/Plans"; sleep 1; key shift+End; key Delete; key Return; at "Camera"; sleep 1.2
  [ $N = 1 ] && echo "one more" > "$HOME_DIR/Plans/first.txt" || { shot 24-taken; key Return; sleep 1.5; }
done
shot 25-folder-sent
xdotool type "first.txt"; sleep 1; key Return; sleep 1; key Escape; shot 26-first
# Two large files: how far all of it is, and how long it still takes.
mkdir -p "$HOME_DIR/Raw"; truncate -s 200M "$HOME_DIR/Raw/Ferry crossing.raw" "$HOME_DIR/Raw/Harbour lights.raw"
key ctrl+shift+o; at "Upload a folder"; xdotool type --delay 60 "$HOME_DIR/Raw"; sleep 1; key shift+End; key Delete; key Return; sleep 7; shot 26b-how-long
fi
kill -0 $APP
if grep -E "CRITICAL|panicked" "$OUT/log-$LOOK-$HALF.txt" | grep -v gtk_tree_model_get_iter_first; then exit 1; fi
echo "All screens done ($LOOK, half $HALF)"

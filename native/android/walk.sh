#!/usr/bin/env bash
# Goes through the demo account on a running emulator, and saves pictures.  ./walk.sh APP.apk FOLDER
# It finds things by the text on them, like a person would.
set -euo pipefail
ID=app.nimbus.cloud.preview; OUT="$2"; mkdir -p "$OUT"
shot() { sleep 1; adb exec-out screencap -p > "$OUT/$1.png"; }
fail() { shot failed; echo "FAILED: $1"; adb logcat -d -b crash -t 60 || true; exit 1; }
# Where something with this text is, as "x y".
where() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb exec-out cat /sdcard/ui.xml | python3 -c '
import re, sys
for node in re.findall(r"<node [^>]*>", sys.stdin.read()):
    if re.search(r"(text|content-desc)=\"" + re.escape(sys.argv[1]), node):
        a, b, c, d = map(int, re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node).groups())
        print((a + c) // 2, (b + d) // 2); break' "$1"
}
see() { for _ in $(seq 20); do P=$(where "$1"); [ -n "$P" ] && return; sleep 1; done; fail "no \"$1\" on the screen"; }
tap() { see "$1"; adb shell input tap $P; sleep 1; }

adb install -r "$1" >/dev/null
adb logcat -c || true
adb shell am start -W -n "$ID/app.nimbus.preview.MainActivity" --ez demo true
see "Sign in to Nimbus"; shot 1-sign-in
tap "Phone number"; adb shell input text "+15550100"; adb shell input keyevent ENTER
see "Enter the code"; tap "Code"; adb shell input text 9; adb shell input keyevent ENTER
see "That code isn"; shot 2-wrong-code; tap "OK"
tap "9"; adb shell input keyevent DEL; adb shell input text 12345; adb shell input keyevent ENTER
see "Camera"; shot 3-home
adb shell input swipe 150 450 150 100 600; see "IMG_2047.jpg"; shot 3-home-recent
adb shell input swipe 150 150 150 550 600; tap "Camera"; see "IMG_2046.jpg"; shot 4-folder
adb shell input keyevent BACK; tap "Photos"; sleep 2; shot 5-photos
tap "IMG_2047.jpg"; see "Share"; sleep 1; shot 6-viewer
adb shell input keyevent BACK; tap "Home"; tap "Search"; adb shell input text welcome; see "Welcome.txt"; shot 7-search
tap "More for Welcome.txt"; see "Save a copy"; shot 8-menu
tap "Open"; sleep 3
adb shell run-as "$ID" sh -c "'cat cache/open/*/Welcome.txt'" | grep -q "demo account" || fail "Welcome.txt wasn't opened"
# The first page once more, in the dark.
adb shell cmd uimode night yes; adb shell am force-stop "$ID"
adb shell am start -W -n "$ID/app.nimbus.preview.MainActivity" --ez demo true
see "Sign in to Nimbus"; tap "Phone number"; adb shell input text "+15550100"; adb shell input keyevent ENTER
see "Enter the code"; tap "Code"; adb shell input text 12345; adb shell input keyevent ENTER
see "Camera"; shot 9-home-dark
adb shell cmd uimode night no; sleep 2
# Change things: a folder, a new name, two at once, the trash and back.
hold() { see "$1"; adb shell input swipe $P $P 900; sleep 1; }
tap "New"; tap "New folder"; see "Create"; adb shell input text Receipts; shot 10-new-folder; tap "Create"; see "Receipts"; shot 11-folder-made
tap "Camera"; hold "IMG_2047.jpg"; see "Choose none"; tap "IMG_2046.jpg"; shot 12-two-chosen
# "Undo" goes away after ten seconds, so it's pressed before anything slow.
tap "Move to trash"; see "Undo"; adb exec-out screencap -p > "$OUT/13-in-trash.png"; adb shell input tap $P; sleep 1; see "IMG_2047.jpg"; shot 14-undone
# With the quote: the whole name, not "More for IMG_2047.jpg".
hold "IMG_2047.jpg"; tap 'More"'; shot 15-more; tap "Rename"; sleep 1; adb shell input text Harbour; shot 16-rename; adb shell input keyevent ENTER; see "Harbour.jpg"; shot 17-renamed
hold "Harbour.jpg"; tap "Move"; see "Documents"; shot 18-move; tap "Documents"; tap "Move here"; sleep 2; shot 19-moved
[ -z "$(where "Harbour.jpg")" ] || fail "Harbour.jpg didn't move"
echo "All screens done"

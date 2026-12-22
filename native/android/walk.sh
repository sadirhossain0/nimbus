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
see "Welcome.txt"; shot 3-files
tap "Documents"; see "Budget 2026.csv"; shot 4-folder
adb shell input keyevent BACK; tap "Welcome.txt"; sleep 3
adb shell run-as "$ID" sh -c "'cat cache/open/*/Welcome.txt'" | grep -q "demo account" || fail "Welcome.txt wasn't opened"
echo "All screens done"

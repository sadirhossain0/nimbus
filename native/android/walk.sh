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
import html, re, sys
for node in re.findall(r"<node [^>]*>", sys.stdin.read()):
    node = html.unescape(node)
    if re.search(r"(text|content-desc)=\"" + re.escape(sys.argv[1]), node):
        a, b, c, d = map(int, re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node).groups())
        print((a + c) // 2, (b + d) // 2); break' "$1"
}
# An emulator that's still busy says its own launcher isn't responding, over whatever is open. That isn't this app: it's told to wait.
busy() { if adb exec-out cat /sdcard/ui.xml | grep "Pixel Launcher isn" >/dev/null; then local P; P=$(where "Wait"); [ -z "$P" ] || adb shell input tap $P; fi; }
see() { for _ in $(seq 20); do P=$(where "$1"); [ -n "$P" ] && return; busy; sleep 1; done; fail "no \"$1\" on the screen"; }
tap() { see "$1"; adb shell input tap $P; sleep 1; }
# The same, further down a page.
down() { for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do P=$(where "$1"); [ -n "$P" ] && break; adb shell input swipe 150 480 150 260 400; sleep 1; done; tap "$1"; }

adb install -r "$1" >/dev/null
adb logcat -c || true
adb shell am start -W -n "$ID/app.nimbus.preview.MainActivity" --ez demo true
see "Sign in to Nimbus"; shot 1-sign-in
tap "Use a QR code"; see "QR code"; shot 1b-qr; tap "Use a phone number"
tap "Phone number"; adb shell input text "+15550100"; adb shell input keyevent ENTER
see "Enter the code"; tap "Code"; adb shell input text 9; adb shell input keyevent ENTER
see "That code isn"; shot 2-wrong-code; tap "OK"
tap "9"; adb shell input keyevent DEL; adb shell input text 12345; adb shell input keyevent ENTER
see "Camera"; see "What's new"; shot 3-home
# A newer version: what changed in it, and not being told again.
tap "What's new"; see "Skip this version"; shot 3b-newer; tap "Update"; see "Nimbus 99.1.0 is here"; shot 3c-update; tap "What's new"; tap "Skip this version"; see "Camera"
adb shell input swipe 150 450 150 100 600; see "On this day"; shot 3-home-memories
adb shell input swipe 150 450 150 100 600; see "IMG_2047.jpg"; shot 3-home-recent
adb shell input swipe 150 150 150 550 600; adb shell input swipe 150 150 150 550 600; tap "Camera"; see "IMG_2046.jpg"; shot 4-folder
adb shell input keyevent BACK; tap "Photos"; sleep 2; shot 5-photos
# Photos on a map. Two of them only say it themselves.
tap "Places"; see "2 photos"; sleep 4; shot 33-map; tap "2 photos"; sleep 4; shot 34-map-closer; adb shell input keyevent BACK; see "IMG_2047.jpg"
tap "IMG_2047.jpg"; see "Share"; sleep 1; shot 6-viewer
# One photo: turned, cropped and saved, then a slideshow that a tap ends.
tap "Turn"; sleep 1; shot 6b-turned
tap "Edit"; see "Straighten"; tap "Square"; shot 6c-crop; tap "Adjust"; see "Contrast"; shot 6d-adjust; tap "Save"; sleep 3; shot 6e-saved; tap "Slideshow"; sleep 4; shot 6f-slideshow; adb shell input tap 150 300; see "Share"
adb shell input keyevent BACK
# A film: it runs, pauses, and goes on from there. While it plays the screen never rests, and then nothing can be found on it.
tap "Home"; adb shell input swipe 150 150 150 550 600; tap "Camera"; for _ in 1 2 3; do [ -n "$(where "Morning walk.mp4")" ] && break; adb shell input swipe 150 450 150 200 600; sleep 1; done
tap "Morning walk.mp4"; sleep 12; shot 6g-film; adb shell input tap 160 320; adb exec-out screencap -p > "$OUT/6h-film-bars.png"; adb shell input tap 160 320
see "Play"; see "Position"; shot 6i-film-paused; [ -z "$(where "0:00")" ] || fail "the film didn't run"
adb shell input keyevent BACK; sleep 1; tap "Morning walk.mp4"; sleep 1; adb exec-out screencap -p > "$OUT/6j-film-goes-on.png"; adb shell input keyevent BACK; sleep 1
adb shell input keyevent BACK; tap "Search"; adb shell input text Rainy; tap "Rainy evening.mp3"; see "Next song"; sleep 4; shot 6k-music
tap 'Rainy evening"'; sleep 1; shot 6l-now-playing; adb shell input keyevent BACK; sleep 1; tap "Stop"
tap "Close search"; tap "Home"; tap "Search"; adb shell input text welcome; see "Welcome.txt"; shot 7-search
tap "More for Welcome.txt"; see "Save a copy"; shot 8-menu
# A copy on this phone.
tap "Keep offline"; see "“Welcome.txt” opens without"; tap "More for Welcome.txt"; see "Remove offline copy"; shot 8a-offline
tap "Open"; see "This is a demo"; shot 8b-text; adb shell input keyevent BACK; sleep 1
# Reading: a PDF, what's in a ZIP, and a new ZIP with a password.
# One of the round buttons at the top of Home, which has to be pulled into view.
# The row stays where it was left, so it's looked through one way and then the other. "Documents" is also a folder below it, so it's last.
chip() {
  for C in "$1" "Places" "Private vault" "Offline files" "Trash" "Storage" "Shared spaces" "Documents"; do P=$(where "$C"); [ -n "$P" ] && break; done; [ -n "$P" ] || see "Places"; ROW=${P#* }
  for X in "290 90" "290 90" "290 90" "290 90" "290 90" "90 290" "90 290" "90 290" "90 290" "90 290" "90 290" "90 290"; do [ -n "$(where "$1")" ] && break; adb shell input swipe ${X% *} $ROW ${X#* } $ROW 500; sleep 1; done; tap "$1"
}
find_file() { tap "Close search"; tap "Search"; adb shell input text "$1"; }
find_file Garden; tap "Garden plan.pdf"; see "Page 1"; sleep 2; shot 8c-pdf; adb shell input keyevent BACK; sleep 1
find_file Project; tap "Project files.zip"; see "5 files"; shot 8d-archive; tap "Drawings"; see "2 files"; tap "Sizes.csv"; sleep 2; shot 8e-inside
adb shell input keyevent BACK; see "2 files"; adb shell input keyevent BACK; see "5 files"; tap "Put all in Nimbus"; see "Put here"; shot 8f-put; tap "Cancel"; adb shell input keyevent BACK; sleep 1
find_file Garden; tap "More for Garden plan.pdf"; see "Rename"; adb shell input swipe 160 560 160 160 400; tap "Make a ZIP"; see "Password, if you want one"; shot 8g-zip
tap "Password, if you want one"; adb shell input text blue; sleep 1; tap "Put in Nimbus"; sleep 3; find_file plan.zip; tap "Garden plan.zip"; see "1 file, with a password"; tap "Garden plan.pdf"
see "This archive needs a password"; tap 'Password"'; adb shell input text red; sleep 1; tap 'Open"'; see "That password isn"; shot 8h-wrong
tap 'Password"'; adb shell input text blue; sleep 1; tap 'Open"'; see "Page 1"; sleep 2; shot 8i-unlocked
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
tap "Move to trash"; see "You can put them back"; shot 12b-ask-trash; tap "Move to trash"; see "Undo"; adb exec-out screencap -p > "$OUT/13-in-trash.png"; adb shell input tap $P; sleep 1; see "IMG_2047.jpg"; shot 14-undone
# With the quote: the whole name, not "More for IMG_2047.jpg".
hold "IMG_2047.jpg"; tap 'More"'; shot 15-more; tap "Rename"; sleep 1; adb shell input text Harbour; shot 16-rename; adb shell input keyevent ENTER; see "Harbour.jpg"; shot 17-renamed
hold "Harbour.jpg"; tap "Move"; see "Documents"; shot 18-move; tap "Documents"; tap "Move here"; sleep 2; shot 19-moved
[ -z "$(where "Harbour.jpg")" ] || fail "Harbour.jpg didn't move"
# Looking for something: what's typed is understood, and filters do the same by hand.
tap "Search"; adb shell input text "photos%sover%s5kb"; see "Over 5 KB"; sleep 1; shot 20-understood
tap "Filters"; tap "This week"; shot 21-filters; adb shell input keyevent BACK; see "Don't look for this"; shot 22-filtered
tap "Close search"; tap "More for IMG_2046.jpg"; tap "Details"; see "Uploaded"; shot 23-details; adb shell input keyevent BACK; sleep 1
# Scanning: two pages, checked one after the other, become one PDF.
tap "Home"; tap "New"; tap "Scan a document"; see "Take a photo"; shot 40-scan
tap "Choose photos"; see "Check the edges"; sleep 1; shot 41-edges; tap "Black & white"; tap "Turn"; sleep 2; see "Check the edges"; tap "Done"; see "Change page 1"; sleep 1
tap "Choose photos"; see "Check the edges"; sleep 1; tap "Done"; see "Change page 2"; sleep 1; shot 42-pages; tap "Save"; see "The scan is saved"; shot 43-scanned; sleep 4; tap "Camera"
# A photo from another app, twice: the second time its name is taken.
adb push "$OUT/3-home.png" /sdcard/Download/Mine.png >/dev/null
adb shell content call --uri content://media --method scan_file --arg /sdcard/Download/Mine.png >/dev/null 2>&1 || true
ROW=; for _ in $(seq 20); do ROW=$(adb shell "content query --uri content://media/external/images/media --projection _id --where \"_display_name='Mine.png'\"" | sed -n 's/.*_id=\([0-9]*\).*/\1/p' | head -1); [ -n "$ROW" ] && break; sleep 1; done
[ -n "$ROW" ] || fail "the phone didn't find Mine.png"
MINE="content://media/external/images/media/$ROW"
send() { adb shell am start -n "$ID/app.nimbus.preview.MainActivity" -a android.intent.action.SEND -d "$MINE" -t image/png --eu android.intent.extra.STREAM "$MINE" --grant-read-uri-permission >/dev/null; }
send; see "Mine.png"; shot 24-shared
# Another picture under that name: the same one again wouldn't leave an earlier version.
adb push "$OUT/4-folder.png" /sdcard/Download/Mine.png
adb shell content call --uri content://media --method scan_file --arg /sdcard/Download/Mine.png >/dev/null 2>&1 || true
sleep 2; send; see "Replace"; shot 25-taken; tap "Replace"; sleep 3
tap "More for Mine.png"; tap "Details"; see "Dimensions"; adb shell input swipe 150 500 150 150 400; see "Earlier versions"; shot 26-versions
adb shell input keyevent BACK; sleep 1; tap "Home"; tap "Menu"; tap "Settings"; see "Appearance"; shot 27-settings
tap "Dark"; tap "Green"; sleep 1; shot 28-settings-green
adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; sleep 1; shot 29-settings-below
tap "What's new"; shot 30-whats-new; adb shell input keyevent BACK
down "Report a problem"; see "What were you doing"; shot 31-report; adb shell input keyevent BACK
adb shell input keyevent BACK; see "Camera"; shot 32-home-green
# The private vault: set up, looked through, something deleted for good, locked, and opened again.
chip "Offline files"; see "No offline files"; shot 49-offline; tap "Home"
# People: turned on, one gets a name, and a photo that isn't them. Then photos by what they show, and words written in files.
tap "Photos"; tap "People"; see "See your photos by who"; shot 49a-people-off; tap "Turn on"; see "No name yet"; sleep 3; shot 49b-people
tap "No name yet"; tap "Menu"; tap "Add a name"; see "If someone else"; adb shell input text Maya; shot 49c-name; tap 'Save"'; see "Maya"; shot 49d-person
hold "IMG_2046.jpg"; tap 'More"'; tap "This isn't Maya"; see "1 photo removed from Maya"; shot 49e-not-maya
tap "Menu"; tap "Same person as"; see "No name yet"; shot 49f-same; tap "Cancel"; tap "Home"
tap "Menu"; tap "Settings"; see "Appearance"; down "Search inside files"; tap "Search photos by what"; sleep 1; shot 49g-inside
adb shell input keyevent BACK; sleep 1; adb shell input keyevent BACK; sleep 3
tap "Search"; adb shell input text mountains; see "Photos showing"; sleep 1; shot 49h-showing; tap "Close search"; tap "Home"
# Storage: what takes the room. One file is stored twice.
tap "Search"; adb shell input text Tickets; tap "More for Tickets.pdf"; see "Rename"; adb shell input swipe 160 560 160 160 400; tap "Copy to"; see "Copy here"; tap "Trips"; shot 49i-copy; tap "Copy here"; sleep 2; tap "Close search"; tap "Home"
chip "Storage"; see "Connected to Telegram"; see "1 extra copy"; shot 49j-storage; adb shell input swipe 150 500 150 100 400; shot 49k-kinds; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; shot 49l-largest
for _ in 1 2 3 4 5; do adb shell input swipe 150 150 150 550 200; done; sleep 1; tap "1 extra copy"; tap "Choose extra copies"; shot 49m-twice; tap "Move to trash"; sleep 2; [ -z "$(where "Move to trash")" ] || tap "Move to trash"; see "Nothing is stored twice"; shot 49n-none; tap "Home"
# Telegram chats: a group with topics copied as a whole, two files from another, and one sent.
chip "Telegram chats"; see "Film club"; shot 49o-chats; tap "Street recordings"; see "Street 055"; sleep 1; shot 49p-topics
tap "All topics"; tap "Trains"; see "Train 35"; shot 49q-one-topic; tap "Trains"; tap "All topics"; see "Street 055"
tap "Copy all to Nimbus"; see "Each topic in its own folder"; shot 49r-copy-all; tap 'Copy"'; sleep 2; shot 49s-copying; see "Close"; sleep 1; shot 49t-copied; tap "Close"
adb shell input keyevent BACK; tap "Film club"; see "Watch list.txt"; hold "Watch list.txt"; shot 49u-chosen; tap "Copy to Nimbus"; see "My files"; tap "My files"; tap "Copy here"; see "“Watch list.txt” copied"; shot 49v-taken
tap "Movie night poster.jpg"; see "Share"; sleep 1; shot 49w-photo; adb shell input keyevent BACK; tap 'Back"'; tap 'Back"'
see "Search"; tap "Search"; adb shell input text Welcome; tap "More for Welcome.txt"; see "Rename"; adb shell input swipe 160 560 160 160 400; tap "Send to a chat"; see "Find a chat"; tap "Alex Morgan"; shot 49x-send; tap 'Send"'; see "Sent"; shot 49y-sent; tap "Close search"; tap "Home"
# Links other people can use: a bot is connected, an upload link made, someone sends files; then an album link.
hold "Camera"; see "Upload link"; shot 49za-folder-menu; tap "Upload link"; see "People send files to your own"; tap "Set up"; see "Bot token"; tap "Bot token"; adb shell input text "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8"; adb shell input keyevent ENTER; see "Check setup"; tap "Check setup"; sleep 1; shot 49zb-bot
tap 'Back"'; see "Name people see"; shot 49zc-upload-link; adb shell input swipe 150 500 150 150 400; tap 'Make link"'; see "Copy"; shot 49zd-link; sleep 6; shot 49ze-arrived; tap 'Back"'
hold "Camera"; tap "Album link"; see "Album name"; adb shell input swipe 150 500 150 100 400; tap "Public link"; sleep 1; adb shell input swipe 150 500 150 100 400; shot 49zf-album; tap 'Make link"'; see "Stop sharing"; shot 49zg-album-link; tap 'Back"'
tap "Menu"; tap "Settings"; see "Appearance"; down "Links and bots"; see "Check setup"; adb shell input swipe 150 500 150 100 400; sleep 1; shot 49zh-links; adb shell input swipe 150 500 150 100 300; adb shell input swipe 150 500 150 100 300; sleep 1; shot 49zi-downloader; tap 'Back"'; tap 'Back"'
# Shared spaces: the list, one of them, who's in it, its link, a folder of it, a new one, joining by link, and adding a file.
chip "Shared spaces"; see "Film night"; shot 49zj-spaces; tap "Summer trip"; see "Packing list.txt"; sleep 1; shot 49zk-space
tap "Menu"; tap "People in this space"; see "Maya Chen"; shot 49zl-people; tap "Close"; tap "Menu"; tap "Invite people"; see "Make another link"; shot 49zm-invite; tap "Close"
tap "Plans"; see "Costs.csv"; tap "More for Costs.csv"; see "Copy to my files"; shot 49zn-file-menu; tap "Delete"; see "It's removed from the space"; shot 49zo-delete; tap 'Delete"'; sleep 2; [ -z "$(where "Costs.csv")" ] || fail "Costs.csv is still in the space"
tap 'Back"'; tap 'Back"'; tap "New shared space"; see "Create"; adb shell input text Allotment; tap "Create"; see "Nothing here yet"; shot 49zp-made; tap 'Back"'
tap "Invite link"; adb shell input text "t.me/+recipes"; adb shell input keyevent ENTER; see "Kitchen.jpg"; sleep 1; shot 49zq-joined; tap 'Back"'; tap 'Back"'
see "Search"; tap "Search"; adb shell input text Welcome; tap "More for Welcome.txt"; see "Rename"; adb shell input swipe 160 560 160 160 400; tap "Add to a space"; see "Everyone in the space"; shot 49zr-add; tap 'Add"'; sleep 2; shot 49zs-added; tap "Close search"; tap "Home"
chip "Private vault"; see "Your private vault"; shot 50-vault-new; tap "Set up vault"
see "Choose a vault password"; adb shell input text gardengate; adb shell input keyevent ENTER; sleep 1; adb shell input text gardengate; sleep 1; shot 51-vault-password; tap 'Set up vault'
see "Save your recovery key"; shot 52-recovery-key; tap "I saved my recovery key"; tap "Done"; see "Bank letter.pdf"; sleep 1; shot 53-vault
tap "More for Bank letter.pdf"; see "Details"; [ -z "$(where "Move to")" ] || fail "a private file can be moved out"; shot 54-vault-menu; tap "Delete for good"; see "The vault has no trash"; shot 55-vault-delete; tap 'Delete for good"'; sleep 2
[ -z "$(where "Bank letter.pdf")" ] || fail "Bank letter.pdf is still there"
tap "Lock the vault"; see "Vault is locked"; tap "Vault password"; adb shell input text wrong; adb shell input keyevent ENTER; see "Wrong password"; shot 56-vault-wrong
for _ in 1 2 3 4 5; do adb shell input keyevent DEL; done; adb shell input text gardengate; adb shell input keyevent ENTER; see "Passport.jpg"
# A PIN, asked for when the app opens.
tap "Home"; tap "Menu"; tap "Settings"; down "PIN, app lock"; see "The PIN protects"; tap "Set a PIN"; see "Choose a PIN"; adb shell input text 2580; adb shell input keyevent ENTER; sleep 1; adb shell input text 2580; adb shell input keyevent ENTER; see "Change"; shot 57-protection
pin() { for d in 2 5 8 0; do tap "$d\""; done; }
tap "Ask for the PIN when"; see "Enter your PIN"; pin; shot 58-pin; tap 'OK"'; sleep 1
adb shell am force-stop "$ID"; adb shell am start -W -n "$ID/app.nimbus.preview.MainActivity" --ez demo true
see "Sign in to Nimbus"; tap "Phone number"; adb shell input text "+15550100"; adb shell input keyevent ENTER
see "Enter the code"; tap "Code"; adb shell input text 12345; adb shell input keyevent ENTER
see "Nimbus is locked"; shot 59-locked; tap '1"'; tap '1"'; tap '1"'; tap '1"'; tap 'Unlock"'; sleep 2; shot 60-wrong-pin; pin; tap 'Unlock"'; see "Camera"
# Camera backup: turned on, two photos go up, a third one by itself, and they're taken off the phone again.
# The phone lists new photos once they're scanned: by one of these, depending on its version.
photo() {
  local to="/storage/emulated/0/DCIM/Camera/$2.png"; adb push "$OUT/$1.png" "$to" >/dev/null
  for _ in $(seq 10); do
    adb shell content call --uri content://media --method scan_file --arg "$to" >/dev/null 2>&1 || true
    adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://$to" >/dev/null 2>&1 || true
    sleep 1; case "$(adb shell content query --uri content://media/external/images/media --projection _display_name </dev/null || true)" in *"$2.png"*) return ;; esac
  done
  fail "the phone doesn't list $2.png"
}
adb shell mkdir -p /sdcard/DCIM/Camera; photo 3-home Beach; photo 4-folder Harbour
# Backing up waits for Wi-Fi, which an emulator now and then loses.
wifi() { adb shell dumpsys connectivity | grep "Active default network" >/dev/null && adb shell cmd wifi status | grep "Wifi is connected" >/dev/null; }
online() { adb shell svc wifi enable; for _ in $(seq 30); do wifi && break; adb shell cmd wifi connect-network AndroidWifi open >/dev/null 2>&1 || true; sleep 2; done; }
# What only shows once it's backed up. Lost Wi-Fi is brought back: that the app waits for it is right.
backed() { for _ in 1 2 3; do for _ in $(seq 15); do [ -n "$(where "$1")" ] && return; sleep 1; done; wifi || online; done; see "$1"; }
online
tap "Menu"; tap "Settings"; see "Appearance"; down "Camera backup"; see "Back up this phone"; shot 61-camera-off
tap "Back up this phone"; sleep 2; shot 62-camera-access; tap "Allow all"; see "Back up which photos"; shot 63-camera-which; tap "All of them"; sleep 2; [ -z "$(where 'Allow"')" ] || tap 'Allow"'
backed "Up to date"; shot 64-camera-on
photo 5-photos Garden; sleep 8; backed "3 files backed up"; shot 65-camera-by-itself
adb shell input swipe 150 500 150 100 300; sleep 1; shot 66-camera-options; tap "Free up space"; see "Free up space on this phone?"; shot 67-camera-free; tap "Free all"; sleep 2; shot 68-camera-android-asks; tap 'Allow"'; sleep 3; shot 69-camera-freed
[ -z "$(adb shell ls /sdcard/DCIM/Camera | grep png)" ] || fail "the photos are still on the phone"
adb shell input keyevent BACK; sleep 1; adb shell input keyevent BACK; see "Camera backup"; shot 70-home-camera
# What the widget's buttons do.
open_at() { adb shell am start -n "$ID/app.nimbus.preview.MainActivity" --es open "$1" >/dev/null; }
open_at search; see "Close search"; open_at photos; sleep 1; [ -z "$(where "Close search")" ] || fail "still searching"; see "Photos"; shot 71-widget-photos
# Google Photos, a copy on a second account, and the settings kept in Telegram.
tap "Home"; tap "Menu"; tap "Settings"; see "Appearance"; down "Copies and import"; see "Set up a copy"; shot 72-copies
tap "Set up a copy"; see "Continue"; shot 73-second-account; tap "Continue"; see "Other phone number"; sleep 2; adb shell input text "+15550177"; adb shell input keyevent ENTER
see "Telegram sent a code"; sleep 2; adb shell input text 12345; adb shell input keyevent ENTER; see "Up to date"; shot 74-second-on
adb shell input swipe 150 500 150 150 400; sleep 1; tap "Choose ZIP files"; see "Import 5"; shot 75-found; tap "Import 5"; see "5 files imported"; shot 76-imported
adb shell input swipe 150 500 150 100 300; sleep 1; tap "Back up settings"; see "Restore settings from Telegram"; sleep 4; tap "Restore settings from Telegram"; sleep 1; shot 77-backups; tap "Cancel"
# The other looks of the first page, and files kept in Saved Messages instead of the channel.
adb shell input keyevent BACK; sleep 1; adb shell input keyevent BACK; see "Camera"
look() { tap 'Home"'; tap "Menu"; tap "Settings"; down "Home screen"; }
look; see "Drive"; shot 78-looks; tap "Dashboard"; see "Good "; sleep 1; shot 79-dashboard
look; tap "Browse by type"; see "Documents"; shot 80-types; down "PDFs"; see "Garden plan.pdf"; shot 81-pdfs
tap "Close search"; look; tap "Search first"; see "Search your files"; shot 82-search; tap "Search your files"; see "Close search"; tap "Close search"
look; tap "Drive"; see "Camera"; tap "Menu"; tap "Settings"; down "Upload at once"; shot 83-at-once; tap "3 files"; sleep 1; down "Files are kept in"; see "Switch storage?"; shot 84-switch; tap 'Switch"'
see "No files yet"; shot 85-saved-messages; tap "Menu"; tap "Settings"; down "Files are kept in"; see "Switch storage?"; tap 'Switch"'; see "Camera"; shot 86-back
echo "All screens done"

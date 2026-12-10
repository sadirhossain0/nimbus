**Nimbus 1.7.0**
- **People in photos:** see your photos by who's in them. Turn it on under People (in the sidebar on computers, Media → People on phones) or in Settings → People in photos: about 10 MB is downloaded once (31 MB if photo search isn't on), then faces are found and grouped on your device, while Nimbus is open. Anyone seen in at least two photos shows up; tap them to see all their photos. Add a name, join two people who are the same person, take out photos that aren't them, or hide someone. Faces and names stay on this device: they aren't sent anywhere, aren't in settings backups, and are deleted when you log out. Vault photos are never looked at.
- **Linux:** Nimbus for Linux, as a `.deb` (Ubuntu, Debian, Mint…) and an AppImage for any distribution, from the release page. Check for updates gets the same kind you installed. Settings → *Open Nimbus as a drive* says how to open it in Files (GNOME) or Dolphin (KDE).
- **Edit photos:** open a photo and choose Edit (on a computer, also *Edit photo* in its menu). Crop (free, original shape, square, 4:3, 3:4 or 16:9), turn, straighten up to 45° (it zooms in just enough to leave no empty corners), and change light, contrast and colour. Saving keeps the original under Info → Versions, so you can go back; the edited photo keeps when and where it was taken, its favorite, tags and note. PNGs stay PNG; other photos are saved as JPEG. Vault photos can't be edited yet.

**Nimbus 1.6.0**
- **Camera backup** (Android): turn it on in Settings → Camera backup, and photos and videos you take are uploaded to Nimbus, into a folder for each month (*Camera backup/2026-12*). Choose all the photos already on the phone or only new ones, and whether videos and screenshots go too. It waits for Wi-Fi unless you say otherwise. The place a photo was taken is kept, so it shows on Places. Backup runs while Nimbus is open, and in the background until Android closes the app. Nothing on the phone is changed or deleted.
- **Upload links:** let people send you files without Nimbus. Make a link from a folder's menu (*Upload link…*): whoever has it opens it in Telegram and sends photos, videos or files to your own bot, and they land in that folder with who sent them. Any size, nothing is uploaded twice. Set it up once in Settings → Upload links with your bot's token from @BotFather; your other devices and Nimbus TV pick it up. Links can end after a day, a week or a month, be turned off or deleted, and follow their folder when it's renamed. Files arrive while Nimbus or Nimbus TV is open on one of your devices (Telegram keeps them for a day), and the sender gets a 👍 for each one saved.
- **Shared spaces:** folders you keep together with family or friends. Make a space (Home → Shared spaces), send its invite link, and everyone in it can add files and folders and see what the others added, with who added each one. You can rename and move what you added; the owner can remove anything, or make the space *only me* so others can just look. Save anything from a space to your own Nimbus, or add your files to a space from their menu (*Add to a shared space…*). Each space is a Telegram group, so its people see each other's Telegram names. Files in your vault can't be shared.
- **Nimbus as a drive** (Windows and Mac): Settings → Nimbus as a drive shows your folders in File Explorer or Finder (Map network drive / Connect to Server), so any app can open, play or copy files straight from Nimbus, and videos stream without downloading first. Read-only for now, on this computer only, while Nimbus is open; trash, earlier versions and the vault aren't in it, and it's closed while Nimbus is locked.
- **Photo search by what's in them:** type "beach", "dog" or "birthday cake" and photos that show it come up in search, even when their names say nothing about it. Turn it on in Settings → Photo search: about 170 MB is downloaded once, then everything runs on your device and your photos and searches aren't sent anywhere. Photos are looked at in the background while Nimbus is open. Things and places work best ("dog", "pizza", "snow"); English words only. *Remove from this device* deletes the model and what it learned.
- Fixed: on a phone's Home, a tall photo in Suggested covered its file name.
- Fixed: restoring an earlier version could briefly show both versions as the current file.

**Nimbus 1.5.0**
- **What's new, before and after updating:** when an update is offered, see what's new in every version since yours and update now, later, or skip that version. After updating, what's new shows once; Settings → What's new any time. GitHub releases now list just that version's changes.
- **One search for everything:** the search box now also finds settings ("dark mode", "PIN", "clear cache"), things to do ("empty trash", "storage insights", "new folder", "check for updates") and your Telegram chats, next to files, folders and tags. A setting opens Settings on its section; a chat opens in Telegram chats. Small typos are forgiven ("setings").
- On a computer: arrow keys and Enter pick a result, and Ctrl/⌘+K opens search in the Lightbox layout too.
- **Duplicate finder → Select extra copies:** selects every copy but one in each set, ready for Trash. The one you starred, tagged or wrote a note on stays, else the oldest; a copy with missing parts never stays over a complete one.

**Nimbus 1.4.2**
- **Fixed: signing in with two-step verification.** Accounts with a cloud password couldn't sign in on some devices even with the right password. The password step is now done by the app with the device's own crypto: fast on phones and TVs, with a clear message if something goes wrong.
- **Resend code:** the code screen says where the code went (Telegram app or SMS) and offers *Send by SMS instead* after 30 seconds, and *Change number*.
- Sign-in errors stop with their message instead of being retried over and over.

**Nimbus 1.4.1**
- **Backup & restore settings** (Settings → Backup & restore): save your settings to your Telegram or to a file, and restore them on a new device or after reinstalling. Files, sign-in and where files are stored aren't touched.
- **Fixed: videos jumped to the end after seeking** in the Windows and Mac apps (and newer Chrome versions).
- **Fixed: names, notes and tags with `__`, `**`, `~~` or `[text](link)` in them were changed when saved** (Telegram read them as text formatting). They're now saved exactly as typed.

**Nimbus 1.4**
- **Version history:** upload a file with a name that's already in the folder and choose *Replace*: the old one is kept as an earlier version you can open, download, restore or delete. Uploading exactly the same file again is skipped.
- **Folder backup** (Windows and Mac): pick folders on your computer in Settings → Folder backup. New files are uploaded and changed files become a new version, while Nimbus is open. Nothing on your computer is changed or deleted.
- **On this day:** photos you took on today's date in earlier years, at the top of Home.
- **Places:** a map of where your photos were taken (Photos → Places on computers, Media → Places on phones).
- **Rotate photos** in the viewer or the file menu.
- **Rename many files at once:** name + number, replace text, or add text.

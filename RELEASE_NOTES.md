**Nimbus 1.15.0**
- **Half a screen:** Nimbus now fits on half of a Mac's screen, and on every computer a narrow window keeps the full menu, search and details.
- **Photos and Files open faster**, most of all with a big library.
- **Photos grow out of their thumbnail** and go back into it. Swipe between them with your finger, pull down to close.
- **Lists move instead of jumping** when you sort or delete.
- **Faster screens:** on Android phones and tablets with a 90, 120 or 144 Hz screen, Nimbus asks for the full speed. Battery saver or your screen settings can still hold it at 60.
- **Fixed:** with Telegram chats, Shared spaces or Library health open, the rest of the menu seemed to do nothing.
- **Fixed on Android:** if the page inside the app crashes, or Android takes back its memory, it starts again instead of the whole app closing.
- **This is a full update**, bigger than usual. On a Mac with 1.14.0 it installs itself: restart Nimbus when it says it's ready. With an older version, download it and drag it to Applications one last time.

**Nimbus 1.14.0**
- **Mac updates install themselves:** full updates used to open your browser. From the next one on, Nimbus downloads and checks a full update itself, and swaps it in when you restart or close the app. **On a Mac, install this version by hand one last time:** download it, open it, and drag Nimbus to Applications, replacing the old one.
- **Fixed on Mac:** in dark mode the logo in the Dock turned light for a moment when Nimbus closed. (On macOS 26 and newer.)

**Nimbus 1.13.1**
- **For everyone updating from 1.12.0:** 1.13.0 only brought the new screens to apps that were already installed. This one is the full update, a bit bigger than usual, and brings the rest:
  - The logo in the taskbar, Dock and tray follows your system's light and dark mode.
  - On Android the app's icon has a light and a dark version, and on Android 13 and newer *Themed icons* gives it your phone's colours.
  - On Linux, *Restart* after an update opens the AppImage again. When you install this version it may still just close: open it once yourself, and from then on it works.

**Nimbus 1.13.0**
- **A logo that follows light and dark:** the Nimbus logo is light in the light theme and dark in the dark one. On Android 13 and newer, turn on *Themed icons* and it takes your phone's colours, too.
- **Getting ready for the new apps:** we're rebuilding Nimbus in each system's own language, so it starts faster and feels at home on your device. So that you won't have to sign in or set things up again, this version keeps your sign-in and settings ready for them, locked and only on this device. The apps you use stay as they are for now.
- **Fixed on Linux:** after an update, *Restart* closed the AppImage without opening it again.

**Nimbus 1.12.0**
- **Uploads go on in the background on Android:** uploads, downloads and backups carry on with another app open or the screen off, and a notification shows how far they are. Swiping Nimbus away still stops them, and it tells you so.
- **Scan documents:** *New* → *Scan a document* turns photos of pages into one PDF. The edges are found and shadows evened out. With text search on, scanned PDFs can be found by their words.
- **Import from Google Photos:** Settings → Backups. Choose the ZIP files from Google Takeout; dates, places, albums, favorites and descriptions come along.
- **Copy on a second Telegram account:** Settings → Backups. Keeps a second copy of your files on another account of yours, in case you lose the first. Telegram copies them itself, so nothing is downloaded or uploaded.
- **Copy of your library in a folder** (Windows, Mac and Linux apps): keeps your files in a folder on your computer or an external drive too. The vault isn't copied.
- **Keep running with the window closed** (Windows, Mac and Linux apps): folder backup and uploads carry on, and Nimbus can start when you log in. Both are off until you turn them on in Settings → Backups.
- **Faster start:** your saved files show at once, and Nimbus connects to Telegram behind them.
- **On a computer:** paste a copied picture or file with Ctrl+V (⌘V) to upload it, and drag a box over files to select them.
- **Fixed:** Photos and Media looked empty after a failed sync. They now say so, with a *Try again* button.
- **Fixed:** scrollbars were white in the dark theme, and pages could slide sideways on a computer.
- This update is a full download, a bit bigger than usual.

**Nimbus 1.11.1**
- **Drag files onto a folder to move them** (on a computer): drop a file or a selection on a folder, a folder in the side bar, or a folder in the path at the top. The folder lights up while you drag, and you can undo the move. Dropping files from your computer still uploads them.

**Nimbus 1.11.0**
- **Keyboard shortcuts:** press **?** on a computer to see them all, or open Settings → Updates & about → *Keyboard shortcuts*.
- **Smoother loading:** while your files first load, grey placeholders show instead of "This folder is empty", and pictures fade in as they arrive.
- **Fixed:** on a phone, a failed sync wasn't shown in Files, which could look empty. Files and Home now say the sync failed, with a *Try again* button.
- **Fixed:** folders now sort by number, so *Folder 2* comes before *Folder 10*.

**Nimbus 1.10.1**
- **Mac:** two-finger swipe left or right on the trackpad goes back or forward, with an arrow that slides in while you swipe. ⌘[ and ⌘] work too.
- **Tap the Nimbus logo** to go Home. Tap the tab you're already on to jump back to the top (in Files, back to the main folder).
- The icons in the tab bar give a small bounce when you pick them.
- **Mac updates stop asking for your password:** the Mac app is now signed with the same key every time, so macOS keeps letting the new version open your saved data. The first update to 1.10.1 may still ask once.

**Nimbus 1.10.0**
- **Fixed:** when making a file available offline failed partway, Nimbus could also remove saved pieces that another offline file shared with it. Only the failed file's own pieces are cleared now.
- Behind the scenes for Nimbus TV: offline copies can pick up where they stopped, and TV's download settings are included in its settings backups.

**Nimbus 1.9.0**
- **Free up space on this phone** (Android app): in Settings → Backups → Camera backup, Nimbus shows how much space your backed-up photos and videos take on the phone, and can delete them for you.
  - Only photos and videos that camera backup uploaded *and* that are still in Nimbus right now are deleted. Nimbus checks with Telegram first.
  - By default the last 30 days stay on the phone; *Free all* removes everything that's backed up.
  - Android asks you to confirm before anything is deleted. Nothing is removed from Nimbus.
  - Needs Android 11 or newer.

**Nimbus 1.8.1**
- Fixed on phones: in Settings, the *Check now* button and the *Split files larger than*, *Files at once* and *Streaming memory cache* controls covered their text. They now sit beside it.
- The *Browse by type* home no longer offers to "free 0 B of duplicates" when the only copies are empty files.

**Nimbus 1.8.0**
- **A new Home, in four styles:** choose in Settings → Appearance → *Home screen* (on phones too).
  - **Drive** (the new default): suggested files and folders.
  - **Dashboard:** a greeting, quick actions, storage, photo backup and uploads in one place.
  - **Browse by type:** documents, photos, videos, PDFs and more as big tiles, plus clean-up, offline and vault shortcuts.
  - **Search first:** a big search box with ready-made searches such as *PDFs from this month* or *Large videos*.
  - The old Studio and Lightbox layouts are gone: if you used one, Nimbus switches you to Drive.
- **Tidier Settings:** settings are now in nine groups (Account & storage, Backups, Sharing, Smart search, Uploads & playback, Privacy & security, Appearance, This device, Updates & about).
  - On a computer, the groups sit in a list beside the open one.
  - On a phone, tap a group to open it; Back returns to the list.
  - Searching for a setting still takes you straight to it.
- **Sign in with just your phone number:** the apps come with a Telegram API key built in, so there's nothing to set up first. Your own key still works under *Use my own API key*. The website version still asks for a key once.
- **Errors in plain words:**
  - "Telegram asked us to slow down" shows a countdown to when you can try again.
  - When your Telegram sign-in has ended, a message stays up with a *Sign in again* button. Signing in again keeps your offline files.
  - An upload or download that stops moving says so, and a stuck upload can be restarted without sending its finished parts again.
- **One progress line for long jobs:** uploads, downloads, chat copies and backups share one line (above the tabs on a phone, in the sidebar on a computer), with a rough time left. Tap it to open Transfers.
- **Told when it's done:** when a batch of uploads or a copy that took a while finishes, Nimbus says so once ("20 files uploaded"). If Nimbus is in the background, a notification tells you; tap it to open Transfers. Files in the vault are never named.
- **New logo.**
- Moving between Home, Files, Photos, Transfers and Settings fades in gently on computers, and not at all when your system asks for less motion.

**Nimbus 1.7.0**
- **Updates itself in the background:** new versions now download quietly while you use Nimbus and are checked before they're used. When one is ready, Nimbus says so: restart now, or it's there next time you open it. Most updates only bring new screens, so they're about 8 MB instead of a whole new app, on Android, Windows, Mac and Linux. If a new version ever fails to start, Nimbus goes back to the one before by itself. The update window shows what's new and how far the download is. Turn it off in Settings → *Check for updates automatically*.
- **People in photos:** see your photos by who's in them. Turn it on under People (in the sidebar on computers, Media → People on phones) or in Settings → People in photos: about 10 MB is downloaded once (31 MB if photo search isn't on), then faces are found and grouped on your device, while Nimbus is open. Anyone seen in at least two photos shows up; tap them to see all their photos. Add a name, join two people who are the same person, take out photos that aren't them, or hide someone. Faces and names stay on this device: they aren't sent anywhere, aren't in settings backups, and are deleted when you log out. Vault photos are never looked at.
- **Linux:** Nimbus for Linux, as a `.deb` (Ubuntu, Debian, Mint…) and an AppImage for any distribution, from the release page. Check for updates gets the same kind you installed. Settings → *Open Nimbus as a drive* says how to open it in Files (GNOME) or Dolphin (KDE).
- **Edit photos:** open a photo and choose Edit (on a computer, also *Edit photo* in its menu). Crop (free, original shape, square, 4:3, 3:4 or 16:9), turn, straighten up to 45° (it zooms in just enough to leave no empty corners), and change light, contrast and colour. Saving keeps the original under Info → Versions, so you can go back; the edited photo keeps when and where it was taken, its favorite, tags and note. PNGs stay PNG; other photos are saved as JPEG. Vault photos can't be edited yet.
- **Backup health:** see how camera backup (phone) and folder backup (computer) are doing: when each last finished, what the recent backups did, and what to do if something's wrong. Open it from Settings or search for "backup health". If a backup hasn't finished for 3 days, or files keep failing, Nimbus tells you when you open it (once a day at most). On Android, when camera backup has stopped for 3 days, you also get a notification, even if Nimbus isn't open. Android 13 and newer asks once whether Nimbus may show notifications.
- **Album links:** send a folder's photos and videos to people with one link. From a folder's menu choose *Album link…*. A private link (the default) opens in Telegram, and only people you send it to can join. A public link opens in any web browser without Telegram, but anyone who gets or finds it can see the photos, so Nimbus asks first. Photos show as a gallery; videos go as they are. Your notes and tags stay private. Add photos you put in the folder later with one tap, switch between private and public, or stop sharing to delete the album's copies. Your own files stay. Settings → Album links lists them on every device.
- **Faster with big libraries:** with tens of thousands of files, Nimbus starts, opens Photos and opens big folders several times faster, and starring or moving a file no longer freezes it for seconds. Only the photos and files near what's on screen are drawn, so only their thumbnails are downloaded.
- **Search the text in photos and PDFs:** a receipt, a ticket, a screenshot or a scanned bill is found by what's written on it. Turn it on in Settings → *Text in photos and PDFs* (off by default); everything is read on your device. PDFs use the text they carry (up to 40 pages); photos are read in English, and Bangla if you tick it.
- **The engines come with the app** (Windows, Mac, Linux, Android): photo search, people in photos and text reading work as soon as they're turned on, with nothing to download. The website still downloads them once.
- **Videos your computer can't play now play** (Windows, Mac, Linux): Nimbus carries its own video engine and converts what the computer can't handle while it plays: Dolby and DTS sound (which used to play silently), DivX/Xvid, MPEG-2, VC-1, and HEVC on computers without it. When a video still can't play, the message says what's in the file.
- **Copy everything from a chat:** *Copy all to Nimbus* in any group, channel or chat copies every matching file, not just what's on screen. It carries on in the background and after a restart, never copies a file twice, and waits when Telegram asks it to slow down. Groups with topics show them as chips, and copying all can put each topic in its own folder.
- **Report a problem:** Settings → About → *Report a problem* (or *Report* on an error message) opens a GitHub issue filled in for you, with names taken out. You see exactly what's in it before anything leaves your device, and you submit it yourself.
- **Your Telegram login is kept in the system's protected storage** (Windows, Mac, Linux with a keyring, Android) instead of the app's plain storage. Existing logins move over by themselves.
- **Vault files detect tampering:** new files in the private vault are sealed piece by piece, so a file changed or damaged in Telegram refuses to open instead of opening as wrong data. Files already in the vault keep opening as before; re-upload one to give it the new protection.
- **Easier to use with a screen reader**, and filled buttons on computers are easier to read.
- **Guided first run:** a step-by-step guide gets your Telegram API ID set up the first time you open Nimbus.
- **Home-screen widget and Save to Nimbus** (Android): see how backup is doing and start an upload or a search from the home screen, and share anything from another app straight into Nimbus.
- **Library health:** one screen shows your Telegram connection, backups, duplicates and storage, with a button to clear the cache.
- **Phone remote is harder to misuse:** it ignores requests from other websites, slows down repeated code guesses and refuses floods of requests.
- Smoother switching between tabs.
- Fixed: folder backup could lose its record of files when several finished at once, and upload them again. It also now shows the folders it skipped (unreadable, too deep, or past the file limit).
- Safer desktop app: links open in your browser only when they're web addresses, and settings are saved so that a crash mid-write can't leave half a file.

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

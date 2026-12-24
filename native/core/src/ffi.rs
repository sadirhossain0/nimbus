//! The C interface every app calls: JSON text in, JSON text out. One pair of functions means Kotlin,
//! Swift and C# need no generated code, and a new call needs no change in the bridge.
//!
//! Answers are {"ok": …} or {"error": "…", "code": "…", "signedOut": false}. See include/nimbus_core.h.
use crate::about;
use crate::search::Picked;
use crate::retouch::{self, Drag, Edit};
use crate::scan::{self, Look, Quad};
use crate::client::{self, Kind, Page, Queue, Upload, Client, Naming, Ops, Sort, View};
use crate::telegram::{Api, Error, Kind as Talk};
use crate::{config::App, meta, session};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};
use std::future::Future;
use std::path::PathBuf;
#[cfg(feature = "demo")]
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

#[derive(Deserialize)]
#[serde(tag = "call", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Call {
    Version,
    ParseCaption { caption: String },
    BuildCaption { app: App, name: String, meta: meta::Meta },
    Assemble { items: Vec<meta::RawItem> },
    /// Whether the saved sign-in can be used. Never returns the key.
    CheckSession { session: String },

    /// How the person likes the app. The first time with `at`, a file of the app's own to keep them in; `set` changes some of them.
    Settings { at: Option<PathBuf>, #[serde(default)] set: serde_json::Map<String, Value> },
    /// The version, what's new in it, and where to ask for newer ones. `opened` once, when the app has just started.
    About { #[serde(default)] opened: bool },
    /// GitHub's answer to that question, which the app fetches the system's way. `installs`: `update` works here;
    /// `quietly`: it may do so before anyone asks.
    Releases { answer: String },
    /// Where `releases` says `installs`: fetches the newest version and checks it. Answers with its `version`, and the
    /// `file` to install; an AppImage is already in its place. No file: a made-up version.
    Update { #[serde(default)] op: Option<String> },
    /// "Report a problem": a link to a filled-in GitHub issue. `system`: like "Android 16".
    Report { #[serde(default)] note: String, system: String, #[serde(default)] language: String },

    // One signed-in app. These wait for their answer: call them away from the thread that draws.
    /// `saved` is what an earlier answer gave to keep. `cache` is a folder of the app's own, emptied on sign-out.
    /// `known` in the answer: there's a file list from last time to show while refreshing. `api` is only for builds without a built-in one.
    Start { app: App, device: String, saved: Option<String>, cache: PathBuf, api: Option<ApiKey>, #[serde(default)] demo: bool },
    /// Before `start`, when the app has no sign-in of its own: what the app it replaces kept (see `Earlier`), after `settings` had its `at`.
    /// Answers with text for `start` (`saved`), or null. From `ready` on the app keeps the sign-in itself, and the earlier one isn't looked for again. Without `earlier` only whether it's worth looking for one, which it never is in a test version.
    CarryOver { app: App, earlier: Option<crate::client::Earlier>, cache: Option<PathBuf> },
    SendCode { phone: String },
    Code { code: String },
    Password { password: String },
    Qr,
    Ready,
    SignOut,
    Refresh { op: Option<String> },
    /// `understood` in the answer: what of the query was taken as a filter, each with the text that's left without it.
    /// view: folder, all, recent, favorites, photos, videos, music, documents, trash, missing, duplicates (the one to keep, then its copies, which have `copy`). sort: newest, oldest, name, largest.
    List { #[serde(default)] view: View, #[serde(default)] folder: String, #[serde(default)] query: String, #[serde(default)] filters: Picked, #[serde(default)] sort: Sort },
    Overview,
    /// The first page as the settings' `layout` says: a `title` and `status` or null, and its `parts`. What each `is`: folders, memories
    /// (as `memories` has them), files (each with `why` it's there), types and chips (with a `query` to search), search, actions, or storage (as `storage` has it).
    Home,
    /// The person opened a file.
    Opened { key: String },
    /// What takes the room, what could go, and how the library is doing. Where a title has "{}", `bytes` goes.
    Storage,
    /// Every earlier version of every file goes.
    DeleteVersions { op: Option<String> },
    /// How much room pictures and opened files take on this device.
    Kept { #[serde(default)] clear: bool },
    /// With the path of a shared space, that one's.
    Folders { space: Option<String> },
    Thumb { key: String },
    Download { key: String, to: PathBuf, op: Option<String> },
    /// Several files, into a folder on this device. No file there is replaced.
    DownloadAll { keys: Vec<String>, folder: PathBuf, op: Option<String> },
    /// For opening: goes into the app's folder under its own name, and is there at once the next time.
    Open { key: String, op: Option<String> },
    Upload { #[serde(flatten)] file: Upload, op: Option<String> },
    /// Copies on this device, for opening and playing without internet; progress counts bytes. Files say `offline`, `list` has a view and
    /// a filter for them, and `overview` how many there are and the room they take.
    KeepOffline { keys: Vec<String>, op: Option<String> },
    /// Without `keys`, all of them.
    DropOffline { keys: Option<Vec<String>> },
    /// Folders on this computer that are backed up while the app runs, once `ready` was asked. `stored` goes up when there are new files to show.
    /// Each has a `level` (ok, busy, waiting, paused, behind, stopped, problem), and says so in `title`, `detail` and `fix`.
    Backups,
    BackupAdd { path: PathBuf, folder: Option<String> },
    BackupSet { id: String, folder: Option<String>, paused: Option<bool> },
    BackupRemove { id: String },
    /// Without `id`, all of them.
    BackupNow { id: Option<String> },
    /// One line on how the backups are doing: `words`, and `at` if a moment comes after them.
    Line,
    /// Nimbus as a drive on this computer: whether it's `on`, its `url` while it runs, and an `error`. With `renew` it gets another address.
    Drive,
    DriveSet { on: bool, #[serde(default)] renew: bool },
    /// Camera backup on a phone: what's chosen, and how it's going, like one of `backups`.
    Camera,
    CameraSet { #[serde(flatten)] set: crate::client::CameraSet },
    /// How many of these would be backed up.
    CameraCount { items: Vec<crate::client::Shot> },
    /// Starts a round with everything on the phone. `todo` has what to hand over with `cameraStore`, as an open file, until one answers
    /// `go: false`; `cameraEnd` ends it. Null: it's off, or `refresh` has to come first.
    CameraPlan { items: Vec<crate::client::Shot> },
    CameraStore { id: i64, #[serde(flatten)] file: Upload, op: Option<String> },
    CameraEnd { hold: Option<String>, error: Option<String> },
    /// What's safely in Nimbus and can go from the phone. `refresh` first.
    CameraFree { items: Vec<crate::client::Shot>, #[serde(rename = "keepAfter")] keep_after: Option<i64> },
    /// A copy of the whole library in a folder on this computer, kept up to date while the app runs. Null: there's none.
    LibraryCopy,
    /// For a folder someone picked: where the copy would go, its `files` and `bytes`, the `free` room, and `again` when there is one already. `go` starts it.
    LibraryCopyTo { path: PathBuf, #[serde(default)] go: bool },
    LibraryCopyPause { on: bool },
    LibraryCopyNow,
    LibraryCopyStop,
    /// A copy of the library on another of the person's Telegram accounts. `open`: this library is itself such a copy, on that account.
    /// `copy`: null, or its `name`, `state`, `title` (how it's going) and `paused`.
    SecondCopy,
    /// Copies this account may carry on with (`posting`), and those it holds (`own`), each with `id` and `name`.
    SecondFind,
    SecondUse { id: String },
    /// The other account signs in to hold a new copy: `phone`, then `code`, maybe `password`; with none of them by QR code. Answers with a
    /// `step` like the app's own sign-in; after "done" the copy has started, and that account is signed out again.
    SecondSignIn { phone: Option<String>, code: Option<String>, password: Option<String> },
    SecondCancel,
    SecondPause { on: bool },
    /// Looks through everything that's there.
    SecondNow,
    SecondStop,
    /// The library becomes the copy with this `id`, or without one this account's own again. Answers like `ready`; `refresh` comes next.
    OpenCopy { id: Option<String> },
    /// Where files are kept: `saved` for Saved Messages, or the private channel. Answers like `ready`.
    KeepIn { saved: bool },
    /// Whether that's Saved Messages now.
    KeptIn,
    /// Shared spaces: `id`, `title`, the `path` they're listed with (view "space"), `mine`, `open` (everyone may add), `add` (this account may) and
    /// that in `words`. A path in a space works for `list`, `newFolder`, `plan`, `upload` and `copy` like any other. Its files say `space`: who
    /// added it (`by`), and whether this account may `rename` and `move` it (`mine`) and delete it (`remove`, with `deleteForever`). `copy` and
    /// `chatTake` bring them into the person's own files.
    Spaces,
    /// Reads one from Telegram, before `list` and now and then. Answers like one of `spaces`, with `changed`.
    SpaceRefresh { path: String },
    SpaceMake { name: String },
    SpaceJoin { link: String },
    /// The `link` that lets people in, and `words` to show with it. `fresh`: another one.
    SpaceLink { id: String, #[serde(default)] fresh: bool },
    SpacePeople { id: String },
    SpaceOpen { id: String, open: bool },
    /// With `delete` the person's own is deleted, for everyone in it.
    SpaceLeave { id: String, #[serde(default)] delete: bool },
    /// The person's Telegram chats: `id`, `title`, `kind`, that in `words`, and whether files can be sent there (`post`). Saved Messages is only for sending.
    Chats,
    /// Answers like `list`, for a chat: `kind` is all, video, photo, file or music, and `topic` one of the `topics` in the answer. With `more` the next page is added.
    /// These files say `chat`: they can be opened, played and downloaded, and copied with `chatTake`, but not changed.
    ChatFiles { chat: String, #[serde(default)] kind: Talk, #[serde(default)] query: String, topic: Option<i64>, #[serde(default)] more: bool },
    /// Copies them into a folder.
    ChatTake { keys: Vec<String>, folder: String, op: Option<String> },
    /// Copies everything that fits, by itself, also after a restart. `chatCopies` says how it's going, and `stored` in `backups` goes up.
    ChatTakeAll { chat: String, #[serde(default)] kind: Talk, #[serde(default)] query: String, topic: Option<i64>, folder: String, #[serde(default)] per_topic: bool },
    ChatCopies,
    /// `to`: pause, go or stop.
    ChatCopySet { id: String, to: client::Turn },
    /// Sends stored files to a chat. Without one, only says `what` that would be, its `bytes`, and a `note` to show with the question.
    /// Links that let anyone send files into a folder: the `bot` that takes them, and the `links`.
    UploadLinks,
    /// Every one of these answers like `uploadLinks`, but for the check's steps and the new link itself.
    UploadBotConnect { token: String },
    UploadBotCheck,
    UploadBotDisconnect,
    UploadLinkMake { folder: String, #[serde(default)] name: String, #[serde(default)] days: i64 },
    /// Without `on` it's deleted.
    UploadLinkSet { code: String, on: Option<bool> },
    /// What a bot that downloads needs to be told; with its `username`, it may post into the channel.
    DownloaderBot { username: Option<String> },
    /// Links that show a folder's photos and videos to anyone.
    AlbumLinks,
    AlbumOf { folder: String },
    AlbumMake { folder: String, #[serde(default)] title: String, #[serde(default)] public: bool, op: Option<String> },
    AlbumAdd { id: String, op: Option<String> },
    AlbumPublic { id: String, on: bool },
    AlbumStop { id: String },
    ChatSend { keys: Vec<String>, chat: Option<String>, op: Option<String> },
    /// Import from Google Photos, with the ZIPs of a Google Takeout export: where it is, in words. While it runs, `stored` in `backups` goes up too.
    Takeout,
    /// Finds out what's in them; `takeoutStart` then starts it, `takeoutCancel` lets them go.
    TakeoutRead { files: Vec<client::Export>, op: Option<String> },
    TakeoutStart,
    TakeoutCancel,
    TakeoutStop,
    /// Backups of these settings in Telegram, newest first: `id`, `at`, `device`, `version`.
    Prefs,
    PrefsSave,
    /// The same as a file: its `name` and `text`.
    PrefsFile,
    /// What's in one (by its `id`, or the `text` of a file), and how many settings it `changes`; with `go` it does.
    PrefsRestore { id: Option<String>, text: Option<String>, #[serde(default)] go: bool },
    /// The files in what was picked or dropped, also in folders, and the folder each goes to.
    /// `files`: ones the app found itself, where it has no paths to give (Android).
    Plan { #[serde(default)] paths: Vec<PathBuf>, #[serde(default)] files: Vec<crate::client::Found>, folder: String, #[serde(default)] vault: bool },
    /// Uploads that stopped half-way. `upload` with the same file goes on.
    Unfinished,
    DropUnfinished { name: String, folder: String, changed: i64 },
    Details { key: String },
    /// Earlier versions: `open` and `download` take their keys too.
    RestoreVersion { key: String },
    DeleteVersion { key: String },

    // Changes to stored files. `keys` are files; progress counts files. After an error the list can still have
    // changed: what was done before it stays done.
    NewFolder { folder: String, name: String },
    RenameFolder { path: String, name: String, op: Option<String> },
    /// Answers with the `keys` and `folders` that `restore` takes to undo it.
    DeleteFolder { path: String, op: Option<String> },
    Rename { key: String, name: String },
    /// Answers with the new names and any `problem` with them; only `go` gives them to the files.
    RenameMany { keys: Vec<String>, how: Naming, #[serde(default)] go: bool, op: Option<String> },
    Move { keys: Vec<String>, folder: String, op: Option<String> },
    Copy { keys: Vec<String>, folder: String, op: Option<String> },
    Favorite { keys: Vec<String>, on: bool, op: Option<String> },
    /// With a `note`, these are all of the file's tags; without, they're added to what each file has.
    Tag { keys: Vec<String>, tags: Vec<String>, note: Option<String>, op: Option<String> },
    Trash { keys: Vec<String>, op: Option<String> },
    Restore { keys: Vec<String>, #[serde(default)] folders: Vec<String>, op: Option<String> },
    /// From Telegram, for good. Only files in the trash; without `keys` all of them.
    DeleteForever { keys: Option<Vec<String>>, op: Option<String> },
    /// These files as they are now, for a viewer to keep up with changes. Those in the trash or gone aren't in the answer.
    Look { keys: Vec<String> },
    /// Photos: quarter turns, 90 or -90. Files have a `turn` to show them with; `thumb` is turned already.
    Turn { keys: Vec<String>, by: i64, op: Option<String> },
    /// A small picture of the photo with these changes, not cropped, for drawing the crop's box over it.
    Preview { key: String, #[serde(default)] edit: Edit, op: Option<String> },
    /// Stores the edited photo; the one before becomes an earlier version. Answers with the new `key`.
    SaveEdit { key: String, edit: Edit, op: Option<String> },
    /// Where the crop's box is after a drag. Answers at once.
    Crop { #[serde(flatten)] drag: Drag },
    /// From this day in earlier years: a `title` and `years`, each with a `title`, a `date` and its `files`.
    Memories,
    /// For a map at this zoom: `pins` with `lat`, `lon`, a `count`, a `cover` and either `bounds` to go closer to or the `keys` of the
    /// photos to open; the `bounds` of all of them (south, west, north, east); and how many photos are `waiting` to be read, with the `bytes` that takes.
    Places { zoom: f64 },
    /// Reads where the waiting photos were taken. Many of them: ask the person first.
    FindPlaces { op: Option<String> },

    /// Finding by what's in photos (`photos`), who's in them (`people`) and what's written in photos and PDFs (`text`). All on this device.
    Smart,
    SmartSet { what: Kind, on: bool },
    SmartRemove { what: Kind },
    /// `mobile`: read files on mobile data too. `metered`: an app says when that's the connection.
    SmartNetwork { mobile: Option<bool>, metered: Option<bool> },
    /// Next to `list`, with the same place, words and filters: photos that show them, and files they're written in.
    SmartFound { #[serde(default)] view: View, #[serde(default)] folder: String, query: String, #[serde(default)] filters: Picked },
    /// Everyone in the photos; with a `key`, those in that one. Their photos: `list` with the view `person` and their id as the folder.
    People { key: Option<String> },
    /// Answers with the `id` they have then: someone with the same name is the same person.
    PersonName { id: String, name: String },
    PersonHide { id: String, hidden: bool },
    PersonJoin { id: String, into: String },
    /// These photos don't show them.
    PersonNot { id: String, keys: Vec<String> },

    // Playing. The address works while the app runs, also for jumping ahead, and only on this device.
    /// `url` for the system's player, `from` where it was stopped, and `subtitles` lying next to it.
    Stream { key: String },
    /// For a film this system's player may not do: `url` of it converted, `why` in words, `long` in seconds, and its `sounds` by
    /// name. Null: play it as it is. `again`: that was tried, and didn't work.
    /// `mode`: "night" or "voices", for what's done to its sound.
    Convert { key: String, #[serde(default)] again: bool, #[serde(default)] mode: String },
    /// Another of its `sounds`: open the address again after this.
    ConvertSound { track: usize },
    ConvertStop,
    #[cfg(feature = "demo")]
    ConvertSaid,
    /// Every few seconds while playing, and when leaving: `at` seconds of `of`.
    Stopped { key: String, at: f64, of: f64 },
    /// Lines with `from`, `to` and `text`, of a stored file or one on this device.
    Subtitles { key: Option<String>, path: Option<PathBuf>, op: Option<String> },
    /// Music: which one comes now, after next, back or ended. Null: it stops. Answers at once.
    Queue { #[serde(flatten)] queue: Queue },
    /// What to say after uploading `of` files, when these (`name` and `text`, what went wrong) stayed behind. A file with the code
    /// APP is the only one that can't go: the rest goes on without it. After any other code nothing else would go, either. Answers at once.
    NotSent { of: usize, all: Vec<client::Left> },

    // Reading. Files say what they open with here: `opens` is photo, video, audio, pdf, archive, text, or null for another app.
    /// The `text` of a stored file or one on this device.
    Text { key: Option<String>, path: Option<PathBuf>, op: Option<String> },
    /// One folder of a ZIP or RAR: `folders`, `files`, the `count` in all of it. The codes ARCHIVE_PASSWORD and
    /// ARCHIVE_PASSWORD_WRONG mean: ask for one, and call again with it.
    Archive { key: String, #[serde(default)] folder: String, password: Option<String>, op: Option<String> },
    /// Takes `paths` out, or everything: into a folder on this device (`to`), into one in Nimbus (`folder`), or one file for opening.
    Unpack { key: String, password: Option<String>, paths: Option<Vec<String>>, to: Option<PathBuf>, folder: Option<String>, op: Option<String> },
    /// Makes a ZIP of these files, stored in `folder` or saved as `to`.
    Pack { keys: Vec<String>, name: String, password: Option<String>, to: Option<PathBuf>, folder: Option<String>, op: Option<String> },
    /// Whether the file is still what was stored: `same` is true, false, or null when no checksum was kept.
    Check { key: String, op: Option<String> },

    // Scanning paper. A page has an `id`, its `photo` (small), `width`, `height`, four `corners` (parts of the picture: top left,
    // top right, bottom right, bottom left), whether they were `found`, a `look`, and a `name` for the PDF.
    /// The code SCAN_PICTURE means: the engine can't read this kind. Try again with a JPEG the system made of it.
    ScanAdd { path: Option<PathBuf>, fd: Option<i32> },
    /// Answers with the page that replaces it.
    ScanTurn { id: String, corners: Quad },
    /// Where the corners are after dragging one (`at`: 0 to 3) `to` a place. Answers at once.
    ScanCorner { corners: Quad, at: usize, to: [f64; 2] },
    /// The finished page: `path`, `width`, `height`. `look` is color, gray, bw or photo.
    ScanPage { id: String, corners: Quad, look: Look },
    /// Finished pages as one PDF in `folder`; then the scan is over. Answers like `upload`.
    ScanSave { pages: Vec<Page>, name: String, folder: String, op: Option<String> },
    /// Throws the photos away.
    ScanClose,

    // A PIN for the app itself. `settings` says whether there is one (`pin`), and what it's for: `lockOnOpen`, `protect`, `biometric`.
    /// The error's text says what's wrong, also when there's a wait after too many tries.
    PinCheck { pin: String },
    /// The system knew who it is (a finger or a face), so the PIN wasn't asked for.
    Unlocked,
    /// `pin` is the one there is, if any. Without a `new` one it's taken away.
    PinSet { pin: Option<String>, new: Option<String> },

    // The private vault: encrypted on this device. Its files come from `list` with the view "vault" and say `vault`; `upload` puts
    // files in with `vault` (and `plan`, for what was picked). They can be renamed, turned, tagged, favorites, opened and downloaded. The code
    // VAULT_LOCKED means: ask for the password again.
    /// `state` is none, locked or open; `files`, `bytes`, and `unfinished` uploads: adding the same file again goes on with one.
    Vault,
    /// Answers with the recovery `code`: it's shown once, and opens the vault when the password is forgotten.
    VaultCreate { password: String },
    /// With one of them. The code VAULT_WRONG means it isn't right. After the recovery `code`, ask for a new password.
    VaultOpen { password: Option<String>, code: Option<String> },
    /// Also closes everything that shows its files: do that first.
    VaultLock,
    VaultPassword { password: String },
    /// From Telegram, for good: it has no trash.
    VaultDelete { keys: Vec<String>, op: Option<String> },
    VaultDropUnfinished,

    /// Null when nothing with this name is running.
    /// How far it is. For files that go one after the other: the bytes of those `before`, and of all of them.
    Progress {
        op: String,
        #[serde(default)]
        before: u64,
        whole: Option<u64>,
    },
    Cancel { op: String },
}

#[derive(Deserialize)]
struct ApiKey {
    id: i32,
    hash: String,
}

impl From<String> for Fail {
    fn from(t: String) -> Self {
        t.as_str().into()
    }
}

/// What went wrong: a sentence for people, a code for "Copy details", and whether to show sign-in again.
pub struct Fail {
    pub text: String,
    pub code: String,
    pub signed_out: bool,
}
impl From<&str> for Fail {
    fn from(t: &str) -> Self {
        Fail { text: t.into(), code: "APP".into(), signed_out: false }
    }
}
impl From<Error> for Fail {
    fn from(e: Error) -> Self {
        Fail { text: e.to_string(), code: e.code(), signed_out: e.signed_out() }
    }
}

static CLIENT: Mutex<Option<Arc<Client>>> = Mutex::new(None);
#[cfg(feature = "demo")]
static DEMO: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static OPS: LazyLock<Ops> = LazyLock::new(Ops::default);
static RUNTIME: LazyLock<Option<tokio::runtime::Runtime>> = LazyLock::new(|| tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().ok());

/// Waits for work that needs the connection.
pub fn wait<T, E: Into<Fail>>(f: impl Future<Output = Result<T, E>>) -> Result<T, Fail> {
    RUNTIME.as_ref().ok_or("This device couldn't start Nimbus's connection.")?.block_on(f).map_err(Into::into)
}
/// Uploads the way the settings say.
fn as_chosen(file: &mut Upload) {
    let s = about::settings();
    file.part_mb.get_or_insert(s.split_mb);
    file.thumbnail.get_or_insert(s.thumbnails);
    file.checksum.get_or_insert(s.checksums);
}
/// A name for something long, for `progress` and `cancel`.
pub fn begin(op: Option<String>) -> crate::client::Running<'static> {
    OPS.begin(op)
}
fn set_client(c: Option<Client>) {
    let old = std::mem::replace(&mut *CLIENT.lock().unwrap_or_else(PoisonError::into_inner), c.map(Arc::new));
    drop(old);
}
/// The app that was started.
pub fn client() -> Result<Arc<Client>, Fail> {
    CLIENT.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or_else(|| "The app hasn't started yet.".into())
}

/// The app with a made-up account.
#[cfg(feature = "demo")]
pub fn start_demo(c: Client, cache: &std::path::Path) -> Value {
    let answer = json!({ "signedIn": c.signed_in(), "known": c.known() });
    about::keep_troubles(cache, c.signed_in());
    set_client(Some(c));
    DEMO.store(true, Relaxed);
    answer
}
fn start(app: App, device: String, saved: Option<String>, cache: PathBuf, api: Option<ApiKey>, demo: bool) -> Result<Value, Fail> {
    let built_in = option_env!("NIMBUS_API_ID").and_then(|i| i.trim().parse().ok()).zip(option_env!("NIMBUS_API_HASH").map(|h| h.trim().to_string()).filter(|h| !h.is_empty()));
    let api = api.map(|a| (a.id, a.hash)).or(built_in);
    if demo {
        #[cfg(feature = "demo")]
        {
            let answer = start_demo(crate::demo::client(app, saved.is_some_and(|s| !s.is_empty()), &cache), &cache);
            return Ok(answer);
        }
        #[cfg(not(feature = "demo"))]
        return Err("This build has no demo account.".into());
    }
    let (id, hash) = api.ok_or("This build has no Telegram API key.")?;
    let c = wait(async { Client::start(app, Api { id, hash, device }, saved.as_deref(), &cache) })?;
    let answer = json!({ "signedIn": c.signed_in(), "known": c.known() });
    about::keep_troubles(&cache, c.signed_in());
    set_client(Some(c));
    Ok(answer)
}

fn ready() -> Result<Value, Fail> {
    let c = client()?;
    let r = wait(c.ready())?;
    wait(async { c.keep_backing_up(as_chosen); c.keep_library_copy(); c.keep_second_copy(); c.keep_chat_copies(); c.keep_links(); c.keep_smart(); c.drive_start().await; Ok::<_, Error>(()) })?;
    Ok(r)
}

fn run(c: Call) -> Result<Value, Fail> {
    Ok(match c {
        Call::Version => json!(env!("CARGO_PKG_VERSION")),
        Call::ParseCaption { caption } => json!(meta::parse_caption(&caption)),
        Call::BuildCaption { app, name, meta } => json!(meta::build_caption(app, &name, &meta)),
        Call::Assemble { items } => json!(meta::assemble(&items)),
        Call::CheckSession { session } => json!({ "server": session::import(&session)?.home_dc }),
        Call::Settings { at, set } => about::set(at, set)?,
        Call::About { opened } => about::about(opened),
        Call::Releases { answer } => about::releases(&answer)?,
        Call::Update { op } => crate::update::update(&OPS.begin(op).op).map_err(|e| match e {
            crate::update::Wrong::Cancelled => Fail::from(crate::client::cancelled()),
            crate::update::Wrong::Said(t) => t.into(),
        })?,
        Call::Report { note, system, language } => about::report(&note, &system, &language),
        Call::Start { app, device, saved, cache, api, demo } => start(app, device, saved, cache, api, demo)?,
        Call::CarryOver { app, earlier: Some(e), cache: Some(cache) } => crate::client::take(app, e, &cache, option_env!("NIMBUS_API_ID").and_then(|i| i.trim().parse().ok()))?,
        Call::CarryOver { .. } => (crate::update::released() && crate::client::wanted()).into(),
        Call::SendCode { phone } => wait(client()?.send_code(&phone))?,
        Call::Code { code } => wait(client()?.code(&code))?,
        Call::Password { password } => wait(client()?.password(&password))?,
        Call::Qr => wait(client()?.qr())?,
        Call::Ready => ready()?,
        Call::SignOut => {
            let r = wait(client()?.sign_out());
            // Without a connection the person is still signed out here; Telegram lists it under Devices.
            set_client(None);
            about::forget_troubles();
            about::pin_forget();
            let _ = crate::client::carried();
            r?
        }
        Call::Refresh { op } => wait(client()?.refresh(&OPS.begin(op).op))?,
        Call::List { view, folder, query, filters, sort } => client()?.list(view, &folder, &query, filters.filters(), sort),
        Call::Overview => client()?.overview(),
        Call::Home => client()?.home(chrono::Local::now()),
        Call::Opened { key } => client()?.opened(&key),
        Call::Storage => client()?.storage(),
        Call::DeleteVersions { op } => wait(client()?.delete_versions(&OPS.begin(op).op))?,
        Call::Kept { clear } => client()?.kept(clear),
        Call::Folders { space } => client()?.folders(space.as_deref()),
        Call::Thumb { key } => wait(client()?.thumbnail(&key))?,
        Call::Download { key, to, op } => wait(client()?.download(&key, &to, &OPS.begin(op).op))?,
        Call::DownloadAll { keys, folder, op } => wait(client()?.download_all(&keys, &folder, &OPS.begin(op).op))?,
        Call::Open { key, op } => wait(client()?.open(&key, &OPS.begin(op).op))?,
        Call::Upload { mut file, op } => {
            as_chosen(&mut file);
            wait(client()?.upload(file, &OPS.begin(op).op))?
        }
        Call::KeepOffline { keys, op } => wait(client()?.keep_offline(&keys, &OPS.begin(op).op))?,
        Call::DropOffline { keys } => client()?.drop_offline(keys.as_deref())?,
        Call::Backups => client()?.backups(),
        Call::BackupAdd { path, folder } => client()?.backup_add(&path, folder.as_deref())?,
        Call::BackupSet { id, folder, paused } => client()?.backup_set(&id, folder.as_deref(), paused)?,
        Call::BackupRemove { id } => client()?.backup_remove(&id)?,
        Call::BackupNow { id } => client()?.backup_now(id.as_deref()),
        Call::Line => client()?.line(),
        Call::Drive => client()?.drive(),
        Call::DriveSet { on, renew } => wait(client()?.drive_set(on, renew))?,
        Call::Camera => client()?.camera(),
        Call::CameraSet { set } => client()?.camera_set(set)?,
        Call::CameraCount { items } => client()?.camera_count(&items),
        Call::CameraPlan { items } => client()?.camera_plan(items),
        Call::CameraStore { id, mut file, op } => {
            as_chosen(&mut file);
            wait(client()?.camera_store(id, file, &OPS.begin(op).op))?
        }
        Call::CameraEnd { hold, error } => client()?.camera_end(hold, error),
        Call::CameraFree { items, keep_after } => client()?.camera_free(&items, keep_after),
        Call::LibraryCopy => client()?.library_copy(),
        Call::LibraryCopyTo { path, go } => client()?.library_copy_to(&path, go)?,
        Call::LibraryCopyPause { on } => client()?.library_copy_pause(on)?,
        Call::LibraryCopyNow => client()?.library_copy_now(),
        Call::LibraryCopyStop => client()?.library_copy_stop(),
        Call::SecondCopy => client()?.second_copy(),
        Call::SecondFind => wait(client()?.second_find())?,
        Call::SecondUse { id } => wait(client()?.second_use(&id))?,
        Call::SecondSignIn { phone, code, password } => wait(client()?.second_sign_in(phone.as_deref(), code.as_deref(), password.as_deref()))?,
        Call::SecondCancel => client()?.second_cancel(),
        Call::SecondPause { on } => client()?.second_pause(on)?,
        Call::SecondNow => client()?.second_now(),
        Call::SecondStop => client()?.second_stop(),
        Call::OpenCopy { id } => {
            wait(client()?.open_copy(id.as_deref()))?;
            ready()?
        }
        Call::KeepIn { saved } => {
            if OPS.busy() {
                return Err(client::other("Something is still being uploaded or downloaded. Try again when it's done.").into());
            }
            wait(client()?.keep_in(saved))?;
            ready()?
        }
        Call::KeptIn => json!({ "saved": client()?.in_saved() }),
        Call::Spaces => wait(client()?.spaces())?,
        Call::SpaceRefresh { path } => wait(client()?.space_refresh(&path))?,
        Call::SpaceMake { name } => wait(client()?.space_make(&name))?,
        Call::SpaceJoin { link } => wait(client()?.space_join(&link))?,
        Call::SpaceLink { id, fresh } => wait(client()?.space_link(&id, fresh))?,
        Call::SpacePeople { id } => wait(client()?.space_people(&id))?,
        Call::SpaceOpen { id, open } => wait(client()?.space_open(&id, open))?,
        Call::SpaceLeave { id, delete } => wait(client()?.space_leave(&id, delete))?,
        Call::Chats => wait(client()?.chats())?,
        Call::ChatFiles { chat, kind, query, topic, more } => wait(client()?.chat_files(&chat, kind, &query, topic, more))?,
        Call::ChatTake { keys, folder, op } => wait(client()?.chat_take(&keys, &folder, &OPS.begin(op).op))?,
        Call::ChatTakeAll { chat, kind, query, topic, folder, per_topic } => wait(client()?.chat_take_all(&chat, kind, &query, topic, &folder, per_topic, Value::Null))?,
        Call::ChatCopies => client()?.chat_copies(),
        Call::ChatCopySet { id, to } => client()?.chat_copy_set(&id, to),
        Call::UploadLinks => wait(client()?.upload_links())?,
        Call::UploadBotConnect { token } => wait(client()?.bot_connect(&token))?,
        Call::UploadBotCheck => wait(client()?.bot_check())?,
        Call::UploadBotDisconnect => wait(client()?.bot_disconnect())?,
        Call::UploadLinkMake { folder, name, days } => wait(client()?.upload_link_make(&folder, &name, days))?,
        Call::UploadLinkSet { code, on } => wait(client()?.upload_link_set(&code, on))?,
        Call::DownloaderBot { username } => wait(client()?.downloader_bot(username.as_deref()))?,
        Call::AlbumLinks => wait(client()?.album_links())?,
        Call::AlbumOf { folder } => wait(client()?.album_of(&folder))?,
        Call::AlbumMake { folder, title, public, op } => wait(client()?.album_make(&folder, &title, public, &OPS.begin(op).op))?,
        Call::AlbumAdd { id, op } => wait(client()?.album_add(&id, &OPS.begin(op).op))?,
        Call::AlbumPublic { id, on } => wait(client()?.album_public(&id, on))?,
        Call::AlbumStop { id } => wait(client()?.album_stop(&id))?,
        Call::ChatSend { keys, chat, op } => wait(client()?.chat_send(&keys, chat.as_deref(), &OPS.begin(op).op))?,
        Call::Takeout => client()?.takeout(),
        Call::TakeoutRead { files, op } => {
            // The made-up account has a made-up export, for the walk through the app.
            #[cfg(feature = "demo")]
            let files = if files.is_empty() && DEMO.load(Relaxed) { vec![crate::demo::export()] } else { files };
            wait(client()?.takeout_read(files, &OPS.begin(op).op))?
        }
        Call::TakeoutStart => {
            let c = client()?;
            wait(async { c.takeout_start(as_chosen) })?
        }
        Call::TakeoutCancel => client()?.takeout_cancel(),
        Call::TakeoutStop => client()?.takeout_stop(),
        Call::Smart => client()?.smart(),
        Call::SmartSet { what, on } => { let c = client()?; wait(async { c.smart_set(what, on) })? }
        Call::SmartRemove { what } => { let c = client()?; wait(async { c.smart_remove(what) })? }
        Call::SmartNetwork { mobile, metered } => client()?.smart_network(mobile, metered)?,
        Call::SmartFound { view, folder, query, filters } => wait(client()?.smart_found(view, &folder, &query, filters.filters()))?,
        Call::People { key } => client()?.people(key.as_deref()),
        Call::PersonName { id, name } => client()?.person_name(&id, &name)?,
        Call::PersonHide { id, hidden } => client()?.person_hide(&id, hidden)?,
        Call::PersonJoin { id, into } => client()?.person_join(&id, &into)?,
        Call::PersonNot { id, keys } => client()?.person_not(&id, &keys)?,
        Call::Prefs => client()?.prefs(),
        Call::PrefsSave => wait(client()?.prefs_save())?,
        Call::PrefsFile => client()?.prefs_file()?,
        Call::PrefsRestore { id, text, go } => client()?.prefs_restore(id.as_deref(), text.as_deref(), go)?,
        Call::Plan { paths, files, folder, vault } => client()?.plan(&paths, files, &folder, vault)?,
        Call::Unfinished => client()?.unfinished(),
        Call::DropUnfinished { name, folder, changed } => { wait(client()?.drop_unfinished(&name, &folder, changed))? }
        Call::Details { key } => client()?.details(&key)?,
        Call::RestoreVersion { key } => wait(client()?.restore_version(&key))?,
        Call::DeleteVersion { key } => wait(client()?.delete_version(&key))?,
        Call::NewFolder { folder, name } => wait(client()?.new_folder(&folder, &name))?,
        Call::RenameFolder { path, name, op } => wait(client()?.rename_folder(&path, &name, &OPS.begin(op).op))?,
        Call::DeleteFolder { path, op } => wait(client()?.delete_folder(&path, &OPS.begin(op).op))?,
        Call::Rename { key, name } => wait(client()?.rename(&key, &name))?,
        Call::RenameMany { keys, how, go, op } => wait(client()?.rename_many(&keys, &how, go, &OPS.begin(op).op))?,
        Call::Move { keys, folder, op } => wait(client()?.move_files(&keys, &folder, &OPS.begin(op).op))?,
        Call::Copy { keys, folder, op } => wait(client()?.copy_files(&keys, &folder, &OPS.begin(op).op))?,
        Call::Favorite { keys, on, op } => wait(client()?.favorite(&keys, on, &OPS.begin(op).op))?,
        Call::Tag { keys, tags, note, op } => wait(client()?.tag(&keys, tags, note.as_deref(), &OPS.begin(op).op))?,
        Call::Look { keys } => client()?.look(&keys),
        Call::Turn { keys, by, op } => wait(client()?.turn(&keys, by, &OPS.begin(op).op))?,
        Call::Preview { key, edit, op } => wait(client()?.preview(&key, edit, &OPS.begin(op).op))?,
        Call::SaveEdit { key, edit, op } => wait(client()?.save_edit(&key, edit, as_chosen, &OPS.begin(op).op))?,
        Call::Crop { drag } => json!(retouch::dragged(&drag)),
        Call::Memories => client()?.memories(chrono::Local::now()),
        Call::Places { zoom } => client()?.places(zoom),
        Call::FindPlaces { op } => wait(client()?.find_places(&OPS.begin(op).op))?,
        Call::Stream { key } => wait(client()?.stream(&key))?,
        Call::Convert { key, again, mode } => wait(client()?.convert(&key, again, &mode))?,
        Call::ConvertSound { track } => { client()?.convert_sound(track); Value::Null }
        #[cfg(feature = "demo")]
        Call::ConvertSaid => json!(client()?.convert_said()),
        Call::ConvertStop => { client()?.convert_stop(); Value::Null }
        Call::Stopped { key, at, of } => client()?.stopped(&key, at, of)?,
        Call::Subtitles { key, path, op } => wait(client()?.subtitles(key.as_deref(), path.as_deref(), &OPS.begin(op).op))?,
        Call::Text { key, path, op } => wait(client()?.text(key.as_deref(), path.as_deref(), &OPS.begin(op).op))?,
        Call::Archive { key, folder, password, op } => wait(client()?.archive(&key, &folder, password, &OPS.begin(op).op))?,
        Call::Unpack { key, password, paths, to, folder, op } => wait(client()?.unpack(&key, password, paths.as_deref(), to.as_deref(), folder.as_deref(), as_chosen, &OPS.begin(op).op))?,
        Call::Pack { keys, name, password, to, folder, op } => wait(client()?.pack(&keys, &name, password.filter(|p| !p.is_empty()), to.as_deref(), folder.as_deref(), as_chosen, &OPS.begin(op).op))?,
        Call::Check { key, op } => wait(client()?.check(&key, &OPS.begin(op).op))?,
        Call::Queue { queue } => json!(client::turn_to(&queue)),
        Call::NotSent { of, all } => json!(client::not_sent(of, &all)),
        Call::Trash { keys, op } => wait(client()?.trash(&keys, &OPS.begin(op).op))?,
        Call::Restore { keys, folders, op } => wait(client()?.restore(&keys, &folders, &OPS.begin(op).op))?,
        Call::DeleteForever { keys, op } => wait(client()?.delete_forever(keys.as_deref(), &OPS.begin(op).op))?,
        Call::ScanAdd { path, fd } => wait(client()?.scan_add(path, fd))?,
        Call::ScanTurn { id, corners } => wait(client()?.scan_turn(&id, corners))?,
        Call::ScanCorner { corners, at, to } => json!(scan::moved(corners, at, to)),
        Call::ScanPage { id, corners, look } => wait(client()?.scan_page(&id, corners, look))?,
        Call::ScanSave { pages, name, folder, op } => wait(client()?.scan_save(pages, &name, &folder, as_chosen, &OPS.begin(op).op))?,
        Call::ScanClose => { client()?.scan_close(); Value::Null }
        Call::PinCheck { pin } => { about::pin_check(&pin)?; Value::Null }
        Call::Unlocked => { about::unlocked(); Value::Null }
        Call::PinSet { pin, new } => { about::pin_set(pin.as_deref(), new.as_deref())?; Value::Null }
        Call::Vault => client()?.vault(),
        Call::VaultCreate { password } => {
            let made = wait(client()?.vault_create(&password, &client::Op::default()))?;
            #[cfg(feature = "demo")]
            if DEMO.load(Relaxed) {
                wait(crate::demo::fill_vault(&*client()?))?;
            }
            made
        },
        Call::VaultOpen { password, code } => wait(client()?.vault_open(password.as_deref(), code.as_deref()))?,
        Call::VaultLock => { client()?.vault_lock(); Value::Null }
        Call::VaultPassword { password } => wait(client()?.vault_password(&password))?,
        Call::VaultDelete { keys, op } => wait(client()?.vault_delete(&keys, &OPS.begin(op).op))?,
        Call::VaultDropUnfinished => wait(client()?.vault_drop_unfinished())?,
        Call::Progress { op, before, whole } => OPS.progress(&op, before, whole),
        Call::Cancel { op } => json!(OPS.cancel(&op)),
    })
}

/// What didn't fit in a request, without anything that was in it: a missing field's name, or what kind was expected.
fn misfit(e: &serde_json::Error) -> String {
    let e = e.to_string();
    let about = if e.starts_with("missing field") { e.split(" at line").next() } else { e.rfind("expected ").map(|at| e[at..].split(" at line").next().unwrap_or_default()) };
    match about {
        Some(a) => format!("Unknown or malformed call ({a})."),
        None => "Unknown or malformed call.".into(),
    }
}

/// Answers one call; also what the Linux app, which is Rust itself, can use.
pub fn call(request: &str) -> String {
    // The request can hold private text, so the error doesn't quote it.
    let c = serde_json::from_str::<Call>(request).map_err(|e| Fail::from(misfit(&e).as_str()));
    answered(request, || run(c?))
}
/// The answer the way every app reads it.
pub fn answered(request: &str, work: impl FnOnce() -> Result<Value, Fail>) -> String {
    // A bug here must not take the whole app down, and unwinding into another language isn't allowed.
    let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).unwrap_or_else(|_| Err(Fail { text: "Something went wrong inside Nimbus.".into(), code: "PANIC".into(), signed_out: false }));
    match answer {
        Ok(v) => json!({ "ok": v }),
        Err(e) => {
            #[derive(Deserialize)]
            struct Name { call: String }
            about::trouble(&e.text, &e.code, &serde_json::from_str::<Name>(request).map_or("".into(), |n| n.call));
            json!({ "error": e.text, "code": e.code, "signedOut": e.signed_out })
        }
    }
    .to_string()
}

/// # Safety
/// `request` must be null or a zero-terminated string that stays valid during the call.
/// Free the result with `nimbus_free`.
#[no_mangle]
pub unsafe extern "C" fn nimbus_call(request: *const c_char) -> *mut c_char {
    let text = if request.is_null() { None } else { CStr::from_ptr(request).to_str().ok() };
    let out = text.map_or_else(|| json!({ "error": "The call isn't valid text." }).to_string(), call);
    // JSON writes a zero character as \u0000, so there's never a real one inside.
    CString::new(out).unwrap_or_default().into_raw()
}

/// # Safety
/// `s` must be null or a result of `nimbus_call` that hasn't been freed yet.
#[no_mangle]
pub unsafe extern "C" fn nimbus_free(s: *mut c_char) {
    if !s.is_null() {
        drop(CString::from_raw(s));
    }
}

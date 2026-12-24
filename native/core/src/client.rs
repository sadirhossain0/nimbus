//! One signed-in app: everything behind the calls in ffi.rs that isn't a screen.
//!
//! Calls wait for their answer, so apps make them away from the thread that draws. Long ones take an
//! `op` name; `progress` and `cancel` with the same name work from any other thread meanwhile.
use crate::config::{App, CHUNK};
use crate::pace::Pace;
use crate::meta::{self, Category, CloudFile, Library, Meta, RawItem};
use crate::telegram::{Account, Api, Channel, Error, Qr, SignIn, Stored, Telegram};
use crate::search::{self, Filters};
use crate::session;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use futures_util::{future::{select, Either}, stream::FuturesOrdered, StreamExt};
use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

mod albums;
mod backup;
mod camera;
mod carry;
pub use carry::{carried, take, tidy, unlock, wanted, Earlier, ALSO};
mod chats;
pub use frames::{Film, Look, Looks};
pub use chats::{Copied, Placer, Turn};
mod drive;
mod edit;
mod home;
pub use edit::{norm_tag, patched, Naming};
use edit::Change;
mod library_copy;
mod links;
mod media;
#[cfg(feature = "demo")]
pub(crate) use links::{BotApi, Refused};
mod offline;
mod photo;
mod place;
mod convert;
mod frames;
mod play;
pub use play::{turn_to, Queue};
mod prefs;
pub use prefs::device;
mod read;
mod scan;
pub use scan::Page;
mod second;
mod send;
mod smart;
mod spaces;
mod storage;
pub use smart::Kind;
mod takeout;
pub use takeout::Export;
mod vault;
pub use camera::{CameraSet, Shot};
pub use send::{not_sent, Found, Left, Upload};

/// Pieces on their way at the same time.
const AT_ONCE: usize = 4;

type Res<T> = Result<T, Error>;
pub(crate) fn other(t: &str) -> Error {
    Error::Other(t.into())
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A running upload, download or refresh.
#[derive(Default)]
pub struct Op {
    pub done: AtomicU64,
    pub total: AtomicU64,
    pub cancelled: AtomicBool,
}
impl Op {
    /// Stops waiting as soon as it's cancelled, also when Telegram doesn't answer at all.
    async fn or_cancelled<T>(&self, work: impl Future<Output = Res<T>>) -> Res<T> {
        let stop = async {
            while !self.cancelled.load(Relaxed) {
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            }
        };
        match select(Box::pin(work), Box::pin(stop)).await {
            Either::Left((r, _)) => r,
            Either::Right(_) => Err(cancelled()),
        }
    }
}
fn phone_number(typed: &str) -> Res<String> {
    let digits: String = typed.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 5 {
        return Err(Error::Telegram { code: 400, name: "PHONE_NUMBER_INVALID".into(), value: None });
    }
    Ok(format!("+{digits}"))
}
/// A sign-in link as rows of dots, "1" is a dark one. The screen leaves a light edge of four dots around it.
fn drawn(link: &str, expires: i32) -> Res<Value> {
    let code = qrcodegen::QrCode::encode_text(link, qrcodegen::QrCodeEcc::Medium).map_err(|_| other("The code couldn't be drawn."))?;
    let dots: Vec<String> = (0..code.size()).map(|y| (0..code.size()).map(|x| if code.get_module(x, y) { '1' } else { '0' }).collect()).collect();
    Ok(json!({ "step": "qr", "link": link, "expires": expires, "dots": dots }))
}
pub fn cancelled() -> Error {
    Error::Telegram { code: 0, name: "CANCELLED".into(), value: None }
}

/// What a screen shows.
#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum View {
    #[default]
    Folder,
    All,
    Recent,
    Favorites,
    Photos,
    Videos,
    Music,
    Documents,
    /// Newest in the trash first, whatever the order asked for.
    Trash,
    /// Kept on this device.
    Offline,
    /// The private vault's, while it's open.
    Vault,
    /// Parts of them are gone from Telegram.
    Missing,
    /// Stored more than once: each file to keep, and then its copies. In no other order.
    Duplicates,
    /// Photos someone's in: the folder is that person's id.
    Person,
    /// A folder of a shared space, by the path that has.
    Space,
}
impl View {
    fn shows(self, f: &CloudFile) -> bool {
        if self == View::Vault {
            return true;
        }
        if f.trashed.is_some() != (self == View::Trash) {
            return false;
        }
        match self {
            View::Trash => true,
            View::Folder | View::Space | View::All | View::Recent | View::Offline | View::Vault => true,
            View::Missing => !f.missing.is_empty(),
            View::Duplicates => true,
            View::Favorites => f.fav,
            View::Photos | View::Person => f.category == Category::Photo,
            View::Videos => f.category == Category::Video,
            View::Music => f.category == Category::Audio,
            View::Documents => f.category == Category::Document,
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Newest,
    Oldest,
    Name,
    Largest,
}

/// What an app keeps in the system's protected storage, and hands back as it is.
#[derive(Default, Serialize, Deserialize)]
struct Saved {
    session: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    channel: Option<Channel>,
    /// This account's own, while a copy of another library is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    before: Option<Channel>,
    /// A key of the person's own, which the sign-in was made with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api: Option<Key>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Key {
    id: i32,
    hash: String,
}

pub struct Client {
    own: Option<Key>,
    tg: Telegram,
    app: App,
    signed_in: AtomicBool,
    channel: Mutex<Option<Channel>>,
    before: Mutex<Option<Channel>>,
    /// The phone number and Telegram's name for the code it sent.
    sent: Mutex<Option<(String, String)>>,
    items: Mutex<Vec<RawItem>>,
    /// Stored, changed or removed since the last refresh started, which may have looked before that.
    since: Mutex<Vec<Change>>,
    /// One change at a time: two to the same file at once would undo each other.
    editing: tokio::sync::Mutex<()>,
    links: Mutex<links::Links>,
    spaces: Mutex<spaces::Spaces>,
    /// Nimbus TV's: files in the libraries other people share with this account. They open and play, but aren't the person's own.
    shared: Mutex<Vec<CloudFile>>,
    library: Mutex<Library>,
    /// This app's own folder for the last file list, small pictures and opened files.
    cache: PathBuf,
    known: AtomicBool,
    unfinished: Mutex<Vec<send::Unfinished>>,
    /// Small pictures on their way: a few at a time, so they don't hold up a file being opened.
    pictures: tokio::sync::Semaphore,
    /// Files being fetched: asked for twice at once, the second waits and then finds it there.
    fetching: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    easel: photo::Easel,
    desk: scan::Desk,
    archive: Mutex<read::Opened>,
    /// Each turn starts from where the one before ended.
    turning: tokio::sync::Mutex<()>,
    streams: Mutex<play::Streams>,
    vault: Mutex<Option<vault::Open>>,
    offline: Mutex<offline::Offline>,
    backups: Mutex<backup::Backups>,
    camera: Mutex<camera::Camera>,
    drive: Mutex<drive::Drive>,
    mirror: Mutex<library_copy::Mirror>,
    second: Mutex<second::Second>,
    chats: Mutex<chats::Chats>,
    takeout: Mutex<takeout::Takeout>,
    /// How many things happened that the person should hear of, and the last one in words.
    news: Mutex<(u64, String)>,
    smart: Mutex<smart::Smart>,
    /// Faces are put together by one at a time.
    grouping: Mutex<()>,
    /// Whose account it is, the way the current app writes that.
    whose: Mutex<Option<String>>,
    /// Goes up whenever the library changes.
    changes: AtomicU64,
    /// The list has come from Telegram since the app started.
    fresh: AtomicBool,
    /// When that was.
    checked: AtomicU64,
}

impl Client {
    /// Must be called inside a Tokio runtime.
    pub fn start(app: App, api: Api, saved: Option<&str>, cache: &Path) -> Res<Client> {
        let saved = saved.filter(|s| !s.is_empty()).map(|s| serde_json::from_str::<Saved>(s).map_err(|_| other("The saved sign-in isn't readable."))).transpose()?;
        let data = saved.as_ref().map(|s| session::import(&s.session).map_err(other)).transpose()?;
        let signed_in = data.is_some();
        let own = saved.as_ref().and_then(|s| s.api.clone());
        let api = match own.clone() { Some(k) => Api { id: k.id, hash: k.hash, ..api }, None => api };
        let mut c = Self::over(app, Telegram::new(app, api, data.unwrap_or_default()), cache);
        c.own = own;
        c.signed_in.store(signed_in, Relaxed);
        *lock(&c.before) = saved.as_ref().and_then(|s| s.before.clone());
        if let Some(channel) = saved.and_then(|s| s.channel) {
            c.tg.use_channel(Some(&channel))?;
            *lock(&c.channel) = Some(channel);
        }
        if signed_in {
            c.read_list();
        } else {
            c.forget();
        }
        Ok(c)
    }

    #[cfg(feature = "demo")]
    pub fn demo(app: App, tg: Telegram, channel: Channel, signed_in: bool, cache: &Path) -> Client {
        let _ = tg.use_channel(Some(&channel));
        let c = Self::over(app, tg, cache);
        // Never next to those of the real account.
        *lock(&c.offline) = offline::Offline::at(cache.join("offline"));
        *lock(&c.backups) = backup::Backups::at(cache.join("backup"));
        *lock(&c.camera) = camera::Camera::at(&cache.join("backup"));
        *lock(&c.drive) = drive::Drive::at(cache.join("drive.json"));
        *lock(&c.mirror) = library_copy::Mirror::at(cache.join("library-copy.json"));
        *lock(&c.second) = second::Second::at(cache.join("second-copy.json"));
        *lock(&c.chats) = chats::Chats::at(cache.join("chat-copies.json"));
        *lock(&c.smart) = smart::Smart::at(cache.join("smart"));
        *lock(&c.spaces) = spaces::Spaces::at(cache.join("spaces.json"));
        lock(&c.smart).made_up = true;
        *lock(&c.channel) = Some(channel);
        c.signed_in.store(signed_in, Relaxed);
        if signed_in {
            c.read_list();
        } else {
            c.forget();
        }
        c
    }

    pub fn over(app: App, tg: Telegram, cache: &Path) -> Client {
        // Left there when the app was stopped with the vault open.
        let _ = std::fs::remove_dir_all(cache.join(vault::OPENED));
        let _ = std::fs::remove_dir_all(cache.join(takeout::ROOM));
        // Not in the cache: systems empty that when they need room.
        let home = crate::about::home().unwrap_or_else(|| cache.into());
        let (offline, backups) = (Mutex::new(offline::Offline::at(home.join("offline"))), Mutex::new(backup::Backups::at(home.join("backup"))));
        let mirror = Mutex::new(library_copy::Mirror::at(home.join("library-copy.json")));
        let second = Mutex::new(second::Second::at(home.join("second-copy.json")));
        let chats = Mutex::new(chats::Chats::at(home.join("chat-copies.json")));
        Client { own: None, news: Default::default(), shared: Default::default(), spaces: Mutex::new(spaces::Spaces::at(home.join("spaces.json"))), links: Mutex::new(links::Links::new(Arc::new(links::Web))), chats, smart: Mutex::new(smart::Smart::at(home.join("smart"))), grouping: Mutex::default(), takeout: Mutex::default(), second, before: Mutex::default(), mirror, drive: Mutex::new(drive::Drive::at(home.join("drive.json"))), camera: Mutex::new(camera::Camera::at(&home.join("backup"))), whose: Mutex::default(), changes: AtomicU64::new(0), offline, backups, fresh: AtomicBool::new(false), checked: AtomicU64::new(0), tg, app, cache: cache.into(), known: AtomicBool::new(false), unfinished: Mutex::default(), pictures: tokio::sync::Semaphore::new(6), fetching: Mutex::default(), easel: Mutex::default(), desk: Default::default(), archive: Mutex::default(), turning: Default::default(), streams: Mutex::default(), vault: Mutex::default(), signed_in: AtomicBool::new(false), channel: Mutex::default(), sent: Mutex::default(), items: Mutex::default(), since: Mutex::default(), editing: Default::default(), library: Mutex::default() }
    }

    #[doc(hidden)]
    pub fn telegram(&self) -> &Telegram {
        &self.tg
    }

    pub fn signed_in(&self) -> bool {
        self.signed_in.load(Relaxed)
    }

    fn saved(&self) -> Res<String> {
        let session = self.tg.session().ok_or_else(|| other("The sign-in isn't complete."))?;
        Ok(json!(Saved { session, channel: lock(&self.channel).clone(), before: lock(&self.before).clone(), api: self.own.clone() }).to_string())
    }

    // ---- sign-in -----------------------------------------------------------------------------

    fn step(&self, s: SignIn) -> Res<Value> {
        Ok(match s {
            SignIn::Done(_) => {
                self.signed_in.store(true, Relaxed);
                *lock(&self.sent) = None;
                json!({ "step": "done", "saved": self.saved()? })
            }
            SignIn::Password { hint } => json!({ "step": "password", "hint": hint }),
        })
    }

    pub async fn send_code(&self, phone: &str) -> Res<Value> {
        let phone = phone_number(phone)?;
        let sent = self.tg.send_code(&phone).await?;
        *lock(&self.sent) = Some((phone, sent));
        Ok(json!({ "step": "code" }))
    }

    pub async fn code(&self, code: &str) -> Res<Value> {
        let (phone, sent) = lock(&self.sent).clone().ok_or_else(|| other("Ask for a code first."))?;
        self.step(self.tg.sign_in(&phone, &sent, code).await?)
    }

    pub async fn password(&self, password: &str) -> Res<Value> {
        self.step(self.tg.password(password).await?)
    }

    pub async fn qr(&self) -> Res<Value> {
        match self.tg.qr().await? {
            Qr::Show { link, expires } => drawn(&link, expires),
            Qr::Then(s) => self.step(s),
        }
    }

    /// Whose account this is, and where files are kept (found or made here the first time).
    pub async fn ready(&self) -> Res<Value> {
        let account: Account = self.tg.account().await?;
        let known = lock(&self.channel).clone();
        if known.is_none() {
            let c = self.tg.find_or_make_channel().await?;
            self.tg.use_channel(Some(&c))?;
            *lock(&self.channel) = Some(c);
        }
        // As the current app writes it, so both know a copy of the library as this account's.
        *lock(&self.whose) = lock(&self.channel).as_ref().map(|c| if c.id == crate::telegram::SAVED { format!("telegram:{}:saved", account.id) } else { format!("telegram:{}:channel-{}", account.id, c.id) });
        let saved = self.saved()?;
        // The app keeps it from here on.
        let _ = carried();
        if crate::update::released() {
            std::thread::spawn(|| tidy(edit::now()));
        }
        Ok(json!({ "account": account, "saved": saved }))
    }

    pub async fn sign_out(&self) -> Res<Value> {
        // Also without a connection: nothing of this account may stay on the device.
        self.forget();
        self.tg.log_out().await?;
        Ok(Value::Null)
    }

    // ---- what's kept on the device -------------------------------------------------------------

    /// Shows the files as they were last time, before Telegram has answered.
    fn read_list(&self) {
        self.read_unfinished();
        let list = std::fs::read(self.cache.join(LIST)).ok().and_then(|b| serde_json::from_slice::<List>(&b).ok());
        let same = |l: &List| lock(&self.channel).as_ref().is_some_and(|c| c.id == l.channel);
        if let Some(l) = list.filter(same) {
            *lock(&self.items) = l.items;
            self.sort();
            self.known.store(true, Relaxed);
        }
    }

    /// Not being able to keep it only makes the next start slower.
    fn keep_list(&self) {
        let Some(channel) = lock(&self.channel).as_ref().map(|c| c.id.clone()) else { return };
        let Ok(bytes) = serde_json::to_vec(&List { channel, items: lock(&self.items).clone() }) else { return };
        let to = self.cache.join(LIST);
        let _ = private_folder(&self.cache).and_then(|()| std::fs::write(beside(&to), bytes)).and_then(|()| std::fs::rename(beside(&to), &to));
    }

    /// Something long is finished, or files arrived: the app says so, also outside its window.
    fn tell(&self, words: String) {
        let mut n = lock(&self.news);
        *n = (n.0 + 1, words);
    }
    fn forget(&self) {
        let _ = std::fs::remove_file(self.cache.join(LIST));
        send::remove_unfinished(&self.cache);
        self.forget_playing();
        self.forget_home();
        self.forget_places();
        self.scan_close();
        self.vault_lock();
        self.forget_offline();
        self.forget_camera();
        self.forget_drive();
        self.forget_backups();
        self.library_copy_stop();
        self.forget_second();
        self.forget_chats();
        self.forget_links();
        self.forget_spaces();
        lock(&self.shared).clear();
        self.forget_takeout();
        self.forget_smart();
        *lock(&self.whose) = None;
        self.fresh.store(false, Relaxed);
        for f in [PICTURES, OPENED, EASEL] {
            let _ = std::fs::remove_dir_all(self.cache.join(f));
        }
    }

    /// Whether there's a list to show already.
    pub fn known(&self) -> bool {
        self.known.load(Relaxed)
    }

    /// How much room pictures and opened files take. They're fetched again when needed.
    pub fn kept(&self, clear: bool) -> Value {
        fn size(at: &Path) -> u64 {
            std::fs::read_dir(at).into_iter().flatten().flatten().map(|e| match e.metadata() {
                Ok(m) if m.is_dir() => size(&e.path()),
                Ok(m) => m.len(),
                Err(_) => 0,
            }).sum()
        }
        let all = [PICTURES, OPENED, EASEL].map(|f| self.cache.join(f));
        if clear {
            all.iter().for_each(|f| drop(std::fs::remove_dir_all(f)));
        }
        json!({ "bytes": all.iter().map(|f| size(f)).sum::<u64>() })
    }

    // ---- the library --------------------------------------------------------------------------

    pub async fn refresh(&self, op: &Op) -> Res<Value> {
        lock(&self.since).clear();
        let mut items = op.or_cancelled(self.tg.list(&|n| op.done.store(n as u64, Relaxed))).await?;
        let changed = {
            let mut since = lock(&self.since);
            edit::apply(&mut items, since.drain(..));
            let mut mine = lock(&self.items);
            let changed = !self.known.swap(true, Relaxed) || *mine != items;
            *mine = items;
            changed
        };
        if changed {
            self.sort();
            self.keep_list();
        }
        self.tidy_offline();
        self.fresh.store(true, Relaxed);
        self.checked.store(edit::now().max(0) as u64, Relaxed);
        Ok(json!({ "files": lock(&self.library).files.iter().filter(|f| f.trashed.is_none()).count(), "changed": changed }))
    }

    fn sort(&self) {
        let mut lib = meta::assemble(&lock(&self.items));
        // A file that's still on its way in parts isn't one yet.
        let going: std::collections::HashSet<String> = lock(&self.unfinished).iter().filter_map(send::Unfinished::key).collect();
        lib.files.retain(|f| !going.contains(&f.key));
        *lock(&self.library) = lib;
        self.changes.fetch_add(1, Relaxed);
        self.sort_vault();
    }

    /// One screen's folders and files, in order. With words to look for, everything under the folder that has them all.
    /// Old versions and vault files aren't part of this.
    pub fn list(&self, view: View, folder: &str, query: &str, filters: Filters, sort: Sort) -> Value {
        let person = if view == View::Person { self.person_seen(folder) } else { Default::default() };
        let folder = if view == View::Person { folder.to_string() } else { meta::norm_path(folder) };
        let typed = search::parse(query, chrono::Local::now().date_naive());
        let (words, filters) = (typed.words, filters.and(typed.filters));
        let looking = !words.is_empty() || filters.any();
        let has = |name: &str| { let n = name.to_lowercase(); words.iter().all(|w| n.contains(w.as_str())) };
        let private = if view == View::Vault { self.vault_files() } else { vec![] };
        let (space, about) = if view == View::Space { self.space_library(&folder) } else { Default::default() };
        let mine = lock(&self.library);
        let lib: &Library = if view == View::Space { &space } else { &mine };
        let in_folder = view == View::Folder || view == View::Space;

        let folders: Vec<Value> = if !filters.any() && (in_folder || (view == View::All && looking)) {
            let base = if in_folder { folder.as_str() } else { "/" };
            let pick = |p: &&String| p.as_str() != "/" && if words.is_empty() { meta::parent_path(p) == base } else { under(p, base) && p.as_str() != base && has(last(p)) };
            described(lib, lib.folders.iter().filter(pick))
        } else {
            vec![]
        };
        let mut files: Vec<&CloudFile> = if view == View::Vault { &private } else { &lib.files }.iter().filter(|f| view.shows(f) && (!in_folder || if looking { under(&f.folder, &folder) } else { f.folder == folder }))
            .filter(|f| view != View::Person || person.1.contains(&f.key))
            .filter(|f| !(filters.offline || view == View::Offline) || lock(&self.offline).has(&f.key))
            .filter(|f| filters.fits(f, when(f)) && search::has_words(f, &words)).collect();
        match sort {
            Sort::Newest => files.sort_by_key(|f| std::cmp::Reverse(when(f))),
            Sort::Oldest => files.sort_by_key(|f| when(f)),
            Sort::Largest => files.sort_by_key(|f| std::cmp::Reverse(f.size)),
            Sort::Name => {
                let mut named: Vec<(String, &CloudFile)> = files.into_iter().map(|f| (f.name.to_lowercase(), f)).collect();
                named.sort_by(|a, b| meta::natural_lower((&a.0, &a.1.name), (&b.0, &b.1.name)));
                files = named.into_iter().map(|n| n.1).collect();
            }
        }
        if view == View::Trash {
            files.sort_by_key(|f| std::cmp::Reverse(f.trashed));
        }
        if view == View::Recent {
            files.truncate(200);
        }
        let (mut copies, mut freed) = (std::collections::HashSet::new(), 0);
        if view == View::Duplicates {
            let fit: std::collections::HashSet<&str> = files.iter().map(|f| f.key.as_str()).collect();
            let groups: Vec<Vec<&CloudFile>> = storage::twice(&lib.files).into_iter().filter(|g| g.iter().any(|f| fit.contains(f.key.as_str()))).collect();
            copies = groups.iter().flat_map(|g| &g[1..]).map(|f| f.key.as_str()).collect();
            freed = groups.iter().flat_map(|g| &g[1..]).map(|f| f.size).sum();
            files = groups.concat();
        }
        let line = |f: &CloudFile| {
            let mut v = self.shown(f);
            if copies.contains(f.key.as_str()) {
                v["copy"] = json!(true);
            }
            v
        };
        json!({ "path": folder, "parent": (in_folder && !matches!(meta::parent_path(&folder).as_str(), p if p == folder || (p == "/" && view == View::Space))).then(|| meta::parent_path(&folder)), "space": about, "folders": folders, "files": files.into_iter().map(line).collect::<Vec<_>>(), "copies": copies.len(), "freed": freed, "understood": typed.parts, "person": person.0 })
    }

    /// For the first screen and the side list: how much there is of everything, the top folders, and what's new.
    pub fn overview(&self) -> Value {
        let vault = self.vault()["state"].take();
        let lib = lock(&self.library);
        let files: Vec<&CloudFile> = lib.files.iter().filter(|f| f.trashed.is_none()).collect();
        let count = |v: View| files.iter().filter(|f| v.shows(f)).count();
        let trash = lib.files.len() - files.len();
        let mut tags: Vec<&String> = files.iter().flat_map(|f| &f.tags).collect();
        tags.sort();
        tags.dedup();
        let mut kinds: HashMap<String, usize> = HashMap::new();
        for f in &files {
            *kinds.entry(meta::ext_of(&f.name)).or_default() += 1;
        }
        kinds.remove("");
        let mut exts: Vec<(String, usize)> = kinds.into_iter().collect();
        exts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let mut recent = files.clone();
        recent.sort_by_key(|f| std::cmp::Reverse(f.date));
        let here = files.iter().filter(|f| lock(&self.offline).has(&f.key)).count();
        json!({
            "files": files.len(), "bytes": files.iter().map(|f| f.size).sum::<i64>(), "vault": vault, "offline": lock(&self.offline).about(),
            "counts": { "favorites": count(View::Favorites), "photos": count(View::Photos), "videos": count(View::Videos), "music": count(View::Music), "documents": count(View::Documents), "offline": here, "trash": trash }, "tags": tags, "exts": exts.into_iter().take(14).map(|e| e.0).collect::<Vec<_>>(),
            "folders": described(&lib, lib.folders.iter().filter(|p| p.as_str() != "/" && meta::parent_path(p) == "/")),
            "recent": recent.into_iter().take(12).map(|f| self.shown(f)).collect::<Vec<_>>(),
        })
    }

    /// A file as the apps get it.
    fn shown(&self, f: &CloudFile) -> Value {
        json!({
            "key": f.key, "name": f.name, "size": f.size, "mime": f.mime, "category": f.category, "date": when(f), "folder": f.folder, "favorite": f.fav, "tags": f.tags, "note": f.note, "trashed": f.trashed,
            "hasThumb": f.parts.first().is_some_and(|p| p.has_thumb), "seconds": f.media.as_ref().and_then(|m| m["dur"].as_i64()), "complete": f.missing.is_empty(), "turn": f.rot.unwrap_or(0),
            "opens": read::opens(&f.name, f.category, f.size), "vault": vault::sealed(f), "chat": chats::of_chat(f) || spaces::of_space(f), "space": self.space_of(f), "offline": lock(&self.offline).has(&f.key),
        })
    }

    /// Every folder's path, each after the one it's in: for choosing where to put something.
    pub fn folders(&self, space: Option<&str>) -> Value {
        if let Some(s) = space {
            return self.space_folders(s);
        }
        json!(lock(&self.library).folders)
    }

    fn file(&self, key: &str) -> Res<CloudFile> {
        { let lib = lock(&self.library); lib.files.iter().chain(&lib.versions).find(|f| f.key == key).cloned() }.or_else(|| self.vault_file(key)).or_else(|| self.chat_file(key)).or_else(|| self.space_file(key)).or_else(|| lock(&self.shared).iter().find(|f| f.key == key).cloned()).ok_or_else(|| other("This file no longer exists in Telegram."))
    }

    /// Where a file's small picture is on this device, fetched the first time. Null: it has none.
    pub async fn thumbnail(&self, key: &str) -> Res<Value> {
        // A person's face, as `people` names it.
        if let Some(face) = key.strip_prefix("face:") {
            return self.face_picture(face).await;
        }
        let f = self.file(key)?;
        let Some(p) = f.parts.first().filter(|p| p.has_thumb) else { return Ok(Value::Null) };
        let private = vault::sealed(&f);
        let to = if private { self.cache.join(vault::OPENED) } else { self.cache.clone() }.join(PICTURES).join(plain(key));
        if to.exists() {
            return self.turned_small(&to, &f).await;
        }
        let one = self.one(&to);
        let _one = one.lock().await;
        if to.exists() {
            return self.turned_small(&to, &f).await;
        }
        let _turn = self.pictures.acquire().await;
        if private {
            return match self.vault_small(&f, &to).await? {
                Some(()) => self.turned_small(&to, &f).await,
                None => Ok(Value::Null),
            };
        }
        let bytes = self.tg.thumbnail(&p.src, p.id).await?;
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        private_folder(&self.cache.join(PICTURES)).and_then(|()| std::fs::write(beside(&to), bytes)).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))?;
        self.turned_small(&to, &f).await
    }

    // ---- moving files --------------------------------------------------------------------------

    /// Saves a file as `to`. Until it's whole and checked it has another name, so a stop never leaves half
    /// a file that looks finished.
    pub async fn download(&self, key: &str, to: &Path, op: &Op) -> Res<Value> {
        let f = self.file(key)?;
        if !f.missing.is_empty() {
            return Err(other("Parts of this file are missing in Telegram, so it can't be opened."));
        }
        op.total.store(f.size.max(0) as u64, Relaxed);
        let part = beside(to);
        let done = op.or_cancelled(self.fetch(&f, &part, op)).await.and_then(|()| std::fs::rename(&part, to).map_err(|e| disk(&e)));
        if done.is_ok() && self.of_others(&f) {
            warned(&[to]);
        }
        if done.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        done.map(|()| json!({ "path": to }))
    }

    /// Saves several files in a folder on this device, one after the other. A name that's taken gets a number. Answers with how many are `saved`.
    pub async fn download_all(&self, keys: &[String], folder: &Path, op: &Op) -> Res<Value> {
        let files: Vec<CloudFile> = keys.iter().map(|k| self.file(k)).collect::<Res<_>>()?;
        if files.iter().any(|f| !f.missing.is_empty()) {
            return Err(other("Parts of one of these files are missing in Telegram, so it can't be saved."));
        }
        let all: u64 = files.iter().map(|f| f.size.max(0) as u64).sum();
        let mut before = 0;
        for f in &files {
            let name = safe_name(&f.name);
            let (stem, ext) = match name.rsplit_once('.').filter(|n| !n.0.is_empty()) {
                Some((n, e)) => (n.to_string(), format!(".{e}")),
                None => (name.clone(), String::new()),
            };
            let to = (1..).map(|n| folder.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") })).find(|p| !p.exists()).unwrap_or_else(|| folder.join(&name));
            let part = beside(&to);
            op.total.store(all, Relaxed);
            let done = op.or_cancelled(self.fetch(f, &part, op)).await.and_then(|()| std::fs::rename(&part, &to).map_err(|e| disk(&e)));
            if done.is_err() {
                let _ = std::fs::remove_file(&part);
            }
            done?;
            if self.of_others(f) {
                warned(&[&to]);
            }
            before += f.size.max(0) as u64;
            op.done.store(before, Relaxed);
        }
        Ok(json!({ "saved": files.len() }))
    }

    /// Fetches a file into this app's folder under its own name, to open it with. Kept for the next time.
    pub async fn open(&self, key: &str, op: &Op) -> Res<Value> {
        let f = self.file(key)?;
        let folder = self.room(&f);
        let to = folder.join(safe_name(&f.name));
        let one = self.one(&to);
        let _one = op.or_cancelled(async { Ok(one.lock().await) }).await?;
        // A stored file never changes: a new version is a new message.
        if std::fs::metadata(&to).is_ok_and(|m| m.is_file() && m.len() == f.size.max(0) as u64) {
            return Ok(json!({ "path": to }));
        }
        private_folder(&folder).map_err(|e| disk(&e))?;
        let r = self.download(key, &to, op).await?;
        self.still_open(&f).map(|()| r)
    }

    /// From a chat or a shared space: someone else may have made it.
    fn of_others(&self, f: &CloudFile) -> bool {
        !vault::sealed(f) && { let lib = lock(&self.library); !lib.files.iter().chain(&lib.versions).any(|x| x.key == f.key) }
    }

    fn one(&self, to: &Path) -> Arc<tokio::sync::Mutex<()>> {
        let mut all = lock(&self.fetching);
        all.retain(|_, l| Arc::strong_count(l) > 1);
        all.entry(to.to_string_lossy().into_owned()).or_default().clone()
    }

    async fn fetch(&self, f: &CloudFile, to: &Path, op: &Op) -> Res<()> {
        let mut out = std::fs::File::create(to).map_err(|e| disk(&e))?;
        let mut hash = Sha256::new();
        let mut coming = FuturesOrdered::new();
        let mut todo = self.bits(f, 0, u64::MAX)?.into_iter();
        loop {
            while coming.len() < AT_ONCE {
                let Some(b) = todo.next() else { break };
                coming.push_back(async move { self.bit(&b).await });
            }
            let Some(bytes) = coming.next().await.transpose()? else { break };
            hash.update(&bytes);
            out.write_all(&bytes).map_err(|e| disk(&e))?;
            op.done.fetch_add(bytes.len() as u64, Relaxed);
        }
        out.sync_all().map_err(|e| disk(&e))?;
        match &f.hash {
            Some(h) if !h.is_empty() && !h.eq_ignore_ascii_case(&hex(&hash.finalize())) => Err(other("The downloaded file doesn't match the original. Try again.")),
            _ => Ok(()),
        }
    }

    /// Text for "Copy details": nothing private.
    pub fn about(&self) -> String {
        format!("{} engine {}", self.app.name(), env!("CARGO_PKG_VERSION"))
    }
}

/// Notes on a file that it came from the internet, as browsers do: Windows and macOS then ask before it runs as a program.
/// A disk that can't keep such notes has the file all the same.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn warned(all: &[impl AsRef<Path>]) {
    #[cfg(windows)]
    for at in all {
        let mut note = at.as_ref().as_os_str().to_owned();
        note.push(":Zone.Identifier");
        let _ = std::fs::write(note, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(target_os = "macos")]
    for some in all.chunks(200) {
        let _ = std::process::Command::new("/usr/bin/xattr").arg("-w").arg("com.apple.quarantine").arg(format!("0081;{:x};Nimbus;", edit::now() / 1000)).args(some.iter().map(AsRef::as_ref)).status();
    }
}

const LIST: &str = "files.json";
const PICTURES: &str = "pictures";
const OPENED: &str = "open";
/// Photos being edited.
const EASEL: &str = "edit";

#[derive(Serialize, Deserialize)]
struct List {
    channel: String,
    items: Vec<RawItem>,
}

/// Only for this person's eyes, on systems where several share a computer.
fn private_folder(p: &Path) -> std::io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(p)
}

/// A file's key as a name on disk.
fn plain(key: &str) -> String {
    key.bytes().map(|b| if b.is_ascii_alphanumeric() { b as char } else { '-' }).collect()
}
fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}
fn under(path: &str, folder: &str) -> bool {
    folder == "/" || path == folder || path.strip_prefix(folder).is_some_and(|r| r.starts_with('/'))
}
/// A photo's place in time is when it was taken.
fn when(f: &CloudFile) -> i64 {
    f.taken.filter(|t| *t > 0).unwrap_or(f.date)
}

/// Folders as the apps show them: the same colour everywhere, picked by name.
fn described<'a>(lib: &Library, folders: impl Iterator<Item = &'a String>) -> Vec<Value> {
    // As in the current app (src/ui/desk/data.ts, folderTint).
    const COLOURS: [&str; 8] = ["#4b8df8", "#f2b538", "#ef5b6b", "#34c17b", "#9a6bf2", "#f08a3c", "#2bb3c9", "#e45fa5"];
    let folders: Vec<&String> = folders.collect();
    // Counted in one pass over the files: libraries can be large, and folders many.
    let mut inside: HashMap<&str, (usize, i64)> = folders.iter().map(|p| (p.as_str(), (0, 0))).collect();
    for f in lib.files.iter().filter(|f| f.trashed.is_none()) {
        let mut p = f.folder.as_str();
        while !p.is_empty() {
            if let Some(n) = inside.get_mut(p) {
                *n = (n.0 + 1, n.1 + f.size);
            }
            p = p.rfind('/').map_or("", |i| &p[..i]);
        }
    }
    folders.into_iter().map(|p| {
        let (files, bytes) = inside[p.as_str()];
        let pick = p.chars().fold(0u32, |h, c| h.wrapping_mul(31).wrapping_add(u32::from(c.encode_utf16(&mut [0; 2])[0]))) as usize % COLOURS.len();
        json!({ "path": p, "name": last(p), "files": files, "bytes": bytes, "colour": COLOURS[pick] })
    }).collect()
}

/// What today's app writes for the same file, so both read it the same.
pub fn upload_details(name: &str, folder: &str, hash: &str) -> Stored {
    let meta: Meta = [("v", json!(1)), ("p", json!(meta::norm_path(folder))), ("h", json!(hash))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    Stored { name: name.into(), display_name: name.into(), mime: meta::guess_mime(name, ""), meta, ..Default::default() }
}

/// A name every system accepts, and that can't lead out of its folder.
pub fn safe_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || r#"/\:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = clean.rsplit_once('.').filter(|(s, e)| !s.is_empty() && e.len() <= 16).unwrap_or((clean, ""));
    // 255 bytes is the most a name can be; the download adds ".part" for a while.
    let mut end = stem.len().min(200);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    // Windows keeps these for devices, with any ending.
    let first = stem.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str()) || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    let stem = if stem.is_empty() { "file" } else { &stem[..end] };
    format!("{}{stem}{}{ext}", if device { "_" } else { "" }, if ext.is_empty() { "" } else { "." })
}

fn beside(to: &Path) -> PathBuf {
    let mut n = to.file_name().unwrap_or_default().to_os_string();
    n.push(".part");
    to.with_file_name(n)
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}
fn disk(e: &std::io::Error) -> Error {
    use std::io::ErrorKind as K;
    Error::Other(match e.kind() {
        K::NotFound => "The file or folder isn't there any more.".into(),
        K::PermissionDenied => "Nimbus isn't allowed to use that file or folder.".into(),
        K::StorageFull => "There's no space left on this device.".into(),
        _ => format!("This device couldn't read or write the file ({:?}).", e.kind()),
    })
}

/// Running operations by the name the app gave them. Several at once can share one: then they're one thing to the person.
#[derive(Default)]
pub struct Ops(Mutex<HashMap<String, Vec<Arc<Op>>>>, Mutex<HashMap<String, Pace>>);
impl Ops {
    /// Null when nothing by that name runs. Between two of several files, what was known goes on.
    pub fn progress(&self, name: &str, before: u64, whole: Option<u64>) -> Value {
        let all = self.get(name);
        if all.is_empty() {
            return Value::Null;
        }
        let total = whole.unwrap_or_else(|| all.iter().map(|o| o.total.load(Relaxed)).sum());
        let done = before + all.iter().map(|o| o.done.load(Relaxed)).sum::<u64>();
        let done = if total > 0 { done.min(total) } else { done };
        let now = std::time::Instant::now();
        let mut all = lock(&self.1);
        all.retain(|_, p| !p.old(now));
        let p = all.entry(name.into()).or_default();
        p.add(now, done);
        let left = p.left(now, done, total);
        json!({ "done": done, "total": total, "words": crate::pace::words(done, total, left) })
    }
    /// Something with a name is running.
    pub fn busy(&self) -> bool {
        !lock(&self.0).is_empty()
    }
    fn get(&self, name: &str) -> Vec<Arc<Op>> {
        lock(&self.0).get(name).cloned().unwrap_or_default()
    }
    /// Whether there was anything to stop.
    pub fn cancel(&self, name: &str) -> bool {
        let all = self.get(name);
        all.iter().for_each(|o| o.cancelled.store(true, Relaxed));
        !all.is_empty()
    }
    /// Listed for as long as the result is kept.
    pub fn begin(&self, name: Option<String>) -> Running<'_> {
        let op = Arc::new(Op::default());
        if let Some(n) = &name {
            lock(&self.0).entry(n.clone()).or_default().push(op.clone());
        }
        Running { ops: self, name, op }
    }
}
pub struct Running<'a> {
    ops: &'a Ops,
    name: Option<String>,
    pub op: Arc<Op>,
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Some(n) = &self.name {
            let mut all = lock(&self.ops.0);
            if let Some(same) = all.get_mut(n) {
                same.retain(|o| !Arc::ptr_eq(o, &self.op));
                if same.is_empty() {
                    all.remove(n);
                }
            }
        }
    }
}

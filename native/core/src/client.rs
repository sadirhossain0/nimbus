//! One signed-in app: everything behind the calls in ffi.rs that isn't a screen.
//!
//! Calls wait for their answer, so apps make them away from the thread that draws. Long ones take an
//! `op` name; `progress` and `cancel` with the same name work from any other thread meanwhile.
use crate::config::{App, CHUNK};
use crate::meta::{self, Category, CloudFile, Library, Meta, RawItem};
use crate::telegram::{Account, Api, Channel, Error, Qr, SignIn, Stored, Telegram, Upload};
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

mod edit;
pub use edit::{norm_tag, patched, Naming};
use edit::Change;

/// Pieces on their way at the same time.
const AT_ONCE: usize = 4;
/// Larger files are stored in several messages, which native apps can read but not write yet.
const ONE_MESSAGE: u64 = 1990 * 1024 * 1024;

type Res<T> = Result<T, Error>;
fn other(t: &str) -> Error {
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
}
impl View {
    fn shows(self, f: &CloudFile) -> bool {
        if f.trashed.is_some() != (self == View::Trash) {
            return false;
        }
        match self {
            View::Trash => true,
            View::Folder | View::All | View::Recent => true,
            View::Favorites => f.fav,
            View::Photos => f.category == Category::Photo,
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
}

pub struct Client {
    tg: Telegram,
    app: App,
    signed_in: AtomicBool,
    channel: Mutex<Option<Channel>>,
    /// The phone number and Telegram's name for the code it sent.
    sent: Mutex<Option<(String, String)>>,
    items: Mutex<Vec<RawItem>>,
    /// Stored, changed or removed since the last refresh started, which may have looked before that.
    since: Mutex<Vec<Change>>,
    /// One change at a time: two to the same file at once would undo each other.
    editing: tokio::sync::Mutex<()>,
    library: Mutex<Library>,
    /// This app's own folder for the last file list, small pictures and opened files.
    cache: PathBuf,
    known: AtomicBool,
    /// Small pictures on their way: a few at a time, so they don't hold up a file being opened.
    pictures: tokio::sync::Semaphore,
    /// Files being fetched: asked for twice at once, the second waits and then finds it there.
    fetching: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl Client {
    /// Must be called inside a Tokio runtime.
    pub fn start(app: App, api: Api, saved: Option<&str>, cache: &Path) -> Res<Client> {
        let saved = saved.filter(|s| !s.is_empty()).map(|s| serde_json::from_str::<Saved>(s).map_err(|_| other("The saved sign-in isn't readable."))).transpose()?;
        let data = saved.as_ref().map(|s| session::import(&s.session).map_err(other)).transpose()?;
        let signed_in = data.is_some();
        let c = Self::over(app, Telegram::new(app, api, data.unwrap_or_default()), cache);
        c.signed_in.store(signed_in, Relaxed);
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
        Client { tg, app, cache: cache.into(), known: AtomicBool::new(false), pictures: tokio::sync::Semaphore::new(6), fetching: Mutex::default(), signed_in: AtomicBool::new(false), channel: Mutex::default(), sent: Mutex::default(), items: Mutex::default(), since: Mutex::default(), editing: Default::default(), library: Mutex::default() }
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
        Ok(json!(Saved { session, channel: lock(&self.channel).clone() }).to_string())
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
        let phone: String = phone.chars().filter(|c| c.is_ascii_digit()).collect();
        if phone.len() < 5 {
            return Err(Error::Telegram { code: 400, name: "PHONE_NUMBER_INVALID".into(), value: None });
        }
        let phone = format!("+{phone}");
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
            Qr::Show { link, expires } => Ok(json!({ "step": "qr", "link": link, "expires": expires })),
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
        Ok(json!({ "account": account, "saved": self.saved()? }))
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

    fn forget(&self) {
        let _ = std::fs::remove_file(self.cache.join(LIST));
        for f in [PICTURES, OPENED] {
            let _ = std::fs::remove_dir_all(self.cache.join(f));
        }
    }

    /// Whether there's a list to show already.
    pub fn known(&self) -> bool {
        self.known.load(Relaxed)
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
        Ok(json!({ "files": lock(&self.library).files.iter().filter(|f| f.trashed.is_none()).count(), "changed": changed }))
    }

    fn sort(&self) {
        *lock(&self.library) = meta::assemble(&lock(&self.items));
    }

    /// One screen's folders and files, in order. With words to look for, everything under the folder that has them all.
    /// Old versions and vault files aren't part of this.
    pub fn list(&self, view: View, folder: &str, query: &str, sort: Sort) -> Value {
        let folder = meta::norm_path(folder);
        let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
        let has = |name: &str| { let n = name.to_lowercase(); words.iter().all(|w| n.contains(w.as_str())) };
        let lib = lock(&self.library);
        let in_folder = view == View::Folder;

        let folders: Vec<Value> = if in_folder || (view == View::All && !words.is_empty()) {
            let base = if in_folder { folder.as_str() } else { "/" };
            let pick = |p: &&String| p.as_str() != "/" && if words.is_empty() { meta::parent_path(p) == base } else { under(p, base) && p.as_str() != base && has(last(p)) };
            described(&lib, lib.folders.iter().filter(pick))
        } else {
            vec![]
        };
        let mut files: Vec<&CloudFile> = lib.files.iter().filter(|f| view.shows(f) && (!in_folder || if words.is_empty() { f.folder == folder } else { under(&f.folder, &folder) }))
            .filter(|f| words.is_empty() || has(&f.name) || f.tags.iter().any(|t| has(t))).collect();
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
        json!({ "path": folder, "parent": (in_folder && folder != "/").then(|| meta::parent_path(&folder)), "folders": folders, "files": files.into_iter().map(shown).collect::<Vec<_>>() })
    }

    /// For the first screen and the side list: how much there is of everything, the top folders, and what's new.
    pub fn overview(&self) -> Value {
        let lib = lock(&self.library);
        let files: Vec<&CloudFile> = lib.files.iter().filter(|f| f.trashed.is_none()).collect();
        let count = |v: View| files.iter().filter(|f| v.shows(f)).count();
        let trash = lib.files.len() - files.len();
        let mut tags: Vec<&String> = files.iter().flat_map(|f| &f.tags).collect();
        tags.sort();
        tags.dedup();
        let mut recent = files.clone();
        recent.sort_by_key(|f| std::cmp::Reverse(f.date));
        json!({
            "files": files.len(), "bytes": files.iter().map(|f| f.size).sum::<i64>(),
            "counts": { "favorites": count(View::Favorites), "photos": count(View::Photos), "videos": count(View::Videos), "music": count(View::Music), "documents": count(View::Documents), "trash": trash }, "tags": tags,
            "folders": described(&lib, lib.folders.iter().filter(|p| p.as_str() != "/" && meta::parent_path(p) == "/")),
            "recent": recent.into_iter().take(12).map(shown).collect::<Vec<_>>(),
        })
    }

    /// Every folder's path, each after the one it's in: for choosing where to put something.
    pub fn folders(&self) -> Value {
        json!(lock(&self.library).folders)
    }

    fn file(&self, key: &str) -> Res<CloudFile> {
        lock(&self.library).files.iter().find(|f| f.key == key).cloned().ok_or_else(|| other("This file no longer exists in Telegram."))
    }

    /// Where a file's small picture is on this device, fetched the first time. Null: it has none.
    pub async fn thumbnail(&self, key: &str) -> Res<Value> {
        let f = self.file(key)?;
        let Some(p) = f.parts.first().filter(|p| p.has_thumb) else { return Ok(Value::Null) };
        let to = self.cache.join(PICTURES).join(plain(key));
        if to.exists() {
            return Ok(json!(to));
        }
        let one = self.one(&to);
        let _one = one.lock().await;
        if to.exists() {
            return Ok(json!(to));
        }
        let _turn = self.pictures.acquire().await;
        let bytes = self.tg.thumbnail(&p.src, p.id).await?;
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        private_folder(&self.cache.join(PICTURES)).and_then(|()| std::fs::write(beside(&to), bytes)).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))?;
        Ok(json!(to))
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
        if done.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        done.map(|()| json!({ "path": to }))
    }

    /// Fetches a file into this app's folder under its own name, to open it with. Kept for the next time.
    pub async fn open(&self, key: &str, op: &Op) -> Res<Value> {
        let f = self.file(key)?;
        let folder = self.cache.join(OPENED).join(plain(key));
        let to = folder.join(safe_name(&f.name));
        let one = self.one(&to);
        let _one = op.or_cancelled(async { Ok(one.lock().await) }).await?;
        // A stored file never changes: a new version is a new message.
        if std::fs::metadata(&to).is_ok_and(|m| m.is_file() && m.len() == f.size.max(0) as u64) {
            return Ok(json!({ "path": to }));
        }
        private_folder(&folder).map_err(|e| disk(&e))?;
        self.download(key, &to, op).await
    }

    fn one(&self, to: &Path) -> Arc<tokio::sync::Mutex<()>> {
        let mut all = lock(&self.fetching);
        all.retain(|_, l| Arc::strong_count(l) > 1);
        all.entry(to.to_string_lossy().into_owned()).or_default().clone()
    }

    async fn fetch(&self, f: &CloudFile, to: &Path, op: &Op) -> Res<()> {
        let mut out = std::fs::File::create(to).map_err(|e| disk(&e))?;
        let mut hash = Sha256::new();
        for p in &f.parts {
            let mut left = p.size.max(0) as u64;
            let pieces = left.div_ceil(CHUNK as u64);
            let mut coming = FuturesOrdered::new();
            let mut next = 0;
            while next < pieces || !coming.is_empty() {
                while next < pieces && coming.len() < AT_ONCE {
                    coming.push_back(self.tg.read_chunk(&p.src, p.id, next));
                    next += 1;
                }
                let Some(bytes) = coming.next().await.transpose()? else { break };
                if bytes.len() as u64 != left.min(CHUNK as u64) {
                    return Err(other("Telegram sent an incomplete piece of this file. Try again."));
                }
                left -= bytes.len() as u64;
                hash.update(&bytes);
                out.write_all(&bytes).map_err(|e| disk(&e))?;
                op.done.fetch_add(bytes.len() as u64, Relaxed);
            }
        }
        out.sync_all().map_err(|e| disk(&e))?;
        match &f.hash {
            Some(h) if !h.is_empty() && !h.eq_ignore_ascii_case(&hex(&hash.finalize())) => Err(other("The downloaded file doesn't match the original. Try again.")),
            _ => Ok(()),
        }
    }

    /// Stores the file at `path` as `name` in a folder.
    pub async fn upload(&self, path: &Path, name: &str, folder: &str, op: &Op) -> Res<Value> {
        // Not cancelled once Telegram is storing it: it would be there without this app knowing.
        let (up, mut file, stored) = op.or_cancelled(self.send(path, name, folder, op)).await?;
        let size = up.size;
        let mut tries = 0;
        let item = loop {
            match self.tg.finish_upload(&up, &stored).await {
                Err(Error::MissingPart(i)) if tries < 5 && (i as i32) < up.parts => {
                    tries += 1;
                    let bytes = piece(&mut file, i as i32, size)?;
                    self.tg.upload_part(&up, i as i32, &bytes).await?;
                }
                x => break x?,
            }
        };
        let key = format!("m:{}:{}", item.src, item.id);
        self.put(vec![item], vec![]);
        Ok(json!({ "key": key }))
    }

    async fn send(&self, path: &Path, name: &str, folder: &str, op: &Op) -> Res<(Upload, std::fs::File, Stored)> {
        let name = name.trim();
        if name.is_empty() {
            return Err(other("This file has no name."));
        }
        // Asked before opening: Windows doesn't open folders, and gives another reason for it.
        let info = std::fs::metadata(path).map_err(|e| disk(&e))?;
        let size = info.len();
        if !info.is_file() {
            return Err(other("Only files can be uploaded, not folders."));
        }
        let mut file = std::fs::File::open(path).map_err(|e| disk(&e))?;
        if size == 0 {
            return Err(other("This file is empty, and Telegram can't store empty files."));
        }
        if size > ONE_MESSAGE {
            return Err(other("This test version can't upload files over 1.9 GB yet. Use the regular Nimbus for this one."));
        }
        op.total.store(size, Relaxed);

        let up = Telegram::begin_upload(size);
        let mut hash = Sha256::new();
        let mut going = FuturesOrdered::new();
        let mut next = 0;
        while next < up.parts || !going.is_empty() {
            while next < up.parts && going.len() < AT_ONCE {
                let bytes = piece(&mut file, next, size)?;
                hash.update(&bytes);
                let (tg, up, i) = (&self.tg, &up, next);
                going.push_back(async move { tg.upload_part(up, i, &bytes).await.map(|()| bytes.len() as u64) });
                next += 1;
            }
            op.done.fetch_add(going.next().await.transpose()?.unwrap_or(0), Relaxed);
        }
        drop(going);
        // Changed while it was being read: what's in Telegram would be neither the old file nor the new one.
        let now = std::fs::metadata(path).map_err(|e| disk(&e))?;
        if now.len() != size || now.modified().ok() != info.modified().ok() {
            return Err(other("This file changed while it was uploading. Try again."));
        }

        Ok((up, file, upload_details(name, folder, &hex(&hash.finalize()))))
    }

    /// Text for "Copy details": nothing private.
    pub fn about(&self) -> String {
        format!("{} engine {}", self.app.name(), env!("CARGO_PKG_VERSION"))
    }
}

const LIST: &str = "files.json";
const PICTURES: &str = "pictures";
const OPENED: &str = "open";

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

fn shown(f: &CloudFile) -> Value {
    json!({
        "key": f.key, "name": f.name, "size": f.size, "mime": f.mime, "category": f.category, "date": when(f), "folder": f.folder, "favorite": f.fav, "tags": f.tags, "note": f.note, "trashed": f.trashed,
        "hasThumb": f.parts.first().is_some_and(|p| p.has_thumb), "seconds": f.media.as_ref().and_then(|m| m["dur"].as_i64()), "complete": f.missing.is_empty(),
    })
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

fn piece(f: &mut std::fs::File, index: i32, size: u64) -> Res<Vec<u8>> {
    let at = index as u64 * CHUNK as u64;
    let mut b = vec![0; (size - at).min(CHUNK as u64) as usize];
    f.seek(SeekFrom::Start(at)).and_then(|_| f.read_exact(&mut b)).map_err(|e| disk(&e))?;
    Ok(b)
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

/// Running operations by the name the app gave them.
#[derive(Default)]
pub struct Ops(Mutex<HashMap<String, Arc<Op>>>);
impl Ops {
    pub fn get(&self, name: &str) -> Option<Arc<Op>> {
        lock(&self.0).get(name).cloned()
    }
    /// Listed for as long as the result is kept.
    pub fn begin(&self, name: Option<String>) -> Running<'_> {
        let op = Arc::new(Op::default());
        if let Some(n) = &name {
            lock(&self.0).insert(n.clone(), op.clone());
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
            lock(&self.ops.0).remove(n);
        }
    }
}

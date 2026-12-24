//! Storing files, the way the current app does (src/core/transfers.ts): large ones in parts, and picking up
//! where it stopped. What was sent already is kept in this app's folder; the file itself is read again.
use super::*;
use crate::picture;
use crate::vault::{FileKey, Vault, PIECE_OVERHEAD, PIECE_PLAIN};
use edit::now;

/// A file of up to 1.9 GB is one message. Premium accounts may have parts of twice that.
const PART_MB: u64 = 1990;
const PART_MB_MOST: u64 = 3990;
/// Telegram keeps pieces that aren't a file yet for a limited time.
const PIECES_KEPT: i64 = 20 * 60 * 60 * 1000;
/// Larger photos get no small picture: reading them takes too much memory on a phone.
const PHOTO_MOST: u64 = 50 * 1024 * 1024;

/// What an app hands over for storing.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Upload {
    pub path: PathBuf,
    /// An open file instead of a path: Android gives apps those. Taken over and closed here.
    pub fd: Option<i32>,
    pub name: String,
    pub folder: String,
    /// A picture the app made of a video, or of a photo the engine can't read (HEIC).
    pub thumb: Option<PathBuf>,
    /// Width, height and length in seconds of a video.
    pub video: Option<(i32, i32, f64)>,
    /// Into the private vault: encrypted here first. It has no folders, small pictures or earlier versions.
    pub vault: bool,
    /// The key of the file this one replaces: that becomes an earlier version.
    pub replace: Option<String>,
    #[serde(rename = "partMB")]
    pub part_mb: Option<u64>,
    /// Without these it's done as always: a small picture is made, and a checksum kept.
    pub thumbnail: Option<bool>,
    pub checksum: Option<bool>,
    /// When and where it was taken, for a file that doesn't say so itself.
    #[serde(skip)]
    pub taken: Option<picture::Taken>,
    /// When the phone says it was taken, for one that doesn't say.
    #[serde(skip)]
    pub shot: Option<i64>,
    /// Details that come with it from elsewhere: a note, tags, a favorite.
    #[serde(skip)]
    pub more: Meta,
}

/// A file an app found by itself: `folder` is inside the one it goes to, "" for one that was picked alone.
#[derive(Clone, Debug, Deserialize)]
pub struct Found {
    pub path: PathBuf,
    pub name: String,
    #[serde(default)]
    pub folder: String,
    pub size: Option<u64>,
}

/// An upload that hasn't finished.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Unfinished {
    path: PathBuf,
    name: String,
    folder: String,
    size: u64,
    /// When the file was last changed: another file with this name isn't this one.
    changed: i64,
    part: u64,
    group: Option<String>,
    /// Parts that are messages already.
    stored: Vec<u64>,
    pieces: Option<Pieces>,
    /// What it takes the place of, also when it goes on later.
    #[serde(default)]
    replace: Option<String>,
    /// Only for the vault. This is written to the device, so then the path and the name above aren't the file's.
    #[serde(default)]
    sealed: Option<Sealed>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Sealed {
    /// Tells it's this file, without saying which.
    print: String,
    /// Its own key, encrypted with the vault's. What's sent already was made with it.
    key: String,
    /// What it's called in Telegram.
    name: String,
}
/// Sealing a file that's on its way.
struct Sealer {
    vault: Arc<Vault>,
    key: FileKey,
    wrapped: String,
    name: String,
}
impl Sealer {
    /// What its messages say: the key and how the parts fit together. The rest is encrypted.
    fn details(&self, inner: &Meta, parts: Option<(&str, u64, u64)>, size: u64) -> Meta {
        let mut m: Meta = [("v", json!(1)), ("p", json!("/")), ("vk", json!(self.wrapped)), ("e", json!(self.vault.seal_details(inner)))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        if let Some((group, i, count)) = parts {
            for (k, v) in [("g", json!(group)), ("i", json!(i)), ("c", json!(count))] {
                m.insert(k.into(), v);
            }
        }
        m.insert("t".into(), json!(size));
        m
    }
}
/// Bytes of the file in one piece as it's sent.
fn step(sealer: Option<&Sealer>) -> u64 {
    if sealer.is_some() { PIECE_PLAIN as u64 } else { CHUNK as u64 }
}
/// How big these bytes of a file are once stored.
fn stored(len: u64, sealer: Option<&Sealer>) -> u64 {
    if sealer.is_some() { len + len.div_ceil(PIECE_PLAIN as u64) * PIECE_OVERHEAD as u64 } else { len }
}
/// The part that's on its way.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Pieces {
    part: u64,
    id: i64,
    done: std::collections::BTreeSet<i32>,
    started: i64,
}
impl Unfinished {
    fn is(&self, o: &Unfinished) -> bool {
        self.name == o.name && self.folder == o.folder && self.size == o.size && self.changed == o.changed && self.sealed.as_ref().map(|s| &s.print) == o.sealed.as_ref().map(|s| &s.print)
    }
    /// The key it will have, when it's one in parts.
    pub(super) fn key(&self) -> Option<String> {
        self.group.as_ref().map(|g| format!("g:main:{g}"))
    }
    pub(super) fn sent(&self) -> u64 {
        let whole: u64 = self.stored.iter().map(|k| self.size.saturating_sub(k * self.part).min(self.part)).sum();
        whole + self.pieces.as_ref().map_or(0, |p| p.done.len() as u64 * CHUNK as u64)
    }
}

pub(super) fn changed_at(m: &std::fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// Bytes of the file from `at`.
fn piece(f: &mut std::fs::File, at: u64, len: u64) -> Res<Vec<u8>> {
    let mut b = vec![0; len as usize];
    f.seek(SeekFrom::Start(at)).and_then(|_| f.read_exact(&mut b)).map_err(|e| match e.kind() {
        std::io::ErrorKind::UnexpectedEof => changed_while(),
        _ => disk(&e),
    })?;
    Ok(b)
}
fn changed_while() -> Error {
    other("This file changed while it was uploading. Try again.")
}

/// Piece `number` of a file of `size` bytes, as it's sent.
fn seal(sealer: Option<&Sealer>, number: u64, size: u64, bytes: Vec<u8>) -> Res<Vec<u8>> {
    match sealer {
        Some(s) => s.key.seal_piece(number, size, &bytes).map_err(vault::wrong),
        None => Ok(bytes),
    }
}

impl Upload {
    pub(super) fn of(path: PathBuf, name: String, folder: String) -> Self {
        Upload { path, name, folder, ..Default::default() }
    }
    /// Not used after all. An open file is closed.
    pub(super) fn let_go(&self) {
        if self.fd.is_some() {
            drop(self.open());
        }
    }
    pub(super) fn open(&self) -> Res<std::fs::File> {
        #[cfg(unix)]
        if let Some(fd) = self.fd {
            // Handed over by the app, which doesn't use it any more.
            return Ok(unsafe { std::os::fd::FromRawFd::from_raw_fd(fd) });
        }
        // Asked before opening: Windows doesn't open folders, and gives another reason for it.
        if !std::fs::metadata(&self.path).map_err(|e| disk(&e))?.is_file() {
            return Err(other("Only files can be uploaded this way, not folders."));
        }
        std::fs::File::open(&self.path).map_err(|e| disk(&e))
    }
}

/// What goes with the first message of a file.
#[derive(Default)]
struct Extras {
    thumb: Option<Vec<u8>>,
    picture: Option<(i32, i32)>,
    video: Option<(i32, i32, f64)>,
    taken: picture::Taken,
}
fn extras(u: &Upload, name: &str, file: &std::fs::File, size: u64) -> Extras {
    let mime = meta::guess_mime(name, "");
    let mut e = Extras { video: u.video, thumb: u.thumb.as_ref().and_then(|p| std::fs::File::open(p).ok()).and_then(|mut f| picture::small(&mut f)).map(|s| s.jpeg), ..Default::default() };
    let Ok(mut f) = file.try_clone() else { return e };
    if let Some(t) = &u.taken {
        e.taken = t.clone();
    } else if mime == "image/jpeg" {
        e.taken = picture::taken(&mut f);
    }
    e.taken.at = e.taken.at.or(u.shot);
    if u.thumbnail == Some(false) || u.vault {
        e.thumb = None;
    } else if e.thumb.is_none() && size < PHOTO_MOST && meta::category_of(name, &mime) == Category::Photo {
        if let Some(s) = picture::small(&mut f) {
            (e.thumb, e.picture) = (Some(s.jpeg), Some(s.size));
        }
    }
    e
}

impl Client {
    /// Stores a file. Asked again for one that didn't finish, it goes on from there.
    pub async fn upload(&self, u: Upload, op: &Op) -> Res<Value> {
        let mut file = u.open()?;
        let name = u.name.trim().to_string();
        if name.is_empty() {
            return Err(other("This file has no name."));
        }
        let info = file.metadata().map_err(|e| disk(&e))?;
        let size = info.len();
        if size == 0 {
            return Err(other("This file is empty, and Telegram can't store empty files."));
        }
        op.total.store(size, Relaxed);
        let sealer = u.vault.then(|| self.open_vault()).transpose()?;
        if u.vault && u.replace.is_some() || u.replace.as_deref().is_some_and(|k| self.vault_file(k).is_some()) {
            return Err(other("Files in the vault can't be replaced."));
        }
        let old = match &u.replace {
            Some(k) => Some(self.file(k)?),
            None => None,
        };
        if let Some(o) = old.as_ref().filter(|o| o.size as u64 == size) {
            if o.hash.is_some() && o.hash == Some(op.or_cancelled(self.hash_of(&mut file, size)).await?) {
                op.done.store(size, Relaxed);
                return Ok(json!({ "key": o.key, "same": true }));
            }
        }

        let space = spaces::split(&u.folder);
        if let Some((id, _)) = &space {
            if u.vault || u.replace.is_some() {
                return Err(other("Files in a shared space can't be replaced."));
            }
            op.or_cancelled(self.space_takes(id)).await?;
        }
        let part = u.part_mb.unwrap_or(PART_MB).clamp(1, PART_MB_MOST) * 1024 * 1024;
        let mut fresh = Unfinished { path: u.path.clone(), name: name.clone(), folder: meta::norm_path(&u.folder), size, changed: changed_at(&info), part, group: None, stored: vec![], pieces: None, replace: None, sealed: None };
        if let Some(v) = &sealer {
            // Parts end where a piece does.
            (fresh.path, fresh.name, fresh.folder, fresh.part) = (PathBuf::new(), "Vault file".into(), "/".into(), part / CHUNK as u64 * PIECE_PLAIN as u64);
            let print = hex(&Sha256::digest(format!("{name}|{size}|{}", fresh.changed)));
            fresh.sealed = Some(Sealed { print, key: v.new_file_key(), name: hex(&crate::telegram::random::<5>()) });
        }
        let mut rec = lock(&self.unfinished).iter().find(|r| r.is(&fresh)).cloned().unwrap_or(fresh);
        if !u.vault {
            rec.path = u.path.clone();
        }
        let sealer = match (sealer, &rec.sealed) {
            (Some(vault), Some(s)) => Some(Sealer { key: vault.file_key(&s.key).map_err(vault::wrong)?, vault, wrapped: s.key.clone(), name: s.name.clone() }),
            _ => None,
        };
        let sealer = sealer.as_ref();
        if let Some(s) = sealer {
            let most: Meta = [("n", json!(name)), ("m", json!(meta::guess_mime(&name, ""))), ("p", json!("/")), ("sz", json!(size)), ("h", json!("0".repeat(64))), ("ct", json!(now()))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
            if vault::too_long(&s.details(&most, Some(("0123456789", 999, 999)), size)) {
                return Err(other("This file's name is too long for the vault. Rename it shorter and try again."));
            }
        }
        rec.replace = old.as_ref().map(|o| o.key.clone()).or(rec.replace);
        let parts = size.div_ceil(rec.part);
        if parts > 1 && rec.group.is_none() {
            rec.group = Some(hex(&crate::telegram::random::<5>()));
        }
        self.remember(&rec, true);

        let first = {
            let (u, n, f) = (u.clone(), name.clone(), file.try_clone().map_err(|e| disk(&e))?);
            op.or_cancelled(async { tokio::task::spawn_blocking(move || extras(&u, &n, &f, size)).await.map_err(|_| other("This file couldn't be read.")) }).await?
        };
        let mut hash = Sha256::new();
        let mut key = None;
        for k in 0..parts {
            let at = k * rec.part;
            let len = (size - at).min(rec.part);
            // The app may have closed right after a part was stored, before that was written down.
            let there = || lock(&self.items).iter().any(|i| i.size as u64 == stored(len, sealer) && i.meta.as_ref().is_some_and(|m| m.get("g").and_then(Value::as_str) == rec.group.as_deref() && m.get("i").and_then(Value::as_u64) == Some(k)));
            if parts > 1 && (rec.stored.contains(&k) || there()) {
                op.or_cancelled(self.read_on(&mut file, at, len, &mut hash)).await?;
                op.done.fetch_add(len, Relaxed);
                if !rec.stored.contains(&k) {
                    rec.stored.push(k);
                }
                continue;
            }
            let sent = op.or_cancelled(self.send_part(&mut rec, k, (at, len), &mut file, &mut hash, sealer, op)).await;
            self.remember(&rec, true);
            let going = sent?;
            // Changed while it was being read: what's in Telegram would be neither the old file nor the new one.
            let now = if u.fd.is_some() { file.metadata() } else { std::fs::metadata(&u.path) }.map_err(|e| disk(&e))?;
            if now.len() != size || changed_at(&now) != rec.changed {
                self.forget_unfinished(&rec);
                return Err(changed_while());
            }

            let mut m: Meta = [("v", json!(1)), ("p", json!(space.as_ref().map_or(&rec.folder, |s| &s.1)))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
            let mut add = |k: &str, v: Value| drop(m.insert(k.into(), v));
            if parts > 1 {
                for (n, v) in [("n", json!(name)), ("g", json!(rec.group)), ("i", json!(k)), ("c", json!(parts)), ("t", json!(size))] {
                    add(n, v);
                }
            }
            if k == parts - 1 && u.checksum != Some(false) {
                add("h", json!(hex(&hash.clone().finalize())));
            }
            // Others see a space's files: they get no more than the file itself says.
            if k == 0 && space.is_none() {
                if let Some(t) = first.taken.at {
                    add("ct", json!(t));
                }
                if let Some((a, o)) = first.taken.place {
                    add("gp", json!([a, o]));
                }
                for (n, v) in &u.more {
                    add(n, v.clone());
                }
            }
            let single = parts == 1;
            if let Some(s) = sealer {
                let mut inner: Meta = [("n", json!(name)), ("m", json!(meta::guess_mime(&name, ""))), ("p", json!("/")), ("sz", json!(size))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
                for x in ["h", "ct"] {
                    if let Some(v) = m.get(x) {
                        inner.insert(x.into(), v.clone());
                    }
                }
                m = s.details(&inner, rec.group.as_deref().filter(|_| !single).map(|g| (g, k, parts)), size);
            }
            let s = if let Some(s) = sealer {
                Stored { name: format!("{}{}.bin", s.name, if single { String::new() } else { format!(".{:03}", k + 1) }), mime: "application/octet-stream".into(), meta: m, ..Default::default() }
            } else { Stored {
                name: if single { name.clone() } else { format!("{name}.{:03}", k + 1) },
                display_name: name.clone(),
                mime: if single { meta::guess_mime(&name, "") } else { "application/octet-stream".into() },
                meta: m,
                thumb: first.thumb.clone().filter(|_| k == 0),
                picture: first.picture.filter(|_| single),
                video: first.video.filter(|_| single),
            } };
            // Not cancelled from here: Telegram would have it without this app knowing.
            let to = space.as_ref().map_or("main".to_string(), |s| format!("space:{}", s.0));
            let item = self.finish(&going, &s, &to, &mut file, (at, len), sealer).await?;
            key = Some(if single { format!("m:{}:{}", item.src, item.id) } else { format!("g:{}:{}", item.src, rec.group.as_deref().unwrap_or_default()) });
            match &space {
                Some((id, _)) => self.space_put(id, vec![item], &[]),
                None => self.put(vec![item], vec![]),
            }
            rec.stored.push(k);
            rec.pieces = None;
            if !single {
                self.remember(&rec, true);
            }
        }
        self.forget_unfinished(&rec);
        let key = key.unwrap_or_else(|| format!("g:main:{}", rec.group.as_deref().unwrap_or_default()));
        // Gone meanwhile: then there's nothing to keep.
        if let Some(o) = rec.replace.filter(|o| self.file(o).is_ok()) {
            self.keep_as_version(&o, &key).await?;
        }
        Ok(json!({ "key": key }))
    }

    async fn hash_of(&self, file: &mut std::fs::File, size: u64) -> Res<String> {
        let mut h = Sha256::new();
        self.read_on(file, 0, size, &mut h).await?;
        Ok(hex(&h.finalize()))
    }
    async fn read_on(&self, file: &mut std::fs::File, at: u64, len: u64, hash: &mut Sha256) -> Res<()> {
        let mut p = 0;
        while p < len {
            let n = (len - p).min(8 * CHUNK as u64);
            hash.update(piece(file, at + p, n)?);
            p += n;
            // A chance to be cancelled in between.
            tokio::task::yield_now().await;
        }
        Ok(())
    }

    /// Sends the pieces of one part that Telegram doesn't have yet.
    async fn send_part(&self, rec: &mut Unfinished, k: u64, (at, len): (u64, u64), file: &mut std::fs::File, hash: &mut Sha256, sealer: Option<&Sealer>, op: &Op) -> Res<crate::telegram::Upload> {
        let step = step(sealer);
        let mut up = Telegram::begin_upload(stored(len, sealer));
        match rec.pieces.as_ref().filter(|p| p.part == k && now() - p.started < PIECES_KEPT) {
            Some(p) => up.id = p.id,
            None => rec.pieces = Some(Pieces { part: k, id: up.id, done: Default::default(), started: now() }),
        }
        let mut going = FuturesOrdered::new();
        let (mut next, mut kept) = (0, std::time::Instant::now());
        while next < up.parts || !going.is_empty() {
            while next < up.parts && going.len() < AT_ONCE {
                let from = next as u64 * step;
                let n = (len - from).min(step);
                let bytes = piece(file, at + from, n)?;
                hash.update(&bytes);
                if rec.pieces.as_ref().is_some_and(|p| p.done.contains(&next)) {
                    op.done.fetch_add(n, Relaxed);
                    tokio::task::yield_now().await;
                } else {
                    let bytes = seal(sealer, (at + from) / step, rec.size, bytes)?;
                    let (tg, up, i) = (&self.tg, &up, next);
                    going.push_back(async move { tg.upload_part(up, i, &bytes).await.map(|()| (i, n)) });
                }
                next += 1;
            }
            if let Some((i, n)) = going.next().await.transpose()? {
                op.done.fetch_add(n, Relaxed);
                if let Some(p) = &mut rec.pieces {
                    p.done.insert(i);
                }
                // Written down now and then: a stop of the whole device loses a few seconds at most.
                let write = kept.elapsed().as_secs() >= 2;
                self.remember(rec, write);
                if write {
                    kept = std::time::Instant::now();
                }
            }
        }
        drop(going);
        Ok(up)
    }

    /// Makes the pieces a message. Pieces Telegram lost meanwhile are sent again.
    async fn finish(&self, up: &crate::telegram::Upload, s: &Stored, to: &str, file: &mut std::fs::File, (at, len): (u64, u64), sealer: Option<&Sealer>) -> Res<RawItem> {
        let step = step(sealer);
        let size = file.metadata().map_err(|e| disk(&e))?.len();
        let mut again = |i: i32| {
            let from = i as u64 * step;
            seal(sealer, (at + from) / step, size, piece(file, at + from, (len - from).min(step))?)
        };
        let mut tries = 0;
        loop {
            match self.tg.finish_upload_in(up, s, to).await {
                Err(Error::MissingPart(i)) if tries < 8 && (i as i32) < up.parts => {
                    tries += 1;
                    // More than a few are gone: then all of them are.
                    let which = if tries == 6 { 0..up.parts } else { i as i32..i as i32 + 1 };
                    for i in which {
                        self.tg.upload_part(up, i, &again(i)?).await?;
                    }
                }
                x => return x,
            }
        }
    }

    // ---- what didn't finish --------------------------------------------------------------------

    pub(super) fn read_unfinished(&self) {
        let all: Vec<Unfinished> = std::fs::read(self.cache.join(UNFINISHED)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        *lock(&self.unfinished) = all;
    }
    /// The split files that are on their way.
    pub(super) fn going_groups(&self) -> std::collections::HashSet<String> {
        lock(&self.unfinished).iter().filter_map(|r| r.group.clone()).collect()
    }
    fn write_unfinished(&self, all: &[Unfinished]) {
        let to = self.cache.join(UNFINISHED);
        if let Ok(b) = serde_json::to_vec(all) {
            // Not being able to keep it only means starting over after a stop.
            let _ = private_folder(&self.cache).and_then(|()| std::fs::write(beside(&to), b)).and_then(|()| std::fs::rename(beside(&to), &to));
        }
    }
    fn remember(&self, rec: &Unfinished, write: bool) {
        let mut all = lock(&self.unfinished);
        match all.iter_mut().find(|r| r.is(rec)) {
            Some(r) => *r = rec.clone(),
            None => all.push(rec.clone()),
        }
        if write {
            self.write_unfinished(&all);
        }
    }
    fn forget_unfinished(&self, rec: &Unfinished) {
        {
            let mut all = lock(&self.unfinished);
            all.retain(|r| !r.is(rec));
            self.write_unfinished(&all);
        }
        if rec.group.is_some() {
            match spaces::split(&rec.folder) {
                Some((id, _)) => self.sort_space(&id),
                None => self.sort(),
            }
        }
    }

    /// Uploads that stopped half-way: `there` when the file still is where it was, so it can go on by itself.
    /// `changed` tells apart two files with one name.
    pub fn unfinished(&self) -> Value {
        json!(lock(&self.unfinished).iter().filter(|r| r.sent() > 0 && r.sealed.is_none() && !self.backed_up(&r.path) && !self.is_camera(&r.path)).map(|r| {
            let there = std::fs::metadata(&r.path).is_ok_and(|m| m.is_file() && m.len() == r.size && changed_at(&m) == r.changed);
            json!({ "path": r.path, "name": r.name, "folder": r.folder, "size": r.size, "done": r.sent().min(r.size), "there": there, "changed": r.changed })
        }).collect::<Vec<_>>())
    }
    /// The vault's: the same file added once more goes on from there.
    pub(super) fn vault_unfinished(&self) -> Value {
        json!(lock(&self.unfinished).iter().filter(|r| r.sent() > 0 && r.sealed.is_some()).map(|r| json!({ "size": r.size, "done": r.sent().min(r.size) })).collect::<Vec<_>>())
    }
    /// This file is about to go: nothing can go on with it.
    pub(super) async fn forget_path(&self, path: &Path) {
        let recs: Vec<Unfinished> = lock(&self.unfinished).iter().filter(|r| r.path == path).cloned().collect();
        for r in recs {
            if self.drop_unfinished(&r.name, &r.folder, r.changed).await.is_err() {
                self.forget_unfinished(&r);
            }
        }
    }
    /// Doesn't go on with it: the parts that are stored are deleted too.
    pub async fn drop_unfinished(&self, name: &str, folder: &str, changed: i64) -> Res<Value> {
        let folder = meta::norm_path(folder);
        self.drop_all(|r| r.sealed.is_none() && r.name == name && r.folder == folder && r.changed == changed).await
    }
    pub async fn vault_drop_unfinished(&self) -> Res<Value> {
        self.drop_all(|r| r.sealed.is_some() && r.sent() > 0).await
    }
    async fn drop_all(&self, which: impl Fn(&Unfinished) -> bool) -> Res<Value> {
        let recs: Vec<Unfinished> = lock(&self.unfinished).iter().filter(|r| which(r)).cloned().collect();
        for r in recs {
            if let (Some(g), Some((id, _))) = (&r.group, spaces::split(&r.folder)) {
                self.space_drop_parts(&id, g).await?;
            } else if let Some(g) = &r.group {
                let parts: Vec<_> = lock(&self.items).iter().filter(|i| i.src == "main" && i.meta.as_ref().and_then(|m| m.get("g")).and_then(Value::as_str) == Some(g)).map(edit::key_of).collect();
                self.erase(&parts, &Op::default()).await?;
                self.put(vec![], parts);
            }
            self.forget_unfinished(&r);
        }
        Ok(Value::Null)
    }

    /// The files in what someone picked or dropped, with those in its folders, and where each goes.
    /// `existing` is a file with that name that's there already.
    pub fn plan(&self, paths: &[PathBuf], files: Vec<Found>, folder: &str, vault: bool) -> Res<Value> {
        let mut found = vec![];
        for p in paths {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            gather(p, &name, &meta::norm_path(folder), 0, &mut found)?;
        }
        for f in files {
            if f.folder.is_empty() || (!litter(&f.name) && f.size != Some(0)) {
                found.push((f.path, f.name, meta::norm_path(&format!("{folder}/{}", f.folder)), f.size.unwrap_or(0)));
            }
        }
        if vault {
            return Ok(json!(found.iter().map(|(path, name, _, size)| json!({ "path": path, "name": name, "folder": "/", "size": size, "existing": null, "vault": true })).collect::<Vec<_>>()));
        }
        // Nothing in a space is replaced: two people may well have a file with the same name.
        let lib = if spaces::split(folder).is_some() { Default::default() } else { lock(&self.library).clone() };
        let there: HashMap<(&str, String), &str> = lib.files.iter().filter(|f| f.trashed.is_none()).map(|f| ((f.folder.as_str(), f.name.to_lowercase()), f.key.as_str())).collect();
        Ok(json!(found.iter().map(|(path, name, to, size)| json!({ "path": path, "name": name, "folder": to, "size": size, "existing": there.get(&(to.as_str(), name.to_lowercase())) })).collect::<Vec<_>>()))
    }
}

/// A file that couldn't be uploaded, and why.
#[derive(serde::Deserialize)]
pub struct Left {
    name: String,
    text: String,
}
/// What's said once the others are there.
pub fn not_sent(of: usize, all: &[Left]) -> String {
    const SHOWN: usize = 5;
    if let (1, [one]) = (of, all) {
        return one.text.clone();
    }
    let mut s = if of == all.len() { "None of the files could be uploaded.\n".to_string() } else if all.len() == 1 { format!("1 of {of} files couldn't be uploaded.\n") } else { format!("{} of {of} files couldn't be uploaded.\n", all.len()) };
    for f in all.iter().take(SHOWN) {
        s += &format!("\n{}: {}", f.name, f.text);
    }
    if all.len() > SHOWN {
        s += &format!("\nand {} more", all.len() - SHOWN);
    }
    s
}

/// Files systems leave in every folder.
fn litter(name: &str) -> bool {
    matches!(name.to_lowercase().as_str(), ".ds_store" | "thumbs.db" | "desktop.ini" | ".localized") || name.starts_with("._") || name.starts_with("~$")
}
fn gather(p: &Path, name: &str, to: &str, depth: usize, out: &mut Vec<(PathBuf, String, String, u64)>) -> Res<()> {
    let info = std::fs::metadata(p).map_err(|e| disk(&e))?;
    if info.is_file() {
        // Empty files can't be stored; one in a folder of many shouldn't stop the others.
        if depth == 0 || (!litter(name) && info.len() > 0) {
            out.push((p.into(), name.into(), to.into(), info.len()));
        }
        return Ok(());
    }
    // Deeper than any real folder: a link that leads back to where it is.
    if !info.is_dir() || depth > 40 || out.len() > 200_000 {
        return Ok(());
    }
    let to = meta::norm_path(&format!("{to}/{}", name.replace('/', "-")));
    let mut inside: Vec<_> = std::fs::read_dir(p).map_err(|e| disk(&e))?.flatten().collect();
    inside.sort_by_key(|e| e.file_name());
    for e in inside {
        // Links aren't followed inside a folder, and what can't be read is left out.
        if e.file_type().is_ok_and(|t| !t.is_symlink()) {
            let _ = gather(&e.path(), &e.file_name().to_string_lossy(), &to, depth + 1, out);
        }
    }
    Ok(())
}

const UNFINISHED: &str = "uploads.json";
pub(super) fn remove_unfinished(cache: &Path) {
    let _ = std::fs::remove_file(cache.join(UNFINISHED));
}

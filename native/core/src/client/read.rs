//! Reading inside files: text, and what's in ZIP and RAR archives. Also making a ZIP, and checking a file.
use super::*;
use std::sync::Weak;

/// As in the current app (src/ui/viewers/open.ts).
const TEXTS: [&str; 19] = ["txt", "md", "json", "csv", "log", "srt", "vtt", "xml", "html", "htm", "js", "ts", "css", "py", "ini", "yml", "yaml", "conf", "sh"];
const TEXT_MOST: u64 = 5 * 1024 * 1024;
/// Inside the opened files: what was taken out of archives, and what's being made.
const INSIDE: &str = "inside";

/// What an app opens it with by itself: "photo", "video", "audio", "pdf", "archive", "text", or null for another app.
pub(super) fn opens(name: &str, category: Category, size: i64) -> Option<&'static str> {
    let ext = meta::ext_of(name);
    Some(match category {
        Category::Photo => "photo",
        Category::Video => "video",
        Category::Audio => "audio",
        _ if ext == "pdf" => "pdf",
        _ if kind(name).is_some() => "archive",
        _ if TEXTS.contains(&ext.as_str()) && size.unsigned_abs() < TEXT_MOST => "text",
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Zip,
    Rar,
}
fn kind(name: &str) -> Option<Kind> {
    match meta::ext_of(name).as_str() {
        "zip" | "cbz" => Some(Kind::Zip),
        "rar" | "cbr" => Some(Kind::Rar),
        _ => None,
    }
}

#[derive(Clone)]
struct Inside {
    /// Without "/" at its start or end, and never outside with "..".
    path: String,
    /// Its place in the archive.
    index: usize,
    size: u64,
    dir: bool,
    locked: bool,
}

/// The archive that was looked into last, so going around in it is instant.
#[derive(Default)]
pub struct Opened(Option<(String, Arc<Vec<Inside>>)>);
impl Opened {
    pub(super) fn of(&self) -> Option<&str> {
        self.0.as_ref().map(|o| o.0.as_str())
    }
}

fn password(name: &str) -> Error {
    Error::Telegram { code: 0, name: name.into(), value: None }
}
fn damaged() -> Error {
    other("This archive is damaged, or of a kind Nimbus can't read.")
}
fn unzip(e: zip::result::ZipError, given: bool) -> Error {
    use zip::result::ZipError as E;
    match e {
        E::InvalidPassword => password(if given { "ARCHIVE_PASSWORD_WRONG" } else { "ARCHIVE_PASSWORD" }),
        E::UnsupportedArchive(m) if m == E::PASSWORD_REQUIRED => password("ARCHIVE_PASSWORD"),
        E::Io(e) => from_io(&e),
        _ => damaged(),
    }
}
/// A piece that didn't arrive says why itself.
fn from_io(e: &std::io::Error) -> Error {
    match e.get_ref().and_then(|e| e.downcast_ref::<Error>()) {
        Some(Error::Offline) => Error::Offline,
        Some(Error::Telegram { code, name, value }) => Error::Telegram { code: *code, name: name.clone(), value: *value },
        Some(e) => other(&e.to_string()),
        None if matches!(e.kind(), std::io::ErrorKind::InvalidData | std::io::ErrorKind::InvalidInput | std::io::ErrorKind::UnexpectedEof) => damaged(),
        None => disk(e),
    }
}
fn unrar(e: &unrar::error::UnrarError, given: bool) -> Error {
    use unrar::error::Code as C;
    match e.code {
        C::MissingPassword => password("ARCHIVE_PASSWORD"),
        C::BadPassword => password(if given { "ARCHIVE_PASSWORD_WRONG" } else { "ARCHIVE_PASSWORD" }),
        // Older archives can't tell a wrong password from damage.
        C::BadData if given => password("ARCHIVE_PASSWORD_WRONG"),
        C::ECreate | C::EWrite => other("This device couldn't write the file. Is there enough space?"),
        _ => damaged(),
    }
}

/// "a\b/../c/" becomes "a/b/c": nothing in an archive may name a place outside it.
fn tame(path: &str) -> String {
    path.split(['/', '\\']).filter(|p| !p.trim().is_empty() && !matches!(*p, "." | "..")).collect::<Vec<_>>().join("/")
}

/// Reads a stored file as if it were on this device, a piece at a time.
struct Far {
    client: Weak<Client>,
    on: tokio::runtime::Handle,
    file: CloudFile,
    at: u64,
    size: u64,
}
impl Read for Far {
    fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
        let to = self.size.min(self.at + into.len() as u64);
        if self.at >= to {
            return Ok(0);
        }
        let client = self.client.upgrade().ok_or(std::io::ErrorKind::Interrupted).map_err(|_| std::io::Error::other(cancelled()))?;
        let Some(bit) = client.bits(&self.file, self.at, to).map_err(std::io::Error::other)?.into_iter().next() else { return Ok(0) };
        let p = self.on.block_on(client.piece(&bit)).map_err(std::io::Error::other)?;
        let n = bit.wanted.len();
        into[..n].copy_from_slice(p.get(bit.wanted).ok_or(std::io::ErrorKind::InvalidData)?);
        self.at += n as u64;
        Ok(n)
    }
}
impl Seek for Far {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let at = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => self.size.checked_add_signed(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
        };
        self.at = at.ok_or(std::io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}
trait Both: Read + Seek + Send {}
impl<T: Read + Seek + Send> Both for T {}
type Zip = zip::ZipArchive<std::io::BufReader<Box<dyn Both>>>;

/// Counts what goes through, and stops when it's cancelled.
struct Counted<'a, W>(W, &'a AtomicU64, &'a AtomicBool);
impl<W: Write> Write for Counted<'_, W> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if self.2.load(Relaxed) {
            return Err(std::io::Error::other(cancelled()));
        }
        let n = self.0.write(b)?;
        self.1.fetch_add(n as u64, Relaxed);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

/// Work that waits for the disk, away from the threads everything else runs on.
async fn off<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| damaged())?
}

/// A name nothing there has yet: "a.txt", "a (2).txt".
fn free(folder: &Path, name: &str) -> PathBuf {
    let name = safe_name(name);
    let (stem, end) = name.rsplit_once('.').filter(|n| !n.0.is_empty()).map_or((name.as_str(), String::new()), |(s, e)| (s, format!(".{e}")));
    (1..).map(|n| folder.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){end}") })).find(|p| !p.exists()).unwrap_or_default()
}

impl Client {
    /// The words in a stored file, or in one on this device.
    pub async fn text(&self, key: Option<&str>, path: Option<&Path>, op: &Op) -> Res<Value> {
        let at = match (key, path) {
            (Some(k), _) => {
                if self.file(k)?.size.unsigned_abs() > TEXT_MOST {
                    return Err(other("This file is too big to show here. Open it in another app."));
                }
                PathBuf::from(self.open(k, op).await?["path"].as_str().unwrap_or_default())
            }
            (_, Some(p)) => p.into(),
            _ => return Err(other("There's no file to read.")),
        };
        let mut b = vec![];
        std::fs::File::open(at).and_then(|f| f.take(TEXT_MOST + 1).read_to_end(&mut b)).map_err(|e| disk(&e))?;
        Ok(json!({ "text": play::decoded(&b).trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\0', "") }))
    }

    // ---- archives --------------------------------------------------------------------------------

    /// What's in one folder of an archive. ZIPs are read where they are; a RAR has to be fetched first.
    pub async fn archive(self: &Arc<Self>, key: &str, folder: &str, pass: Option<String>, op: &Op) -> Res<Value> {
        let all = self.contents(key, pass, op).await?;
        let start = if folder.is_empty() { String::new() } else { format!("{folder}/") };
        // Also folders that only show in the names of what's in them.
        let mut folders: std::collections::BTreeMap<String, (usize, u64)> = std::collections::BTreeMap::new();
        let mut files = vec![];
        for e in all.iter() {
            let Some(rest) = e.path.strip_prefix(&start).filter(|r| !r.is_empty()) else { continue };
            match rest.split_once('/') {
                Some((name, _)) => {
                    let f = folders.entry(name.into()).or_default();
                    if !e.dir {
                        *f = (f.0 + 1, f.1 + e.size);
                    }
                }
                None if e.dir => { folders.entry(rest.into()).or_default(); }
                None => files.push(json!({ "path": e.path, "name": rest, "size": e.size, "locked": e.locked, "opens": opens(rest, meta::category_of(rest, ""), e.size as i64) })),
            }
        }
        files.sort_by_cached_key(|f| f["name"].as_str().unwrap_or_default().to_lowercase());
        Ok(json!({
            "count": all.iter().filter(|e| !e.dir).count(), "locked": all.iter().any(|e| e.locked), "files": files,
            "folders": folders.into_iter().map(|(name, (n, bytes))| json!({ "path": format!("{start}{name}"), "name": name, "files": n, "bytes": bytes })).collect::<Vec<_>>(),
        }))
    }

    async fn contents(self: &Arc<Self>, key: &str, pass: Option<String>, op: &Op) -> Res<Arc<Vec<Inside>>> {
        if let Some((k, all)) = &lock(&self.archive).0 {
            if k == key {
                return Ok(all.clone());
            }
        }
        let f = self.whole(key)?;
        let all = match kind(&f.name) {
            Some(Kind::Zip) => {
                let source = self.source(&f);
                op.or_cancelled(off(move || {
                    let mut z: Zip = zip::ZipArchive::new(std::io::BufReader::new(source)).map_err(|e| unzip(e, false))?;
                    (0..z.len()).map(|i| {
                        let e = z.by_index_raw(i).map_err(|e| unzip(e, false))?;
                        Ok(Inside { path: tame(&e.name().map_err(|e| unzip(e, false))?), index: i, size: e.size(), dir: e.is_dir(), locked: e.encrypted() })
                    }).collect::<Res<Vec<_>>>()
                })).await?
            }
            Some(Kind::Rar) => {
                let at = PathBuf::from(self.open(key, op).await?["path"].as_str().unwrap_or_default());
                off(move || {
                    let given = pass.is_some();
                    let a = match &pass { Some(p) => unrar::Archive::with_password(&at, p), None => unrar::Archive::new(&at) };
                    a.open_for_listing().map_err(|e| unrar(&e, given))?.enumerate().map(|(i, e)| {
                        let e = e.map_err(|e| unrar(&e, given))?;
                        Ok(Inside { path: tame(&e.filename.to_string_lossy()), index: i, dir: e.is_directory(), locked: e.is_encrypted(), size: e.unpacked_size })
                    }).collect::<Res<Vec<_>>>()
                }).await?
            }
            None => return Err(other("Only ZIP and RAR archives can be opened here.")),
        };
        let all = Arc::new(all.into_iter().filter(|e| !e.path.is_empty()).collect::<Vec<_>>());
        lock(&self.archive).0 = Some((key.into(), all.clone()));
        Ok(all)
    }

    /// From this device when it was opened before, else from Telegram.
    fn source(self: &Arc<Self>, f: &CloudFile) -> Box<dyn Both> {
        let size = f.size.max(0) as u64;
        let here = self.room(f).join(safe_name(&f.name));
        match std::fs::File::open(here).ok().filter(|h| h.metadata().is_ok_and(|m| m.len() == size)) {
            Some(h) => Box::new(h),
            None => Box::new(Far { client: Arc::downgrade(self), on: tokio::runtime::Handle::current(), file: f.clone(), at: 0, size }),
        }
    }

    /// Takes these files or folders out of an archive, or everything. `to`: a folder on this device. `folder`: one in
    /// Nimbus, where they go in a folder with the archive's name. Neither: one file, for opening. Answers with the `paths` or the count.
    pub async fn unpack(self: &Arc<Self>, key: &str, pass: Option<String>, paths: Option<&[String]>, to: Option<&Path>, folder: Option<&str>, how: impl Fn(&mut Upload), op: &Op) -> Res<Value> {
        let all = self.contents(key, pass.clone(), op).await?;
        let wanted: Vec<Inside> = all.iter().filter(|e| !e.dir && paths.is_none_or(|p| p.iter().any(|p| e.path == *p || e.path.strip_prefix(p.as_str()).is_some_and(|r| r.starts_with('/'))))).cloned().collect();
        if wanted.is_empty() {
            return Err(other("There are no files to take out."));
        }
        if pass.is_none() && wanted.iter().any(|e| e.locked) {
            return Err(password("ARCHIVE_PASSWORD"));
        }
        let f = self.whole(key)?;
        if folder.is_some() && vault::sealed(&f) {
            return Err(other("Files in the vault can't be taken out of it into other folders."));
        }
        let bytes: u64 = wanted.iter().map(|e| e.size).sum();
        // Most of it is needed: all at once is faster than piece by piece.
        if kind(&f.name) == Some(Kind::Rar) || bytes > (8 << 20) && bytes * 2 > f.size.max(0) as u64 {
            self.open(key, op).await?;
        }
        let up = folder.is_some();
        op.done.store(0, Relaxed);
        op.total.store(bytes * if up { 2 } else { 1 }, Relaxed);
        let room = self.room(&f).join(INSIDE).join(hex(&crate::telegram::random::<6>()));
        let out: Vec<PathBuf> = match to {
            Some(to) => {
                let mut names: Vec<PathBuf> = vec![];
                for e in &wanted {
                    let mut p = free(to, last(&e.path));
                    // Two with the same name from different folders.
                    let mut n = 2;
                    while names.contains(&p) {
                        p = free(to, &numbered(last(&e.path), n));
                        n += 1;
                    }
                    names.push(p);
                }
                names
            }
            None => wanted.iter().enumerate().map(|(i, e)| room.join(i.to_string()).join(safe_name(last(&e.path)))).collect(),
        };
        let made = self.take_out(&f, pass, &wanted, &out, op).await;
        if let Err(e) = made {
            for p in &out {
                let _ = std::fs::remove_file(p);
            }
            let _ = std::fs::remove_dir_all(&room);
            return Err(e);
        }
        let Some(folder) = folder else {
            self.still_open(&f)?;
            if self.of_others(&f) {
                warned(&out);
            }
            return Ok(json!({ "paths": out }));
        };
        let stem = f.name.rsplit_once('.').map_or(f.name.as_str(), |n| n.0);
        let base = format!("{}/{stem}", folder.trim_end_matches('/'));
        let mut done = Ok(json!(wanted.len()));
        for (e, p) in wanted.iter().zip(&out) {
            let inner = e.path.rsplit_once('/').map_or(String::new(), |d| format!("/{}", d.0));
            let mut u = Upload::of(p.clone(), last(&e.path).into(), format!("{base}{inner}"));
            how(&mut u);
            if let Err(e) = op.or_cancelled(self.upload(u, &Op::default())).await {
                self.forget_path(p).await;
                done = Err(e);
                break;
            }
            op.done.fetch_add(e.size, Relaxed);
        }
        let _ = std::fs::remove_dir_all(&room);
        done
    }

    async fn take_out(self: &Arc<Self>, f: &CloudFile, pass: Option<String>, wanted: &[Inside], out: &[PathBuf], op: &Op) -> Res<()> {
        for p in out {
            p.parent().map_or(Ok(()), private_folder).map_err(|e| disk(&e))?;
        }
        let todo: Vec<(Inside, PathBuf)> = wanted.iter().cloned().zip(out.iter().cloned()).collect();
        // The work outlives a cancelled call for a moment, so it has its own.
        let (count, stop) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let work = if kind(&f.name) == Some(Kind::Zip) {
            let (source, count, stop) = (self.source(f), count.clone(), stop.clone());
            tokio::spawn(off(move || {
                let mut z: Zip = zip::ZipArchive::new(std::io::BufReader::with_capacity(CHUNK, source)).map_err(|e| unzip(e, false))?;
                for (e, to) in todo {
                    let mut from = match &pass {
                        Some(p) if e.locked => z.by_index_decrypt(e.index, p.as_bytes()),
                        _ => z.by_index(e.index),
                    }.map_err(|e| unzip(e, pass.is_some()))?;
                    let mut w = Counted(std::fs::File::create(&to).map_err(|e| disk(&e))?, &count, &stop);
                    // Never more than it says: a small archive could otherwise fill the disk.
                    let n = std::io::copy(&mut (&mut from).take(e.size + 1), &mut w).map_err(|x| if e.locked && x.get_ref().is_none_or(|x| !x.is::<Error>()) { password("ARCHIVE_PASSWORD_WRONG") } else { from_io(&x) })?;
                    if n != e.size {
                        return Err(damaged());
                    }
                }
                Ok(())
            }))
        } else {
            let at = self.room(f).join(safe_name(&f.name));
            let (count, stop) = (count.clone(), stop.clone());
            tokio::spawn(off(move || {
                let given = pass.is_some();
                let bad = |e: unrar::error::UnrarError| unrar(&e, given);
                let a = match &pass { Some(p) => unrar::Archive::with_password(&at, p), None => unrar::Archive::new(&at) };
                let mut a = a.open_for_processing().map_err(bad)?;
                let mut n = 0;
                while let Some(h) = a.read_header().map_err(bad)? {
                    if stop.load(Relaxed) {
                        return Err(cancelled());
                    }
                    a = match todo.iter().find(|t| t.0.index == n) {
                        Some((e, to)) => {
                            let next = h.extract_to(to).map_err(bad)?;
                            // A link in an archive could point at any file on this device.
                            if !std::fs::symlink_metadata(to).is_ok_and(|m| m.is_file()) {
                                return Err(damaged());
                            }
                            count.fetch_add(e.size, Relaxed);
                            next
                        }
                        None => h.skip().map_err(bad)?,
                    };
                    n += 1;
                }
                Ok(())
            }))
        };
        let watch = async {
            loop {
                op.done.store(count.load(Relaxed), Relaxed);
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        };
        let r = tokio::select! {
            r = op.or_cancelled(async { work.await.map_err(|_| damaged())? }) => r,
            () = async { watch.await } => unreachable!(),
        };
        stop.store(true, Relaxed);
        op.done.store(count.load(Relaxed), Relaxed);
        r
    }

    /// Makes a ZIP of these files, with AES-256 if there's a password. `folder`: stored there. `to`: saved as this file on this device.
    pub async fn pack(self: &Arc<Self>, keys: &[String], name: &str, pass: Option<String>, to: Option<&Path>, folder: Option<&str>, how: impl Fn(&mut Upload), op: &Op) -> Res<Value> {
        let files = self.files(keys)?;
        let bytes: u64 = files.iter().map(|f| f.size.max(0) as u64).sum();
        let name = if meta::ext_of(name) == "zip" { name.trim().to_string() } else { format!("{}.zip", name.trim()) };
        op.total.store(bytes * 3, Relaxed);
        let mut from: Vec<(String, PathBuf)> = vec![];
        let mut before = 0;
        for f in &files {
            // Two with the same name can't both have it.
            let n = (1..).map(|n| if n == 1 { f.name.clone() } else { numbered(&f.name, n) }).find(|n| from.iter().all(|x| x.0 != *n)).unwrap_or_default();
            let one = Op::default();
            let at = {
                let get = op.or_cancelled(self.open(&f.key, &one));
                tokio::pin!(get);
                loop {
                    tokio::select! {
                        r = &mut get => break r?,
                        () = tokio::time::sleep(std::time::Duration::from_millis(100)) => op.done.store(before + one.done.load(Relaxed), Relaxed),
                    }
                }
            };
            before += f.size.max(0) as u64;
            from.push((n, at["path"].as_str().unwrap_or_default().into()));
        }
        let room = self.cache.join(OPENED).join(INSIDE).join(hex(&crate::telegram::random::<6>()));
        let made = to.map_or_else(|| room.join(safe_name(&name)), beside);
        made.parent().map_or(Ok(()), private_folder).map_err(|e| disk(&e))?;
        let (count, stop) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let work = {
            let (made, count, stop) = (made.clone(), count.clone(), stop.clone());
            tokio::spawn(off(move || {
                use zip::write::SimpleFileOptions;
                let bad = |e| unzip(e, false);
                let mut z = zip::ZipWriter::new(std::fs::File::create(&made).map_err(|e| disk(&e))?);
                for (name, at) in from {
                    let mut f = std::fs::File::open(at).map_err(|e| disk(&e))?;
                    let large = f.metadata().is_ok_and(|m| m.len() > 0xf000_0000);
                    // Already small: trying again only takes time.
                    let packed = matches!(meta::ext_of(&name).as_str(), "jpg" | "jpeg" | "png" | "mp4" | "mkv" | "mp3" | "zip" | "rar" | "7z" | "gz" | "webm" | "m4a" | "heic" | "webp" | "mov");
                    let o = SimpleFileOptions::default().large_file(large).compression_method(if packed { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated });
                    match &pass {
                        Some(p) => z.start_file(name, o.with_aes_encryption(zip::AesMode::Aes256, p.as_str())),
                        None => z.start_file(name, o),
                    }.map_err(bad)?;
                    std::io::copy(&mut f, &mut Counted(&mut z, &count, &stop)).map_err(|e| from_io(&e))?;
                }
                z.finish().map_err(bad)?.sync_all().map_err(|e| disk(&e))
            }))
        };
        let done = {
            let work = op.or_cancelled(async { work.await.map_err(|_| damaged())? });
            tokio::pin!(work);
            loop {
                tokio::select! {
                    r = &mut work => break r,
                    () = tokio::time::sleep(std::time::Duration::from_millis(100)) => op.done.store(bytes + count.load(Relaxed), Relaxed),
                }
            }
        };
        stop.store(true, Relaxed);
        let r = match (done, to, folder) {
            (Err(e), ..) => Err(e),
            (_, Some(to), _) => std::fs::rename(&made, to).map(|()| json!({ "path": to })).map_err(|e| disk(&e)),
            (_, _, Some(folder)) => {
                let mut u = Upload::of(made.clone(), name, folder.into());
                how(&mut u);
                let r = op.or_cancelled(self.upload(u, &Op::default())).await;
                if r.is_err() {
                    self.forget_path(&made).await;
                }
                r
            }
            _ => Err(other("There's no place to put the archive.")),
        };
        let _ = std::fs::remove_file(&made);
        let _ = std::fs::remove_dir_all(&room);
        r
    }

    /// Fetches the whole file again and compares it with the checksum from when it was stored. `same` is null when there's none.
    pub async fn check(&self, key: &str, op: &Op) -> Res<Value> {
        let f = self.whole(key)?;
        let size = f.size.max(0) as u64;
        op.total.store(size, Relaxed);
        let mut hash = Sha256::new();
        let mut coming = FuturesOrdered::new();
        let mut todo = self.bits(&f, 0, size)?.into_iter();
        loop {
            while coming.len() < AT_ONCE {
                let Some(b) = todo.next() else { break };
                coming.push_back(async move { self.bit(&b).await });
            }
            let Some(b) = op.or_cancelled(async { coming.next().await.transpose() }).await? else { break };
            hash.update(&b);
            op.done.fetch_add(b.len() as u64, Relaxed);
        }
        let got = hex(&hash.finalize());
        Ok(json!({ "hash": got, "same": f.hash.as_ref().filter(|h| !h.is_empty()).map(|h| *h == got) }))
    }
}

/// "a.txt" as "a (2).txt".
fn numbered(name: &str, n: usize) -> String {
    name.rsplit_once('.').filter(|x| !x.0.is_empty()).map_or_else(|| format!("{name} ({n})"), |(s, e)| format!("{s} ({n}).{e}"))
}

#[cfg(test)]
#[test]
fn nothing_in_an_archive_gets_out_of_it() {
    assert_eq!(tame("../../etc/passwd"), "etc/passwd");
    assert_eq!(tame("/a\\..\\b/./c/"), "a/b/c");
    assert_eq!(tame("C:\\x"), "C:/x");
}

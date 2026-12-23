//! Copies of chosen files on this device, so they open and play without internet. They're kept piece by piece as they
//! are in Telegram: a private file's stay encrypted, and nothing here says its name.
use super::*;
use std::collections::HashSet;

const INDEX: &str = "index.json";

#[derive(Clone, Serialize, Deserialize)]
struct Copied {
    key: String,
    size: i64,
    /// Where each part is in Telegram, and how long it is.
    parts: Vec<(String, i64, i64)>,
}
pub struct Offline {
    pub(super) folder: PathBuf,
    files: HashMap<String, Copied>,
    parts: HashSet<(String, i64)>,
}
impl Offline {
    /// What's in this folder. Halves of an earlier try are thrown away.
    pub fn at(folder: PathBuf) -> Offline {
        let all: Vec<Copied> = std::fs::read(folder.join(INDEX)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut o = Offline { folder, files: HashMap::new(), parts: HashSet::new() };
        for f in all {
            // Someone, or the system, may have made room.
            if f.parts.iter().all(|(src, id, size)| std::fs::metadata(o.path(src, *id)).is_ok_and(|m| m.len() as i64 == *size)) {
                o.add(f);
            }
        }
        let known: HashSet<PathBuf> = o.parts.iter().map(|(src, id)| o.path(src, *id)).collect();
        for e in std::fs::read_dir(&o.folder).into_iter().flatten().flatten() {
            if e.file_name() != INDEX && !known.contains(&e.path()) {
                let _ = std::fs::remove_file(e.path());
            }
        }
        o
    }
    fn path(&self, src: &str, id: i64) -> PathBuf {
        self.folder.join(format!("{}-{id}", plain(src)))
    }
    fn add(&mut self, f: Copied) {
        self.parts.extend(f.parts.iter().map(|p| (p.0.clone(), p.1)));
        self.files.insert(f.key.clone(), f);
    }
    fn write(&self) -> std::io::Result<()> {
        let to = self.folder.join(INDEX);
        private_folder(&self.folder)?;
        std::fs::write(beside(&to), json!(self.files.values().collect::<Vec<_>>()).to_string())?;
        std::fs::rename(beside(&to), &to)
    }
    pub fn has(&self, key: &str) -> bool {
        self.files.contains_key(key)
    }
    /// How many files, and the room they take.
    pub fn about(&self) -> Value {
        json!({ "files": self.files.len(), "bytes": self.files.values().map(|f| f.size).sum::<i64>() })
    }
    fn drop_where(&mut self, gone: impl Fn(&Copied) -> bool) -> std::io::Result<()> {
        let (old, stay): (Vec<_>, Vec<_>) = std::mem::take(&mut self.files).into_values().partition(gone);
        self.parts.clear();
        stay.into_iter().for_each(|f| self.add(f));
        if old.is_empty() {
            return Ok(());
        }
        // First the list, then the files: stopped between them, nothing is listed that isn't there.
        self.write()?;
        for (src, id, _) in old.iter().flat_map(|f| &f.parts) {
            if !self.parts.contains(&(src.clone(), *id)) {
                let _ = std::fs::remove_file(self.path(src, *id));
            }
        }
        Ok(())
    }
}

impl Client {
    /// Saves copies of these files. Stopped half-way, the ones that are whole stay.
    pub async fn keep_offline(&self, keys: &[String], op: &Op) -> Res<Value> {
        let files = keys.iter().map(|k| self.whole(k)).collect::<Res<Vec<_>>>()?;
        op.total.store(files.iter().map(|f| f.size.max(0) as u64).sum(), Relaxed);
        for f in &files {
            let one = self.one(Path::new(&format!("offline {}", f.key)));
            let _one = op.or_cancelled(async { Ok(one.lock().await) }).await?;
            let before = op.done.load(Relaxed);
            if !lock(&self.offline).has(&f.key) {
                op.or_cancelled(self.copy_here(f, op)).await?;
                // So it has its picture then, too.
                let _ = self.thumbnail(&f.key).await;
            }
            op.done.store(before + f.size.max(0) as u64, Relaxed);
        }
        Ok(lock(&self.offline).about())
    }
    async fn copy_here(&self, f: &CloudFile, op: &Op) -> Res<()> {
        let mut hash = Sha256::new();
        let mut parts = vec![];
        for p in &f.parts {
            let to = { let o = lock(&self.offline); private_folder(&o.folder).map_err(|e| disk(&e))?; o.path(&p.src, p.id) };
            let half = Half(beside(&to));
            let mut out = std::fs::File::create(&half.0).map_err(|e| disk(&e))?;
            let size = p.size.max(0) as u64;
            let mut todo = (0..size.div_ceil(CHUNK as u64)).map(|index| {
                let stored = (size - index * CHUNK as u64).min(CHUNK as u64) as usize;
                vault::Bit { src: p.src.clone(), id: p.id, index, stored, wanted: 0..stored, seal: None }
            });
            let mut coming = FuturesOrdered::new();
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
            drop(out);
            std::fs::rename(&half.0, &to).map_err(|e| disk(&e))?;
            parts.push((p.src.clone(), p.id, p.size.max(0)));
        }
        if !vault::sealed(f) && f.hash.as_ref().is_some_and(|h| !h.is_empty() && !h.eq_ignore_ascii_case(&hex(&hash.finalize()))) {
            return Err(other("The downloaded file doesn't match the original. Try again."));
        }
        let mut o = lock(&self.offline);
        o.add(Copied { key: f.key.clone(), size: f.size, parts });
        o.write().map_err(|e| disk(&e))
    }

    /// Without `keys`, all of them. The files themselves stay in Telegram.
    pub fn drop_offline(&self, keys: Option<&[String]>) -> Res<Value> {
        let mut o = lock(&self.offline);
        o.drop_where(|f| keys.is_none_or(|k| k.contains(&f.key))).map_err(|e| disk(&e))?;
        Ok(o.about())
    }

    /// Once Telegram has said what there is: copies of what's gone, or was replaced, go too.
    pub(super) fn tidy_offline(&self) {
        let there: HashSet<(String, i64)> = lock(&self.items).iter().map(|i| (i.src.clone(), i.id)).collect();
        let old: HashSet<String> = lock(&self.library).versions.iter().map(|f| f.key.clone()).collect();
        let _ = lock(&self.offline).drop_where(|f| old.contains(&f.key) || f.parts.iter().any(|p| !there.contains(&(p.0.clone(), p.1))));
    }
    pub(super) fn forget_offline(&self) {
        let mut o = lock(&self.offline);
        let _ = std::fs::remove_dir_all(&o.folder);
        o.files.clear();
        o.parts.clear();
    }

    /// A stored piece from this device, if its file is kept here.
    pub(super) fn copied(&self, b: &vault::Bit) -> Option<Vec<u8>> {
        let at = { let o = lock(&self.offline); o.parts.contains(&(b.src.clone(), b.id)).then(|| o.path(&b.src, b.id))? };
        let mut f = std::fs::File::open(at).ok()?;
        f.seek(SeekFrom::Start(b.index * CHUNK as u64)).ok()?;
        let mut bytes = vec![0; b.stored];
        f.read_exact(&mut bytes).ok().map(|()| bytes)
    }
}

/// Removed again, unless it got its real name.
struct Half(PathBuf);
impl Drop for Half {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

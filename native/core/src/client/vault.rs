//! The private vault: files that are encrypted on this device before they're stored. The format is the current
//! app's (src/core/vaultCrypto.ts), so both open the same vault.
//!
//! The vault's files are never in `items` or `library` as readable ones: those are written to this device and
//! back to Telegram. They're a list of their own, only there while the vault is open, and everything decrypted
//! that has to be a file (to show or open it) is in one folder that's emptied when it locks.
use super::*;
use crate::config::META_TAG;
use crate::js;
use crate::vault::{FileKey, Vault, VaultError, PIECE_OVERHEAD, PIECE_PLAIN};
use edit::{key_of, Key, DETAILS_MAX};

/// Decrypted files, for as long as the vault is open.
pub(super) const OPENED: &str = "vault";
/// Its small pictures are made here, as Telegram has none: larger photos do without.
const PHOTO_MOST: i64 = 25 << 20;
const PASSWORD_LEAST: usize = 8;

pub(super) struct Open {
    vault: Arc<Vault>,
    /// The message with its key.
    marker: Key,
    files: Vec<CloudFile>,
}

fn no(name: &str) -> Error {
    Error::Telegram { code: 0, name: name.into(), value: None }
}
fn closed() -> Error {
    no("VAULT_LOCKED")
}
pub(super) fn wrong(e: VaultError) -> Error {
    match e {
        VaultError::WrongKey | VaultError::Damaged => no("VAULT_DAMAGED"),
        VaultError::BadInput(t) => other(t),
    }
}
fn text<'a>(m: &'a Meta, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}
fn is_marker(i: &RawItem) -> bool {
    i.folder_marker && i.meta.as_ref().is_some_and(|m| text(m, "k") == Some("vault"))
}
/// Whether it's one of the vault's.
pub(super) fn sealed(f: &CloudFile) -> bool {
    f.parts.first().is_some_and(|p| p.raw.is_some())
}
pub(super) fn too_long(m: &Meta) -> bool {
    js::len(META_TAG) + js::len(&json!(m).to_string()) > DETAILS_MAX
}
fn long_enough(password: &str) -> Res<()> {
    if password.chars().count() < PASSWORD_LEAST { Err(other("Use at least 8 characters.")) } else { Ok(()) }
}
/// Trying a password takes a moment on purpose, so not on the threads everything else runs on.
async fn aside<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Res<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| other("The vault couldn't be opened. Try again."))
}

/// How a stored piece becomes bytes of the file.
#[derive(Clone)]
pub(super) struct Seal {
    key: Arc<FileKey>,
    /// Its number in the whole file; for files of the first version, where it starts.
    at: u64,
    size: u64,
}
impl Seal {
    fn open(&self, mut bytes: Vec<u8>) -> Res<Vec<u8>> {
        match &*self.key {
            FileKey::V2(_) => self.key.open_piece(self.at, self.size, &bytes),
            FileKey::V1(..) => self.key.apply_v1(self.at, &mut bytes).map(|()| bytes),
        }.map_err(wrong)
    }
}

/// A stored piece, and which of the bytes in it are wanted.
#[derive(Clone)]
pub(super) struct Bit {
    pub src: String,
    pub id: i64,
    pub index: u64,
    /// How many bytes it is in Telegram.
    pub stored: usize,
    pub wanted: std::ops::Range<usize>,
    pub seal: Option<Seal>,
}

/// The pieces of a file of the second version: each has its own place in the file, running on across parts.
fn sealed_bits(f: &CloudFile, key: &Arc<FileKey>, from: u64, to: u64) -> Res<Vec<Bit>> {
    const P: u64 = PIECE_PLAIN as u64;
    let size = f.size.max(0) as u64;
    let to = to.min(size);
    if from >= to {
        return Ok(vec![]);
    }
    let (mut all, mut number, mut found) = (vec![], 0, from);
    for p in &f.parts {
        let stored = p.size.max(0) as u64;
        let count = stored.div_ceil(CHUNK as u64);
        for i in (from / P).max(number)..(number + count) {
            let start = i * P;
            if start >= to {
                break;
            }
            let here = (stored - (i - number) * CHUNK as u64).min(CHUNK as u64);
            let end = (start + here.saturating_sub(PIECE_OVERHEAD as u64)).min(to);
            // A gap: something is missing, or not the size it should be.
            if start.max(from) != found || end <= start {
                return Err(wrong(VaultError::Damaged));
            }
            all.push(Bit { src: p.src.clone(), id: p.id, index: i - number, stored: here as usize, wanted: (found - start) as usize..(end - start) as usize, seal: Some(Seal { key: key.clone(), at: i, size }) });
            found = end;
        }
        number += count;
    }
    if found != to { Err(wrong(VaultError::Damaged)) } else { Ok(all) }
}

/// The vault's files as their owner sees them, for `assemble`. Ones that another vault's key made are left out.
fn views(vault: &Vault, items: &[RawItem]) -> Vec<RawItem> {
    let readable = |i: &RawItem| {
        let outer = i.meta.as_ref().filter(|m| !i.folder_marker && js::truthy(m.get("vk")))?;
        let inner = vault.open_details(text(outer, "e")?).ok()?;
        let name = text(&inner, "n").unwrap_or("File").to_string();
        let mime = text(&inner, "m").filter(|m| !m.is_empty()).map_or_else(|| meta::guess_mime(&name, ""), Into::into);
        let mut m = outer.clone();
        m.shift_remove("e");
        for k in ["n", "h", "ct", "tg", "nt"] {
            match inner.get(k) {
                Some(v) if !v.is_null() => drop(m.insert(k.into(), v.clone())),
                _ => drop(m.shift_remove(k)),
            }
        }
        m.insert("p".into(), json!(meta::norm_path(text(&inner, "p").unwrap_or("/"))));
        // From where it can't be changed unnoticed. An older app leaves it out; then the pieces check the other one.
        if let Some(size) = inner.get("sz").filter(|s| s.is_i64()) {
            m.insert("t".into(), size.clone());
        }
        Some(RawItem { name, mime, meta: Some(m), has_thumb: false, media: None, raw: Some(Box::new(i.clone())), ..i.clone() })
    };
    items.iter().filter_map(readable).collect()
}
fn files_of(vault: &Vault, items: &[RawItem]) -> Vec<CloudFile> {
    let mut lib = meta::assemble(&views(vault, items));
    lib.files.append(&mut lib.versions);
    for f in &mut lib.files {
        let small = f.category == Category::Photo && f.size < PHOTO_MOST && f.missing.is_empty();
        if let Some(p) = f.parts.first_mut() {
            p.has_thumb = small;
        }
    }
    lib.files
}

/// What a vault file's messages say after a change: only its key, how parts fit together, and marks stay readable.
/// None: it says that already.
pub(super) fn resealed(vault: &Vault, f: &CloudFile, now: &RawItem, patch: &[(&str, Option<Value>)]) -> Res<Option<Meta>> {
    let outer = now.meta.clone().unwrap_or_default();
    let inner = vault.open_details(text(&outer, "e").unwrap_or_default()).map_err(wrong)?;
    let (mut o, mut i) = (outer.clone(), inner.clone());
    for (k, v) in patch {
        let to = match *k {
            "n" | "nt" | "tg" => &mut i,
            "f" | "ro" | "x" => &mut o,
            _ => return Err(other("Vault files can't be sorted.")),
        };
        match v {
            Some(v) => drop(to.insert((*k).into(), v.clone())),
            None => drop(to.shift_remove(*k)),
        }
    }
    if (&o, &i) == (&outer, &inner) {
        return Ok(None);
    }
    if text(&i, "n").is_none_or(str::is_empty) {
        i.insert("n".into(), json!(f.name));
    }
    o.insert("e".into(), json!(vault.seal_details(&i)));
    if too_long(&o) { Err(other("Too much text for a vault file: shorten the note or remove some tags.")) } else { Ok(Some(o)) }
}

impl Client {
    pub(super) fn open_vault(&self) -> Res<Arc<Vault>> {
        lock(&self.vault).as_ref().map(|o| o.vault.clone()).ok_or_else(closed)
    }
    pub(super) fn vault_files(&self) -> Vec<CloudFile> {
        lock(&self.vault).as_ref().map(|o| o.files.clone()).unwrap_or_default()
    }
    pub(super) fn vault_file(&self, key: &str) -> Option<CloudFile> {
        lock(&self.vault).as_ref()?.files.iter().find(|f| f.key == key).cloned()
    }
    /// Files to change, of the library or the vault.
    pub(super) fn any_files(&self, keys: &[String]) -> Res<Vec<CloudFile>> {
        match keys.iter().map(|k| self.vault_file(k)).collect::<Option<Vec<_>>>() {
            Some(all) if !all.is_empty() => Ok(all),
            _ => self.files(keys),
        }
    }
    /// Its list again, after something changed.
    pub(super) fn sort_vault(&self) {
        let Some(vault) = lock(&self.vault).as_ref().map(|o| o.vault.clone()) else { return };
        let mut files = files_of(&vault, &lock(&self.items));
        let going: std::collections::HashSet<String> = lock(&self.unfinished).iter().filter_map(send::Unfinished::key).collect();
        files.retain(|f| !going.contains(&f.key));
        if let Some(o) = lock(&self.vault).as_mut() {
            o.files = files;
        }
    }

    /// Where a file is on this device once it was opened.
    pub(super) fn room(&self, f: &CloudFile) -> PathBuf {
        self.cache.join(if sealed(f) { OPENED } else { super::OPENED }).join(plain(&f.key))
    }
    /// Locked while it was being fetched: nothing readable may stay.
    pub(super) fn still_open(&self, f: &CloudFile) -> Res<()> {
        if sealed(f) && lock(&self.vault).is_none() {
            let _ = std::fs::remove_dir_all(self.cache.join(OPENED));
            return Err(closed());
        }
        Ok(())
    }

    /// The stored pieces that make up bytes `from..to` of a file.
    pub(super) fn bits(&self, f: &CloudFile, from: u64, to: u64) -> Res<Vec<Bit>> {
        let key = if sealed(f) {
            let vk = f.parts[0].meta.as_ref().and_then(|m| text(m, "vk")).unwrap_or_default();
            let key = Arc::new(self.open_vault()?.file_key(vk).map_err(wrong)?);
            if matches!(*key, FileKey::V2(_)) {
                return sealed_bits(f, &key, from, to);
            }
            Some(key)
        } else {
            None
        };
        const C: u64 = CHUNK as u64;
        let mut all = vec![];
        let mut start = 0;
        for p in &f.parts {
            let size = p.size.max(0) as u64;
            let (a, b) = (from.max(start), to.min(start + size));
            if a < b {
                for i in (a - start) / C..=(b - start - 1) / C {
                    let at = start + i * C;
                    let len = C.min(size - i * C);
                    let seal = key.as_ref().map(|k| Seal { key: k.clone(), at, size: f.size.max(0) as u64 });
                    all.push(Bit { src: p.src.clone(), id: p.id, index: i, stored: len as usize, wanted: (a.max(at) - at) as usize..(b.min(at + len) - at) as usize, seal });
                }
            }
            start += size;
        }
        Ok(all)
    }
    /// One stored piece, opened.
    pub(super) async fn bit(&self, b: &Bit) -> Res<Vec<u8>> {
        let bytes = match self.copied(b) {
            Some(here) => here,
            None => self.tg.read_chunk(&b.src, b.id, b.index).await.map_err(|e| if matches!(e, Error::Offline) { Error::NotHere } else { e })?,
        };
        if bytes.len() != b.stored {
            return Err(other("Telegram sent an incomplete piece of this file. Try again."));
        }
        match &b.seal {
            Some(s) => s.open(bytes),
            None => Ok(bytes),
        }
    }

    // ---- what the apps ask for -------------------------------------------------------------------

    fn markers(&self) -> Vec<RawItem> {
        lock(&self.items).iter().filter(|i| is_marker(i)).cloned().collect()
    }

    /// `state`: none, locked or open; then also how much is in it, and uploads that stopped half-way.
    pub fn vault(&self) -> Value {
        let open = lock(&self.vault).as_ref().map(|o| (o.files.len(), o.files.iter().map(|f| f.size).sum::<i64>()));
        let state = if open.is_some() { "open" } else if self.markers().is_empty() { "none" } else { "locked" };
        let (files, bytes) = open.unwrap_or_default();
        json!({ "state": state, "files": files, "bytes": bytes, "unfinished": self.vault_unfinished() })
    }

    /// Makes the vault, once for an account. Answers with the recovery `code`, which is shown only now.
    pub async fn vault_create(&self, password: &str, op: &Op) -> Res<Value> {
        long_enough(password)?;
        let _one = self.editing.lock().await;
        // Another device may have made one already.
        self.refresh(op).await?;
        if !self.markers().is_empty() {
            return Err(no("VAULT_EXISTS"));
        }
        let password = zeroize::Zeroizing::new(password.to_string());
        let (vault, details, code) = aside(move || Vault::create(&password)).await?;
        let item = self.tg.add_marker(&details).await?;
        *lock(&self.vault) = Some(Open { vault: Arc::new(vault), marker: key_of(&item), files: vec![] });
        self.put(vec![item], vec![]);
        Ok(json!({ "code": code }))
    }

    /// With the password, or with the recovery code.
    pub async fn vault_open(&self, password: Option<&str>, code: Option<&str>) -> Res<Value> {
        let known = self.markers();
        if known.is_empty() {
            return Err(other("There's no vault yet."));
        }
        let secret = Arc::new(zeroize::Zeroizing::new(password.or(code).unwrap_or_default().to_string()));
        let by_code = password.is_none();
        let attempt = |all: Vec<RawItem>| {
            let secret = secret.clone();
            aside(move || all.into_iter().find_map(|i| {
                let m = i.meta.as_ref()?;
                let v = if by_code { Vault::open_with_code(m, &secret) } else { Vault::open_with_password(m, &secret) };
                v.ok().map(|v| (v, key_of(&i)))
            }))
        };
        let mut found = attempt(known.clone()).await?;
        if found.is_none() {
            // The password may have been changed on another device since this one looked.
            let ids: Vec<i64> = known.iter().map(|i| i.id).collect();
            let fresh: Vec<RawItem> = self.tg.fresh_many("main", &ids).await.unwrap_or_default().into_iter().filter(|n| is_marker(n) && !known.iter().any(|k| key_of(k) == key_of(n) && k.meta == n.meta)).collect();
            if !fresh.is_empty() {
                self.put(fresh.clone(), vec![]);
                found = attempt(fresh).await?;
            }
        }
        let (vault, marker) = found.ok_or_else(|| no("VAULT_WRONG"))?;
        *lock(&self.vault) = Some(Open { vault: Arc::new(vault), marker, files: vec![] });
        self.sort_vault();
        Ok(self.vault())
    }

    /// Uploads into it that are running finish; everything else that could show what's in it is gone.
    pub fn vault_lock(&self) {
        let was = lock(&self.vault).take();
        let keys: Vec<String> = was.iter().flat_map(|o| &o.files).map(|f| f.key.clone()).collect();
        self.forget_shown(&keys);
        let _ = std::fs::remove_dir_all(self.cache.join(OPENED));
    }

    /// The files stay as they are: only what opens the vault changes. The recovery code keeps working.
    pub async fn vault_password(&self, password: &str) -> Res<Value> {
        long_enough(password)?;
        let _one = self.editing.lock().await;
        let (vault, marker) = lock(&self.vault).as_ref().map(|o| (o.vault.clone(), o.marker.clone())).ok_or_else(closed)?;
        let now = self.tg.fresh_many(&marker.0, &[marker.1]).await?.pop().filter(is_marker).ok_or_else(|| other("The vault's key isn't in Telegram any more, so its password can't be changed."))?;
        let password = zeroize::Zeroizing::new(password.to_string());
        let old = now.meta.clone().unwrap_or_default();
        let new = aside(move || vault.change_password(&old, &password)).await?;
        self.tg.update_meta(&now.src, now.id, "", &new).await?;
        self.put(vec![RawItem { meta: Some(new), ..now }], vec![]);
        Ok(Value::Null)
    }

    /// From Telegram, for good: the vault has no trash.
    pub async fn vault_delete(&self, keys: &[String], op: &Op) -> Res<Value> {
        let files = keys.iter().map(|k| self.vault_file(k)).collect::<Option<Vec<_>>>().ok_or_else(|| other("This file no longer exists in Telegram."))?;
        op.total.store(files.len() as u64, Relaxed);
        for f in &files {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            self.remove_all(std::slice::from_ref(f), op).await?;
            op.done.fetch_add(1, Relaxed);
        }
        Ok(Value::Null)
    }

    /// A vault photo's small picture is made here, and only kept while the vault is open.
    pub(super) async fn vault_small(&self, f: &CloudFile, to: &Path) -> Res<Option<()>> {
        let mut bytes = vec![];
        for b in self.bits(f, 0, f.size.max(0) as u64)? {
            bytes.extend(self.bit(&b).await?);
        }
        let small = tokio::task::spawn_blocking(move || crate::picture::small(&mut std::io::Cursor::new(bytes))).await.ok().flatten();
        let Some(small) = small else { return Ok(None) };
        to.parent().map_or(Ok(()), private_folder).and_then(|()| std::fs::write(beside(to), small.jpeg)).and_then(|()| std::fs::rename(beside(to), to)).map_err(|e| disk(&e))?;
        self.still_open(f).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_run_on_across_parts() {
        const P: u64 = PIECE_PLAIN as u64;
        let vault = Vault::create("a password").0;
        let key = Arc::new(vault.file_key(&vault.new_file_key()).unwrap());
        // Two pieces in the first part, one and a bit in the second.
        let size = 3 * P + 10;
        let part = |id: i64, size: usize| serde_json::from_value::<RawItem>(json!({ "src": "main", "id": id, "size": size })).unwrap();
        let mut f: CloudFile = meta::assemble(&[part(1, 1)]).files.remove(0);
        f.size = size as i64;
        f.parts = vec![part(1, 2 * CHUNK), part(2, CHUNK + 10 + PIECE_OVERHEAD)];
        let at = |from, to| sealed_bits(&f, &key, from, to).unwrap().into_iter().map(|b| (b.id, b.index, b.stored, b.wanted, b.seal.unwrap().at)).collect::<Vec<_>>();
        assert_eq!(at(0, 5), [(1, 0, CHUNK, 0..5, 0)]);
        assert_eq!(at(2 * P - 1, 2 * P + 1), [(1, 1, CHUNK, PIECE_PLAIN - 1..PIECE_PLAIN, 1), (2, 0, CHUNK, 0..1, 2)]);
        assert_eq!(at(3 * P + 4, u64::MAX), [(2, 1, 10 + PIECE_OVERHEAD, 4..10, 3)]);
        assert_eq!(at(0, size).len(), 4);
        assert!(at(5, 5).is_empty());
        // A part that lost its end can't pass for a shorter file.
        f.parts[1].size = CHUNK as i64;
        assert!(sealed_bits(&f, &key, 0, size).is_err());
        f.parts.remove(0);
        assert!(sealed_bits(&f, &key, 0, size).is_err());
    }
}

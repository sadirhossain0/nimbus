//! What Nimbus TV's own engine (nimbus-tv/native/core) builds on: the stored files as they are, changes to any of their
//! details, small files and lists that go with the library.
use super::*;

impl Client {
    pub fn app(&self) -> App {
        self.app
    }
    /// Everything stored, also what isn't a file (the lists the apps keep).
    pub fn stored(&self) -> Vec<RawItem> {
        lock(&self.items).clone()
    }
    /// The files, those in the trash and the apps' own hidden ones too.
    pub fn every(&self) -> Vec<CloudFile> {
        lock(&self.library).files.clone()
    }
    /// What other people share with this account, from now on. Copies kept on this device of what isn't there any more go.
    pub fn set_shared(&self, files: Vec<CloudFile>) {
        let there: std::collections::HashSet<(String, i64)> = files.iter().flat_map(|f| f.parts.iter().map(|p| (p.src.clone(), p.id))).collect();
        *lock(&self.shared) = files;
        self.drop_unshared(&there);
        self.changes.fetch_add(1, Relaxed);
    }
    pub fn shared(&self) -> Vec<CloudFile> {
        lock(&self.shared).clone()
    }
    /// Goes up whenever the library changes.
    pub fn changes(&self) -> u64 {
        self.changes.load(Relaxed)
    }
    /// When the library was last read from Telegram, in ms; 0 for not since it started.
    pub fn last_read(&self) -> i64 {
        self.checked.load(Relaxed) as i64
    }
    /// Files that arrived by themselves, like through upload links: how many times, and the words for the last.
    pub fn arrived(&self) -> (u64, String) {
        lock(&self.news).clone()
    }
    /// The list has come from Telegram since the app started.
    pub fn fresh(&self) -> bool {
        self.fresh.load(Relaxed)
    }
    /// This app's own folder for what can be fetched again.
    pub fn cache(&self) -> &Path {
        &self.cache
    }

    /// Changes details of each of these files' messages, starting from what Telegram has now. `change` gets which part it is
    /// (0 for the first), and answers whether to write that one.
    pub async fn rewrite(&self, keys: &[String], op: &Op, change: impl Fn(&CloudFile, usize, &mut Meta) -> bool) -> Res<()> {
        let files = self.files(keys)?;
        if files.iter().any(vault::sealed) {
            return Err(other("Files in the vault can't be changed here."));
        }
        self.rewrite_each(&files, op, change).await
    }

    /// Stores a list the apps keep (profiles, My List…) in place of the older ones. One that can't be deleted does no harm:
    /// the newest counts.
    pub async fn keep_marker(&self, m: &Meta, older: &[RawItem]) -> Res<RawItem> {
        let new = self.tg.add_marker(m).await?;
        self.remove_markers(older, vec![new.clone()]).await;
        Ok(new)
    }
    pub async fn drop_markers(&self, gone: &[RawItem]) {
        self.remove_markers(gone, vec![]).await;
    }
    async fn remove_markers(&self, gone: &[RawItem], new: Vec<RawItem>) {
        let mut by_src: HashMap<&str, Vec<i64>> = HashMap::new();
        for i in gone {
            by_src.entry(&i.src).or_default().push(i.id);
        }
        for (src, ids) in by_src {
            let _ = self.tg.remove(src, &ids).await;
        }
        self.put(new, gone.iter().map(edit::key_of).collect());
    }

    /// A small file that goes with others: artwork, subtitles.
    pub async fn store_small(&self, name: &str, mime: &str, bytes: &[u8], m: Meta) -> Res<RawItem> {
        let up = Telegram::begin_upload(bytes.len() as u64);
        for (i, b) in bytes.chunks(CHUNK).enumerate() {
            self.tg.upload_part(&up, i as i32, b).await?;
        }
        let new = self.tg.finish_upload(&up, &Stored { name: name.into(), display_name: name.into(), mime: mime.into(), meta: m, ..Default::default() }).await?;
        self.put(vec![new.clone()], vec![]);
        Ok(new)
    }

    /// Bytes `from` up to `to` of a file, from this device when they're here.
    pub async fn read(&self, key: &str, from: u64, to: u64) -> Res<Vec<u8>> {
        let f = self.whole(key)?;
        let mut out = vec![];
        for b in self.bits(&f, from, to.min(f.size.max(0) as u64))? {
            out.extend_from_slice(&self.piece(&b).await?[b.wanted.clone()]);
        }
        Ok(out)
    }
}

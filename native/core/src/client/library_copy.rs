//! A copy of the library (src/core/mirror.ts, mirrorPlan.ts and desktop/mirror.js in the current app, which writes the
//! same folder): the person's files are also kept in a folder on this computer or another drive. One way, while the app runs.
//!
//! Nothing there is ever deleted. A new version takes the older one's place, and a rename or move is followed, but only for
//! files that are still as Nimbus wrote them. Anything else in the folder is left alone, and the file from Nimbus goes next
//! to it with " (2)" in its name.
//!
//! ".nimbus-copy" in the folder says whose copy it is, so another drive with the same name isn't taken for it and nothing
//! is written while the drive is away. It also has what was copied, and unfinished files, which go on where they stopped.
use super::*;
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};
use unicode_normalization::UnicodeNormalization;

pub(super) const OWN: &str = ".nimbus-copy";
const EVERY: Duration = Duration::from_secs(30 * 60);
/// Left free on the drive.
const SPARE: u64 = 100 << 20;
const TOGETHER: usize = 2;
const HOUR: i64 = 3_600_000;

/// What was written for a file: path in the copy, size, time on the drive, and the versions it belongs to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Copied(String, i64, i64, #[serde(default, skip_serializing_if = "Option::is_none")] Option<String>);
type Index = BTreeMap<String, Copied>;
/// A file in the folder: path, size (-1: not a file) and time.
type OnDisk = (String, i64, i64);

#[derive(Default)]
struct Plan<'a> {
    copy: Vec<(&'a CloudFile, String, Option<(String, i64, i64)>)>,
    /// Key, from, to.
    moved: Vec<(String, String, String)>,
    /// There already, only to be noted.
    adopt: Index,
    done: usize,
    /// With parts missing in Telegram.
    broken: usize,
}

/// A name every system accepts: the drive may be read on another one later.
fn safe(name: &str) -> String {
    let n: String = name.nfc().map(|c| if c < ' ' || r#"<>:"/\|?*"#.contains(c) { '_' } else { c }).collect();
    let mut n = n.trim_end_matches(['.', ' ']).trim_start().to_string();
    if n.is_empty() {
        return "_".into();
    }
    let first = n.split('.').next().unwrap_or_default().to_lowercase();
    if matches!(first.as_str(), "con" | "prn" | "aux" | "nul") || (first.len() == 4 && (first.starts_with("com") || first.starts_with("lpt")) && first.ends_with(|c: char| c.is_ascii_digit())) || n.to_lowercase() == OWN {
        n.insert(0, '_');
    }
    if n.len() > 200 {
        let ext = n.rfind('.').filter(|d| *d > 0 && n[*d..].chars().count() <= 12).map_or(String::new(), |d| n[d..].to_string());
        let mut end = 200 - ext.len();
        while !n.is_char_boundary(end) {
            end -= 1;
        }
        n = format!("{}{ext}", n[..end].trim_end());
    }
    n
}
/// The same path on systems where capitals don't count.
fn same(rel: &str) -> String {
    rel.nfc().collect::<String>().to_lowercase()
}
fn split(name: &str) -> (&str, &str) {
    name.rfind('.').filter(|d| *d > 0).map_or((name, ""), |d| name.split_at(d))
}
fn dir_of(rel: &str) -> &str {
    &rel[..rel.rfind('/').map_or(0, |i| i + 1)]
}
/// Some drives keep steps of two seconds, and older kinds shift by whole hours with summer time.
fn same_time(a: i64, b: i64) -> bool {
    let d = (a - b).abs();
    let off = d % HOUR;
    d < 26 * HOUR && off.min(HOUR - off) <= 2000
}

/// Their own files as in Files: not the trash, earlier versions or the vault.
fn plan<'a>(files: &'a [CloudFile], versions: &[CloudFile], index: &Index, disk: &[OnDisk]) -> Plan<'a> {
    let own: Vec<&CloudFile> = files.iter().filter(|f| f.trashed.is_none() && f.old.is_none() && !vault::sealed(f) && (f.src == "main" || f.src == "saved")).collect();
    let mut want: Vec<&CloudFile> = own.iter().filter(|f| f.missing.is_empty()).copied().collect();
    want.sort_by(|a, b| (a.date, &a.key).cmp(&(b.date, &b.key)));
    let mut out = Plan { broken: own.len() - want.len(), ..Default::default() };
    let on_disk: HashMap<String, &OnDisk> = disk.iter().map(|d| (same(&d.0), d)).collect();
    let is_at = |c: &Copied| on_disk.get(&same(&c.0)).is_some_and(|d| d.1 == c.1 && same_time(d.2, c.2));
    let wanted: HashSet<&str> = want.iter().map(|f| f.key.as_str()).collect();
    // A file gets its lineage only with its second version, so the list knows it better than the note.
    let lineage: HashMap<&str, &Option<String>> = versions.iter().map(|v| (v.key.as_str(), &v.lineage)).collect();
    // Copies of files that aren't in the list as they were (replaced, or in the trash), by where they are.
    let former: HashMap<String, &String> = index.iter().filter(|(k, _)| !wanted.contains(k.as_str())).map(|(k, c)| (same(&c.0), k)).collect();
    let place: HashMap<&str, (String, String)> = want.iter().map(|f| {
        let dir: String = f.folder.split('/').filter(|s| !s.is_empty()).map(|s| safe(s) + "/").collect();
        (f.key.as_str(), (dir, safe(&f.name)))
    }).collect();
    let mut taken: HashSet<String> = HashSet::new();
    for (dir, _) in place.values() {
        let mut d = dir.as_str();
        while !d.is_empty() {
            taken.insert(same(d.trim_end_matches('/')));
            d = dir_of(d.trim_end_matches('/'));
        }
    }
    let fits = |rel: &str, (dir, name): &(String, String)| {
        if dir_of(rel) != dir {
            return false;
        }
        let n = &rel[dir.len()..];
        let (stem, ext) = split(name);
        n == name || n.strip_prefix(stem).and_then(|n| n.strip_suffix(ext)).and_then(|n| n.strip_prefix(" (")).and_then(|n| n.strip_suffix(')')).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    let free = |(dir, name): &(String, String), taken: &HashSet<String>| {
        let (stem, ext) = split(name);
        (1..).map(|i| if i == 1 { format!("{dir}{name}") } else { format!("{dir}{stem} ({i}){ext}") }).find(|r| !taken.contains(&same(r)) && !on_disk.contains_key(&same(r))).unwrap_or_default()
    };

    // Those in their place keep it, before anything new gets a name.
    let mut rest = vec![];
    for f in want {
        match index.get(&f.key).filter(|c| c.1 == f.size && is_at(c) && fits(&c.0, &place[f.key.as_str()])) {
            Some(c) => {
                taken.insert(same(&c.0));
                out.done += 1;
            }
            None => rest.push(f),
        }
    }
    for f in rest {
        let p = &place[f.key.as_str()];
        let best = format!("{}{}", p.0, p.1);
        if let Some(c) = index.get(&f.key).filter(|c| c.1 == f.size && is_at(c) && !taken.contains(&same(&c.0))) {
            // Only its capitals changed: the same place. Else the first free name.
            let to = if same(&c.0) == same(&best) { best } else { free(p, &taken) };
            taken.extend([same(&to), same(&c.0)]);
            out.moved.push((f.key.clone(), c.0.clone(), to));
            continue;
        }
        if let Some(d) = on_disk.get(&same(&best)).filter(|_| !taken.contains(&same(&best))) {
            if d.1 == f.size && same_time(d.2, f.date) {
                taken.insert(same(&best));
                out.adopt.insert(f.key.clone(), Copied(d.0.clone(), d.1, d.2, f.lineage.clone()));
                out.done += 1;
                continue;
            }
            if let Some(old) = former.get(&same(&best)).filter(|o| f.lineage.is_some() && *lineage.get(o.as_str()).copied().unwrap_or(&index[o.as_str()].3) == f.lineage && is_at(&index[o.as_str()])) {
                taken.insert(same(&best));
                out.copy.push((f, d.0.clone(), Some(((*old).clone(), d.1, d.2))));
                continue;
            }
        }
        let rel = free(p, &taken);
        taken.insert(same(&rel));
        out.copy.push((f, rel, None));
    }
    out
}

// ---- the drive ------------------------------------------------------------------------------------

/// What went wrong there. With the drive itself, the next file is no use trying.
#[derive(Debug)]
enum Wrong {
    Away,
    Drive(String),
    File(String),
}
impl std::fmt::Display for Wrong {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Wrong::Away => "The folder isn't there right now. If it's on an external drive, plug it in and the copy carries on.",
            Wrong::Drive(t) | Wrong::File(t) => t,
        })
    }
}
fn wrong(e: std::io::Error) -> Wrong {
    use std::io::ErrorKind as K;
    match e.kind() {
        K::StorageFull | K::QuotaExceeded => Wrong::Drive("The drive is full.".into()),
        K::ReadOnlyFilesystem | K::PermissionDenied => Wrong::Drive("Nimbus isn't allowed to write there.".into()),
        K::FileTooLarge => Wrong::File("This drive can't hold files of 4 GB or more (it's formatted as FAT32).".into()),
        // No such device, and a read that failed on Linux and Mac.
        _ if cfg!(unix) && matches!(e.raw_os_error(), Some(5 | 6 | 19)) => Wrong::Away,
        _ => Wrong::File(disk(&e).to_string()),
    }
}
fn ms(m: &std::fs::Metadata) -> i64 {
    send::changed_at(m)
}
fn read<T: serde::de::DeserializeOwned>(at: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(at).ok()?).ok()
}
fn write(at: &Path, v: &impl Serialize) -> std::io::Result<()> {
    std::fs::write(beside(at), serde_json::to_vec(v)?)?;
    std::fs::rename(beside(at), at)
}
#[derive(Serialize, Deserialize)]
struct About {
    id: String,
    account: String,
    #[serde(default)]
    note: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Chosen {
    dir: PathBuf,
    id: String,
    #[serde(default)]
    paused: bool,
    /// When everything was last in the copy.
    #[serde(default)]
    last: Option<i64>,
}
impl Chosen {
    fn own(&self, what: &str) -> PathBuf {
        self.dir.join(OWN).join(what)
    }
    /// The folder, once it's sure to be the one that was chosen.
    fn root(&self) -> Result<&Path, Wrong> {
        read::<About>(&self.own("about.json")).filter(|a| a.id == self.id).map(|_| self.dir.as_path()).ok_or(Wrong::Away)
    }
    /// Where `rel` is. Folders on the way are made if asked; a link out of the copy is refused.
    fn at(&self, rel: &str, make: bool) -> Result<PathBuf, Wrong> {
        let mut dir = self.root()?.to_path_buf();
        let parts: Vec<&str> = rel.split('/').collect();
        if parts.iter().any(|s| s.is_empty() || matches!(*s, "." | "..") || s.contains(['\\', '\0'])) || parts[0].to_lowercase() == OWN {
            return Err(Wrong::File("That isn't a place in the copy.".into()));
        }
        for s in &parts[..parts.len() - 1] {
            dir.push(s);
            if make && std::fs::symlink_metadata(&dir).is_err() {
                std::fs::create_dir(&dir).map_err(wrong)?;
            }
            if std::fs::symlink_metadata(&dir).is_ok_and(|m| !m.is_dir()) {
                return Err(Wrong::File(format!("“{s}” isn't a folder there.")));
            }
        }
        Ok(dir.join(parts[parts.len() - 1]))
    }
    /// What's noted, what's there, and how much room is left.
    fn load(&self) -> Result<(About, Index, Vec<OnDisk>, u64), Wrong> {
        let root = self.root()?;
        let about = read::<About>(&self.own("about.json")).ok_or(Wrong::Away)?;
        // Unfinished files nobody went on with for a month.
        for e in std::fs::read_dir(self.own("unfinished")).into_iter().flatten().flatten() {
            if e.metadata().is_ok_and(|m| m.is_file() && edit::now() - ms(&m) > 30 * 24 * HOUR) {
                let _ = std::fs::remove_file(e.path());
            }
        }
        let mut disk = vec![];
        walk(root, "", 0, &mut disk).map_err(wrong)?;
        Ok((about, read(&self.own("index.json")).unwrap_or_default(), disk, room(root).map_err(wrong)?))
    }
    fn save(&self, index: &Index) -> Result<(), Wrong> {
        self.root()?;
        write(&self.own("index.json"), index).map_err(wrong)
    }
    /// Starts a file, or goes on with it: from which byte.
    fn begin(&self, f: &CloudFile) -> Result<(PathBuf, std::fs::File, u64), Wrong> {
        self.root()?;
        std::fs::create_dir_all(self.own("unfinished")).map_err(wrong)?;
        let at = self.own("unfinished").join(&hex(&Sha256::digest(format!("{}|{}", f.key, f.size)))[..40]);
        let file = std::fs::File::options().read(true).write(true).create(true).truncate(false).open(&at).map_err(wrong)?;
        let have = file.metadata().map_err(wrong)?.len().min(f.size.max(0) as u64);
        // The last few megabytes may not have reached the drive, if it was pulled out.
        let from = have.saturating_sub(8 << 20) >> 20 << 20;
        file.set_len(from).map_err(wrong)?;
        Ok((at, file, from))
    }
    /// All of it is there: into its place. `over`: size and time of the older version it replaces; changed since, that stays.
    fn finish(&self, part: &Path, file: std::fs::File, rel: &str, date: i64, over: Option<(i64, i64)>) -> Result<i64, Wrong> {
        let to = self.at(rel, true)?;
        let taken = || Wrong::File("Something with that name is already there.".into());
        match std::fs::symlink_metadata(&to) {
            Ok(m) if !over.is_some_and(|(size, time)| m.is_file() && m.len() as i64 == size && ms(&m) == time) => return Err(taken()),
            _ => {}
        }
        let _ = file.set_modified(std::time::UNIX_EPOCH + Duration::from_millis(date.max(0) as u64));
        file.sync_all().map_err(wrong)?;
        drop(file);
        std::fs::rename(part, &to).map_err(wrong)?;
        Ok(ms(&std::fs::metadata(&to).map_err(wrong)?))
    }
    /// Renamed or moved in Nimbus. Folders left empty go.
    fn shift(&self, from: &str, to: &str) -> Result<(), Wrong> {
        let (a, b) = (self.at(from, false)?, self.at(to, true)?);
        // Only its capitals: the same file on most drives, another one on some.
        if std::fs::symlink_metadata(&b).is_ok() && !(same(from) == same(to) && std::fs::canonicalize(&a).is_ok_and(|x| std::fs::canonicalize(&b).is_ok_and(|y| x == y))) {
            return Err(Wrong::File("Something with that name is already there.".into()));
        }
        std::fs::rename(&a, &b).map_err(wrong)?;
        let mut d = a.parent();
        while let Some(x) = d.filter(|x| *x != self.dir && std::fs::remove_dir(x).is_ok()) {
            d = x.parent();
        }
        Ok(())
    }
}
fn room(at: &Path) -> std::io::Result<u64> {
    fs4::available_space(at)
}
fn walk(dir: &Path, base: &str, depth: usize, out: &mut Vec<OnDisk>) -> std::io::Result<()> {
    for e in std::fs::read_dir(dir)? {
        let e = e?;
        let name = e.file_name().to_string_lossy().into_owned();
        if base.is_empty() && name.to_lowercase() == OWN {
            continue;
        }
        let rel = if base.is_empty() { name } else { format!("{base}/{name}") };
        if e.file_type()?.is_dir() && depth < 100 {
            walk(&e.path(), &rel, depth + 1, out)?;
        } else if let Ok(m) = std::fs::symlink_metadata(e.path()) {
            out.push((rel, if m.is_file() { m.len() as i64 } else { -1 }, ms(&m)));
        }
    }
    Ok(())
}
/// Whether a folder is such a copy: backed up, the two would feed each other.
pub(super) fn is_copy(dir: &Path) -> bool {
    dir.join(OWN).exists()
}

// ---- doing it -------------------------------------------------------------------------------------

#[derive(Default)]
struct Now {
    /// idle, checking, copying, away or error.
    state: &'static str,
    left: usize,
    done: usize,
    bytes: u64,
    got: u64,
    note: String,
    ops: Vec<Arc<Op>>,
}
pub struct Mirror {
    at: PathBuf,
    chosen: Option<Chosen>,
    now: Now,
    /// Goes up when it's stopped, paused or put elsewhere, so what's still going ends.
    round: u64,
    asked: bool,
    wake: Arc<tokio::sync::Notify>,
    task: Option<tokio::task::AbortHandle>,
}
impl Drop for Mirror {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}
impl Mirror {
    pub fn at(at: PathBuf) -> Mirror {
        Mirror { chosen: read(&at), at, now: Now::default(), round: 0, asked: true, wake: Default::default(), task: None }
    }
    fn halt(&mut self) {
        self.round += 1;
        self.now.ops.iter().for_each(|o| o.cancelled.store(true, Relaxed));
        self.now = Now::default();
    }
    fn write(&self) -> Res<()> {
        let c = self.chosen.as_ref();
        c.map_or(Ok(()), |c| private_folder(self.at.parent().unwrap_or(&self.at)).and_then(|()| write(&self.at, c))).map_err(|e| disk(&e))
    }
    fn go(&mut self) {
        self.asked = true;
        self.wake.notify_one();
    }
}

impl Client {
    /// Null, or where the copy is and how it's going, in words.
    pub fn library_copy(&self) -> Value {
        let m = lock(&self.mirror);
        let Some(c) = &m.chosen else { return Value::Null };
        let n = &m.now;
        let got = n.got + n.ops.iter().map(|o| o.done.load(Relaxed)).sum::<u64>();
        let left = n.bytes.saturating_sub(got);
        let title = match n.state {
            _ if c.paused => "Paused".into(),
            "checking" => "Checking what's new…".into(),
            "copying" => format!("Copying {}", backup::many(n.left, "file")),
            "away" | "error" => n.note.clone(),
            _ => c.last.map_or("Waiting to start".into(), |t| format!("Up to date. Checked {}. {}", backup::ago(t, edit::now()), n.note).trim_end().to_string()),
        };
        json!({ "dir": c.dir, "paused": c.paused, "state": if c.paused { "paused" } else if n.state.is_empty() { "idle" } else { n.state }, "title": title, "left": n.left, "bytes": left, "part": (n.state == "copying" && n.bytes > 0).then(|| (got as f64 / n.bytes as f64).min(1.0)), "files": n.done })
    }

    /// Where it would go when this folder is picked, and what it would take. `go` starts it.
    pub fn library_copy_to(&self, picked: &Path, go: bool) -> Res<Value> {
        let picked = std::fs::canonicalize(picked).map(backup::unmarked).map_err(|e| disk(&e))?;
        // Picked an earlier copy itself, or the folder it's in.
        let dir = if is_copy(&picked) { picked.clone() } else { picked.join("Nimbus library") };
        let about: Option<About> = read(&dir.join(OWN).join("about.json"));
        let free = room(&picked).map_err(|e| disk(&e))?;
        let account = lock(&self.whose).clone().ok_or_else(|| other("Sign in first."))?;
        if about.as_ref().is_some_and(|a| a.account != account) {
            return Err(other("That folder already holds the copy of another Telegram account. Choose another one."));
        }
        if lock(&self.backups).covers(&dir) {
            return Err(other("That folder is backed up to Nimbus, so its files would go round in circles. Choose another one."));
        }
        let (files, bytes) = {
            let lib = lock(&self.library);
            let p = plan(&lib.files, &lib.versions, &Index::new(), &[]);
            (p.copy.len(), p.copy.iter().map(|c| c.0.size).sum::<i64>())
        };
        let answer = json!({ "dir": dir, "free": free, "again": about.is_some(), "files": files, "bytes": bytes });
        if go {
            let about = about.map_or_else(|| {
                let a = About { id: hex(&crate::telegram::random::<16>()), account, note: "Nimbus keeps track of this copy here. Without this folder it can't add to it.".into() };
                std::fs::create_dir_all(dir.join(OWN)).and_then(|()| write(&dir.join(OWN).join("about.json"), &a)).map(|()| a)
            }, Ok).map_err(|e| disk(&e))?;
            let mut m = lock(&self.mirror);
            m.halt();
            m.chosen = Some(Chosen { dir, id: about.id, paused: false, last: None });
            m.write()?;
            m.go();
        }
        Ok(answer)
    }
    pub fn library_copy_pause(&self, on: bool) -> Res<Value> {
        let mut m = lock(&self.mirror);
        if let Some(c) = &mut m.chosen {
            c.paused = on;
        }
        m.halt();
        m.write()?;
        m.go();
        Ok(Value::Null)
    }
    pub fn library_copy_now(&self) -> Value {
        lock(&self.mirror).go();
        Value::Null
    }
    /// What's been copied stays.
    pub fn library_copy_stop(&self) -> Value {
        let mut m = lock(&self.mirror);
        m.halt();
        m.chosen = None;
        let _ = std::fs::remove_file(&m.at);
        Value::Null
    }

    /// Goes on for as long as this account is open, and follows changes in the library.
    pub fn keep_library_copy(self: &Arc<Self>) {
        let mut m = lock(&self.mirror);
        if m.task.as_ref().is_some_and(|t| !t.is_finished()) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), m.wake.clone());
        m.task = Some(tokio::spawn(async move {
            let (mut seen, mut looked) = (0, Instant::now());
            loop {
                let Some(c) = me.upgrade() else { return };
                let changes = c.changes.load(Relaxed);
                let wait = {
                    let mut m = lock(&c.mirror);
                    let on = m.chosen.as_ref().is_some_and(|c| !c.paused) && c.fresh.load(Relaxed) && c.signed_in();
                    // A drive that was unplugged is looked for more often than the folder is gone through.
                    let due = m.asked || (changes != seen && looked.elapsed().as_secs() > 15) || looked.elapsed() > if m.now.state == "away" { Duration::from_secs(60) } else { EVERY };
                    if on && due { m.asked = false; None } else { Some(if m.chosen.is_some() { 3 } else { 3600 }) }
                };
                match wait {
                    None => {
                        seen = changes;
                        c.copy_library().await;
                        looked = Instant::now();
                    }
                    Some(s) => {
                        drop(c);
                        let _ = tokio::time::timeout(Duration::from_secs(s), wake.notified()).await;
                    }
                }
            }
        }).abort_handle());
    }

    /// Brings the copy up to date with the library, once.
    async fn copy_library(&self) {
        let Some((chosen, round)) = ({
            let mut m = lock(&self.mirror);
            m.now = Now { state: "checking", ..Default::default() };
            m.chosen.clone().map(|c| (c, m.round))
        }) else { return };
        let r = self.copy_round(&chosen, round).await;
        let mut m = lock(&self.mirror);
        if m.round != round {
            return;
        }
        let done = m.now.done;
        m.now = Now { done, ..Default::default() };
        match r {
            Ok((whole, note)) => {
                (m.now.state, m.now.note) = (if whole { "idle" } else { "error" }, note);
                if let Some(c) = m.chosen.as_mut().filter(|_| whole) {
                    c.last = Some(edit::now());
                    let _ = m.write();
                }
            }
            Err(e) => (m.now.state, m.now.note) = (if matches!(e, Wrong::Away) { "away" } else { "error" }, e.to_string()),
        }
    }

    async fn copy_round(&self, chosen: &Chosen, round: u64) -> Result<(bool, String), Wrong> {
        let c = chosen.clone();
        let (about, mut index, on_disk, free) = tokio::task::spawn_blocking(move || c.load()).await.map_err(|_| Wrong::Away)??;
        if lock(&self.whose).as_ref() != Some(&about.account) {
            return Err(Wrong::Drive("This copy belongs to another Telegram account. Sign in to that one, or choose another folder.".into()));
        }
        let (files, versions) = { let l = lock(&self.library); (l.files.clone(), l.versions.clone()) };
        let p = plan(&files, &versions, &index, &on_disk);
        let mut dirty = !p.adopt.is_empty();
        index.extend(p.adopt);
        let (mut failed, mut why) = (0, None);
        let going = || lock(&self.mirror).round == round;
        for (key, from, to) in &p.moved {
            if !going() {
                break;
            }
            match chosen.shift(from, to) {
                Ok(()) => {
                    if let Some(c) = index.get_mut(key) {
                        c.0 = to.clone();
                    }
                    dirty = true;
                }
                Err(Wrong::File(e)) => { failed += 1; why.get_or_insert(e); }
                Err(e) => return Err(e),
            }
        }
        // What fits, oldest first.
        let (mut left, mut over, mut todo) = (free.saturating_sub(SPARE), 0, vec![]);
        for c in p.copy {
            let size = c.0.size.max(0) as u64;
            if size > left { over += 1 } else { left -= size; todo.push(c); }
        }
        {
            let mut m = lock(&self.mirror);
            if m.round == round {
                m.now = Now { state: if todo.is_empty() { "checking" } else { "copying" }, left: todo.len(), bytes: todo.iter().map(|c| c.0.size.max(0) as u64).sum(), done: p.done + p.moved.len(), ..Default::default() };
            }
        }
        let mut saved = Instant::now();
        let mut stop = None;
        let mut waiting = todo.into_iter();
        let mut coming = futures_util::stream::FuturesUnordered::new();
        loop {
            while stop.is_none() && coming.len() < TOGETHER && going() {
                let Some((f, rel, over)) = waiting.next() else { break };
                let op = Arc::new(Op::default());
                lock(&self.mirror).now.ops.push(op.clone());
                coming.push(async move { let r = Box::pin(self.copy_one(chosen, f, &rel, over.as_ref().map(|o| (o.1, o.2)), &op)).await; (f, rel, over, op, r) });
            }
            let Some((f, rel, over, op, r)) = coming.next().await else { break };
            if going() {
                let mut m = lock(&self.mirror);
                m.now.ops.retain(|o| !Arc::ptr_eq(o, &op));
                m.now.left -= m.now.left.min(1);
                m.now.got += f.size.max(0) as u64;
                m.now.done += r.is_ok() as usize;
            }
            match r {
                Ok(time) => {
                    if let Some(o) = over {
                        index.remove(&o.0);
                    }
                    index.insert(f.key.clone(), Copied(rel, f.size, time, f.lineage.clone()));
                    dirty = true;
                }
                Err(_) if stop.is_some() || !going() => {}
                Err(Wrong::File(e)) => { failed += 1; why.get_or_insert(e); }
                Err(e) => {
                    stop = Some(e);
                    lock(&self.mirror).now.ops.iter().for_each(|o| o.cancelled.store(true, Relaxed));
                }
            }
            if dirty && saved.elapsed().as_secs() >= 5 {
                (saved, dirty) = (Instant::now(), false);
                chosen.save(&index)?;
            }
        }
        if dirty {
            chosen.save(&index)?;
        }
        if let Some(e) = stop {
            return Err(e);
        }
        let mut notes = vec![];
        if over > 0 {
            notes.push(format!("Not enough room for {}.", backup::many(over, "file")));
        }
        if failed > 0 {
            notes.push(format!("{} couldn't be copied and will be tried again: {}", backup::many(failed, "file"), why.unwrap_or_default()));
        }
        if p.broken > 0 {
            notes.push(format!("{} left out: parts are missing in Telegram.", backup::many(p.broken, "file")));
        }
        Ok((over == 0 && failed == 0, notes.join(" ")))
    }

    async fn copy_one(&self, c: &Chosen, f: &CloudFile, rel: &str, over: Option<(i64, i64)>, op: &Op) -> Result<i64, Wrong> {
        let (part, mut out, from) = c.begin(f)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; 1 << 20];
        while op.done.load(Relaxed) < from {
            out.read_exact(&mut buf).map_err(wrong)?;
            hash.update(&buf);
            op.done.fetch_add(buf.len() as u64, Relaxed);
            tokio::task::yield_now().await;
        }
        op.or_cancelled(self.fetch_on(f, from, &mut out, &mut hash, op)).await.map_err(|e| match e {
            Error::Offline | Error::NotHere => Wrong::Drive("Waiting for a connection.".into()),
            e => Wrong::File(e.to_string()),
        }).and_then(|written| written.map_err(wrong))?;
        if f.hash.as_ref().is_some_and(|h| !h.is_empty() && !h.eq_ignore_ascii_case(&hex(&hash.finalize()))) {
            drop(out);
            let _ = std::fs::remove_file(&part);
            return Err(Wrong::File("A downloaded file doesn't match the original.".into()));
        }
        c.finish(&part, out, rel, f.date, over)
    }
    /// The inner answer is the drive's.
    async fn fetch_on(&self, f: &CloudFile, from: u64, out: &mut std::fs::File, hash: &mut Sha256, op: &Op) -> Res<std::io::Result<()>> {
        let mut coming = FuturesOrdered::new();
        let mut todo = self.bits(f, from, u64::MAX)?.into_iter();
        loop {
            while coming.len() < AT_ONCE {
                let Some(b) = todo.next() else { break };
                coming.push_back(async move { self.bit(&b).await });
            }
            let Some(bytes) = coming.next().await.transpose()? else { return Ok(Ok(())) };
            hash.update(&bytes);
            if let Err(e) = out.write_all(&bytes) {
                return Ok(Err(e));
            }
            op.done.fetch_add(bytes.len() as u64, Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const T: i64 = 1_700_000_000_000;

    fn f(key: &str, path: &str) -> CloudFile {
        let (folder, name) = path.rsplit_once('/').unwrap();
        serde_json::from_value(json!({ "key": key, "src": "main", "name": name, "folder": if folder.is_empty() { "/" } else { folder }, "size": 10, "mime": "", "category": "other", "date": T, "fav": false, "tags": [], "parts": [], "partCount": 1, "missing": [] })).unwrap()
    }
    fn with(mut f: CloudFile, change: impl Fn(&mut CloudFile)) -> CloudFile {
        change(&mut f);
        f
    }
    fn show(files: &[CloudFile], index: &[(&str, &str)], disk: &[(&str, i64, i64)], versions: &[CloudFile]) -> (Vec<String>, Vec<String>, usize) {
        let index = index.iter().map(|(k, r)| (k.to_string(), Copied(r.to_string(), 10, T, None))).collect();
        let disk: Vec<OnDisk> = disk.iter().map(|d| (d.0.into(), d.1, d.2)).collect();
        let p = plan(files, versions, &index, &disk);
        (p.copy.iter().map(|c| c.2.as_ref().map_or(c.1.clone(), |o| format!("{} over {}", c.1, o.0))).collect(), p.moved.iter().map(|m| format!("{} > {}", m.1, m.2)).collect(), p.done)
    }
    fn none() -> Vec<String> {
        vec![]
    }

    #[test]
    fn decides_like_the_current_app() {
        let at = |r| (r, 10, T);
        assert_eq!(show(&[f("1", "/Docs/a.txt"), f("2", "/b.txt"), with(f("3", "/c.txt"), |f| f.trashed = Some(1)), with(f("5", "/e.txt"), |f| f.missing = vec![1])], &[], &[], &[]).0, ["Docs/a.txt", "b.txt"]);
        assert_eq!(show(&[f("1", "/a.txt"), with(f("2", "/A.TXT"), |f| f.date += 1), with(f("3", "/a.txt"), |f| f.date += 2)], &[], &[], &[]).0, ["a.txt", "A (2).TXT", "a (3).txt"]);
        assert_eq!(show(&[f("1", "/a.txt")], &[("1", "a.txt")], &[at("a.txt")], &[]), (none(), none(), 1));
        assert_eq!(show(&[f("1", "/a.txt")], &[("1", "a.txt")], &[], &[]).0, ["a.txt"]);
        // Changed in the copy, or someone else's: left alone.
        assert_eq!(show(&[f("1", "/a.txt")], &[("1", "a.txt")], &[("a.txt", 12, T + 9_000_000)], &[]).0, ["a (2).txt"]);
        assert_eq!(show(&[f("1", "/a.txt")], &[], &[("a.txt", 99, T)], &[]).0, ["a (2).txt"]);
        assert_eq!(show(&[f("1", "/a.txt")], &[], &[at("a.txt")], &[]), (none(), none(), 1));
        assert_eq!(show(&[f("1", "/New/b.txt")], &[("1", "Old/a.txt")], &[at("Old/a.txt")], &[]), (none(), vec!["Old/a.txt > New/b.txt".into()], 0));
        assert_eq!(show(&[f("1", "/A.txt")], &[("1", "a.txt")], &[at("a.txt")], &[]).1, ["a.txt > A.txt"]);
        let newer = with(f("2", "/a.txt"), |f| (f.lineage, f.size) = (Some("L".into()), 20));
        let older = with(f("1", "/a.txt"), |f| (f.lineage, f.old) = (Some("L".into()), Some(5)));
        assert_eq!(show(&[newer.clone()], &[("1", "a.txt")], &[at("a.txt")], std::slice::from_ref(&older)).0, ["a.txt over 1"]);
        assert_eq!(show(&[newer], &[("1", "a.txt")], &[("a.txt", 11, T)], &[older]).0, ["a (2).txt"]);
        assert_eq!(show(&[with(f("2", "/a.txt"), |f| f.size = 20)], &[("1", "a.txt")], &[at("a.txt")], &[]).0, ["a (2).txt"]);
        assert_eq!(show(&[f("1", "/x.txt"), with(f("2", "/x.txt"), |f| f.date += 1)], &[("2", "x (2).txt")], &[at("x (2).txt")], &[]), (vec!["x.txt".into()], none(), 1));
        assert_eq!(show(&[f("1", "/y.txt"), f("2", "/x.txt")], &[("1", "x.txt"), ("2", "y.txt")], &[at("x.txt"), at("y.txt")], &[]).0, none());
        assert_eq!(show(&[f("1", "/music"), f("2", "/music/a.mp3")], &[], &[], &[]).0, ["music (2)", "music/a.mp3"]);
        assert_eq!([r#"a:b?"c"#, "con.txt", "x. ", "..", ".nimbus-copy"].map(safe), ["a_b__c", "_con.txt", "x", "_", "_.nimbus-copy"]);
        assert!(safe(&("é".repeat(300) + ".jpg")).len() <= 200);
        assert!(same_time(T, T + 2000) && same_time(T, T + HOUR - 1000) && !same_time(T, T + 60_000));
    }

    #[test]
    fn writes_only_what_it_may() {
        let base = std::env::temp_dir().join(format!("nimbus-mirror-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let c = Chosen { dir: base.join("drive/Nimbus library"), id: "x".into(), paused: false, last: None };
        assert!(matches!(c.load(), Err(Wrong::Away)));
        std::fs::create_dir_all(c.own("")).unwrap();
        write(&c.own("about.json"), &About { id: "x".into(), account: "me".into(), note: String::new() }).unwrap();
        let put = |rel: &str, words: &str, over| {
            let (part, mut file, from) = c.begin(&with(f("k", "/k"), |f| f.size = words.len() as i64))?;
            assert_eq!(from, 0);
            file.write_all(words.as_bytes()).unwrap();
            c.finish(&part, file, rel, T, over)
        };
        assert_eq!(put("Docs/a.txt", "hello", None).unwrap(), T);
        assert_eq!(c.load().unwrap().2, [("Docs/a.txt".to_string(), 5, T)]);
        assert!(put("Docs/a.txt", "other", None).is_err());
        assert!(put("Docs/a.txt", "other", Some((5, T + 5000))).is_err());
        put("Docs/a.txt", "newer", Some((5, T))).unwrap();
        c.shift("Docs/a.txt", "Else/b.txt").unwrap();
        assert!(!c.dir.join("Docs").exists());
        assert_eq!(std::fs::read(c.dir.join("Else/b.txt")).unwrap(), b"newer");
        for out in ["../out.txt", ".nimbus-copy/about.json", "a//b", "/etc/x"] {
            assert!(put(out, "x", Some((1, 1))).is_err(), "{out}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&base, c.dir.join("link")).unwrap();
            assert!(put("link/out.txt", "x", None).is_err() && !base.join("out.txt").exists());
        }
        // Unplugged, and another drive in its place.
        std::fs::rename(base.join("drive"), base.join("away")).unwrap();
        assert!(matches!(put("c.txt", "x", None), Err(Wrong::Away)));
        std::fs::create_dir_all(&c.dir).unwrap();
        assert!(matches!(c.load(), Err(Wrong::Away)));
        std::fs::remove_dir_all(&base).unwrap();
    }
}

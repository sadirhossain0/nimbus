//! Folder backup, as in the current app (src/core/backup.ts): files in the folders someone picked are stored, and kept
//! up to date. New files are added, a changed one becomes a new version. Nothing on the device is ever changed.
//! It goes on by itself while the app runs: when something changes in a folder, and every quarter of an hour.
use super::*;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_secs(15 * 60);
/// Things often change a few at a time.
const SETTLE: Duration = Duration::from_secs(4);
const TOGETHER: usize = 3;
const DEEP: usize = 40;
const MOST: usize = 200_000;
pub(super) const RUNS: usize = 12;
const DAY: i64 = 86_400_000;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Run {
    pub(super) at: i64,
    pub(super) up: usize,
    pub(super) failed: usize,
    /// What went wrong, or why it waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) hold: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Backup {
    pub(super) id: String,
    pub(super) dir: PathBuf,
    /// Where it goes in Nimbus.
    pub(super) folder: String,
    #[serde(default)]
    pub(super) paused: bool,
    pub(super) added: i64,
    #[serde(default)]
    pub(super) finished: Option<i64>,
    #[serde(default)]
    pub(super) runs: Vec<Run>,
}
impl Run {
    pub(super) fn started(at: i64) -> Run {
        Run { at, up: 0, failed: 0, error: None, hold: None }
    }
    pub(super) fn fine(&self) -> bool {
        self.error.is_none() && self.hold.is_none() && self.failed == 0
    }
}
impl Backup {
    pub(super) fn new(id: String, dir: PathBuf, folder: String) -> Backup {
        Backup { id, dir, folder, paused: false, added: edit::now(), finished: None, runs: vec![] }
    }
    /// Only what did something, or a new problem, is worth a line.
    pub(super) fn note(&mut self, run: Run, most: usize) {
        let nothing = run.up == 0 && run.failed == 0;
        if !(nothing && (run.error.is_none() || self.runs.first().is_some_and(|r| r.error == run.error))) {
            self.runs.insert(0, run);
            self.runs.truncate(most);
        }
    }
}
#[derive(Default)]
pub(super) struct Now {
    pub(super) scanning: bool,
    /// Files still to go, and how many there are in the folder.
    pub(super) left: usize,
    pub(super) total: usize,
    /// Bytes of files that are done, and of all in this round.
    pub(super) done: u64,
    pub(super) bytes: u64,
    pub(super) going: Vec<Arc<Op>>,
    pub(super) running: bool,
    pub(super) stop: bool,
    pub(super) problem: Option<String>,
    pub(super) hold: Option<String>,
    pub(super) skipped: Skipped,
}
#[derive(Clone, Default)]
pub(super) struct Skipped {
    unreadable: usize,
    deep: usize,
    over: bool,
}
impl Skipped {
    fn words(&self) -> Option<String> {
        let mut all = vec![];
        if self.unreadable > 0 {
            all.push(format!("{} couldn't be read", many(self.unreadable, "item")));
        }
        if self.deep > 0 {
            all.push(format!("{} nested too deep", if self.deep == 1 { "1 folder is".into() } else { format!("{} folders are", self.deep) }));
        }
        if self.over {
            all.push("the folder has more than 200,000 files, so only the first 200,000 are backed up".into());
        }
        (!all.is_empty()).then(|| format!("Skipped: {}.", all.join("; ")))
    }
}

pub struct Backups {
    folder: PathBuf,
    list: Vec<Backup>,
    now: HashMap<String, Now>,
    /// When each is looked at next.
    due: HashMap<String, Instant>,
    /// Goes up with every file that's stored, so screens know there's something new.
    stored: u64,
    wake: Arc<tokio::sync::Notify>,
    /// Where something changed. Its own lock: a system may wait for its last message while a folder stops being watched.
    touched: Arc<Mutex<std::collections::HashSet<String>>>,
    task: Option<tokio::task::AbortHandle>,
    #[cfg(not(target_os = "android"))]
    watching: HashMap<String, notify::RecommendedWatcher>,
}
impl Drop for Backups {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}
/// What was stored: size and time of change, by place in the folder.
type Done = BTreeMap<String, (u64, i64)>;
struct Local {
    path: PathBuf,
    rel: String,
    size: u64,
    changed: i64,
}

impl Backups {
    pub fn at(folder: PathBuf) -> Backups {
        let list: Vec<Backup> = std::fs::read(folder.join(LIST)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let due = list.iter().map(|b| (b.id.clone(), Instant::now())).collect();
        Backups {
            folder, list, due, now: HashMap::new(), stored: 0, wake: Default::default(), touched: Default::default(), task: None,
            #[cfg(not(target_os = "android"))]
            watching: HashMap::new(),
        }
    }
    fn write(&self) -> std::io::Result<()> {
        let to = self.folder.join(LIST);
        private_folder(&self.folder)?;
        std::fs::write(beside(&to), json!(self.list).to_string())?;
        std::fs::rename(beside(&to), &to)
    }
    fn done_at(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{}-done.json", plain(id)))
    }
    fn find(&mut self, id: &str) -> Res<&mut Backup> {
        self.list.iter_mut().find(|b| b.id == id).ok_or_else(|| other("That folder isn't backed up any more."))
    }
    fn halt(&mut self, id: &str) {
        if let Some(n) = self.now.get_mut(id) {
            n.stop = true;
            n.going.iter().for_each(|o| o.cancelled.store(true, Relaxed));
        }
    }
    fn soon(&mut self, id: &str, after: Duration) {
        let at = Instant::now() + after;
        let due = self.due.entry(id.into()).or_insert(at);
        *due = (*due).min(at);
        self.wake.notify_one();
    }
    fn later(&mut self, id: &str, after: Duration) {
        self.due.entry(id.into()).or_insert_with(|| Instant::now() + after);
    }
    pub(super) fn covers(&self, dir: &Path) -> bool {
        self.list.iter().any(|b| dir.starts_with(&b.dir) && !library_copy::is_copy(dir))
    }
    fn going_on(&self, id: &str) -> bool {
        self.now.get(id).is_none_or(|n| !n.stop) && self.list.iter().any(|b| b.id == id && !b.paused)
    }
}

impl Client {
    /// Every folder that's backed up, how it's doing in words, and what to do about it.
    pub fn backups(&self) -> Value {
        let b = lock(&self.backups);
        let list: Vec<Value> = b.list.iter().map(|x| {
            let none = Now::default();
            let n = b.now.get(&x.id).unwrap_or(&none);
            let v = verdict(x, n, edit::now());
            let sent: u64 = n.done + n.going.iter().map(|o| o.done.load(Relaxed)).sum::<u64>();
            json!({
                "id": x.id, "dir": x.dir, "name": last_of(&x.dir), "folder": x.folder, "paused": x.paused, "busy": n.running, "left": n.left, "total": n.total,
                "part": (n.running && n.bytes > 0).then(|| (sent as f64 / n.bytes as f64).min(1.0)),
                "level": v.level, "title": v.title, "detail": v.detail, "fix": v.fix, "skipped": n.skipped.words(), "finished": x.finished, "runs": x.runs,
            })
        }).collect();
        let (times, words) = lock(&self.news).clone();
        json!({ "news": { "n": times, "words": words }, "attention": list.iter().any(|v| v["level"] == "stopped" || v["level"] == "problem"), "busy": list.iter().any(|v| v["busy"] == true), "list": list, "stored": b.stored + (lock(&self.takeout).stored() + lock(&self.chats).stored()) as u64 + self.links_saved() })
    }

    /// One line on how the files are doing, for the icon by the clock and the widget. With an `at` that moment comes after the words.
    pub fn line(&self) -> Value {
        let (mut all, camera) = (self.backups()["list"].take(), self.camera());
        let all = all.as_array_mut().unwrap();
        if camera["on"] == true {
            all.insert(0, camera);
        }
        let said = [&["problem", "stopped"][..], &["busy"], &["behind"]].iter().find_map(|l| all.iter().find(|b| l.iter().any(|l| b["level"] == *l)));
        if let Some(b) = said {
            return json!({ "words": format!("{}: {}", b["name"].as_str().unwrap_or("Camera backup"), b["title"].as_str().unwrap_or_default()) });
        }
        if let Some(at) = all.iter().filter_map(|b| b["finished"].as_i64()).max() {
            return json!({ "words": "Backed up", "at": at });
        }
        if !all.is_empty() {
            return json!({ "words": "Backup hasn't finished yet" });
        }
        let n = lock(&self.library).files.iter().filter(|f| f.trashed.is_none() && f.old.is_none()).count();
        json!({ "words": if n == 0 { String::new() } else { format!("{} on Telegram", many(n, "file")) } })
    }

    pub fn backup_add(&self, dir: &Path, folder: Option<&str>) -> Res<Value> {
        let dir = std::fs::canonicalize(dir).map(unmarked).map_err(|e| disk(&e))?;
        if !dir.is_dir() {
            return Err(other("Pick a folder to back up."));
        }
        if dir.ancestors().any(library_copy::is_copy) {
            return Err(other("That folder is inside the copy of your library, so its files are already in Nimbus. Choose another one."));
        }
        let mut b = lock(&self.backups);
        if let Some(x) = b.list.iter().find(|x| x.dir == dir) {
            return Ok(json!({ "id": x.id, "folder": x.folder }));
        }
        let new = {
            let to = folder.map_or_else(|| format!("/Backups/{}", last_of(&dir)), meta::norm_path);
            Backup::new(hex(&crate::telegram::random::<5>()), dir, to)
        };
        let answer = json!({ "id": new.id, "folder": new.folder });
        let id = new.id.clone();
        b.list.push(new);
        b.write().map_err(|e| disk(&e))?;
        b.soon(&id, Duration::ZERO);
        Ok(answer)
    }

    /// Another place in Nimbus is only for what's stored from now on.
    pub fn backup_set(&self, id: &str, folder: Option<&str>, paused: Option<bool>) -> Res<Value> {
        let mut b = lock(&self.backups);
        let x = b.find(id)?;
        if let Some(f) = folder {
            x.folder = meta::norm_path(f);
        }
        x.paused = paused.unwrap_or(x.paused);
        let paused = x.paused;
        b.write().map_err(|e| disk(&e))?;
        if paused { b.halt(id) } else { b.soon(id, Duration::ZERO) }
        Ok(Value::Null)
    }
    pub fn backup_remove(&self, id: &str) -> Res<Value> {
        let mut b = lock(&self.backups);
        b.halt(id);
        b.list.retain(|x| x.id != id);
        b.due.remove(id);
        #[cfg(not(target_os = "android"))]
        b.watching.remove(id);
        let _ = std::fs::remove_file(b.done_at(id));
        b.write().map_err(|e| disk(&e))?;
        Ok(Value::Null)
    }
    /// Now, instead of when it's due.
    pub fn backup_now(&self, id: Option<&str>) -> Value {
        let mut b = lock(&self.backups);
        let ids: Vec<String> = b.list.iter().filter(|x| id.is_none_or(|i| i == x.id)).map(|x| x.id.clone()).collect();
        ids.iter().for_each(|i| b.soon(i, Duration::ZERO));
        Value::Null
    }
    pub(super) fn forget_backups(&self) {
        let mut b = lock(&self.backups);
        let ids: Vec<String> = b.list.iter().map(|x| x.id.clone()).collect();
        ids.iter().for_each(|i| b.halt(i));
        if let Some(t) = b.task.take() {
            t.abort();
        }
        let _ = std::fs::remove_dir_all(&b.folder);
        let new = Backups::at(b.folder.clone());
        *b = new;
    }
    /// A file in one of these goes on by itself.
    pub(super) fn backed_up(&self, path: &Path) -> bool {
        lock(&self.backups).list.iter().any(|b| !b.paused && path.starts_with(&b.dir))
    }

    /// Goes on for as long as this account is open. `chosen` puts in what the person set for uploads.
    pub fn keep_backing_up(self: &Arc<Self>, chosen: fn(&mut Upload)) {
        let mut b = lock(&self.backups);
        if b.task.as_ref().is_some_and(|t| !t.is_finished()) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), b.wake.clone());
        b.task = Some(tokio::spawn(async move {
            let mut whole = Instant::now() + EVERY;
            loop {
                let Some(c) = me.upgrade() else { return };
                c.watch_folders();
                let now = Instant::now();
                let (next, wait) = {
                    let mut b = lock(&c.backups);
                    let touched = std::mem::take(&mut *lock(&b.touched));
                    touched.iter().filter(|i| b.list.iter().any(|x| x.id == **i)).cloned().collect::<Vec<_>>().iter().for_each(|i| b.later(i, SETTLE));
                    if now >= whole {
                        whole = now + EVERY;
                        let all: Vec<String> = b.list.iter().map(|x| x.id.clone()).collect();
                        all.iter().for_each(|i| b.soon(i, Duration::ZERO));
                    }
                    // Names already in Nimbus tell a new version from a new file: first there must be a list.
                    let ready = c.fresh.load(Relaxed) && c.signed_in();
                    let next = b.due.iter().filter(|_| ready).min_by_key(|d| d.1).map(|d| (d.0.clone(), *d.1));
                    match next {
                        Some((id, at)) if at <= now => {
                            b.due.remove(&id);
                            (Some(id), Duration::ZERO)
                        }
                        Some((_, at)) => (None, at.min(whole) - now),
                        None if ready => (None, whole - now),
                        None => (None, Duration::from_secs(1)),
                    }
                };
                match next {
                    Some(id) => c.back_up(&id, chosen).await,
                    None => {
                        drop(c);
                        let _ = tokio::time::timeout(wait, wake.notified()).await;
                    }
                }
            }
        }).abort_handle());
    }

    #[cfg(target_os = "android")]
    fn watch_folders(&self) {}
    /// Where a system can't watch them all, the quarter of an hour still finds changes.
    #[cfg(not(target_os = "android"))]
    fn watch_folders(self: &Arc<Self>) {
        use notify::Watcher;
        let want: Vec<(String, PathBuf)> = {
            let mut b = lock(&self.backups);
            let on: Vec<(String, PathBuf)> = b.list.iter().filter(|x| !x.paused).map(|x| (x.id.clone(), x.dir.clone())).collect();
            b.watching.retain(|id, _| on.iter().any(|x| x.0 == *id));
            on.into_iter().filter(|x| !b.watching.contains_key(&x.0)).collect()
        };
        for (id, dir) in want {
            let (i, touched, wake) = { let b = lock(&self.backups); (id.clone(), b.touched.clone(), b.wake.clone()) };
            let w = notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
                // Reading a file isn't a change.
                if e.is_ok_and(|e| !e.kind.is_access()) && lock(&touched).insert(i.clone()) {
                    wake.notify_one();
                }
            });
            // Going through a large folder takes a while: not while holding up the others.
            let me = Arc::downgrade(self);
            if let Ok(mut w) = w {
                std::thread::spawn(move || {
                    if w.watch(&dir, notify::RecursiveMode::Recursive).is_ok() {
                        if let Some(c) = me.upgrade() {
                            lock(&c.backups).watching.insert(id, w);
                        }
                    }
                });
            }
        }
    }

    /// One folder, once.
    async fn back_up(&self, id: &str, chosen: fn(&mut Upload)) {
        let (dir, to, done_at) = {
            let mut b = lock(&self.backups);
            let Some(x) = b.list.iter().find(|x| x.id == id && !x.paused).cloned() else { return };
            b.now.insert(id.into(), Now { scanning: true, running: true, ..Default::default() });
            (x.dir, x.folder, b.done_at(id))
        };
        let at = edit::now();
        let mut run = Run::started(at);
        let mut done: Done = std::fs::read(&done_at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let looked = {
            let dir = dir.clone();
            tokio::task::spawn_blocking(move || {
                let (mut found, mut skipped) = (vec![], Skipped::default());
                // The folder itself: away with its drive, it isn't an empty one.
                std::fs::read_dir(&dir).map(|_| look(&dir, "", 0, &mut found, &mut skipped)).map(|()| (found, skipped))
            }).await
        };
        match looked {
            Ok(Ok((found, skipped))) => {
                let total = found.len();
                let fresh: Vec<Local> = found.into_iter().filter(|f| done.get(&f.rel) != Some(&(f.size, f.changed))).collect();
                // Still being written, perhaps: those have a moment.
                let (young, todo): (Vec<Local>, Vec<Local>) = fresh.into_iter().partition(|f| (0..3000).contains(&(edit::now() - f.changed)));
                {
                    let mut b = lock(&self.backups);
                    if !young.is_empty() {
                        b.soon(id, SETTLE);
                    }
                    if let Some(n) = b.now.get_mut(id) {
                        (n.scanning, n.total, n.left, n.bytes, n.skipped) = (false, total, todo.len() + young.len(), todo.iter().map(|f| f.size).sum(), skipped);
                    }
                }
                self.store_all(id, &to, todo, &mut done, &done_at, &mut run, chosen).await;
                if !young.is_empty() && run.hold.is_none() {
                    run.hold = Some("Waiting for files that are still changing".into());
                }
            }
            Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => run.error = Some("This folder isn't there. If it's on another drive, connect it.".into()),
            Ok(Err(e)) => run.error = Some(disk(&e).to_string()),
            Err(_) => run.error = Some("This folder couldn't be read.".into()),
        }
        let mut b = lock(&self.backups);
        let stopped = !b.going_on(id);
        if let Some(n) = b.now.get_mut(id) {
            (n.running, n.scanning, n.problem, n.hold) = (false, false, run.error.clone(), run.hold.clone());
            n.going.clear();
        }
        let Ok(x) = b.find(id) else { return };
        if stopped && run.error.is_none() {
            run.hold = Some("Stopped before it finished".into());
        }
        if run.fine() {
            x.finished = Some(at);
        }
        x.note(run, RUNS);
        let _ = b.write();
    }

    #[allow(clippy::too_many_arguments)]
    async fn store_all(&self, id: &str, to: &str, todo: Vec<Local>, done: &mut Done, done_at: &Path, run: &mut Run, chosen: fn(&mut Upload)) {
        let write = |done: &Done| {
            let part = beside(done_at);
            let _ = std::fs::write(&part, json!(done).to_string()).and_then(|()| std::fs::rename(&part, done_at));
        };
        let mut waiting = todo.into_iter();
        let mut going = futures_util::stream::FuturesUnordered::new();
        let mut kept = Instant::now();
        let mut end = false;
        loop {
            while !end && going.len() < TOGETHER && lock(&self.backups).going_on(id) {
                let Some(f) = waiting.next() else { break };
                let op = Arc::new(Op::default());
                if let Some(n) = lock(&self.backups).now.get_mut(id) {
                    n.going.push(op.clone());
                }
                let (dir, name) = f.rel.rsplit_once('/').map_or(("", f.rel.as_str()), |(d, n)| (d, n));
                let folder = meta::norm_path(&format!("{to}/{dir}"));
                let there = lock(&self.library).files.iter().find(|x| x.trashed.is_none() && x.folder == folder && x.name == name).map(|x| x.key.clone());
                let mut u = Upload { replace: there, ..Upload::of(f.path.clone(), name.into(), folder) };
                chosen(&mut u);
                going.push(async move { let r = Box::pin(self.upload(u, &op)).await; (f, op, r) });
            }
            let Some((f, op, r)) = going.next().await else { break };
            let mut b = lock(&self.backups);
            let stopped = !b.going_on(id);
            b.stored += r.is_ok() as u64;
            if let Some(n) = b.now.get_mut(id) {
                n.going.retain(|o| !Arc::ptr_eq(o, &op));
                n.done += f.size;
                n.left -= n.left.min(1);
            }
            match r {
                Ok(a) => {
                    run.up += (a["same"] != true) as usize;
                    done.insert(f.rel, (f.size, f.changed));
                }
                _ if stopped || end => {}
                Err(Error::Offline) => {
                    run.hold = Some("Waiting for a connection".into());
                    b.soon(id, Duration::from_secs(60));
                    end = true;
                }
                Err(e) if e.signed_out() => {
                    run.error = Some(e.to_string());
                    end = true;
                }
                // Gone or changed meanwhile: the next round sees it as it is then.
                Err(_) if std::fs::metadata(&f.path).map_or(true, |m| send::changed_at(&m) != f.changed) => b.soon(id, SETTLE),
                Err(e) => {
                    crate::about::trouble(&e.to_string(), &e.code(), "backup");
                    run.failed += 1;
                }
            }
            drop(b);
            if end {
                lock(&self.backups).now.get_mut(id).into_iter().flat_map(|n| &n.going).for_each(|o| o.cancelled.store(true, Relaxed));
            }
            if kept.elapsed().as_secs() >= 5 {
                write(done);
                kept = Instant::now();
            }
        }
        // Taken off the list meanwhile: then nothing about it stays.
        if lock(&self.backups).list.iter().any(|b| b.id == id) {
            write(done);
        }
    }
}

fn last_of(dir: &Path) -> String {
    dir.file_name().map_or_else(|| dir.to_string_lossy().replace(['/', '\\', ':'], ""), |n| n.to_string_lossy().into_owned())
}
/// Windows answers with a longer way to write the same path, which people don't know.
pub(super) fn unmarked(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(s) if !s.starts_with("UNC") => s.into(),
        _ => p,
    }
}
/// Files that aren't anyone's own, or aren't whole yet.
fn passing(name: &str) -> bool {
    let n = name.to_lowercase();
    n.starts_with('.') || n.starts_with("~$") || matches!(n.as_str(), "thumbs.db" | "desktop.ini" | "icon\r")
        || n.rsplit_once('.').is_some_and(|(_, e)| matches!(e, "tmp" | "temp" | "part" | "partial" | "crdownload" | "download" | "swp" | "lock"))
}
fn look(dir: &Path, rel: &str, depth: usize, out: &mut Vec<Local>, skipped: &mut Skipped) {
    if depth > DEEP {
        skipped.deep += 1;
        return;
    }
    let Ok(all) = std::fs::read_dir(dir) else {
        skipped.unreadable += 1;
        return;
    };
    for e in all.flatten() {
        if out.len() >= MOST {
            skipped.over = true;
            return;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        // Links aren't followed: they can lead anywhere.
        let Ok(kind) = e.file_type() else { continue };
        if passing(&name) || kind.is_symlink() {
            continue;
        }
        let rel = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if kind.is_dir() {
            if library_copy::is_copy(&e.path()) {
                continue;
            }
            look(&e.path(), &rel, depth + 1, out, skipped);
        } else if kind.is_file() {
            match e.metadata() {
                // Telegram can't store empty files.
                Ok(m) if m.len() > 0 => out.push(Local { path: e.path(), rel, size: m.len(), changed: send::changed_at(&m) }),
                Ok(_) => {}
                Err(x) if x.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => skipped.unreadable += 1,
            }
        }
    }
}

pub(super) fn many(n: usize, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}
pub(super) fn ago(t: i64, now: i64) -> String {
    let minutes = (now - t + 30_000) / 60_000;
    let hours = (minutes + 30) / 60;
    match () {
        _ if minutes < 2 => "just now".into(),
        _ if minutes < 60 => format!("{minutes} minutes ago"),
        _ if hours < 24 => format!("{} ago", many(hours as usize, "hour")),
        _ => format!("{} ago", many(((hours + 12) / 24) as usize, "day")),
    }
}
pub(super) struct Verdict {
    pub(super) level: &'static str,
    pub(super) title: String,
    pub(super) detail: String,
    pub(super) fix: Option<&'static str>,
}
pub(super) fn verdict(b: &Backup, n: &Now, now: i64) -> Verdict {
    let finished = b.finished.map_or("Hasn't finished yet.".into(), |t| format!("Last finished {}.", ago(t, now)));
    let age = now - b.finished.unwrap_or(b.added);
    let say = |level, title: String, detail: String, fix| Verdict { level, title, detail, fix };
    let left = many(n.left, "file");
    if b.paused {
        return say("paused", "Paused".into(), format!("Nothing is backed up until you resume. {finished}"), None);
    }
    if n.running {
        return say("busy", if n.scanning { "Looking for new files".into() } else if n.left == 0 { "Finishing".into() } else { format!("Uploading {left}") }, finished, None);
    }
    if let Some(p) = &n.problem {
        return say("problem", "Backup can't run".into(), format!("{p} {finished}"), Some("Use “Back up now” to try again."));
    }
    if let Some(r) = b.runs.first().filter(|r| r.failed > 0 && b.finished.is_none_or(|t| r.at > t)) {
        return say("problem", format!("{} didn't upload", many(r.failed, "file")), format!("{finished} They're tried again on the next backup."), None);
    }
    if age > 3 * DAY {
        let why = n.hold.as_ref().map_or(String::new(), |h| format!(" {h}, with {left} to upload."));
        return say("stopped", "Backup has stopped".into(), format!("{finished}{why}"), Some(if cfg!(target_os = "android") { "Open Nimbus now and then, and let it run in the background." } else { "Backup runs while Nimbus is open on this computer. Open it now and then, or leave it running." }));
    }
    if let Some(h) = &n.hold {
        return say(if age > DAY { "behind" } else { "waiting" }, h.clone(), format!("{left} to upload. {finished}"), None);
    }
    if b.finished.is_none() {
        return say("waiting", "Starting".into(), "The first backup hasn't finished yet.".into(), None);
    }
    say("ok", "Up to date".into(), if n.total > 0 { format!("{} backed up. {finished}", many(n.total, "file")) } else { finished }, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(finished: Option<i64>, change: impl Fn(&mut Backup, &mut Now)) -> (&'static str, String, String) {
        let now = 100 * DAY;
        let mut b = Backup { id: "a".into(), dir: "/x".into(), folder: "/y".into(), paused: false, added: now - 60_000, finished: finished.map(|d| now - d), runs: vec![] };
        let mut n = Now { total: 4, ..Default::default() };
        change(&mut b, &mut n);
        let v = verdict(&b, &n, now);
        (v.level, v.title, v.detail)
    }

    #[test]
    fn says_how_it_is_going() {
        assert_eq!(told(Some(5 * 60_000), |_, _| {}), ("ok", "Up to date".into(), "4 files backed up. Last finished 5 minutes ago.".into()));
        assert_eq!(told(None, |_, _| {}).1, "Starting");
        assert_eq!(told(Some(DAY), |b, _| b.paused = true).0, "paused");
        assert_eq!(told(Some(4 * DAY), |_, n| (n.hold, n.left) = (Some("Waiting for a connection".into()), 1)), ("stopped", "Backup has stopped".into(), "Last finished 4 days ago. Waiting for a connection, with 1 file to upload.".into()));
        assert_eq!(told(Some(DAY / 2), |b, _| b.runs.push(Run { at: 100 * DAY, up: 1, failed: 2, error: None, hold: None })).1, "2 files didn't upload");
        assert_eq!(told(Some(2 * DAY), |_, n| n.problem = Some("The drive is away.".into())).2, "The drive is away. Last finished 2 days ago.");
    }

    #[test]
    fn leaves_out_what_is_passing() {
        for n in [".git", "~$Report.docx", "Thumbs.db", "film.mkv.part", "a.TMP", "x.crdownload"] {
            assert!(passing(n), "{n}");
        }
        for n in ["Report.docx", "part", "download", "tmp.txt"] {
            assert!(!passing(n), "{n}");
        }
    }
}

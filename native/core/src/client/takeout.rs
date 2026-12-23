//! Import from Google Photos (src/core/takeoutImport.ts): reads the ZIPs of a Google Takeout export and stores what's in them, with
//! dates, places, albums, favorites and descriptions. A few files at a time, each unpacked into the app's own folder first.
//! Doing it again skips what's already in Nimbus, so an import that was stopped can be carried on.
use super::backup::many;
use super::*;
use crate::picture::Taken;
use crate::takeout::{self, Entry, Found, Item};
use std::collections::HashSet;

const ROOT: &str = "/Google Photos";
const TOGETHER: usize = 4;
pub(super) const ROOM: &str = "takeout";

type Zip = Arc<Mutex<zip::ZipArchive<std::fs::File>>>;

/// A ZIP someone picked. `fd`: an open file instead of a path, taken over and closed here.
#[derive(Debug, Deserialize)]
pub struct Export {
    #[serde(default)]
    pub path: PathBuf,
    pub fd: Option<i32>,
    #[serde(default)]
    pub name: String,
}
#[derive(Default)]
pub struct Takeout {
    /// idle, found, running, stopped or done.
    state: &'static str,
    found: Option<(Vec<Zip>, Found, Vec<Item>)>,
    total: usize,
    done: usize,
    failed: usize,
    why: String,
    /// Goes up when it's stopped, so what's still going ends.
    round: u64,
    ops: Vec<Arc<Op>>,
}
impl Takeout {
    fn halt(&mut self) {
        self.round += 1;
        self.ops.drain(..).for_each(|o| o.cancelled.store(true, Relaxed));
    }
    /// How many were stored since the app started: new files to show.
    pub(super) fn stored(&self) -> usize {
        self.done
    }
}

fn broken(name: &str, e: &zip::result::ZipError) -> Error {
    let why = match e {
        zip::result::ZipError::Io(e) if e.kind() != std::io::ErrorKind::UnexpectedEof => disk(e).to_string().trim_end_matches('.').to_string(),
        _ => "it isn't a complete ZIP file. Download it again from Google".into(),
    };
    Error::Other(format!("{name} can't be opened: {why}."))
}
fn opened(files: Vec<Export>, op: &Op) -> Res<(Vec<Zip>, Vec<Entry>)> {
    let (mut zips, mut entries) = (vec![], vec![]);
    for (n, f) in files.into_iter().enumerate() {
        let name = if f.name.is_empty() { f.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() } else { f.name.clone() };
        let file = Upload { path: f.path, fd: f.fd, ..Default::default() }.open()?;
        let z = zip::ZipArchive::new(file).map_err(|e| broken(&name, &e))?;
        for i in 0..z.len() {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            // One with a name that can't be read is left out.
            let Ok(e) = z.by_index_data(i) else { continue };
            if e.is_dir() {
                continue;
            }
            let Ok(path) = e.name() else { continue };
            let changed = e.last_modified().and_then(|t| chrono::NaiveDate::from_ymd_opt(t.year().into(), t.month().into(), t.day().into())?.and_hms_opt(t.hour().into(), t.minute().into(), t.second().into()));
            let changed = changed.and_then(|t| t.and_local_timezone(chrono::Local).earliest()).map(|t| t.timestamp_millis());
            entries.push(Entry { path: path.replace('\\', "/"), size: e.size(), crc: e.crc32(), at: (n, i), changed });
        }
        zips.push(Arc::new(Mutex::new(z)));
    }
    Ok((zips, entries))
}
fn looked_through(files: Vec<Export>, op: &Op) -> Res<(Vec<Zip>, Found)> {
    let (zips, entries) = opened(files, op)?;
    let read = takeout::to_read(&entries);
    op.total.store(read.len() as u64, Relaxed);
    let mut jsons = HashMap::new();
    for e in read {
        if op.cancelled.load(Relaxed) {
            return Err(cancelled());
        }
        let mut b = vec![];
        let got = lock(&zips[e.at.0]).by_index(e.at.1).ok().and_then(|f| f.take(200_000).read_to_end(&mut b).ok());
        // Without: it isn't one of Google's.
        if let Some(j) = got.and_then(|_| serde_json::from_slice::<Value>(&b).ok()).filter(Value::is_object) {
            jsons.insert(e.path.clone(), j);
        }
        op.done.fetch_add(1, Relaxed);
    }
    let found = takeout::sort_out(&entries, &jsons);
    if found.items.is_empty() && found.trashed + found.locked == 0 {
        return Err(other("There are no Google Photos pictures in here. Choose the ZIP files you got from Google Takeout, all of them together."));
    }
    Ok((zips, found))
}
fn folder_of(i: &Item) -> String {
    let y = if i.year.is_empty() { "No date" } else { &i.year };
    meta::norm_path(&format!("{ROOT}/{}", i.album.as_deref().unwrap_or(y)))
}
/// What goes with the file besides when and where it was taken.
fn details(i: &Item) -> Meta {
    let mut m = Meta::new();
    if let Some(n) = &i.note {
        m.insert("nt".into(), json!(n));
    }
    if i.fav {
        m.insert("f".into(), json!(1));
    }
    let tags: Vec<String> = i.more.iter().map(|a| a.to_lowercase().replace(['#', ','], "").trim().chars().take(40).collect::<String>().trim().to_string()).filter(|t| !t.is_empty()).take(5).collect();
    if !tags.is_empty() {
        m.insert("tg".into(), json!(tags));
    }
    m
}

impl Client {
    /// Where the import is: `state` is idle, found, running, stopped or done, in words `title`, `lines` and `problem`; `part` while it runs,
    /// and the words for the button that starts it (`start`), null when there's nothing new.
    pub fn takeout(&self) -> Value {
        let t = lock(&self.takeout);
        if let Some((_, f, todo)) = &t.found {
            let n = f.items.len();
            let count = |which: fn(&Item) -> bool| f.items.iter().filter(|i| which(i)).count();
            let mut lines = vec![format!("{} with a date, {} with a place", count(|i| i.taken.is_some()), count(|i| i.place.is_some()))];
            lines.push(match f.albums.len() {
                0 => "No albums".into(),
                a => format!("{}: {}{}", many(a, "album"), f.albums[..a.min(5)].join(", "), if a > 5 { "…" } else { "" }),
            });
            let have = n - todo.len();
            if have > 0 {
                lines.push(format!("{} already in Nimbus, left as {}", many(have, "file"), if have == 1 { "it is" } else { "they are" }));
            }
            for (n, place) in [(f.trashed, "trash"), (f.locked, "locked folder")] {
                if n > 0 {
                    lines.push(format!("{} in Google's {place}, left out", many(n, "file")));
                }
            }
            let start = (!todo.is_empty()).then(|| format!("Import {} ({})", todo.len(), search::bytes_text(todo.iter().map(|i| i.entry.size as f64).sum())));
            return json!({ "state": "found", "title": format!("{n} {} found", if n == 1 { "photo or video" } else { "photos and videos" }), "lines": lines, "start": start });
        }
        let at = t.done + t.failed;
        let title = match t.state {
            "running" => format!("Importing {} of {}. Keep Nimbus open.", (at + 1).min(t.total), t.total),
            "stopped" => format!("Stopped after {} of {}. Choose the same ZIP files again to carry on.", t.done, t.total),
            "done" => format!("{} imported into {ROOT}", many(t.done, "file")),
            _ => String::new(),
        };
        let problem = (t.failed > 0).then(|| format!("{} didn't upload: {} Choose the ZIP files again to retry.", many(t.failed, "file"), t.why));
        json!({ "state": if t.state.is_empty() { "idle" } else { t.state }, "title": title, "lines": [], "problem": problem, "part": (t.state == "running").then(|| at as f64 / t.total.max(1) as f64), "folder": ROOT, "files": t.done })
    }

    /// Opens the ZIPs and finds out what's in them; progress counts small files that say when and where.
    pub async fn takeout_read(&self, files: Vec<Export>, op: &Arc<Op>) -> Res<Value> {
        if lock(&self.takeout).state == "running" {
            return Err(other("An import is running already."));
        }
        let o = op.clone();
        let (zips, found) = tokio::task::spawn_blocking(move || looked_through(files, &o)).await.map_err(|_| other("These ZIP files couldn't be read."))??;
        // By name and size, wherever it is.
        let have: HashSet<(String, u64)> = lock(&self.library).files.iter().filter(|f| f.trashed.is_none()).map(|f| (f.name.to_lowercase(), f.size.max(0) as u64)).collect();
        let todo = found.items.iter().filter(|i| i.entry.size > 0 && !have.contains(&(i.name.to_lowercase(), i.entry.size))).cloned().collect();
        lock(&self.takeout).found = Some((zips, found, todo));
        Ok(self.takeout())
    }
    /// Not these after all.
    pub fn takeout_cancel(&self) -> Value {
        lock(&self.takeout).found = None;
        self.takeout()
    }
    pub fn takeout_stop(&self) -> Value {
        {
            let mut t = lock(&self.takeout);
            if t.state == "running" {
                t.halt();
                t.state = "stopped";
            }
        }
        self.takeout()
    }
    /// Starts it, and answers at once. `how` gives each upload the person's settings.
    pub fn takeout_start(self: &Arc<Self>, how: fn(&mut Upload)) -> Res<Value> {
        let (zips, todo, round) = {
            let mut t = lock(&self.takeout);
            let (zips, _, todo) = t.found.take().ok_or_else(|| other("Choose the ZIP files first."))?;
            t.halt();
            (t.state, t.total, t.done, t.failed, t.why) = ("running", todo.len(), 0, 0, String::new());
            (zips, todo, t.round)
        };
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut going = futures_util::stream::iter(todo).map(|i| {
                let (me, zip) = (me.clone(), zips[i.entry.at.0].clone());
                async move { if let Some(c) = me.upgrade() { c.takeout_one(i, zip, round, how).await } }
            }).buffer_unordered(TOGETHER);
            while going.next().await.is_some() {}
            drop(going);
            let Some(c) = me.upgrade() else { return };
            let _ = std::fs::remove_dir_all(c.cache.join(ROOM));
            let mut t = lock(&c.takeout);
            if t.round == round {
                t.state = "done";
                let words = if t.failed > 0 { format!("Google Photos: {} came in, {} didn't", t.done, t.failed) } else { "Your Google Photos are in Nimbus".into() };
                drop(t);
                c.tell(words);
            }
        });
        Ok(self.takeout())
    }

    async fn takeout_one(&self, i: Item, zip: Zip, round: u64, how: fn(&mut Upload)) {
        let op = Arc::new(Op::default());
        {
            let mut t = lock(&self.takeout);
            if t.round != round {
                return;
            }
            t.ops.push(op.clone());
        }
        let at = self.cache.join(ROOM).join(hex(&crate::telegram::random::<8>()));
        let r = self.takeout_store(&i, zip, &at, &op, how).await;
        if r.is_err() {
            // Unpacked once more next time, so nothing can go on with this one.
            self.forget_path(&at).await;
        }
        let _ = std::fs::remove_file(&at);
        let mut t = lock(&self.takeout);
        t.ops.retain(|o| !Arc::ptr_eq(o, &op));
        if t.round != round {
            return;
        }
        match r {
            Ok(()) => t.done += 1,
            Err(e) => {
                t.failed += 1;
                if t.why.is_empty() {
                    t.why = e.to_string();
                }
            }
        }
    }
    async fn takeout_store(&self, i: &Item, zip: Zip, at: &Path, op: &Op, how: fn(&mut Upload)) -> Res<()> {
        let (to, n, size) = (at.to_path_buf(), i.entry.at.1, i.entry.size);
        let date = i.taken.or(i.entry.changed);
        let camera = tokio::task::spawn_blocking(move || -> Res<Taken> {
            private_folder(to.parent().unwrap_or(&to)).map_err(|e| disk(&e))?;
            let mut f = std::fs::File::options().read(true).write(true).create_new(true).open(&to).map_err(|e| disk(&e))?;
            let mut z = lock(&zip);
            let e = z.by_index(n).map_err(|e| broken("One of the ZIP files", &e))?;
            // Not more than it says: a broken ZIP could fill the device.
            let got = std::io::copy(&mut e.take(size + 1), &mut f).map_err(|e| if e.kind() == std::io::ErrorKind::InvalidData { other("One of the ZIP files is damaged. Download it again from Google.") } else { disk(&e) })?;
            if got != size {
                return Err(other("One of the ZIP files is damaged. Download it again from Google."));
            }
            if let Some(d) = date.filter(|d| *d > 0) {
                let _ = f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(d as u64));
            }
            Ok(crate::picture::taken(&mut f))
        }).await.map_err(|_| other("One of the ZIP files couldn't be read."))??;
        let taken = Taken { at: takeout::when_taken(i.taken, camera.at), place: i.place.or(camera.place) };
        let mut u = Upload { taken: Some(taken), more: details(i), ..Upload::of(at.into(), i.name.clone(), folder_of(i)) };
        how(&mut u);
        self.upload(u, op).await.map(drop)
    }
    pub(super) fn forget_takeout(&self) {
        let mut t = lock(&self.takeout);
        t.halt();
        *t = Takeout { round: t.round, ..Default::default() };
        let _ = std::fs::remove_dir_all(self.cache.join(ROOM));
    }
}

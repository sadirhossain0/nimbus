//! Camera backup on a phone, as in the current app (src/core/cameraRoll.ts, freeSpace.ts): photos and videos taken on
//! it are stored in a folder for each month. Only the app can list and open them, so it brings the list and one open
//! file at a time; what's worth storing, under which name, and how it's going is decided here. Never deletes anything.
use super::backup::{many, verdict, Backup, Now, Run, RUNS};
use super::*;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// What the files are called where a path is needed. Such an upload goes on by itself.
const PATH: &str = "camera:";
const BEFORE: &str = "camera-before.json";
pub const FOLDER: &str = "/Camera backup";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Chosen {
    on: bool,
    videos: bool,
    screenshots: bool,
    wifi_only: bool,
    /// Only what was taken from this time on; 0 is everything.
    from: i64,
    kept: Backup,
}
impl Default for Chosen {
    fn default() -> Self {
        Chosen { on: false, videos: true, screenshots: false, wifi_only: true, from: 0, kept: Backup::new("camera".into(), PathBuf::new(), FOLDER.into()) }
    }
}
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CameraSet {
    on: Option<bool>,
    videos: Option<bool>,
    screenshots: Option<bool>,
    wifi_only: Option<bool>,
    from: Option<i64>,
    paused: Option<bool>,
    folder: Option<String>,
}
/// A photo or video the way the phone lists it.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct Shot {
    id: i64,
    video: bool,
    name: String,
    size: i64,
    taken: i64,
    /// The month it was taken in where the phone is, like 2026-12.
    month: String,
    /// Its folder on the phone, like DCIM/Camera/.
    dir: String,
}
struct Todo {
    shot: Shot,
    name: String,
}
/// Size and time by the phone's number for it. A phone can start counting again, so a number alone says too little.
type Done = HashMap<i64, (i64, i64)>;

pub struct Camera {
    at: PathBuf,
    chosen: Chosen,
    now: Now,
    run: Option<Run>,
    todo: HashMap<i64, Todo>,
    done: Option<Done>,
    /// What the earlier app had stored, by its number alone: only until each was seen once.
    before: Option<HashSet<i64>>,
    /// When `done` was last written.
    written: Option<Instant>,
    stored: u64,
}
impl Camera {
    pub fn at(folder: &Path) -> Camera {
        let at = folder.join("camera.json");
        let chosen = std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Camera { at, chosen, now: Now::default(), run: None, todo: HashMap::new(), done: None, before: None, written: None, stored: 0 }
    }
    fn write(&self) -> std::io::Result<()> {
        private_folder(self.at.parent().unwrap_or(Path::new("")))?;
        std::fs::write(beside(&self.at), json!(self.chosen).to_string())?;
        std::fs::rename(beside(&self.at), &self.at)
    }
    fn done_at(&self) -> PathBuf {
        self.at.with_file_name("camera-done.json")
    }
    fn done(&mut self) -> &mut Done {
        let at = self.done_at();
        self.done.get_or_insert_with(|| std::fs::read(at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default())
    }
    fn write_done(&mut self) {
        let at = self.done_at();
        if private_folder(at.parent().unwrap_or(Path::new(""))).is_ok() {
            let _ = std::fs::write(beside(&at), json!(self.done()).to_string()).and_then(|()| std::fs::rename(beside(&at), &at));
        }
        self.written = Some(Instant::now());
    }
    fn is_done(&mut self, s: &Shot) -> bool {
        if self.done().get(&s.id) == Some(&(s.size, s.taken)) {
            return true;
        }
        let at = self.at.with_file_name(BEFORE);
        let known = self.before.get_or_insert_with(|| std::fs::read(at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()).remove(&s.id);
        if known {
            self.done().insert(s.id, (s.size, s.taken));
        }
        known
    }
    fn halt(&mut self) {
        self.now.stop = true;
        self.now.going.iter().for_each(|o| o.cancelled.store(true, Relaxed));
    }
    fn going_on(&self) -> bool {
        self.chosen.on && !self.chosen.kept.paused && !self.now.stop && self.run.is_some()
    }
}

fn is_screen(dir: &str) -> bool {
    dir.to_lowercase().split('/').any(|p| matches!(p, "screenshot" | "screenshots" | "screenrecorder" | "screenrecording" | "screenrecordings" | "screen recording" | "screen recordings" | "screen_recording" | "screen_recordings"))
}
fn wanted(s: &Shot, c: &Chosen) -> bool {
    let dir = s.dir.trim_start_matches('/');
    // Hidden ones are a phone's own: small pictures, its trash, and what's still being written.
    if s.video && !c.videos || s.taken < c.from || s.size <= 0 || s.name.starts_with('.') || dir.split('/').any(|p| p.starts_with('.')) {
        return false;
    }
    if is_screen(dir) { c.screenshots } else { dir.split('/').next().is_some_and(|p| p.eq_ignore_ascii_case("DCIM")) }
}
pub(super) fn numbered(name: &str, n: usize) -> String {
    match name.rsplit_once('.') {
        Some((a, b)) if !a.is_empty() => format!("{a} ({n}).{b}"),
        _ => format!("{name} ({n})"),
    }
}
/// The same name, or the one with a number that a second photo of that name got.
fn same_name(stored: &str, name: &str) -> bool {
    let (base, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    stored == name || stored.strip_prefix(base).and_then(|s| s.strip_prefix(" (")).and_then(|s| s.strip_suffix(ext)).and_then(|s| s.strip_suffix(')')).is_some_and(number)
}
/// Names and sizes in each folder, of files that are whole and not in the trash.
struct There<'a>(HashMap<&'a str, Vec<(&'a str, i64)>>);
impl<'a> There<'a> {
    fn of(l: &'a meta::Library) -> Self {
        let mut all: HashMap<&str, Vec<_>> = HashMap::new();
        for f in l.files.iter().filter(|f| f.trashed.is_none() && f.src == "main" && f.missing.is_empty()) {
            all.entry(&f.folder).or_default().push((f.name.as_str(), f.size));
        }
        There(all)
    }
    fn has(&self, folder: &str, s: &Shot) -> bool {
        self.0.get(folder).is_some_and(|l| l.iter().any(|(n, size)| *size == s.size && same_name(n, &s.name)))
    }
}
fn month_folder(folder: &str, s: &Shot) -> String {
    meta::norm_path(&format!("{folder}/{}", s.month))
}

/// Camera backup goes on where the earlier app was. `c` is how that one wrote it.
pub(super) fn from_before(folder: &Path, c: &Value) -> std::io::Result<()> {
    let on = |k: &str, or: bool| c[k].as_bool().unwrap_or(or);
    let mut kept = Backup::new("camera".into(), PathBuf::new(), c["cloud"].as_str().map(meta::norm_path).filter(|f| f != "/").unwrap_or_else(|| FOLDER.into()));
    (kept.paused, kept.added) = (on("paused", false), c["added"].as_i64().filter(|a| *a > 0).unwrap_or(kept.added));
    let new = Camera { chosen: Chosen { on: true, videos: on("videos", true), screenshots: on("screenshots", false), wifi_only: on("wifiOnly", true), from: c["from"].as_i64().unwrap_or(0), kept }, ..Camera::at(folder) };
    new.write()?;
    let done: Vec<i64> = c["done"].as_array().into_iter().flatten().filter_map(Value::as_i64).collect();
    std::fs::write(folder.join(BEFORE), json!(done).to_string())
}

impl Client {
    /// What's chosen, and how it's going in the same words as folder backup.
    pub fn camera(&self) -> Value {
        let c = lock(&self.camera);
        let (n, k) = (&c.now, &c.chosen.kept);
        let v = verdict(k, n, edit::now());
        let sent = n.done + n.going.iter().map(|o| o.done.load(Relaxed)).sum::<u64>();
        let mut a = json!(c.chosen);
        for (key, value) in [
            ("folder", json!(k.folder)), ("paused", json!(k.paused)), ("busy", json!(n.running)), ("left", json!(n.left)), ("total", json!(n.total)),
            ("part", json!((n.running && n.bytes > 0).then(|| (sent as f64 / n.bytes as f64).min(1.0)))),
            ("level", json!(v.level)), ("title", json!(v.title)), ("detail", json!(v.detail)), ("fix", json!(v.fix)),
            ("finished", json!(k.finished)), ("added", json!(k.added)), ("runs", json!(k.runs)), ("stored", json!(c.stored)),
        ] {
            a[key] = value;
        }
        a.as_object_mut().map(|a| a.remove("kept"));
        a
    }

    /// Another folder is only for what's stored from now on.
    pub fn camera_set(&self, s: CameraSet) -> Res<Value> {
        {
            let mut c = lock(&self.camera);
            let was = c.chosen.on;
            let k = &mut c.chosen;
            k.on = s.on.unwrap_or(k.on);
            k.videos = s.videos.unwrap_or(k.videos);
            k.screenshots = s.screenshots.unwrap_or(k.screenshots);
            k.wifi_only = s.wifi_only.unwrap_or(k.wifi_only);
            k.from = s.from.unwrap_or(k.from);
            k.kept.paused = s.paused.unwrap_or(k.kept.paused);
            if let Some(f) = s.folder.as_deref().map(meta::norm_path).filter(|f| f != "/") {
                k.kept.folder = f;
            }
            if k.on && !was {
                // From here on it's counted how long nothing was backed up.
                (k.kept.added, k.kept.finished, k.kept.paused) = (edit::now(), None, false);
            }
            if !k.on || k.kept.paused {
                c.halt();
            }
            c.write().map_err(|e| disk(&e))?;
        }
        Ok(self.camera())
    }

    /// How many on the phone would be backed up, from any time.
    pub fn camera_count(&self, shots: &[Shot]) -> Value {
        let all = Chosen { from: 0, ..lock(&self.camera).chosen.clone() };
        json!(shots.iter().filter(|s| wanted(s, &all)).count())
    }

    /// Starts a round: what to store of everything on the phone, the newest first. Null when it's off, or there's no list to compare with yet.
    pub fn camera_plan(&self, shots: Vec<Shot>) -> Value {
        // Names already in Nimbus tell what's stored: first there must be a list.
        if !self.fresh.load(Relaxed) {
            return Value::Null;
        }
        let library = lock(&self.library);
        let mut c = lock(&self.camera);
        if !c.chosen.on || c.chosen.kept.paused {
            return Value::Null;
        }
        let folder = c.chosen.kept.folder.clone();
        let there = There::of(&library);
        let mut taken: HashSet<(String, String)> = HashSet::new();
        let (mut total, mut bytes, mut list, mut found) = (0, 0u64, vec![], false);
        c.todo.clear();
        let mut shots: Vec<Shot> = shots.into_iter().filter(|s| wanted(s, &c.chosen)).collect();
        shots.sort_by_key(|s| (s.taken, s.id));
        for s in shots {
            total += 1;
            if c.is_done(&s) {
                continue;
            }
            let to = month_folder(&folder, &s);
            if there.has(&to, &s) {
                c.done().insert(s.id, (s.size, s.taken));
                found = true;
                continue;
            }
            // Never a new version of another photo that happens to have the same name.
            let free = |name: &str| !taken.contains(&(to.clone(), name.into())) && !there.0.get(to.as_str()).is_some_and(|l| l.iter().any(|(n, _)| *n == name));
            let name = std::iter::once(s.name.clone()).chain((2..).map(|n| numbered(&s.name, n))).find(|n| free(n)).unwrap_or_default();
            taken.insert((to, name.clone()));
            bytes += s.size as u64;
            list.push(json!({ "id": s.id, "video": s.video, "name": name, "size": s.size }));
            c.todo.insert(s.id, Todo { shot: s, name });
        }
        if found {
            c.write_done();
        }
        list.reverse();
        c.now = Now { running: true, total, left: list.len(), bytes, ..Default::default() };
        c.run = Some(Run::started(edit::now()));
        json!({ "total": total, "todo": list })
    }

    /// One of them, open. `go` is false when this round shouldn't go on. Without a file it's no longer on the phone.
    pub async fn camera_store(&self, id: i64, mut u: Upload, op: &Arc<Op>) -> Res<Value> {
        let begun = {
            let mut c = lock(&self.camera);
            let next = if c.going_on() { c.todo.remove(&id) } else { None };
            if let (Some(t), Some(_)) = (&next, u.fd) {
                u.folder = month_folder(&c.chosen.kept.folder, &t.shot);
                c.now.going.push(op.clone());
            }
            next
        };
        let (Some(t), Some(_)) = (&begun, u.fd) else {
            u.let_go();
            let mut c = lock(&self.camera);
            c.now.left -= c.now.left.min(begun.is_some() as usize);
            return Ok(json!({ "go": c.going_on() }));
        };
        (u.path, u.name, u.shot, u.vault, u.replace) = (format!("{PATH}{id}").into(), t.name.clone(), Some(t.shot.taken), false, None);
        let r = Box::pin(self.upload(u, op)).await;
        let mut c = lock(&self.camera);
        c.now.going.retain(|o| !Arc::ptr_eq(o, op));
        let stopped = !c.going_on();
        match &r {
            Ok(_) => {
                c.stored += 1;
                c.now.done += t.shot.size as u64;
                c.now.left -= c.now.left.min(1);
                c.done().insert(id, (t.shot.size, t.shot.taken));
                if c.written.is_none_or(|w| w.elapsed().as_secs() >= 5) {
                    c.write_done();
                }
                if let Some(run) = &mut c.run {
                    run.up += 1;
                }
            }
            _ if stopped || op.cancelled.load(Relaxed) => {}
            Err(e) => {
                let e = e.clone();
                let away = matches!(e, Error::Offline);
                if !away && !e.signed_out() {
                    crate::about::trouble(&e.to_string(), &e.code(), "camera backup");
                }
                if let Some(run) = &mut c.run {
                    match () {
                        _ if away => run.hold = Some("Waiting for a connection".into()),
                        _ if e.signed_out() => run.error = Some(e.to_string()),
                        _ => run.failed += 1,
                    }
                }
                if away || e.signed_out() {
                    c.halt();
                }
            }
        }
        let go = c.going_on();
        match r {
            Err(e) if e.signed_out() => Err(e),
            r => Ok(json!({ "go": go, "stored": r.is_ok() })),
        }
    }

    /// The round is over; `hold` says why it couldn't go on, and `error` what's in the way.
    pub fn camera_end(&self, hold: Option<String>, error: Option<String>) -> Value {
        {
            let mut c = lock(&self.camera);
            let mut run = c.run.take().unwrap_or_else(|| Run::started(edit::now()));
            c.write_done();
            c.todo.clear();
            c.now.going.clear();
            run.hold = run.hold.or(hold);
            run.error = run.error.or(error);
            if c.now.stop && run.hold.is_none() && run.error.is_none() || c.now.left > run.failed && run.hold.is_none() && run.error.is_none() {
                run.hold = Some("Stopped before it finished".into());
            }
            (c.now.running, c.now.stop, c.now.hold, c.now.problem) = (false, false, run.hold.clone(), run.error.clone());
            let k = &mut c.chosen.kept;
            if run.fine() {
                k.finished = Some(run.at);
            }
            k.note(run, RUNS);
            let _ = c.write();
        }
        self.camera()
    }

    /// What can go from the phone: stored by camera backup, and in Nimbus right now. Both have to be so. The app looks in Telegram again
    /// before, and the phone asks before it deletes. `keep_after`: what was taken since then stays.
    pub fn camera_free(&self, shots: &[Shot], keep_after: Option<i64>) -> Value {
        let library = lock(&self.library);
        let mut c = lock(&self.camera);
        let (there, all) = (There::of(&library), c.chosen.clone());
        let list: Vec<&Shot> = if self.fresh.load(Relaxed) {
            shots.iter().filter(|s| wanted(s, &all) && keep_after.is_none_or(|t| s.taken < t) && c.is_done(s) && there.has(&month_folder(&all.kept.folder, s), s)).collect()
        } else {
            vec![]
        };
        let videos = list.iter().filter(|s| s.video).count();
        let words: Vec<String> = [(list.len() - videos, "photo"), (videos, "video")].into_iter().filter(|x| x.0 > 0).map(|(n, w)| many(n, w)).collect();
        json!({ "items": list.iter().map(|s| json!({ "id": s.id, "video": s.video, "size": s.size })).collect::<Vec<_>>(), "bytes": list.iter().map(|s| s.size).sum::<i64>(), "count": list.len(), "words": words.join(" and ") })
    }

    pub(super) fn forget_camera(&self) {
        let mut c = lock(&self.camera);
        c.halt();
        for f in [c.done_at(), c.at.with_file_name(BEFORE), c.at.clone()] {
            let _ = std::fs::remove_file(f);
        }
        *c = Camera::at(c.at.parent().unwrap_or(Path::new("")));
    }
    pub(super) fn is_camera(&self, path: &Path) -> bool {
        path.to_str().is_some_and(|p| p.starts_with(PATH)) && lock(&self.camera).chosen.on
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(name: &str, dir: &str) -> Shot {
        Shot { id: 1, name: name.into(), dir: dir.into(), size: 5, taken: 100, ..Default::default() }
    }

    #[test]
    fn takes_what_the_camera_made() {
        let c = Chosen::default();
        assert!(wanted(&shot("a.jpg", "DCIM/Camera/"), &c) && wanted(&shot("a.jpg", "/dcim/100ANDRO/"), &c));
        for (name, dir) in [("a.jpg", "Pictures/WhatsApp/"), ("a.jpg", "DCIM/.thumbnails/"), (".trashed-1-a.jpg", "DCIM/Camera/"), ("a.png", "DCIM/Screenshots/"), ("a.png", "Pictures/Screenshots/")] {
            assert!(!wanted(&shot(name, dir), &c), "{dir}{name}");
        }
        let c = Chosen { screenshots: true, videos: false, from: 50, ..c };
        assert!(wanted(&shot("a.png", "Pictures/Screenshots/"), &c) && wanted(&shot("a.png", "DCIM/Screen recordings/"), &c));
        assert!(!wanted(&Shot { video: true, ..shot("a.mp4", "DCIM/Camera/") }, &c) && !wanted(&Shot { taken: 49, ..shot("a.jpg", "DCIM/Camera/") }, &c));
    }

    #[test]
    fn knows_a_second_photo_of_one_name() {
        assert!(same_name("a.jpg", "a.jpg") && same_name("a (2).jpg", "a.jpg") && same_name("a (12)", "a"));
        for other in ["a (x).jpg", "a ().jpg", "a (2).png", "ab.jpg", "a 2.jpg"] {
            assert!(!same_name(other, "a.jpg"), "{other}");
        }
        assert_eq!((numbered("a.b.jpg", 2), numbered("a", 3)), ("a.b (2).jpg".into(), "a (3)".into()));
    }
}

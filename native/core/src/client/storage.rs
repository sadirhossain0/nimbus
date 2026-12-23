//! What takes the room: how much there is of everything, what could go, files with parts missing, and files stored twice
//! (src/ui/Insights.tsx, src/core/libraryHealth.ts).
use super::backup::{ago, many};
use super::*;

const GB: i64 = 1 << 30;

/// The same file twice: the same contents, or when that isn't known, the same name and size. Largest first; in each, the one to keep first.
fn twice(files: &[CloudFile]) -> Vec<Vec<&CloudFile>> {
    let mut by: HashMap<(String, i64), Vec<&CloudFile>> = HashMap::new();
    for f in files.iter().filter(|f| f.trashed.is_none()) {
        let same = f.hash.as_ref().filter(|h| !h.is_empty()).map_or_else(|| (f.name.to_lowercase(), f.size), |h| (h.to_lowercase(), -1));
        by.entry(same).or_default().push(f);
    }
    let mut all: Vec<Vec<&CloudFile>> = by.into_values().filter(|g| g.len() > 1).collect();
    for g in &mut all {
        // The first is the one to keep: whole, starred, with tags or a note, and then the oldest.
        g.sort_by_key(|f| (!f.missing.is_empty(), !f.fav, f.tags.is_empty(), f.note.as_ref().is_none_or(|n| n.is_empty()), f.date, f.key.clone()));
    }
    all.sort_by(|a, b| (b[0].size * b.len() as i64).cmp(&(a[0].size * a.len() as i64)).then_with(|| a[0].name.cmp(&b[0].name)));
    all
}
/// Each kind's name, and how many of them there are and their size.
fn sum<'a>(files: impl Iterator<Item = &'a CloudFile>) -> (usize, i64) {
    files.fold((0, 0), |(n, b), f| (n + 1, b + f.size))
}

impl Client {
    /// In the titles, "{}" is where the size goes: `bytes`, written the way the system does.
    pub fn storage(&self) -> Value {
        let backups = self.backups_health();
        let lib = lock(&self.library);
        let live: Vec<&CloudFile> = lib.files.iter().filter(|f| f.trashed.is_none()).collect();
        let (count, bytes) = sum(live.iter().copied());
        let mut kinds: Vec<Value> = [(Category::Photo, "Photos"), (Category::Video, "Videos"), (Category::Audio, "Music and sound"), (Category::Document, "Documents"), (Category::Archive, "Archives"), (Category::Other, "Other files")].into_iter().filter_map(|(c, name)| {
            let (n, b) = sum(live.iter().copied().filter(|f| f.category == c));
            (n > 0).then(|| json!({ "category": c, "name": name, "files": n, "bytes": b }))
        }).collect();
        let largest_first = |v: &mut Vec<Value>| v.sort_by_key(|k| std::cmp::Reverse(k["bytes"].as_i64()));
        largest_first(&mut kinds);

        let mut by: std::collections::BTreeMap<String, (usize, i64)> = Default::default();
        for f in &live {
            use chrono::TimeZone;
            if let Some(t) = chrono::Local.timestamp_millis_opt(f.date).single() {
                let m = by.entry(t.format("%Y-%m").to_string()).or_default();
                *m = (m.0 + 1, m.1 + f.size);
            }
        }
        let months: Vec<Value> = by.into_iter().rev().take(12).map(|(m, (n, b))| json!({ "month": m, "files": n, "bytes": b })).collect();

        let mut folders = described(&lib, lib.folders.iter().filter(|p| p.as_str() != "/" && meta::parent_path(p) == "/"));
        let (n, b) = sum(live.iter().copied().filter(|f| f.folder == "/"));
        if n > 0 {
            folders.push(json!({ "path": null, "name": "Not in a folder", "files": n, "bytes": b, "colour": "#8a8f98" }));
        }
        folders.retain(|f| f["bytes"].as_i64() > Some(0));
        largest_first(&mut folders);
        folders.truncate(8);

        let mut largest = live.clone();
        largest.sort_by_key(|f| std::cmp::Reverse(f.size));
        let largest: Vec<Value> = largest.into_iter().take(10).map(|f| self.shown(f)).collect();

        let same = twice(&lib.files);
        let (extra, twice) = same.iter().fold((0, 0), |(n, b), g| (n + g.len() - 1, b + g[0].size * (g.len() as i64 - 1)));
        let missing = live.iter().filter(|f| !f.missing.is_empty()).count();
        let (trash, in_trash) = sum(lib.files.iter().filter(|f| f.trashed.is_some()));
        let (big, in_big) = sum(live.iter().copied().filter(|f| f.category == Category::Video && f.size >= GB));
        let (old, in_old) = sum(lib.versions.iter());
        let s = |n: usize| if n == 1 { "" } else { "s" };
        let mut tips = vec![];
        let mut tip = |on: bool, id: &str, title: String, about: String, bytes: i64| if on { tips.push(json!({ "id": id, "title": title, "about": about, "bytes": bytes })) };
        tip(missing > 0, "missing", format!("{} missing parts", if missing == 1 { "1 file is".into() } else { format!("{missing} files are") }), "Upload the originals again to repair them.".into(), 0);
        tip(extra > 0, "duplicates", format!("{} use {{}}", if extra == 1 { "1 extra copy".into() } else { format!("{extra} extra copies") }), "Look through them and delete the ones you don't need.".into(), twice);
        tip(trash > 0, "trash", "The trash has {}".into(), format!("{} waiting to be deleted for good.", many(trash, "file")), in_trash);
        tip(old > 0, "versions", "Earlier versions use {}".into(), format!("{old} earlier version{} of files that were replaced or edited.", s(old)), in_old);
        tip(big > 0, "videos", format!("{big} video{} over 1 GB", s(big)), "{} in total. See which ones you still need.".into(), in_big);

        let files = match (missing, extra) {
            (1.., _) => json!({ "tone": "bad", "title": format!("{} {} missing parts", many(missing, "file"), if missing == 1 { "is" } else { "are" }), "about": "Upload the originals again to repair them.", "open": "missing" }),
            (_, 1..) => json!({ "tone": "warn", "title": "Every file is complete", "about": format!("{} could go.", if extra == 1 { "1 extra copy".into() } else { format!("{extra} extra copies") }), "open": "duplicates" }),
            _ => json!({ "tone": "ok", "title": "Every file is complete", "about": "No missing parts, and nothing is stored twice.", "open": null }),
        };
        let telegram = if self.fresh.load(Relaxed) {
            let at = ago(self.checked.load(Relaxed) as i64, edit::now());
            json!({ "tone": "ok", "title": "Connected to Telegram", "about": format!("The list of files was checked {at}."), "open": null })
        } else {
            json!({ "tone": "warn", "title": "Showing the list from last time", "about": "Telegram hasn't answered since Nimbus started.", "open": null })
        };
        let health: Vec<Value> = [Some(("telegram", telegram)), backups.map(|b| ("backups", b)), Some(("files", files))].into_iter().flatten().map(|(id, mut v)| { v["id"] = json!(id); v }).collect();
        json!({ "files": count, "bytes": bytes, "kinds": kinds, "months": months, "folders": folders, "largest": largest, "tips": tips, "health": health })
    }

    /// The worst of all backups in one line; null without any.
    fn backups_health(&self) -> Option<Value> {
        let (mut all, camera) = (self.backups()["list"].take(), self.camera());
        let all = all.as_array_mut()?;
        if camera["on"] == true {
            all.insert(0, camera);
        }
        if all.is_empty() {
            return None;
        }
        let name = |b: &Value| b["name"].as_str().unwrap_or("Camera backup").to_string();
        let worst = [(&["problem", "stopped"][..], "bad"), (&["behind", "paused"], "warn"), (&["busy", "waiting"], "busy")].into_iter().find_map(|(levels, tone)| {
            let these: Vec<&Value> = all.iter().filter(|b| levels.iter().any(|l| b["level"] == *l)).collect();
            let first = these.first()?;
            let more = if these.len() > 1 { format!(" (and {} more)", these.len() - 1) } else { String::new() };
            Some(json!({ "tone": tone, "title": format!("{}: {}{more}", name(first), first["title"].as_str().unwrap_or_default()), "about": first["fix"].as_str().or(first["detail"].as_str()).unwrap_or_default(), "open": "backups" }))
        });
        Some(worst.unwrap_or_else(|| json!({ "tone": "ok", "title": if all.len() == 1 { format!("{} is up to date", name(&all[0])) } else { format!("All {} backups are up to date", all.len()) }, "about": "", "open": "backups" })))
    }

    /// Files stored more than once. The first of each is the one to keep.
    pub fn duplicates(&self) -> Value {
        let lib = lock(&self.library);
        let all = twice(&lib.files);
        let bytes: i64 = all.iter().map(|g| g[0].size * (g.len() as i64 - 1)).sum();
        json!({ "bytes": bytes, "extra": all.iter().map(|g| g.len() - 1).sum::<usize>(), "groups": all.iter().map(|g| json!({ "bytes": g[0].size, "files": g.iter().map(|f| self.shown(f)).collect::<Vec<_>>() })).collect::<Vec<_>>() })
    }

    /// Every earlier version, of every file.
    pub async fn delete_versions(&self, op: &Op) -> Res<Value> {
        let all = lock(&self.library).versions.clone();
        self.remove_all(&all, op).await.map(|()| json!({ "files": all.len() }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(key: &str, name: &str, size: i64, hash: &str, date: i64, fav: bool) -> CloudFile {
        serde_json::from_value(json!({ "key": key, "src": "main", "name": name, "size": size, "mime": "", "category": "other", "folder": "/", "date": date, "hash": hash, "fav": fav, "tags": [], "parts": [], "part_count": 1, "partCount": 1, "missing": [] })).unwrap()
    }
    #[test]
    fn finds_what_is_stored_twice() {
        let all = [file("1", "a.txt", 5, "", 9, false), file("2", "A.TXT", 5, "", 3, false), file("3", "b", 50, "ff", 1, false), file("4", "c", 50, "FF", 2, true), file("5", "a.txt", 6, "", 1, false), file("6", "d", 50, "ee", 1, false)];
        let keys: Vec<Vec<&str>> = twice(&all).iter().map(|g| g.iter().map(|f| f.key.as_str()).collect()).collect();
        assert_eq!(keys, [["4", "3"], ["2", "1"]]);
    }
}

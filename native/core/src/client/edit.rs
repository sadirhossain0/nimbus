//! Changes to stored files, written the way the current app does (src/core/library.ts), so both keep reading
//! each other's. Every change starts from what Telegram has now: the list on this device can be from yesterday,
//! and writing that back would undo what was changed on another device since.
use super::*;
use crate::config::META_TAG;
use crate::js;
use std::collections::HashSet;

/// Telegram's limit for a caption is 1024 characters; the details get this much (CAPTION_META_MAX in src/core/meta.ts).
pub(super) const DETAILS_MAX: usize = 1000;
const MAX_TAGS: usize = 10;
const MAX_NOTE: usize = 300;
/// Messages asked for or deleted in one request.
const PAGE: usize = 100;
/// Earlier versions kept of a file.
const VERSIONS: usize = 10;

/// Details to set, or with None to take out.
type Patch<'a> = &'a [(&'a str, Option<Value>)];
pub(super) type Key = (String, i64);

pub(super) fn key_of(i: &RawItem) -> Key {
    (i.src.clone(), i.id)
}
fn parts_of(f: &CloudFile) -> impl Iterator<Item = &RawItem> {
    f.parts.iter().chain(f.extra_parts.iter().flatten())
}
fn is_folder_marker(i: &RawItem) -> bool {
    i.folder_marker && i.meta.as_ref().is_some_and(|m| m.get("k").and_then(Value::as_str) == Some("folder"))
}
fn path_of(i: &RawItem) -> String {
    meta::norm_path(i.meta.as_ref().and_then(|m| m.get("p")).and_then(Value::as_str).unwrap_or("/"))
}
pub(super) fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}
fn too_much() -> Error {
    other("Too much text: shorten the note or remove some tags (Telegram captions are limited to 1024 characters).")
}
fn gone() -> Error {
    other("This file no longer exists in Telegram.")
}

fn details_now(f: &CloudFile, now: &RawItem) -> Meta {
    now.meta.clone().unwrap_or_else(|| [("v".to_string(), json!(1)), ("p".to_string(), json!(f.folder))].into_iter().collect())
}
/// The details of one stored message after a change. The same steps as `writeMeta` in the current app.
pub fn patched(f: &CloudFile, now: &RawItem, patch: Patch) -> Res<Meta> {
    let mut m = details_now(f, now);
    for (k, v) in patch {
        match v {
            Some(v) => drop(m.insert((*k).into(), v.clone())),
            None => drop(m.shift_remove(*k)),
        }
    }
    rounded_off(f, now, m)
}
/// What every change ends with: a name that isn't the stored one is kept, and it fits.
fn rounded_off(f: &CloudFile, now: &RawItem, mut m: Meta) -> Res<Meta> {
    if f.part_count == 1 && !js::truthy(m.get("n")) && f.name != now.name {
        m.insert("n".into(), json!(f.name));
    }
    let p = meta::norm_path(m.get("p").and_then(Value::as_str).unwrap_or("/"));
    m.insert("p".into(), json!(p));
    if js::len(META_TAG) + js::len(&json!(m).to_string()) > DETAILS_MAX {
        return Err(too_much());
    }
    Ok(m)
}
fn shown_name(m: &Meta, now: &RawItem) -> String {
    m.get("n").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or(&now.name).into()
}

/// As in the current app (src/core/search.ts, normTag).
pub fn norm_tag(t: &str) -> String {
    let t = js::trim(t).trim_start_matches('#');
    let mut out = String::new();
    let mut gap = false;
    for c in t.chars() {
        if c == ',' || c.is_whitespace() {
            gap = true;
            continue;
        }
        if std::mem::take(&mut gap) {
            out.push('-');
        }
        out.push(c);
    }
    if gap {
        out.push('-');
    }
    js::head(&out.to_lowercase(), 24)
}
fn clean_tags(tags: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.into_iter().map(|t| norm_tag(&t)).filter(|t| !t.is_empty() && seen.insert(t.clone())).take(MAX_TAGS).collect()
}

/// A folder's name as part of a path.
fn folder_name(name: &str) -> Res<String> {
    let n = js::trim(&name.replace('/', "-")).to_string();
    if n.is_empty() { Err(other("Type a name for the folder.")) } else { Ok(n) }
}
fn join(folder: &str, name: &str) -> String {
    meta::norm_path(&format!("{folder}/{name}"))
}

/// How to name many files at once (src/ui/RenameMany.tsx). Endings stay.
#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Naming {
    /// "Lisbon 01", "Lisbon 02"… in order of when they were taken, or of their names now.
    Number { text: String, #[serde(default = "one")] start: u32, #[serde(default)] by_name: bool },
    Replace { find: String, with: String },
    Add { text: String, #[serde(default)] before: bool },
}
fn one() -> u32 {
    1
}
fn split(name: &str) -> (&str, &str) {
    let e = meta::ext_of(name).len();
    if e > 0 && name.len() > e + 1 { name.split_at(name.len() - e - 1) } else { (name, "") }
}
/// Every place `find` is in, capitals alike, replaced.
fn replace_any_case(text: &str, find: &str, with: &str) -> String {
    let find: Vec<String> = find.chars().map(|c| c.to_lowercase().collect()).collect();
    let chars: Vec<char> = text.chars().collect();
    let (mut out, mut i) = (String::new(), 0);
    while i < chars.len() {
        if chars.len() - i >= find.len() && find.iter().zip(&chars[i..]).all(|(f, c)| c.to_lowercase().eq(f.chars())) {
            out += with;
            i += find.len();
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}
fn new_names(files: &[CloudFile], how: &Naming) -> Vec<String> {
    match how {
        Naming::Number { text, start, by_name } => {
            let mut order: Vec<usize> = (0..files.len()).collect();
            if *by_name { order.sort_by(|a, b| meta::natural(&files[*a].name, &files[*b].name)) } else { order.sort_by_key(|i| when(&files[*i])) }
            let digits = (*start as usize + files.len()).saturating_sub(1).to_string().len();
            let text = Some(js::trim(text)).filter(|t| !t.is_empty()).unwrap_or("File");
            let mut out = vec![String::new(); files.len()];
            for (n, i) in order.into_iter().enumerate() {
                out[i] = format!("{text} {:0digits$}{}", *start as usize + n, split(&files[i].name).1);
            }
            out
        }
        Naming::Replace { find, with } => files.iter().map(|f| {
            let (stem, ext) = split(&f.name);
            if find.is_empty() { f.name.clone() } else { replace_any_case(stem, find, with) + ext }
        }).collect(),
        Naming::Add { text, before } => files.iter().map(|f| {
            let (stem, ext) = split(&f.name);
            if *before { format!("{text}{stem}{ext}") } else { format!("{stem}{text}{ext}") }
        }).collect(),
    }
}

impl Client {
    pub(super) fn files(&self, keys: &[String]) -> Res<Vec<CloudFile>> {
        let lib = lock(&self.library);
        let by_key: HashMap<&str, &CloudFile> = lib.files.iter().map(|f| (f.key.as_str(), f)).collect();
        keys.iter().map(|k| by_key.get(k.as_str()).map(|f| (*f).clone()).ok_or_else(gone)).collect()
    }

    /// Puts what was changed in the list, also when a refresh that began before is still reading.
    pub(super) fn put(&self, changed: Vec<RawItem>, removed: Vec<Key>) {
        if changed.is_empty() && removed.is_empty() {
            return;
        }
        {
            let mut since = lock(&self.since);
            let mut items = lock(&self.items);
            for x in changed.iter().map(|c| Change::Now(c.clone())).chain(removed.iter().cloned().map(Change::Gone)) {
                since.push(x);
            }
            apply(&mut items, changed.into_iter().map(Change::Now).chain(removed.into_iter().map(Change::Gone)));
        }
        self.sort();
        self.keep_list();
    }

    /// Asks again after the wait Telegram wants between many changes, unless that's long.
    pub(super) async fn patient<T, F: Future<Output = Res<T>>>(&self, op: &Op, ask: impl Fn() -> F) -> Res<T> {
        for _ in 0..20 {
            match ask().await {
                Err(Error::Telegram { name, value: Some(s), .. }) if name.starts_with("FLOOD") && s <= 60 => {
                    crate::pace::asked_to_wait(u64::from(s) + 1);
                    op.or_cancelled(async { tokio::time::sleep(std::time::Duration::from_secs(u64::from(s) + 1)).await; Ok(()) }).await?;
                }
                x => return x,
            }
        }
        ask().await
    }

    /// The messages as Telegram has them now. Ones that are gone aren't in the answer.
    async fn now(&self, op: &Op, wanted: impl Iterator<Item = &RawItem>) -> Res<HashMap<Key, RawItem>> {
        let mut by_src: HashMap<String, Vec<i64>> = HashMap::new();
        for i in wanted {
            by_src.entry(i.src.clone()).or_default().push(i.id);
        }
        let mut out = HashMap::new();
        for (src, ids) in by_src {
            for some in ids.chunks(PAGE) {
                for i in self.patient(op, || self.tg.fresh_many(&src, some)).await? {
                    out.insert(key_of(&i), i);
                }
            }
        }
        Ok(out)
    }

    /// Sets the same details on every message of these files.
    pub(super) async fn each<'a>(&'a self, files: &'a [CloudFile], op: &'a Op, change: impl Fn(&CloudFile) -> Vec<(&'static str, Option<Value>)>) -> Res<()> {
        self.write_each(files, op, |f, _, now| {
            let patch = change(f);
            if vault::sealed(f) {
                return Ok(vault::resealed(&*self.open_vault()?, f, now, &patch)?.map(|m| (String::new(), m)));
            }
            let m = patched(f, now, &patch)?;
            Ok(Some((shown_name(&m, now), m)))
        }).await
    }
    /// Changes any of the details, message by message. `change` answers whether to write this one.
    pub(super) async fn rewrite_each(&self, files: &[CloudFile], op: &Op, change: impl Fn(&CloudFile, usize, &mut Meta) -> bool) -> Res<()> {
        self.write_each(files, op, |f, part, now| {
            let mut m = details_now(f, now);
            if !change(f, part, &mut m) {
                return Ok(None);
            }
            let m = rounded_off(f, now, m)?;
            Ok(Some((shown_name(&m, now), m)))
        }).await
    }
    /// Goes through files a hundred at a time with their newest details. What was done before a problem or a
    /// stop stays done, and shows.
    async fn write_each(&self, files: &[CloudFile], op: &Op, make: impl Fn(&CloudFile, usize, &RawItem) -> Res<Option<(String, Meta)>>) -> Res<()> {
        let _one = self.editing.lock().await;
        op.total.store(files.len() as u64, Relaxed);
        let mut changed = vec![];
        let work = async {
            for some in files.chunks(PAGE) {
                let fresh = self.now(op, some.iter().flat_map(parts_of)).await?;
                for f in some {
                    for (i, p) in parts_of(f).enumerate() {
                        if op.cancelled.load(Relaxed) {
                            return Err(cancelled());
                        }
                        let now = fresh.get(&key_of(p)).ok_or_else(gone)?;
                        let Some((name, m)) = make(f, i, now)? else { continue };
                        if now.meta.as_ref() != Some(&m) {
                            self.patient(op, || self.tg.update_meta(&now.src, now.id, &name, &m)).await?;
                        }
                        changed.push(RawItem { meta: Some(m), ..now.clone() });
                    }
                    op.done.fetch_add(1, Relaxed);
                }
            }
            Ok(())
        };
        let r = work.await;
        self.put(changed, vec![]);
        r
    }

    pub async fn move_files(&self, keys: &[String], folder: &str, op: &Op) -> Res<Value> {
        let to = meta::norm_path(folder);
        let shared = self.in_spaces(keys);
        if shared.is_some() || spaces::split(&to).is_some() {
            return self.space_move(shared.unwrap_or_default(), &to, op).await;
        }
        let files: Vec<_> = self.files(keys)?.into_iter().filter(|f| f.folder != to).collect();
        self.each(&files, op, |_| vec![("p", Some(json!(to)))]).await.map(|()| Value::Null)
    }

    pub async fn rename(&self, key: &str, name: &str) -> Res<Value> {
        let name = js::trim(name);
        if name.is_empty() {
            return Err(other("Type a name for the file."));
        }
        if let Some(f) = self.space_file(key) {
            self.space_rename(&f, name).await?;
            self.renamed(&f, name);
            return Ok(Value::Null);
        }
        let files = self.any_files(&[key.to_string()])?;
        self.each(&files, &Op::default(), |_| vec![("n", Some(json!(name)))]).await?;
        self.renamed(&files[0], name);
        Ok(Value::Null)
    }
    /// Fetched before: it opens at once under its new name too.
    fn renamed(&self, f: &CloudFile, name: &str) {
        let at = self.room(f);
        let _ = std::fs::rename(at.join(safe_name(&f.name)), at.join(safe_name(name)));
    }

    /// The names many files would get, and what's wrong with any; with `go` they get them.
    pub async fn rename_many(&self, keys: &[String], how: &Naming, go: bool, op: &Op) -> Res<Value> {
        let files = self.files(keys)?;
        let names = new_names(&files, how);
        let place = |f: &CloudFile, n: &str| (f.folder.clone(), n.to_lowercase());
        let mut taken: HashMap<(String, String), usize> = HashMap::new();
        for (f, n) in files.iter().zip(&names) {
            *taken.entry(place(f, n)).or_default() += 1;
        }
        let chosen: HashSet<&str> = files.iter().map(|f| f.key.as_str()).collect();
        let there: HashSet<(String, String)> = lock(&self.library).files.iter().filter(|f| f.trashed.is_none() && !chosen.contains(f.key.as_str())).map(|f| place(f, &f.name)).collect();
        let problem = files.iter().zip(&names).find_map(|(f, n)| {
            if js::trim(n).is_empty() || n.contains(['/', '\\']) {
                Some("That isn't a valid name.")
            } else if taken[&place(f, n)] > 1 {
                Some("Two files would get the same name.")
            } else if there.contains(&place(f, n)) {
                Some("A file with one of these names is already in the folder.")
            } else {
                None
            }
        });
        let changes = files.iter().zip(&names).filter(|(f, n)| f.name != **n).count();
        if go {
            if let Some(p) = problem {
                return Err(other(p));
            }
            let by_key: HashMap<&str, &String> = files.iter().map(|f| f.key.as_str()).zip(&names).collect();
            let some: Vec<_> = files.iter().filter(|f| f.name != *by_key[f.key.as_str()]).cloned().collect();
            self.each(&some, op, |f| vec![("n", Some(json!(js::trim(by_key[f.key.as_str()]))))]).await?;
            for f in &some {
                self.renamed(f, js::trim(by_key[f.key.as_str()]));
            }
        }
        Ok(json!({ "names": files.iter().zip(&names).map(|(f, n)| json!({ "from": f.name, "to": n })).collect::<Vec<_>>(), "changes": changes, "problem": problem }))
    }

    pub async fn favorite(&self, keys: &[String], on: bool, op: &Op) -> Res<Value> {
        let files: Vec<_> = self.any_files(keys)?.into_iter().filter(|f| f.fav != on).collect();
        self.each(&files, op, |_| vec![("f", on.then(|| json!(1)))]).await.map(|()| Value::Null)
    }

    /// With a note: this is all of one file's tags and its note. Without: tags to add to each.
    pub async fn tag(&self, keys: &[String], tags: Vec<String>, note: Option<&str>, op: &Op) -> Res<Value> {
        let files = self.any_files(keys)?;
        let tags = clean_tags(tags);
        match note {
            Some(n) => {
                let n = js::head(js::trim(n), MAX_NOTE);
                self.each(&files, op, |_| vec![("tg", (!tags.is_empty()).then(|| json!(tags))), ("nt", (!n.is_empty()).then(|| json!(n)))]).await?;
            }
            None => {
                let all = |f: &CloudFile| clean_tags(f.tags.iter().cloned().chain(tags.iter().cloned()));
                let files: Vec<_> = files.into_iter().filter(|f| all(f) != f.tags).collect();
                self.each(&files, op, |f| vec![("tg", Some(json!(all(f))))]).await?;
            }
        }
        Ok(Value::Null)
    }

    pub async fn trash(&self, keys: &[String], op: &Op) -> Res<Value> {
        let files = self.files(keys)?;
        let at = now();
        self.each(&files, op, |_| vec![("x", Some(json!(at)))]).await.map(|()| Value::Null)
    }

    /// Out of the trash, with the empty folders `delete_folder` took away.
    pub async fn restore(&self, keys: &[String], folders: &[String], op: &Op) -> Res<Value> {
        let files = self.files(keys)?;
        self.each(&files, op, |_| vec![("x", None)]).await?;
        for p in folders {
            let there = lock(&self.library).folders.iter().any(|f| f == p);
            if !there {
                self.mark(p).await?;
            }
        }
        Ok(Value::Null)
    }

    /// Deletes files that are in the trash from Telegram, for good, with their earlier versions.
    pub async fn delete_forever(&self, keys: Option<&[String]>, op: &Op) -> Res<Value> {
        if let Some(files) = keys.and_then(|k| self.in_spaces(k)) {
            return self.space_remove(&files, op).await;
        }
        let mut files = match keys {
            Some(k) => self.files(k)?,
            None => lock(&self.library).files.iter().filter(|f| f.trashed.is_some()).cloned().collect(),
        };
        if files.iter().any(|f| f.trashed.is_none()) {
            return Err(other("Only files in the trash can be deleted for good."));
        }
        let _one = self.editing.lock().await;
        op.total.store(files.len() as u64, Relaxed);
        // Taken out of the trash on another device since this one looked: it stays.
        let fresh = self.now(op, files.iter().flat_map(parts_of)).await?;
        files.retain(|f| parts_of(f).all(|p| fresh.get(&key_of(p)).is_none_or(|n| n.meta.as_ref().is_some_and(|m| js::truthy(m.get("x"))))));
        let going: HashSet<&str> = files.iter().map(|f| f.key.as_str()).collect();
        let lines: HashSet<&str> = files.iter().filter_map(|f| f.lineage.as_deref()).filter(|l| !l.is_empty()).collect();
        let older: Vec<CloudFile> = {
            let lib = lock(&self.library);
            let keep: HashSet<&str> = lib.files.iter().filter(|f| !going.contains(f.key.as_str())).filter_map(|f| f.lineage.as_deref()).collect();
            lib.versions.iter().filter(|v| v.lineage.as_deref().is_some_and(|l| lines.contains(l) && !keep.contains(l))).cloned().collect()
        };
        let mut removed: Vec<Key> = vec![];
        let mut result = Ok(Value::Null);
        // A file and everything of it at a time: a stop never leaves half of one.
        for some in files.chunks(PAGE).chain(older.chunks(PAGE)) {
            if op.cancelled.load(Relaxed) {
                result = Err(cancelled());
                break;
            }
            let keys: Vec<Key> = some.iter().flat_map(parts_of).map(key_of).collect();
            if let Err(e) = self.erase(&keys, op).await {
                result = Err(e);
                break;
            }
            for f in some {
                self.unkeep(f);
            }
            op.done.fetch_add(some.len() as u64, Relaxed);
            removed.extend(keys);
        }
        self.put(vec![], removed);
        result
    }
    pub(super) async fn erase(&self, keys: &[Key], op: &Op) -> Res<()> {
        for src in ["main", "saved"] {
            let ids: Vec<i64> = keys.iter().filter(|k| k.0 == src).map(|k| k.1).collect();
            for some in ids.chunks(PAGE) {
                self.patient(op, || self.tg.remove(src, some)).await?;
            }
        }
        Ok(())
    }

    // ---- earlier versions ------------------------------------------------------------------------

    /// `older` was replaced by `newer`: it's kept as an earlier version, the ten newest of them.
    pub(super) async fn keep_as_version(&self, older: &str, newer: &str) -> Res<()> {
        let files = self.files(&[older.to_string(), newer.to_string()])?;
        let (old, new) = (&files[0], &files[1]);
        let line = old.lineage.clone().or(new.lineage.clone()).unwrap_or_else(|| hex(&crate::telegram::random::<5>()));
        // The new one goes on with the old one's favorite, tags and note.
        let mut carry = vec![("vl", Some(json!(line)))];
        if old.fav && !new.fav {
            carry.push(("f", Some(json!(1))));
        }
        if !old.tags.is_empty() && new.tags.is_empty() {
            carry.push(("tg", Some(json!(old.tags))));
        }
        if let (Some(n), None) = (&old.note, &new.note) {
            carry.push(("nt", Some(json!(n))));
        }
        let op = Op::default();
        self.each(&files[1..], &op, |_| carry.clone()).await?;
        let at = now();
        self.each(&files[..1], &op, |_| vec![("vl", Some(json!(line))), ("vo", Some(json!(at)))]).await?;
        let mut all = self.versions_of(&line);
        if all.len() > VERSIONS {
            let _ = self.remove_all(&all.split_off(VERSIONS), &op).await;
        }
        Ok(())
    }
    /// Newest first.
    fn versions_of(&self, line: &str) -> Vec<CloudFile> {
        let mut v: Vec<CloudFile> = lock(&self.library).versions.iter().filter(|v| v.lineage.as_deref() == Some(line)).cloned().collect();
        v.sort_by_key(|v| std::cmp::Reverse(v.old));
        v
    }
    pub(super) async fn remove_all(&self, files: &[CloudFile], op: &Op) -> Res<()> {
        let _one = self.editing.lock().await;
        let keys: Vec<Key> = files.iter().flat_map(parts_of).map(key_of).collect();
        self.erase(&keys, op).await?;
        for f in files {
            self.unkeep(f);
        }
        self.put(vec![], keys);
        Ok(())
    }
    fn unkeep(&self, f: &CloudFile) {
        let _ = std::fs::remove_file(self.cache.join(PICTURES).join(plain(&f.key)));
        let _ = std::fs::remove_dir_all(self.room(f));
    }

    /// Everything there is to know about a file, with its earlier versions.
    pub fn details(&self, key: &str) -> Res<Value> {
        let f = self.file(key)?;
        let mut v = self.shown(&f);
        let m = f.media.as_ref();
        let size = |k: &str| m.and_then(|m| m[k].as_i64()).filter(|n| *n > 0);
        let turned = matches!(f.rot, Some(90 | 270));
        let (w, h) = if turned { (size("h"), size("w")) } else { (size("w"), size("h")) };
        for (k, x) in [("uploaded", json!(f.date)), ("taken", json!(f.taken)), ("width", json!(w)), ("height", json!(h)), ("place", json!(f.geo)), ("parts", json!(f.part_count)), ("missing", json!(f.missing.len())), ("hash", json!(f.hash)), ("from", json!(f.from))] {
            v[k] = x;
        }
        v["who"] = self.who(key);
        v["versions"] = json!(f.lineage.as_deref().filter(|l| !l.is_empty() && f.old.is_none()).map(|l| self.versions_of(l)).unwrap_or_default().iter().map(|o| json!({ "key": o.key, "size": o.size, "uploaded": o.date, "replaced": o.old })).collect::<Vec<_>>());
        Ok(v)
    }

    /// Makes an earlier version the current one again. The current one becomes an earlier version.
    pub async fn restore_version(&self, key: &str) -> Res<Value> {
        let (old, new) = {
            let lib = lock(&self.library);
            let old = lib.versions.iter().find(|v| v.key == key).ok_or_else(gone)?;
            let new = lib.files.iter().find(|f| f.lineage.is_some() && f.lineage == old.lineage).ok_or_else(gone)?;
            (old.clone(), new.clone())
        };
        let (line, op) = (old.lineage.clone(), Op::default());
        // The current one first: stopped in between, the newest earlier version shows, so nothing is lost.
        let at = now();
        self.each(std::slice::from_ref(&new), &op, |_| vec![("vl", Some(json!(line))), ("vo", Some(json!(at)))]).await?;
        self.each(std::slice::from_ref(&old), &op, |_| vec![("vl", Some(json!(line))), ("vo", None), ("p", Some(json!(new.folder))), ("n", Some(json!(new.name))), ("x", None)]).await?;
        Ok(json!({ "key": old.key }))
    }
    pub async fn delete_version(&self, key: &str) -> Res<Value> {
        let v = lock(&self.library).versions.iter().find(|v| v.key == key).cloned().ok_or_else(gone)?;
        self.remove_all(&[v], &Op::default()).await.map(|()| Value::Null)
    }

    pub async fn copy_files(&self, keys: &[String], folder: &str, op: &Op) -> Res<Value> {
        if let Some(files) = self.in_spaces(keys) {
            return self.space_take(files, folder, op).await;
        }
        if spaces::split(folder).is_some() {
            let files = keys.iter().map(|k| self.file(k)).collect::<Res<_>>()?;
            return self.space_add(files, folder, op).await;
        }
        let files = self.files(keys)?;
        if files.iter().any(|f| !f.missing.is_empty()) {
            return Err(other("Parts of this file are missing in Telegram, so it can't be copied."));
        }
        let _one = self.editing.lock().await;
        op.total.store(files.len() as u64, Relaxed);
        let mut added = vec![];
        let work = async {
            for some in files.chunks(PAGE) {
                let fresh = self.now(op, some.iter().flat_map(|f| f.parts.iter())).await?;
                for f in some {
                    if op.cancelled.load(Relaxed) {
                        return Err(cancelled());
                    }
                    let group = (f.part_count > 1).then(|| json!(hex(&crate::telegram::random::<5>())));
                    let mut mine: Vec<RawItem> = vec![];
                    let mut problem = None;
                    for p in &f.parts {
                        match self.copy_part(f, fresh.get(&key_of(p)), folder, group.as_ref(), op).await {
                            Ok(i) => mine.push(i),
                            Err(e) => {
                                problem = Some(e);
                                break;
                            }
                        }
                    }
                    if let Some(e) = problem {
                        // Some parts of a copy are no copy.
                        let _ = self.erase(&mine.iter().map(key_of).collect::<Vec<_>>(), op).await;
                        return Err(e);
                    }
                    added.append(&mut mine);
                    op.done.fetch_add(1, Relaxed);
                }
            }
            Ok(Value::Null)
        };
        let r = work.await;
        self.put(added, vec![]);
        r
    }
    async fn copy_part(&self, f: &CloudFile, now: Option<&RawItem>, folder: &str, group: Option<&Value>, op: &Op) -> Res<RawItem> {
        let now = now.ok_or_else(gone)?;
        // A copy is a file of its own: not in the trash, not an earlier version of the other, and not the same
        // file sent through an upload link stored twice (which would hide it).
        let mut patch = vec![("p", Some(json!(folder))), ("x", None), ("vl", None), ("vo", None), ("ul", None)];
        if let Some(g) = group {
            patch.push(("g", Some(g.clone())));
        }
        let m = patched(f, now, &patch)?;
        let made = self.patient(op, || self.tg.copy(&now.src, now.id)).await?;
        let name = shown_name(&m, now);
        match self.patient(op, || self.tg.update_meta(&made.src, made.id, &name, &m)).await {
            Ok(()) => Ok(RawItem { meta: Some(m), ..made }),
            Err(e) => {
                let _ = self.erase(&[key_of(&made)], op).await;
                Err(e)
            }
        }
    }

    // ---- folders: only paths in files' details, and a message for each empty one ------------------

    async fn mark(&self, path: &str) -> Res<()> {
        let m: Meta = [("v", json!(1)), ("k", json!("folder")), ("p", json!(path))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        let op = Op::default();
        let item = self.patient(&op, || self.tg.add_marker(&m)).await?;
        self.put(vec![item], vec![]);
        Ok(())
    }
    fn not_there_yet(&self, path: &str) -> Res<()> {
        if lock(&self.library).folders.iter().any(|f| f == path) { Err(other("There's already a folder with that name here.")) } else { Ok(()) }
    }

    pub async fn new_folder(&self, folder: &str, name: &str) -> Res<Value> {
        if spaces::split(folder).is_some() {
            return self.space_folder(folder, name);
        }
        let path = join(folder, &folder_name(name)?);
        let _one = self.editing.lock().await;
        self.not_there_yet(&path)?;
        self.mark(&path).await?;
        Ok(json!({ "path": path }))
    }

    fn inside(&self, path: &str) -> (Vec<CloudFile>, Vec<RawItem>) {
        let files = lock(&self.library).files.iter().filter(|f| under(&f.folder, path)).cloned().collect();
        let marks = lock(&self.items).iter().filter(|i| is_folder_marker(i) && under(&path_of(i), path)).cloned().collect();
        (files, marks)
    }

    pub async fn rename_folder(&self, path: &str, name: &str, op: &Op) -> Res<Value> {
        let from = meta::norm_path(path);
        if from == "/" {
            return Err(other("This folder can't be renamed."));
        }
        let to = join(&meta::parent_path(&from), &folder_name(name)?);
        if to == from {
            return Ok(json!({ "path": to }));
        }
        self.not_there_yet(&to)?;
        // Asked first: with the list out of reach, nothing is moved.
        let albums = self.has_albums(&from).await?;
        let moved = |p: &str| format!("{to}{}", &p[from.len()..]);
        let (files, marks) = self.inside(&from);
        self.each(&files, op, |f| vec![("p", Some(json!(moved(&f.folder))))]).await?;
        // Empty folders inside keep being there: the current app loses those.
        let mut changed = vec![];
        let mut problem = None;
        for i in marks {
            let mut m = i.meta.clone().unwrap_or_default();
            m.insert("p".into(), json!(moved(&path_of(&i))));
            match self.patient(op, || self.tg.update_meta(&i.src, i.id, "", &m)).await {
                Ok(()) => changed.push(RawItem { meta: Some(m), ..i }),
                Err(e) => {
                    problem = Some(e);
                    break;
                }
            }
        }
        let marked = changed.iter().any(|i| path_of(i) == to);
        self.put(changed, vec![]);
        match problem {
            Some(e) => return Err(e),
            None if !marked => self.mark(&to).await?,
            None => {}
        }
        self.links_follow(&from, &to).await?;
        if albums {
            self.albums_follow(&from, &to).await?;
        }
        Ok(json!({ "path": to }))
    }

    /// Its files go to the trash. The answer is what `restore` needs to bring it all back.
    pub async fn delete_folder(&self, path: &str, op: &Op) -> Res<Value> {
        let path = meta::norm_path(path);
        if path == "/" {
            return Err(other("This folder can't be deleted."));
        }
        // First, so nobody sends more into it. An album stays: it has copies.
        self.links_drop(&path).await?;
        let (mut files, marks) = self.inside(&path);
        files.retain(|f| f.trashed.is_none());
        let at = now();
        self.each(&files, op, |_| vec![("x", Some(json!(at)))]).await?;
        let folders: Vec<String> = marks.iter().map(path_of).collect();
        let keys: Vec<Key> = marks.iter().map(key_of).collect();
        self.erase(&keys, op).await?;
        self.put(vec![], keys);
        Ok(json!({ "keys": files.iter().map(|f| &f.key).collect::<Vec<_>>(), "folders": folders }))
    }
}

/// Something that changed while a refresh may have been reading.
pub(super) enum Change {
    Now(RawItem),
    Gone(Key),
}
pub(super) fn apply(items: &mut Vec<RawItem>, changes: impl Iterator<Item = Change>) {
    let mut last: HashMap<Key, Option<RawItem>> = HashMap::new();
    let mut order = vec![];
    for c in changes {
        let (k, v) = match c {
            Change::Now(i) => (key_of(&i), Some(i)),
            Change::Gone(k) => (k, None),
        };
        if last.insert(k.clone(), v).is_none() {
            order.push(k);
        }
    }
    items.retain_mut(|i| match last.get_mut(&key_of(i)) {
        Some(Some(_)) => {
            *i = last.remove(&key_of(i)).flatten().expect("just seen");
            true
        }
        Some(None) => false,
        None => true,
    });
    let new: Vec<RawItem> = order.iter().rev().filter_map(|k| last.remove(k).flatten()).collect();
    items.splice(0..0, new);
}

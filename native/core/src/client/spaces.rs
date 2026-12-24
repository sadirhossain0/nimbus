//! Shared spaces (src/core/spaces.ts): folders several people keep together, each one a Telegram group. Every file is a message in it, with
//! its folder written in the caption like in the person's own storage.
//!
//! Their files never enter the person's library. Other people write these captions, so only a few fields of them are read, and paths can't
//! lead out of the space. For the apps a space's folders are paths that begin with "/space:" and its number, so a folder in a space opens,
//! sorts, searches and takes uploads like any other folder.
use super::*;
use crate::js;
use crate::telegram::{Shared, Space};
use std::collections::HashSet;

const GONE: &str = "This space was deleted, or you're not in it any more.";
const BATCH: usize = 100;

#[derive(Default)]
struct View {
    files: Vec<Shared>,
    /// New folders: they're here until something is put in them, as a folder is where its files are.
    made: Vec<String>,
    /// As the apps see it, with this space's path before every folder.
    library: Library,
    /// Who added each file: their number and name.
    by: HashMap<String, (String, String)>,
}
#[derive(Default)]
pub struct Spaces {
    at: PathBuf,
    list: Vec<Space>,
    views: HashMap<String, View>,
    /// Invite links made here, so the same one is shown again.
    links: HashMap<String, String>,
}
impl Spaces {
    pub fn at(at: PathBuf) -> Spaces {
        let links = std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Spaces { at, links, ..Default::default() }
    }
    /// Not being able to keep them only means another link the next time.
    fn write(&self) {
        let _ = private_folder(self.at.parent().unwrap_or(Path::new("."))).and_then(|()| std::fs::write(beside(&self.at), json!(self.links).to_string())).and_then(|()| std::fs::rename(beside(&self.at), &self.at));
    }
    fn add(&mut self, s: Space) {
        self.list.retain(|x| x.id != s.id);
        self.list.push(s);
    }
    fn forget(&mut self, id: &str) {
        self.list.retain(|x| x.id != id);
        self.views.remove(id);
        if self.links.remove(id).is_some() {
            self.write();
        }
    }
}

/// The space a path is in, and where in it. None: it's a folder of the person's own.
pub(super) fn split(path: &str) -> Option<(String, String)> {
    let rest = meta::norm_path(path);
    let rest = rest.strip_prefix("/space:")?;
    let (id, inner) = rest.split_once('/').unwrap_or((rest, ""));
    (!id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())).then(|| (id.into(), meta::norm_path(inner)))
}
fn address(id: &str, inner: &str) -> String {
    if inner == "/" { format!("/space:{id}") } else { format!("/space:{id}{inner}") }
}
pub(super) fn of_space(f: &CloudFile) -> bool {
    f.parts.first().is_some_and(|p| p.src.starts_with("space:"))
}
fn files_n(n: usize) -> String {
    format!("{n} file{}", if n == 1 { "" } else { "s" })
}
fn clean_name(n: &str) -> String {
    n.chars().map(|c| if matches!(c, '\0' | '/' | '\\') { '_' } else { c }).collect()
}

/// What's used of a caption someone else may have written: the folder, the name, and how split parts belong together. A checksum isn't:
/// it could make their file pass for a copy of one of yours.
fn clean(m: Option<&Meta>) -> Meta {
    let mut out: Meta = [("v".to_string(), json!(1)), ("p".to_string(), json!("/"))].into_iter().collect();
    let Some(m) = m else { return out };
    if let Some(p) = m.get("p").and_then(Value::as_str) {
        let p = p.replace('\0', "");
        // No "." or ".." folders: a space's paths stay inside the space, whatever someone wrote.
        let inside: Vec<&str> = p.split('/').filter(|x| { let x = js::trim(x); x.is_empty() || !x.bytes().all(|b| b == b'.') }).collect();
        let p = meta::norm_path(&js::head(&meta::norm_path(&inside.join("/")), 1000));
        out.insert("p".into(), json!(p));
    }
    if let Some(n) = m.get("n").and_then(Value::as_str).filter(|n| !js::trim(n).is_empty()) {
        out.insert("n".into(), json!(js::head(&clean_name(n), 255)));
    }
    let number = |k: &str| m.get(k).and_then(Value::as_i64);
    if let (Some(g), Some(i), Some(c)) = (m.get("g").and_then(Value::as_str), number("i"), number("c")) {
        if c > 1 && c <= 10_000 && (0..c).contains(&i) {
            for (k, v) in [("g", json!(js::head(g, 64))), ("i", json!(i)), ("c", json!(c))] {
                out.insert(k.into(), v);
            }
            if let Some(t) = number("t").filter(|t| *t >= 0) {
                out.insert("t".into(), json!(t));
            }
        }
    }
    out
}

impl View {
    /// `going`: uploads from here that aren't finished.
    fn sort(&mut self, id: &str, going: &HashSet<String>) {
        let mut items = vec![];
        for f in &self.files {
            let mut m = clean(f.item.meta.as_ref());
            if let Some(g) = m.get("g").and_then(Value::as_str).map(str::to_string) {
                if going.contains(&g) {
                    continue;
                }
                // Parts only join parts from the same person: nobody can slip a piece into yours.
                m.insert("g".into(), json!(format!("{}/{g}", f.by)));
            }
            items.push(RawItem { meta: Some(m), ..f.item.clone() });
        }
        let who: HashMap<i64, (&String, &String)> = self.files.iter().map(|f| (f.item.id, (&f.by, &f.name))).collect();
        let mut lib = meta::assemble(&items);
        lib.versions.clear();
        self.by = lib.files.iter().filter_map(|f| who.get(&f.parts.first()?.id).map(|w| (f.key.clone(), (w.0.clone(), w.1.clone())))).collect();
        let mut folders: std::collections::BTreeSet<String> = lib.folders.drain(..).collect();
        for p in &self.made {
            let mut p = p.clone();
            while p != "/" {
                folders.insert(p.clone());
                p = meta::parent_path(&p);
            }
        }
        lib.folders = folders.iter().map(|p| address(id, p)).collect();
        for f in &mut lib.files {
            f.folder = address(id, &f.folder);
        }
        self.library = lib;
    }
}

impl Client {
    fn my_number(&self) -> String {
        lock(&self.whose).as_deref().and_then(|w| w.split(':').nth(1)).unwrap_or_default().to_string()
    }
    fn space_words(s: &Space) -> &'static str {
        match (s.mine, s.open) {
            (true, true) => "Yours · everyone can add files",
            (true, false) => "Yours · only you can add files",
            (false, true) => "Shared with you",
            (false, false) => "Shared with you · view only",
        }
    }
    fn space_shown(s: &Space) -> Value {
        json!({ "id": s.id, "title": s.title, "path": address(&s.id, "/"), "mine": s.mine, "open": s.open, "add": s.mine || s.open, "words": Self::space_words(s) })
    }

    /// The spaces this account is in: `id`, `title`, the `path` to list it with, whether it's `mine`, whether everyone may add (`open`)
    /// and this account may (`add`), and that in `words`.
    pub async fn spaces(&self) -> Res<Value> {
        let list = self.tg.spaces().await?;
        let mut s = lock(&self.spaces);
        s.list = list;
        Ok(s.list.iter().map(Self::space_shown).collect())
    }
    async fn the_space(&self, id: &str) -> Res<Space> {
        let known = || lock(&self.spaces).list.iter().find(|s| s.id == id).cloned();
        if let Some(s) = known().filter(|_| self.tg.knows_space(id)) {
            return Ok(s);
        }
        self.spaces().await?;
        known().ok_or_else(|| other(GONE))
    }
    /// A group that's gone, said plainly, and not listed any more.
    fn if_gone<T>(&self, id: &str, r: Res<T>) -> Res<T> {
        match r {
            Err(e) if ["CHANNEL_INVALID", "CHANNEL_PRIVATE", "CHAT_FORBIDDEN", "USER_BANNED_IN_CHANNEL"].iter().any(|n| e.is(n)) => {
                lock(&self.spaces).forget(id);
                Err(other(GONE))
            }
            x => x,
        }
    }

    pub async fn space_make(&self, title: &str) -> Res<Value> {
        if js::trim(title).is_empty() {
            return Err(other("Type a name for the space."));
        }
        let (s, link) = self.tg.make_space(title).await?;
        let mut all = lock(&self.spaces);
        all.links.insert(s.id.clone(), link);
        all.write();
        all.add(s.clone());
        Ok(Self::space_shown(&s))
    }
    pub async fn space_join(&self, link: &str) -> Res<Value> {
        let s = self.tg.join_space(link).await?;
        lock(&self.spaces).add(s.clone());
        Ok(Self::space_shown(&s))
    }
    /// The invite link, kept on this device once it's made. `fresh`: another one; those from before go on working.
    pub async fn space_link(&self, id: &str, fresh: bool) -> Res<Value> {
        let s = self.the_space(id).await?;
        let kept = lock(&self.spaces).links.get(id).cloned().filter(|_| !fresh);
        let link = match kept {
            Some(l) => l,
            None => {
                let l = self.if_gone(id, self.tg.space_link(id).await)?;
                let mut all = lock(&self.spaces);
                all.links.insert(id.into(), l.clone());
                all.write();
                l
            }
        };
        Ok(json!({ "link": link, "words": format!("Anyone with this link can join “{}”, see its files and {}. They open it in Telegram, or paste it in Nimbus under Shared spaces.", s.title, if s.open { "add their own" } else { "save them" }) }))
    }
    /// Who's in it, its owner first.
    pub async fn space_people(&self, id: &str) -> Res<Value> {
        self.the_space(id).await?;
        let mut all = self.if_gone(id, self.tg.space_people(id).await)?;
        let me = self.my_number();
        all.sort_by_key(|p| (!p.owner, p.id != me));
        Ok(all.iter().map(|p| json!({ "id": p.id, "name": if p.id == me { "You" } else { &p.name }, "owner": p.owner })).collect())
    }
    pub async fn space_open(&self, id: &str, open: bool) -> Res<Value> {
        let mut s = self.the_space(id).await?;
        self.if_gone(id, self.tg.open_space(id, open).await)?;
        s.open = open;
        if let Some(x) = lock(&self.spaces).list.iter_mut().find(|x| x.id == id) {
            x.open = open;
        }
        Ok(Self::space_shown(&s))
    }
    /// Leaves it; one of the person's own is deleted, for everyone in it, only with `delete`.
    pub async fn space_leave(&self, id: &str, delete: bool) -> Res<Value> {
        let s = self.the_space(id).await?;
        match (s.mine, delete) {
            (true, true) => self.tg.delete_space(id).await?,
            (false, false) => self.tg.leave_space(id).await?,
            (true, false) => return Err(other("This space is yours. You can delete it, for everyone in it.")),
            (false, true) => return Err(other("Only its owner can delete this space.")),
        }
        lock(&self.spaces).forget(id);
        Ok(Value::Null)
    }

    // ---- what's in one ---------------------------------------------------------------------------

    /// Reads a space from Telegram. `list` with the view "space" shows it then. Answers with the space, and whether anything `changed`.
    pub async fn space_refresh(&self, path: &str) -> Res<Value> {
        let (id, _) = split(path).ok_or_else(|| other(GONE))?;
        let s = self.the_space(&id).await?;
        let files = self.if_gone(&id, self.tg.space_files(&id, &self.my_number()).await)?;
        let changed = {
            let mut all = lock(&self.spaces);
            let known = all.views.contains_key(&id);
            let v = all.views.entry(id.clone()).or_default();
            let changed = !known || v.files != files;
            v.files = files;
            changed
        };
        if changed {
            self.sort_space(&id);
        }
        let mut v = Self::space_shown(&s);
        v["changed"] = json!(changed);
        Ok(v)
    }
    pub(super) fn sort_space(&self, id: &str) {
        let going = self.going_groups();
        if let Some(v) = lock(&self.spaces).views.get_mut(id) {
            v.sort(id, &going);
        }
    }
    /// What `list` goes through, and what it says about the space.
    pub(super) fn space_library(&self, path: &str) -> (Library, Value) {
        let Some((id, _)) = split(path) else { return Default::default() };
        let all = lock(&self.spaces);
        let about = all.list.iter().find(|s| s.id == id).map_or(Value::Null, Self::space_shown);
        (all.views.get(&id).map(|v| v.library.clone()).unwrap_or_default(), about)
    }
    pub(super) fn space_file(&self, key: &str) -> Option<CloudFile> {
        let id = key.split(':').nth(2).filter(|_| key.contains(":space:"))?;
        lock(&self.spaces).views.get(id)?.library.files.iter().find(|f| f.key == key).cloned()
    }
    /// These files, when all of them are in spaces.
    pub(super) fn in_spaces(&self, keys: &[String]) -> Option<Vec<CloudFile>> {
        keys.iter().map(|k| self.space_file(k)).collect::<Option<Vec<_>>>().filter(|f| !f.is_empty())
    }
    /// For a file in a space: who added it (`by`), whether that's this account (`mine`: it can be renamed and moved) and whether it can
    /// be deleted by it (`remove`).
    pub(super) fn space_of(&self, f: &CloudFile) -> Value {
        let Some(id) = f.parts.first().and_then(|p| p.src.strip_prefix("space:")) else { return Value::Null };
        let me = self.my_number();
        let all = lock(&self.spaces);
        let (by, name) = all.views.get(id).and_then(|v| v.by.get(&f.key)).cloned().unwrap_or_default();
        let mine = !me.is_empty() && by == me;
        json!({ "by": if mine { "You" } else { &name }, "mine": mine, "remove": mine || all.list.iter().any(|s| s.id == id && s.mine) })
    }
    /// The space's folders, for moving something in it.
    pub(super) fn space_folders(&self, path: &str) -> Value {
        json!(self.space_library(path).0.folders)
    }

    /// Whether this account may put files there.
    pub(super) async fn space_takes(&self, id: &str) -> Res<Space> {
        let s = self.the_space(id).await?;
        if s.open || s.mine { Ok(s) } else { Err(other("Only the owner can add files to this space.")) }
    }
    /// A file that was just stored there.
    pub(super) fn space_put(&self, id: &str, new: Vec<RawItem>, gone: &[i64]) {
        let me = self.my_number();
        if let Some(v) = lock(&self.spaces).views.get_mut(id) {
            let replaced: HashSet<i64> = new.iter().map(|i| i.id).chain(gone.iter().copied()).collect();
            v.files.retain(|f| !replaced.contains(&f.item.id));
            v.files.splice(0..0, new.into_iter().map(|item| Shared { item, by: me.clone(), name: "You".into() }));
        }
        self.sort_space(id);
        self.changes.fetch_add(1, Relaxed);
    }

    /// Parts of an upload nobody goes on with.
    pub(super) async fn space_drop_parts(&self, id: &str, group: &str) -> Res<()> {
        self.space_refresh(&address(id, "/")).await?;
        let me = self.my_number();
        let ids: Vec<i64> = lock(&self.spaces).views.get(id).map(|v| v.files.iter().filter(|f| f.by == me && f.item.meta.as_ref().and_then(|m| m.get("g")).and_then(Value::as_str) == Some(group)).map(|f| f.item.id).collect()).unwrap_or_default();
        if !ids.is_empty() {
            self.tg.remove(&format!("space:{id}"), &ids).await?;
            self.space_put(id, vec![], &ids);
        }
        Ok(())
    }

    /// Shows until the space is read somewhere else: a folder is where its files are.
    pub(super) fn space_folder(&self, folder: &str, name: &str) -> Res<Value> {
        let (id, inner) = split(folder).ok_or_else(|| other(GONE))?;
        let name = js::trim(name).replace(['/', '\\'], "-");
        if name.is_empty() || name.bytes().all(|b| b == b'.') {
            return Err(other("Type a name for the folder."));
        }
        let path = meta::norm_path(&format!("{inner}/{name}"));
        if self.space_library(folder).0.folders.contains(&address(&id, &path)) {
            return Err(other("There's already a folder with that name here."));
        }
        lock(&self.spaces).views.entry(id.clone()).or_default().made.push(path.clone());
        self.sort_space(&id);
        Ok(json!({ "path": address(&id, &path) }))
    }

    /// Writes new details for files this account added.
    async fn space_edit(&self, files: &[CloudFile], op: &Op, change: impl Fn(&CloudFile, &mut Meta)) -> Res<()> {
        if files.iter().any(|f| self.space_of(f)["mine"] != true) {
            return Err(other("You can only change files you added."));
        }
        let _one = self.editing.lock().await;
        op.total.store(files.len() as u64, Relaxed);
        for f in files {
            let Some(id) = f.parts.first().and_then(|p| p.src.strip_prefix("space:")).map(str::to_string) else { continue };
            self.the_space(&id).await?;
            for p in &f.parts {
                if op.cancelled.load(Relaxed) {
                    return Err(cancelled());
                }
                let now = lock(&self.spaces).views.get(&id).and_then(|v| v.files.iter().find(|x| x.item.id == p.id)).map(|x| x.item.clone()).ok_or_else(|| other("This file no longer exists in Telegram."))?;
                let mut m = clean(now.meta.as_ref());
                change(f, &mut m);
                let name = if f.part_count > 1 { String::new() } else { m.get("n").and_then(Value::as_str).unwrap_or(&now.name).to_string() };
                let made = self.if_gone(&id, self.patient(op, || self.tg.space_details(&now, &name, &m)).await)?;
                let gone: Vec<i64> = made.iter().map(|_| now.id).collect();
                self.space_put(&id, vec![RawItem { meta: Some(m), ..made.unwrap_or(now) }], &gone);
            }
            op.done.fetch_add(1, Relaxed);
        }
        Ok(())
    }
    pub(super) async fn space_rename(&self, f: &CloudFile, name: &str) -> Res<Value> {
        let name = clean_name(js::trim(name));
        self.space_edit(std::slice::from_ref(f), &Op::default(), |_, m| drop(m.insert("n".into(), json!(name)))).await.map(|()| Value::Null)
    }
    pub(super) async fn space_move(&self, files: Vec<CloudFile>, folder: &str, op: &Op) -> Res<Value> {
        let to = split(folder).filter(|(id, _)| files.iter().all(|f| f.parts.first().is_some_and(|p| p.src == format!("space:{id}"))));
        let Some((id, inner)) = to else { return Err(other("Files can't be moved in or out of a space. Copy them instead.")) };
        let there = address(&id, &inner);
        let files: Vec<CloudFile> = files.into_iter().filter(|f| f.folder != there).collect();
        self.space_edit(&files, op, |_, m| drop(m.insert("p".into(), json!(inner)))).await.map(|()| Value::Null)
    }
    /// For everyone in the space.
    pub(super) async fn space_remove(&self, files: &[CloudFile], op: &Op) -> Res<Value> {
        if files.iter().any(|f| self.space_of(f)["remove"] != true) {
            return Err(other("Only the person who added it, or the space's owner, can delete it."));
        }
        let _one = self.editing.lock().await;
        op.total.store(files.len() as u64, Relaxed);
        for f in files {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            let Some(id) = f.parts.first().and_then(|p| p.src.strip_prefix("space:")).map(str::to_string) else { continue };
            self.the_space(&id).await?;
            let ids: Vec<i64> = f.parts.iter().chain(f.extra_parts.iter().flatten()).map(|p| p.id).collect();
            let src = format!("space:{id}");
            match self.patient(op, || self.tg.remove(&src, &ids)).await {
                Err(e) if e.is("MESSAGE_DELETE_FORBIDDEN") || e.is("CHAT_ADMIN_REQUIRED") => return Err(other("Only the person who added it, or the space's owner, can delete it.")),
                x => self.if_gone(&id, x)?,
            }
            self.space_put(&id, vec![], &ids);
            op.done.fetch_add(1, Relaxed);
        }
        Ok(Value::Null)
    }

    // ---- copying: Telegram does it, nothing is uploaded again ---------------------------------------

    /// Each file whole in its new place, with its new details. What was copied only in part is taken back.
    async fn copy_over(&self, files: &[CloudFile], to: &str, inner: &str, op: &Op, store: impl Fn(Vec<RawItem>)) -> Res<usize> {
        op.total.store(files.len() as u64, Relaxed);
        let mut done = 0;
        let mut left = files;
        while !left.is_empty() {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            // Whole files from one place, as many as go in one request.
            let src = &left[0].parts[0].src;
            let mut parts = 0;
            let n = left.iter().take_while(|f| { parts += f.parts.len(); f.parts.iter().all(|p| p.src == *src) && parts <= BATCH }).count().max(1);
            let (some, rest) = left.split_at(n);
            left = rest;
            let mut made: Vec<Option<RawItem>> = vec![];
            let all: Vec<&RawItem> = some.iter().flat_map(|f| &f.parts).collect();
            let mut at = 0;
            while at < all.len() {
                let run: Vec<i64> = all[at..].iter().take(BATCH).take_while(|p| p.src == all[at].src).map(|p| p.id).collect();
                made.extend(self.patient(op, || self.tg.take_to(&all[at].src, &run, to)).await?);
                at += run.len();
            }
            let mut made = made.into_iter();
            for f in some {
                let copies: Vec<RawItem> = made.by_ref().take(f.parts.len()).flatten().collect();
                let mut whole = copies.len() == f.parts.len();
                let group = (f.parts.len() > 1).then(|| hex(&crate::telegram::random::<5>()));
                let (mut ready, mut problem) = (vec![], None);
                for (i, c) in copies.iter().enumerate().take_while(|_| whole) {
                    let mut m: Meta = [("v", json!(1)), ("p", json!(inner))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
                    if let Some(g) = &group {
                        for (k, v) in [("g", json!(g)), ("i", json!(i)), ("c", json!(f.parts.len())), ("t", json!(f.size)), ("n", json!(f.name))] {
                            m.insert(k.into(), v);
                        }
                    } else if c.name != f.name {
                        m.insert("n".into(), json!(f.name));
                    }
                    if let Some(h) = f.hash.as_ref().filter(|h| !h.is_empty() && !of_space(f)) {
                        m.insert("h".into(), json!(h));
                    }
                    let name = if group.is_some() { "" } else { &f.name };
                    if let Err(e) = self.patient(op, || self.tg.update_meta(to, c.id, name, &m)).await {
                        problem = Some(e);
                        break;
                    }
                    ready.push(RawItem { meta: Some(m), ..c.clone() });
                }
                whole &= problem.is_none();
                if whole {
                    store(ready);
                    done += 1;
                } else if !copies.is_empty() {
                    let _ = self.tg.remove(to, &copies.iter().map(|c| c.id).collect::<Vec<_>>()).await;
                }
                if let Some(e) = problem {
                    // What Telegram copied with it has no name or folder yet, and won't get one.
                    let rest: Vec<i64> = made.flatten().map(|c| c.id).collect();
                    if !rest.is_empty() {
                        let _ = self.tg.remove(to, &rest).await;
                    }
                    return Err(e);
                }
                op.done.fetch_add(1, Relaxed);
            }
        }
        Ok(done)
    }

    /// Files from a space into a folder of the person's own. Answers like `chat_take`.
    pub(super) async fn space_take(&self, files: Vec<CloudFile>, folder: &str, op: &Op) -> Res<Value> {
        let folder = meta::norm_path(folder);
        if split(&folder).is_some() {
            return Err(other("Copy it to your own files first, and from there to the other space."));
        }
        if files.iter().any(|f| !f.missing.is_empty()) {
            return Err(other("Parts of this file are missing in Telegram, so it can't be copied."));
        }
        for f in &files {
            if let Some(id) = f.parts[0].src.strip_prefix("space:") {
                self.the_space(id).await?;
            }
        }
        let done = self.copy_over(&files, "main", &folder, op, |new| self.put(new, vec![])).await?;
        let place = if folder == "/" { "My files" } else { folder.trim_start_matches('/') };
        Ok(copied(&files, done, place))
    }
    /// The person's own files into a space. Notes, tags and other details stay behind.
    pub(super) async fn space_add(&self, files: Vec<CloudFile>, folder: &str, op: &Op) -> Res<Value> {
        let (id, inner) = split(folder).ok_or_else(|| other(GONE))?;
        let s = self.space_takes(&id).await?;
        if files.iter().any(vault::sealed) {
            return Err(other("Files in your vault can't be shared."));
        }
        if files.iter().any(|f| f.parts.iter().any(|p| p.src != "main" && p.src != "saved")) {
            return Err(other("Only your own files can be added."));
        }
        if files.iter().any(|f| !f.missing.is_empty()) {
            return Err(other("Parts of this file are missing in Telegram, so it can't be copied."));
        }
        let r = self.copy_over(&files, &format!("space:{id}"), &inner, op, |new| self.space_put(&id, new, &[])).await;
        Ok(copied(&files, self.if_gone(&id, r)?, &format!("“{}”", s.title)))
    }

    pub(super) fn forget_spaces(&self) {
        let mut s = lock(&self.spaces);
        let _ = std::fs::remove_file(&s.at);
        *s = Spaces { at: s.at.clone(), ..Default::default() };
    }
}
fn copied(files: &[CloudFile], done: usize, place: &str) -> Value {
    let words = match files {
        [f] if done == 1 => format!("“{}” copied to {place}", f.name),
        _ if done == files.len() => format!("{} copied to {place}", files_n(done)),
        _ => format!("Copied {done} of {}", files.len()),
    };
    json!({ "copied": done, "words": words })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_stay_inside() {
        let c = |v: Value| clean(v.as_object());
        assert_eq!(c(json!({ "p": "/../..\u{0}/a/./b", "n": "x/y", "h": "1", "k": "folder", "nt": "no" })), *json!({ "v": 1, "p": "/a/b", "n": "x_y" }).as_object().unwrap());
        assert_eq!(c(json!({ "p": 3, "g": "a", "i": 5, "c": 3 })), *json!({ "v": 1, "p": "/" }).as_object().unwrap());
        assert_eq!(split("/space:12/A/B"), Some(("12".into(), "/A/B".into())));
        assert_eq!(split("/space:12"), Some(("12".into(), "/".into())));
        assert_eq!((split("/space:x/A"), split("/Trips")), (None, None));
    }
}

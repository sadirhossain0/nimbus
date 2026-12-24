//! Telegram chats (src/core/chats.ts and chatCopy.ts): what's in any group, channel or chat of this account, to open and download
//! where it is or to copy into Nimbus, and sending files to a chat. A copy is a Telegram forward: nothing is uploaded again, and
//! the original stays in the chat.
//!
//! Copying everything goes on while the app runs, and picks up where it stopped the next time without copying anything twice.
use super::*;
use crate::telegram::{Chat, Found, Kind as Of, Wanted};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const PAGE: i32 = 60;
const BATCH: i32 = 100;
/// Between pages, so a big chat doesn't trip Telegram's limits.
const BETWEEN: Duration = Duration::from_millis(1200);

/// A file on its way out of a chat.
#[derive(Clone, Serialize, Deserialize)]
struct Take {
    id: i64,
    name: String,
    #[serde(default)]
    doc: Option<i64>,
    #[serde(default)]
    topic: Option<i64>,
    #[serde(default)]
    text: String,
}
/// Copied by Telegram, but not in its folder yet.
#[derive(Clone, Serialize, Deserialize)]
struct Pending {
    item: RawItem,
    name: String,
    #[serde(default)]
    topic: Option<i64>,
    #[serde(default)]
    text: String,
}
/// A batch being copied right now: after a crash its copies are looked for before copying again.
#[derive(Clone, Serialize, Deserialize)]
struct Batch {
    takes: Vec<Take>,
    next: Option<i64>,
    /// The newest stored message before it.
    mark: i64,
}
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Running,
    Paused,
    /// Gone from the screen. What Telegram copied already still gets its folder.
    Stopping,
    Done,
    Error,
}
#[derive(Clone, Serialize, Deserialize)]
struct Job {
    id: String,
    whose: Option<String>,
    chat: String,
    title: String,
    kind: Of,
    query: String,
    topic: Option<i64>,
    topics: BTreeMap<i64, String>,
    folder: String,
    per_topic: bool,
    /// What Nimbus TV wants to remember: it decides itself where each file goes.
    #[serde(default)]
    extra: Value,
    forum: bool,
    cursor: Option<i64>,
    started: bool,
    total: Option<usize>,
    copied: usize,
    skipped: usize,
    unfiled: usize,
    pending: Vec<Pending>,
    batch: Option<Batch>,
    state: State,
    #[serde(default)]
    error: String,
    #[serde(skip)]
    tries: u32,
    #[serde(skip)]
    until: Option<Instant>,
    /// Telegram asked for the wait.
    #[serde(skip)]
    asked: bool,
}
impl Job {
    fn folder_for(&self, topic: Option<i64>) -> String {
        match topic.filter(|_| self.per_topic) {
            None => self.folder.clone(),
            Some(t) => {
                let name = self.topics.get(&t).cloned().unwrap_or_else(|| if t == 1 { "General".into() } else { format!("Topic {t}") });
                meta::norm_path(&format!("{}/{}", self.folder, safe(&name, "Topic")))
            }
        }
    }
    fn active(&self) -> bool {
        self.state == State::Running || self.state == State::Stopping
    }
    fn shown(&self) -> Value {
        let n = format!("{}{} copied", grouped(self.copied), self.total.map_or(String::new(), |t| format!(" of {}", grouped(t))));
        let mut more = String::new();
        if self.skipped > 0 {
            more += &format!(" · {} couldn't be copied", grouped(self.skipped));
        }
        if self.unfiled > 0 {
            more += &format!(" · {} left in My files, without a folder", grouped(self.unfiled));
        }
        let wait = self.until.filter(|_| self.asked).map(|u| u.saturating_duration_since(Instant::now()).as_secs().max(1));
        let (state, about) = match self.state {
            State::Done => ("done", format!("Done · {} copied{more}", grouped(self.copied))),
            State::Paused => ("paused", format!("Paused · {n}{more}")),
            State::Error => ("error", self.error.clone()),
            _ => match wait {
                Some(s) => ("waiting", format!("Telegram asked to slow down · going on in {s} s · {n}")),
                None => ("running", format!("{n}{more}")),
            },
        };
        let part = if self.state == State::Done { Some(1.0) } else { self.total.filter(|t| *t > 0).map(|t| ((self.copied + self.skipped + self.unfiled) as f64 / t as f64).min(1.0)) };
        let from = match self.topic.and_then(|t| self.topics.get(&t)) {
            Some(t) => format!("{} · {t}", self.title),
            None => self.title.clone(),
        };
        json!({ "id": self.id, "from": from, "extra": self.extra, "chat": self.chat, "folder": self.folder, "title": format!("{from} → {}{}", place(&self.folder), if self.per_topic { " (a folder per topic)" } else { "" }), "state": state, "about": about, "part": part })
    }
}

/// A copy that needs its place.
pub struct Copied<'a> {
    pub name: &'a str,
    /// What was written with it, and where it was.
    pub text: &'a str,
    pub chat: &'a str,
    pub topic: Option<&'a str>,
    pub per_topic: bool,
}
/// Says what a copy's details are, by what was remembered for this chat.
pub type Placer = Arc<dyn Fn(&Value, Copied<'_>) -> Meta + Send + Sync>;
fn within(folder: String) -> Meta {
    Meta::from_iter([("p".to_string(), folder.into())])
}

/// The chat that's open, as far as it was looked through.
#[derive(Default)]
struct Shown {
    chat: String,
    kind: Of,
    query: String,
    topic: Option<i64>,
    files: Vec<(CloudFile, String)>,
    next: Option<i64>,
    count: Option<usize>,
}
#[derive(Default)]
pub struct Chats {
    at: PathBuf,
    known: Vec<Chat>,
    topics: HashMap<String, Vec<(i64, String)>>,
    shown: Shown,
    /// Files that were shown, so they open and play like any other.
    files: HashMap<String, CloudFile>,
    jobs: Vec<Job>,
    /// Goes up with every file that got its folder.
    stored: usize,
    wake: Arc<tokio::sync::Notify>,
    task: Option<Task>,
    placer: Option<Placer>,
}
/// Ends with the account.
struct Task(tokio::task::AbortHandle);
impl Drop for Task {
    fn drop(&mut self) {
        self.0.abort();
    }
}
impl Chats {
    pub fn at(at: PathBuf) -> Chats {
        let jobs = std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Chats { at, jobs, ..Default::default() }
    }
    /// Not being able to keep it only means that it can't go on after a restart.
    fn write(&self) {
        let _ = private_folder(self.at.parent().unwrap_or(Path::new("."))).and_then(|()| std::fs::write(beside(&self.at), json!(self.jobs).to_string())).and_then(|()| std::fs::rename(beside(&self.at), &self.at));
    }
    fn job(&mut self, id: &str) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|j| j.id == id)
    }
    pub(super) fn stored(&self) -> usize {
        self.stored
    }
}

fn grouped(n: usize) -> String {
    let s = n.to_string();
    s.as_bytes().rchunks(3).rev().map(|c| std::str::from_utf8(c).unwrap_or_default()).collect::<Vec<_>>().join(",")
}
fn place(folder: &str) -> &str {
    if folder == "/" { "My files" } else { folder.trim_start_matches('/') }
}
/// Good as a folder's name.
fn safe(s: &str, or: &str) -> String {
    let s: String = s.chars().map(|c| if "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    if s.trim().is_empty() { or.into() } else { s.trim().into() }
}
fn word(k: Of, n: Option<usize>) -> &'static str {
    match (k, n == Some(1)) {
        (Of::Video, true) => "video", (Of::Video, _) => "videos", (Of::Photo, true) => "photo", (Of::Photo, _) => "photos", (Of::Music, true) => "song", (Of::Music, _) => "songs",
        (_, true) => "file", _ => "files",
    }
}
/// One message, one file.
fn as_files(found: Vec<Found>) -> Vec<(CloudFile, String)> {
    found.into_iter().filter_map(|f| Some((meta::assemble(std::slice::from_ref(&f.item)).files.pop()?, f.text))).collect()
}
pub(super) fn of_chat(f: &CloudFile) -> bool {
    f.parts.first().is_some_and(|p| p.src.starts_with("chat:"))
}

impl Client {
    /// The person's chats, in Telegram's order: `id`, `title`, `kind` (saved, group, channel, user, bot), what that is in `words`,
    /// and whether files can be sent there (`post`). Saved Messages comes first, and is only for sending.
    pub async fn chats(&self) -> Res<Value> {
        let all = self.tg.talks().await?;
        let mut c = lock(&self.chats);
        c.known = all;
        Ok(c.known.iter().map(|t| {
            let words = match t.kind { "saved" => "Your cloud notes", "group" => "Group", "channel" => "Channel", "bot" => "Bot", _ => "Person" };
            json!({ "id": t.id, "title": t.title, "kind": t.kind, "words": words, "post": t.post, "mine": t.mine })
        }).collect())
    }

    async fn talk(&self, chat: &str) -> Res<Chat> {
        let known = || lock(&self.chats).known.iter().find(|c| c.id == chat && c.kind != "saved").cloned();
        if let Some(c) = known().filter(|_| self.tg.knows(chat)) {
            return Ok(c);
        }
        self.chats().await?;
        known().ok_or_else(|| other("That chat isn't there any more. Open the list of chats again."))
    }

    async fn topics_of(&self, c: &Chat) -> Vec<(i64, String)> {
        if !c.forum {
            return vec![];
        }
        if let Some(t) = lock(&self.chats).topics.get(&c.id) {
            return t.clone();
        }
        // Without them the chat still opens.
        let Ok(t) = self.tg.talk_topics(&c.id).await else { return vec![] };
        lock(&self.chats).topics.insert(c.id.clone(), t.clone());
        t
    }

    /// The files of a chat, newest first; with `more` the next page comes after what was there. Answers like `list`, and with the chat's
    /// `title`, its `topics` (`id`, `title`), `more` when there's more, how many there are in words (`count`), and for copying everything
    /// what that is (`what`) and where it would go (`into`). A file's `text` is what was written with it.
    pub async fn chat_files(&self, chat: &str, kind: Of, query: &str, topic: Option<i64>, more: bool) -> Res<Value> {
        let query = query.trim();
        let c = self.talk(chat).await?;
        let topics = self.topics_of(&c).await;
        let same = |s: &Shown| s.chat == chat && s.kind == kind && s.query == query && s.topic == topic;
        let (before, end) = {
            let s = &lock(&self.chats).shown;
            if more && same(s) { (s.next, s.next.is_none()) } else { (None, false) }
        };
        let mut files = vec![];
        let (mut at, mut count) = (before, None);
        // Where people mostly talk, one page can be without any file.
        for turn in if end { 0..0 } else { 0..10 } {
            let page = self.tg.talk_files(chat, c.forum, Wanted { kind, query, topic, before: at, limit: if kind == Of::All { BATCH } else { PAGE } }).await?;
            files.extend(as_files(page.files));
            at = page.next;
            if turn == 0 {
                // Among messages of every kind it isn't known how many have a file.
                count = page.count.filter(|_| kind != Of::All && topic != Some(1));
            }
            if at.is_none() || files.len() >= 20 {
                break;
            }
        }
        let mut all = lock(&self.chats);
        all.files.extend(files.iter().map(|f| (f.0.key.clone(), f.0.clone())));
        if end {
            // Asked twice for the last page: it's all there.
        } else if before.is_none() {
            all.shown = Shown { chat: chat.into(), kind, query: query.into(), topic, files, next: at, count };
        } else if same(&all.shown) && all.shown.next == before {
            all.shown.files.extend(files);
            all.shown.next = at;
        }
        let shown: Vec<(CloudFile, String)> = all.shown.files.clone();
        let (next, count) = (all.shown.next, all.shown.count);
        drop(all);
        let files: Vec<Value> = shown.iter().map(|(f, text)| {
            let mut v = self.shown(f);
            v["text"] = json!(text);
            v
        }).collect();
        let within = topic.and_then(|t| topics.iter().find(|x| x.0 == t)).map(|t| t.1.as_str());
        let into = meta::norm_path(&safe(&within.map_or(c.title.clone(), |t| format!("{} - {t}", c.title)), "Chat"));
        Ok(json!({
            "path": chat, "title": c.title, "folders": [], "files": files, "copies": 0, "freed": 0, "understood": [], "more": next.is_some(), "topics": topics.iter().map(|(id, title)| json!({ "id": id, "title": title })).collect::<Vec<_>>(),
            "count": count.map(|n| format!("{} {}", grouped(n), if n == 1 { "item" } else { "items" })), "what": count.map_or(format!("all {}", word(kind, None)), |n| format!("{} {}", grouped(n), word(kind, count))), "into": into,
        }))
    }

    pub(super) fn chat_file(&self, key: &str) -> Option<CloudFile> {
        lock(&self.chats).files.get(key).cloned()
    }

    /// Copies files out of a chat into a folder. Answers with how many were `copied`, in `words`.
    pub async fn chat_take(&self, keys: &[String], folder: &str, op: &Op) -> Res<Value> {
        let folder = meta::norm_path(folder);
        if let Some(files) = self.in_spaces(keys) {
            return self.space_take(files, &folder, op).await;
        }
        let (copied, n, first) = self.chat_take_as(keys, |_| within(folder.clone()), op).await?;
        let words = if copied == n { format!("{} copied to {}", if n == 1 { format!("“{first}”") } else { format!("{} files", grouped(n)) }, place(&folder)) } else { format!("Copied {} of {}", grouped(copied), grouped(n)) };
        Ok(json!({ "copied": copied, "words": words }))
    }
    /// The same, with the details each is given. Answers with how many were copied, of how many, and the first one's name.
    pub async fn chat_take_as(&self, keys: &[String], details: impl Fn(&str) -> Meta, op: &Op) -> Res<(usize, usize, String)> {
        let files: Vec<CloudFile> = keys.iter().map(|k| self.chat_file(k).ok_or_else(|| other("Open the chat again to load its files."))).collect::<Res<_>>()?;
        op.total.store(files.len() as u64, Relaxed);
        let mut by_chat: Vec<(&str, Vec<&CloudFile>)> = vec![];
        for f in &files {
            let src = f.parts[0].src.as_str();
            match by_chat.iter_mut().find(|b| b.0 == src) {
                Some(b) => b.1.push(f),
                None => by_chat.push((src, vec![f])),
            }
        }
        let (mut copied, mut wrong) = (0, None);
        for (src, files) in by_chat {
            for some in files.chunks(BATCH as usize) {
                if op.cancelled.load(Relaxed) {
                    return Err(cancelled());
                }
                // Not stopped half-way: what Telegram copies gets its folder.
                let ids: Vec<i64> = some.iter().map(|f| f.parts[0].id).collect();
                let made = self.tg.take(src, &ids).await?;
                let pending = some.iter().zip(made).filter_map(|(f, m)| Some(Pending { item: m?, name: f.name.clone(), topic: None, text: String::new() })).collect();
                let (done, left, e) = self.file_all(pending, |p| details(&p.name), op).await;
                copied += done.len();
                // Without a folder it's in the first one, which is better than nowhere.
                self.put(done.into_iter().chain(left.into_iter().map(|p| p.item)).collect(), vec![]);
                wrong = wrong.or(e);
            }
        }
        if let Some(e) = wrong {
            return Err(e);
        }
        Ok((copied, files.len(), files.first().map(|f| f.name.clone()).unwrap_or_default()))
    }

    // ---- for Nimbus TV: the videos somewhere -------------------------------------------------------

    pub fn place_copies(&self, how: Placer) {
        lock(&self.chats).placer = Some(how);
    }
    /// The chat's topics, General first; none when it hasn't any.
    pub async fn chat_topics(&self, chat: &str) -> Res<Vec<(i64, String)>> {
        let c = self.talk(chat).await?;
        Ok(self.topics_of(&c).await)
    }
    /// One page of a chat's files of one kind, and where the next one starts.
    pub async fn chat_page(&self, chat: &str, kind: Of, topic: Option<i64>, before: Option<i64>) -> Res<(Vec<CloudFile>, Option<i64>)> {
        let c = self.talk(chat).await?;
        let page = self.tg.talk_files(chat, c.forum, Wanted { kind, query: "", topic, before, limit: BATCH }).await?;
        let files: Vec<CloudFile> = as_files(page.files).into_iter().map(|f| f.0).collect();
        lock(&self.chats).files.extend(files.iter().map(|f| (f.key.clone(), f.clone())));
        Ok((files, page.next))
    }
    /// All files of a chat that's an app's storage (or Saved Messages, "self"), as that app has them.
    pub async fn chat_library(&self, chat: &str) -> Res<Vec<CloudFile>> {
        if !self.tg.knows(chat) {
            self.chats().await?;
        }
        let files = meta::assemble(&self.tg.stored_in(chat).await?).files;
        lock(&self.chats).files.extend(files.iter().map(|f| (f.key.clone(), f.clone())));
        Ok(files)
    }

    /// Gives copies their details. Answers with those that have them, the others, and what went wrong if it had to stop.
    async fn file_all(&self, mut all: Vec<Pending>, details: impl Fn(&Pending) -> Meta, op: &Op) -> (Vec<RawItem>, Vec<Pending>, Option<Error>) {
        let mut done = vec![];
        while let Some(p) = all.first() {
            let mut m = details(p);
            m.insert("v".into(), 1.into());
            if p.item.name != p.name {
                m.insert("n".into(), p.name.clone().into());
            }
            let mut tries = 0;
            let r = loop {
                let r = self.tg.update_meta("main", p.item.id, &p.name, &m).await;
                match &r {
                    Err(Error::Telegram { name, value, .. }) if name.starts_with("FLOOD") && value.is_some_and(|s| s <= 60) && tries < 3 => {
                        tries += 1;
                        tokio::time::sleep(Duration::from_secs(u64::from(value.unwrap_or(1)) + 1)).await;
                    }
                    _ => break r,
                }
            };
            if let Err(e) = r {
                return (done, all, Some(e));
            }
            let mut p = all.remove(0);
            p.item.meta = Some(m);
            done.push(p.item);
            op.done.fetch_add(1, Relaxed);
        }
        (done, all, None)
    }

    // ---- copying everything ------------------------------------------------------------------------

    /// Starts copying everything that fits out of a chat. It goes on by itself, also after a restart.
    pub async fn chat_take_all(&self, chat: &str, kind: Of, query: &str, topic: Option<i64>, folder: &str, per_topic: bool, extra: Value) -> Res<Value> {
        let c = self.talk(chat).await?;
        let topics = self.topics_of(&c).await;
        let id = hex(&crate::telegram::random::<5>());
        let job = Job {
            id: id.clone(), whose: lock(&self.whose).clone(), chat: chat.into(), title: c.title, kind, query: query.trim().into(), topic, per_topic: per_topic && topic.is_none() && !topics.is_empty(), topics: topics.into_iter().collect(),
            folder: meta::norm_path(folder), extra, forum: c.forum, cursor: None, started: false, total: None, copied: 0, skipped: 0, unfiled: 0, pending: vec![], batch: None, state: State::Running, error: String::new(), tries: 0, until: None, asked: false,
        };
        let mut all = lock(&self.chats);
        all.jobs.retain(|j| j.state != State::Done);
        all.jobs.push(job);
        all.write();
        all.wake.notify_one();
        Ok(json!({ "id": id }))
    }

    /// How they're going: each with an `id`, its `chat`, a `title`, words `about` it, a `state` (running, waiting, paused, done, error) and how far it is (`part`).
    pub fn chat_copies(&self) -> Value {
        let whose = lock(&self.whose).clone();
        let all = lock(&self.chats);
        json!({ "list": all.jobs.iter().filter(|j| j.state != State::Stopping && j.whose == whose).map(Job::shown).collect::<Vec<_>>(), "stored": all.stored })
    }

    /// `to` is pause, go or stop. What was copied stays.
    pub fn chat_copy_set(&self, id: &str, to: Turn) -> Value {
        {
            let mut all = lock(&self.chats);
            if let Some(j) = all.job(id) {
                (j.until, j.asked, j.tries) = (None, false, 0);
                match to {
                    Turn::Pause => j.state = State::Paused,
                    Turn::Go => (j.state, j.error) = (State::Running, String::new()),
                    Turn::Stop => j.state = State::Stopping,
                }
            }
            all.write();
            all.wake.notify_one();
        }
        self.chat_copies()
    }

    /// Goes on for as long as this account is open.
    pub fn keep_chat_copies(self: &Arc<Self>) {
        let mut s = lock(&self.chats);
        if s.task.as_ref().is_some_and(|t| !t.0.is_finished()) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), s.wake.clone());
        s.task = Some(Task(tokio::spawn(async move {
            loop {
                let Some(c) = me.upgrade() else { return };
                let whose = lock(&c.whose).clone();
                let mut soon = None;
                // Only once the list is there: what's stored is put in it.
                let ids: Vec<String> = if c.signed_in() && c.fresh.load(Relaxed) && !c.is_copy_open() { lock(&c.chats).jobs.iter().filter(|j| j.active() && j.whose == whose).map(|j| j.id.clone()).collect() } else { vec![] };
                let mut did = false;
                for id in ids {
                    let ready = {
                        let mut all = lock(&c.chats);
                        let Some(j) = all.job(&id) else { continue };
                        match j.until {
                            Some(u) if u > Instant::now() => { soon = Some(soon.map_or(u, |s: Instant| s.min(u))); false }
                            _ => { (j.until, j.asked) = (None, false); true }
                        }
                    };
                    if ready {
                        c.chat_step(&id).await;
                        did = true;
                    }
                }
                drop(c);
                if !did {
                    let wait = soon.map_or(Duration::from_secs(5), |s| s.saturating_duration_since(Instant::now()).min(Duration::from_secs(5)));
                    let _ = tokio::time::timeout(wait, wake.notified()).await;
                }
            }
        }).abort_handle()));
    }

    /// One step of one of them, and what comes of it going wrong.
    async fn chat_step(&self, id: &str) {
        let going = lock(&self.chats).job(id).is_some_and(|j| j.state == State::Running);
        let r = self.chat_try(id).await;
        let mut all = lock(&self.chats);
        let Some(j) = all.job(id) else { return };
        match r {
            Ok(()) => {
                j.tries = 0;
                if j.cursor.is_some() || j.batch.is_some() || !j.pending.is_empty() {
                    j.until = Some(Instant::now() + if j.pending.is_empty() && j.batch.is_none() { BETWEEN } else { Duration::ZERO });
                }
            }
            Err(Error::Telegram { name, value: Some(s), .. }) if name.starts_with("FLOOD") => (j.until, j.asked) = (Some(Instant::now() + Duration::from_secs(u64::from(s) + 1)), true),
            Err(Error::Offline) => j.until = Some(Instant::now() + Duration::from_secs(5)),
            Err(e) => {
                j.tries += 1;
                if e.is("CHAT_FORWARDS_RESTRICTED") || e.signed_out() || j.tries > 4 {
                    // Being stopped: nothing more can be done for what's left of it.
                    if j.state == State::Stopping {
                        (j.pending, j.batch) = (vec![], None);
                    } else {
                        (j.state, j.error) = (State::Error, e.to_string());
                    }
                } else {
                    j.until = Some(Instant::now() + Duration::from_secs(2 << j.tries));
                }
            }
        }
        if let Some(j) = all.job(id).filter(|_| going) {
            match j.state {
                State::Done => self.tell(format!("Everything from {} is copied", j.title)),
                State::Error => self.tell(format!("Copying from {} stopped: {}", j.title, j.error)),
                _ => {}
            }
        }
        if all.jobs.iter().any(|j| j.state == State::Stopping && j.pending.is_empty() && j.batch.is_none()) {
            all.jobs.retain(|j| j.state != State::Stopping || !j.pending.is_empty() || j.batch.is_some());
        }
        all.write();
    }

    /// Puts what's copied in its folder, or else finds what a batch that was cut short did, or else copies the next batch.
    async fn chat_try(&self, id: &str) -> Res<()> {
        let Some(j) = lock(&self.chats).job(id).cloned() else { return Ok(()) };
        if !j.pending.is_empty() {
            return self.chat_file_some(&j).await;
        }
        let src = format!("chat:{}", j.chat);
        if let Some(b) = j.batch {
            self.talk(&j.chat).await?;
            let docs: Vec<Option<i64>> = b.takes.iter().map(|t| t.doc).collect();
            let mut found = self.tg.taken(&docs, b.mark).await?;
            let missing: Vec<usize> = (0..found.len()).filter(|i| found[*i].is_none()).collect();
            if !missing.is_empty() && j.state != State::Stopping {
                let made = self.tg.take(&src, &missing.iter().map(|i| b.takes[*i].id).collect::<Vec<_>>()).await?;
                for (i, m) in missing.into_iter().zip(made) {
                    found[i] = m;
                }
            }
            self.chat_taken(id, b.takes, found, b.next);
            return Ok(());
        }
        if j.state == State::Stopping {
            return Ok(());
        }
        if j.started && j.cursor.is_none() {
            if let Some(j) = lock(&self.chats).job(id).filter(|j| j.state == State::Running) {
                j.state = State::Done;
            }
            return Ok(());
        }
        self.talk(&j.chat).await?;
        let page = self.tg.talk_files(&j.chat, j.forum, Wanted { kind: j.kind, query: &j.query, topic: j.topic, before: j.cursor, limit: BATCH }).await?;
        let films = |f: &&Found| j.extra.is_null() || f.item.mime.starts_with("video/") || meta::guess_mime(&f.item.name, "").starts_with("video/");
        let takes: Vec<Take> = page.files.iter().filter(films).map(|f| Take { id: f.item.id, name: f.item.name.clone(), doc: f.doc, topic: f.topic, text: f.text.clone() }).collect();
        let mark = if takes.is_empty() { 0 } else { self.tg.newest().await? };
        {
            let mut all = lock(&self.chats);
            // Paused or stopped meanwhile: nothing's copied yet.
            let Some(j) = all.job(id).filter(|j| j.state == State::Running) else { return Ok(()) };
            if !j.started {
                // Of a chat's messages of every kind only those with a file are copied, so the number isn't known.
                j.total = page.count.filter(|_| j.kind != Of::All);
            }
            if takes.is_empty() {
                (j.started, j.cursor) = (true, page.next);
                return Ok(());
            }
            j.batch = Some(Batch { takes: takes.clone(), next: page.next, mark });
            all.write();
        }
        let made = self.tg.take(&src, &takes.iter().map(|t| t.id).collect::<Vec<_>>()).await?;
        self.chat_taken(id, takes, made, page.next);
        Ok(())
    }

    /// One write: a batch is either still on its way, or all of it only needs its folder.
    fn chat_taken(&self, id: &str, takes: Vec<Take>, made: Vec<Option<RawItem>>, next: Option<i64>) {
        let mut all = lock(&self.chats);
        if let Some(j) = all.job(id) {
            for (t, m) in takes.into_iter().zip(made) {
                match m {
                    Some(item) => j.pending.push(Pending { item, name: t.name, topic: t.topic, text: t.text }),
                    None => j.skipped += 1,
                }
            }
            (j.batch, j.cursor, j.started) = (None, next, true);
        }
        all.write();
    }

    /// A few at a time, so files show up while it goes on.
    async fn chat_file_some(&self, j: &Job) -> Res<()> {
        let placer = lock(&self.chats).placer.clone();
        let some: Vec<Pending> = j.pending.iter().take(20).cloned().collect();
        let (mut done, left, wrong) = self.file_all(some, |p| match &placer {
            Some(how) if !j.extra.is_null() => how(&j.extra, Copied { name: &p.name, text: &p.text, chat: &j.title, topic: p.topic.filter(|t| *t != 1).and_then(|t| j.topics.get(&t)).map(String::as_str), per_topic: j.per_topic }),
            _ => within(j.folder_for(p.topic)),
        }, &Op::default()).await;
        let filed = done.len();
        // Something about this one file: it stays without a folder, and the rest go on.
        let odd = |e: &Error| matches!(e, Error::Telegram { name, .. } if name.starts_with("MESSAGE_") || name.contains("CAPTION"));
        let own = wrong.as_ref().is_some_and(odd);
        if own {
            done.extend(left.first().map(|p| p.item.clone()));
        }
        let gone = done.len();
        self.put(done, vec![]);
        let mut all = lock(&self.chats);
        all.stored += gone;
        if let Some(j) = all.job(&j.id) {
            j.pending.drain(..gone.min(j.pending.len()));
            (j.copied, j.unfiled) = (j.copied + filed, j.unfiled + usize::from(own));
        }
        all.write();
        wrong.filter(|_| !own).map_or(Ok(()), Err)
    }

    // ---- sending -----------------------------------------------------------------------------------

    /// Sends files to a chat, as the person's own message and without Nimbus's details. Without a `chat` nothing is sent, and the answer
    /// says what it would be: `what`, `bytes`, and a `note` to show with the question.
    pub async fn chat_send(&self, keys: &[String], chat: Option<&str>, op: &Op) -> Res<Value> {
        let all: Vec<CloudFile> = keys.iter().map(|k| self.file(k)).collect::<Res<_>>()?;
        let files: Vec<&CloudFile> = all.iter().filter(|f| !vault::sealed(f)).collect();
        if files.is_empty() {
            return Err(other("Files in the private vault can't be sent: they're encrypted."));
        }
        if files.iter().any(|f| !f.missing.is_empty()) {
            return Err(other("Parts of this file are missing in Telegram, so it can't be sent."));
        }
        let what = if let [f] = files[..] { format!("“{}”", f.name) } else { format!("{} files", grouped(files.len())) };
        let Some(chat) = chat else {
            let split: Vec<&&CloudFile> = files.iter().filter(|f| f.part_count > 1).collect();
            let mut notes = vec![];
            if files.len() < all.len() {
                notes.push("Files in the private vault stay private and aren't sent.".to_string());
            }
            if !split.is_empty() {
                let who = if let [f] = split[..] { format!("“{}” is", f.name) } else { format!("{} files are", split.len()) };
                notes.push(format!("{who} stored in parts, so {} pieces arrive. 7-Zip can join them.", split.iter().map(|f| f.part_count).sum::<i64>()));
            }
            return Ok(json!({ "what": what, "bytes": files.iter().map(|f| f.size).sum::<i64>(), "note": notes.join(" ") }));
        };
        let title = if chat == "self" { "Saved Messages".to_string() } else { self.talk(chat).await?.title };
        if !self.tg.knows(chat) {
            self.chats().await?;
        }
        let parts: Vec<&RawItem> = files.iter().flat_map(|f| &f.parts).collect();
        op.total.store(parts.len() as u64, Relaxed);
        let mut rest = &parts[..];
        while !rest.is_empty() {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            // Telegram takes them from one place at a time.
            let n = rest.iter().take(BATCH as usize).take_while(|p| p.src == rest[0].src).count();
            self.tg.send_to(&rest[0].src, &rest[..n].iter().map(|p| p.id).collect::<Vec<_>>(), chat).await?;
            op.done.fetch_add(n as u64, Relaxed);
            rest = &rest[n..];
        }
        Ok(json!({ "words": format!("Sent {what} to {title}") }))
    }

    pub(super) fn forget_chats(&self) {
        let mut c = lock(&self.chats);
        let _ = std::fs::remove_file(&c.at);
        let (at, stored, wake, task, placer) = (c.at.clone(), c.stored, c.wake.clone(), c.task.take(), c.placer.take());
        *c = Chats { at, stored, wake, task, placer, ..Default::default() };
    }
}

/// What to do with a running copy.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Turn {
    Pause,
    Go,
    Stop,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_for_folders_and_numbers() {
        assert_eq!(safe("Films / 2024: \"best\"", "Chat"), "Films 2024 best");
        assert_eq!(safe(" // ", "Chat"), "Chat");
        assert_eq!([0, 12, 999, 1000, 1_234_567].map(grouped), ["0", "12", "999", "1,000", "1,234,567"]);
        assert_eq!((word(Of::Video, Some(1)), word(Of::All, Some(2)), word(Of::Music, None)), ("video", "files", "songs"));
    }
}

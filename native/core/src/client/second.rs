//! A copy on a second Telegram account (src/core/accountCopy.ts and accountCopyPlan.ts): the library is also kept in a private
//! channel that another of the person's accounts owns, so it's still there if this account is lost. Telegram copies the messages
//! itself; nothing is downloaded or uploaded. The other account signs in once, to make the channel, and is signed out again.
//!
//! One way, while the app runs. It works on stored messages, so files in parts, earlier versions, empty folders and the
//! (encrypted) vault come out the same. Nothing is ever deleted there. To use the copy, sign in with the other account and
//! open it as that account's library.
use super::*;
use crate::js;
use crate::telegram::There;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_secs(60 * 60);
/// Looked over in full now and then, whatever the notes say.
const FULL: i64 = 7 * 86_400_000;
const BATCH: usize = 100;
/// Telegram doesn't like many of them without a pause.
const BETWEEN: Duration = Duration::from_millis(1500);

/// For each stored message ("main:12"): its copy's number there, and a mark of the details it was given.
type Notes = BTreeMap<String, (i64, String)>;

#[derive(Clone, Serialize, Deserialize)]
struct Chosen {
    whose: String,
    to: Channel,
    #[serde(default)]
    paused: bool,
    #[serde(default)]
    last: Option<i64>,
}
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    notes: Notes,
    /// The newest message in the copy that's known of: a newer one means another device added to it.
    newest: i64,
    /// When it was last looked over in full.
    full: i64,
}
#[derive(Default)]
struct Now {
    /// idle, checking, copying, waiting or error.
    state: &'static str,
    left: usize,
    done: usize,
    note: String,
    /// There was no connection: tried again before long.
    soon: bool,
}
struct Guest {
    tg: Telegram,
    sent: Mutex<Option<(String, String)>>,
}
pub struct Second {
    at: PathBuf,
    chosen: Option<Chosen>,
    now: Now,
    /// Goes up when it's stopped or paused, so what's still going ends.
    round: u64,
    asked: bool,
    /// The next round looks at everything that's there.
    full: bool,
    wake: Arc<tokio::sync::Notify>,
    task: Option<tokio::task::AbortHandle>,
    /// The other account, while it signs in.
    guest: Option<Arc<Guest>>,
}
impl Drop for Second {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}
impl Second {
    pub fn at(at: PathBuf) -> Second {
        let chosen = std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok());
        Second { at, chosen, now: Now::default(), round: 0, asked: true, full: false, wake: Default::default(), task: None, guest: None }
    }
    fn notes(&self) -> PathBuf {
        self.at.with_extension("notes")
    }
    fn halt(&mut self) {
        self.round += 1;
        self.now = Now { done: self.now.done, ..Default::default() };
    }
    fn go(&mut self) {
        self.asked = true;
        self.wake.notify_one();
    }
    fn write(&self) -> Res<()> {
        self.chosen.as_ref().map_or(Ok(()), |c| keep(&self.at, c))
    }
    fn forget(&mut self) {
        self.halt();
        (self.chosen, self.guest, self.now) = (None, None, Now::default());
        let _ = std::fs::remove_file(self.notes());
        let _ = std::fs::remove_file(&self.at);
    }
}
fn keep(at: &Path, what: &impl Serialize) -> Res<()> {
    let bytes = serde_json::to_vec(what).map_err(|_| other("The copy's notes couldn't be written."))?;
    private_folder(at.parent().unwrap_or(at)).and_then(|()| std::fs::write(beside(at), bytes)).and_then(|()| std::fs::rename(beside(at), at)).map_err(|e| disk(&e))
}

// ---- which ones -----------------------------------------------------------------------------------

fn note_key(i: &RawItem) -> String {
    format!("{}:{}", i.src, i.id)
}
/// A short mark of a message's details, whatever order they're written in.
fn mark(meta: Option<&Meta>) -> String {
    fn sorted(v: &Value) -> Value {
        match v {
            Value::Object(m) => m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect::<BTreeMap<_, _>>().into_iter().collect::<Meta>().into(),
            Value::Array(a) => a.iter().map(sorted).collect(),
            v => v.clone(),
        }
    }
    meta.map_or(String::new(), |m| hex(&Sha256::digest(sorted(&m.clone().into()).to_string()))[..16].into())
}
fn kind(m: Option<&Meta>) -> Option<&str> {
    m?.get("k")?.as_str()
}
/// Files, empty folders and the vault's key; not settings backups or upload links, which are this account's own.
fn wanted(i: &RawItem) -> bool {
    let trashed = i.meta.as_ref().is_some_and(|m| js::truthy(m.get("x")));
    !trashed && (!i.folder_marker || matches!(kind(i.meta.as_ref()), None | Some("folder" | "vault")))
}
#[derive(Default)]
struct Plan<'a> {
    add: Vec<&'a RawItem>,
    edit: Vec<(&'a RawItem, i64)>,
    /// Files (not messages) that are in the copy, and that will be added.
    done: usize,
    left: usize,
}
fn count(items: &[&RawItem]) -> usize {
    let one = |i: &&&RawItem| i.meta.as_ref().and_then(|m| m.get("g")).and_then(Value::as_str).map_or_else(|| note_key(i), |g| format!("g:{g}"));
    items.iter().filter(|i| !i.folder_marker).map(|i| one(&i)).collect::<std::collections::HashSet<_>>().len()
}
fn plan<'a>(items: &'a [RawItem], notes: &Notes) -> Plan<'a> {
    let mut want: Vec<&RawItem> = items.iter().filter(|i| wanted(i)).collect();
    want.sort_by_key(|i| (i.date, i.id));
    let (mut p, mut have) = (Plan::default(), vec![]);
    for i in want {
        match notes.get(&note_key(i)) {
            None => p.add.push(i),
            Some((id, was)) => {
                have.push(i);
                if *was != mark(i.meta.as_ref()) {
                    p.edit.push((i, *id));
                }
            }
        }
    }
    (p.done, p.left) = (count(&have), count(&p.add));
    p
}
/// What a message is, for finding its copy again: its Telegram file, or which folder or key it stands for.
fn what(doc: Option<i64>, marker: bool, meta: Option<&Meta>) -> Option<String> {
    if marker {
        let p = meta.and_then(|m| m.get("p")).and_then(Value::as_str).unwrap_or("/");
        return Some(format!("{}:{p}", kind(meta).unwrap_or("folder")));
    }
    doc.map(|d| d.to_string())
}
/// Which copies belong to which messages, from what's in the copy: on a new device, or when another one added some.
fn matched(items: &[RawItem], docs: &HashMap<(String, i64), i64>, mut there: Vec<There>) -> Notes {
    there.sort_by_key(|t| t.id);
    let mut free: HashMap<String, Vec<(i64, String)>> = HashMap::new();
    for t in &there {
        if let Some(w) = what(t.doc, t.folder_marker, t.meta.as_ref()) {
            free.entry(w).or_default().push((t.id, mark(t.meta.as_ref())));
        }
    }
    let mut out = Notes::new();
    // The same file can be there more than once: the one with the same details first.
    for exact in [true, false] {
        for i in items {
            let k = note_key(i);
            if out.contains_key(&k) {
                continue;
            }
            let Some(list) = what(docs.get(&(i.src.clone(), i.id)).copied(), i.folder_marker, i.meta.as_ref()).and_then(|w| free.get_mut(&w)) else { continue };
            let at = if exact { let m = mark(i.meta.as_ref()); list.iter().position(|c| c.1 == m) } else { (!list.is_empty()).then_some(0) };
            if let Some(at) = at {
                out.insert(k, list.remove(at));
            }
        }
    }
    out
}
fn shown_name(i: &RawItem) -> &str {
    let m = i.meta.as_ref();
    match m.and_then(|m| m.get("n")).and_then(Value::as_str).filter(|n| !n.is_empty()) {
        Some(n) => n,
        None if i.folder_marker || m.is_some_and(|m| js::truthy(m.get("vk"))) => "",
        None => &i.name,
    }
}

// ---- doing it -------------------------------------------------------------------------------------

/// The channel is gone, or this account may no longer post there: asking again won't help.
fn lost(e: &Error) -> bool {
    ["CHANNEL_INVALID", "CHANNEL_PRIVATE", "CHAT_WRITE_FORBIDDEN", "CHAT_ADMIN_REQUIRED", "USER_BANNED_IN_CHANNEL", "CHAT_FORBIDDEN"].iter().any(|n| e.is(n))
}
/// Why a round ended early: it was stopped, there's something newer to look at, or it didn't work.
enum End {
    Stopped,
    Again,
    Wrong(Error),
}
impl From<Error> for End {
    fn from(e: Error) -> End {
        End::Wrong(e)
    }
}

impl Client {
    /// `open`: this library is itself a copy of another account's. `copy`: null, or its name and how it's going, in words.
    pub fn second_copy(&self) -> Value {
        let s = lock(&self.second);
        let copy = s.chosen.as_ref().map(|c| {
            let n = &s.now;
            let left = |t: String| if n.left > 0 { format!("{t} {} left.", backup::many(n.left, "file")) } else { t };
            let title = match n.state {
                _ if c.paused => "Paused".into(),
                "checking" => "Checking what's new…".into(),
                "copying" if n.left > 0 => format!("Copying: {} left", backup::many(n.left, "file")),
                "copying" => "Copying changes…".into(),
                "waiting" => left(n.note.clone()),
                "error" => n.note.clone(),
                _ => c.last.map_or("Waiting to start".into(), |t| format!("Up to date. {}Checked {}.", if n.done > 0 { format!("{}. ", backup::many(n.done, "file")) } else { String::new() }, backup::ago(t, edit::now()))),
            };
            json!({ "name": c.to.title, "paused": c.paused, "state": if c.paused { "paused" } else if n.state.is_empty() { "idle" } else { n.state }, "title": title, "left": n.left, "files": n.done, "checked": c.last })
        });
        json!({ "open": self.is_copy_open(), "copy": copy })
    }
    pub(super) fn is_copy_open(&self) -> bool {
        lock(&self.channel).as_ref().is_some_and(|c| c.title.starts_with(&crate::telegram::copy_title(self.app)))
    }

    /// Copies this account may carry on with (`posting`), and those it holds itself (`own`).
    pub async fn second_find(&self) -> Res<Value> {
        let (own, posting) = self.tg.copy_channels().await?;
        let names = |l: Vec<Channel>| l.into_iter().map(|c| json!({ "id": c.id, "name": c.title })).collect::<Vec<_>>();
        Ok(json!({ "own": names(own), "posting": names(posting) }))
    }
    /// Carries on with one that was made before, or from another device.
    pub async fn second_use(&self, id: &str) -> Res<Value> {
        let c = self.tg.copy_channels().await?.1.into_iter().find(|c| c.id == id).ok_or_else(|| other("That copy isn't there any more."))?;
        self.second_begin(c)
    }
    fn second_begin(&self, to: Channel) -> Res<Value> {
        if self.is_copy_open() {
            return Err(other("You're using a copy already. Go back to this account's own library first."));
        }
        let whose = lock(&self.whose).clone().ok_or_else(|| other("Sign in first."))?;
        let mut s = lock(&self.second);
        s.forget();
        s.chosen = Some(Chosen { whose, to, paused: false, last: None });
        s.write()?;
        s.go();
        Ok(json!({ "step": "done" }))
    }

    /// The other account signs in: with its `phone`, then the `code`, maybe its `password`; with none of them, by QR code. Answers with a
    /// `step` like the app's own sign-in. Once it's in, the channel is made, the copy starts and that account is signed out again.
    pub async fn second_sign_in(&self, phone: Option<&str>, code: Option<&str>, password: Option<&str>) -> Res<Value> {
        let guest = {
            let mut s = lock(&self.second);
            if s.guest.is_none() || phone.is_some() {
                s.guest = Some(Arc::new(Guest { tg: self.tg.another(), sent: Mutex::default() }));
            }
            s.guest.clone().unwrap()
        };
        let tg = &guest.tg;
        let step = if let Some(p) = phone {
            let phone = phone_number(p)?;
            let sent = tg.send_code(&phone).await?;
            *lock(&guest.sent) = Some((phone, sent));
            return Ok(json!({ "step": "code" }));
        } else if let Some(c) = code {
            let (phone, sent) = lock(&guest.sent).clone().ok_or_else(|| other("Ask for a code first."))?;
            tg.sign_in(&phone, &sent, c).await?
        } else if let Some(p) = password {
            tg.password(p).await?
        } else {
            match tg.qr().await? {
                Qr::Show { link, expires } => return drawn(&link, expires),
                Qr::Then(s) => s,
            }
        };
        if let SignIn::Password { hint } = step {
            return Ok(json!({ "step": "password", "hint": hint }));
        }
        let made = self.tg.make_copy_channel(tg).await;
        let _ = tokio::time::timeout(Duration::from_secs(8), tg.log_out()).await;
        // Cancelled meanwhile: then it doesn't start. The empty channel can be carried on with.
        let still = lock(&self.second).guest.take_if(|g| Arc::ptr_eq(g, &guest)).is_some();
        let made = made?;
        if still { self.second_begin(made) } else { Err(cancelled()) }
    }
    pub fn second_cancel(&self) -> Value {
        lock(&self.second).guest = None;
        Value::Null
    }

    pub fn second_pause(&self, on: bool) -> Res<Value> {
        let mut s = lock(&self.second);
        if let Some(c) = &mut s.chosen {
            c.paused = on;
        }
        s.halt();
        s.write()?;
        s.go();
        Ok(Value::Null)
    }
    /// Looks at everything that's there, not just at what's new.
    pub fn second_now(&self) -> Value {
        let mut s = lock(&self.second);
        s.full = true;
        s.go();
        Value::Null
    }
    /// What's been copied stays on the other account.
    pub fn second_stop(&self) -> Value {
        lock(&self.second).forget();
        Value::Null
    }

    /// Goes on for as long as this account is open, and follows changes in the library.
    pub fn keep_second_copy(self: &Arc<Self>) {
        let mut s = lock(&self.second);
        if s.task.as_ref().is_some_and(|t| !t.is_finished()) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), s.wake.clone());
        s.task = Some(tokio::spawn(async move {
            let (mut seen, mut looked) = (0, Instant::now());
            loop {
                let Some(c) = me.upgrade() else { return };
                let changes = c.changes.load(Relaxed);
                let wait = {
                    let open = c.is_copy_open();
                    let mut s = lock(&c.second);
                    let on = s.chosen.as_ref().is_some_and(|c| !c.paused) && c.fresh.load(Relaxed) && c.signed_in() && !open;
                    let due = s.asked || (changes != seen && looked.elapsed().as_secs() > 15) || looked.elapsed() > if s.now.soon { Duration::from_secs(30) } else { EVERY };
                    if on && due { s.asked = false; None } else { Some(if s.chosen.is_some() { 3 } else { 3600 }) }
                };
                match wait {
                    None => {
                        seen = changes;
                        c.copy_to_second().await;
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

    async fn copy_to_second(&self) {
        let Some((chosen, round, full)) = ({
            let mut s = lock(&self.second);
            s.now = Now { state: "checking", done: s.now.done, ..Default::default() };
            let full = std::mem::take(&mut s.full);
            s.chosen.clone().map(|c| (c, s.round, full))
        }) else { return };
        let r = if lock(&self.whose).as_ref() == Some(&chosen.whose) {
            self.second_round(&chosen.to, round, full).await
        } else {
            Err(End::Wrong(other("This copy belongs to another library. Stop it here, and set it up again.")))
        };
        let mut s = lock(&self.second);
        if s.round != round {
            return;
        }
        let done = s.now.done;
        s.now = Now { done, ..Default::default() };
        match r {
            Ok(None) => {
                if let Some(c) = &mut s.chosen {
                    c.last = Some(edit::now());
                }
                let _ = s.write();
            }
            Ok(Some(note)) => (s.now.state, s.now.note) = ("error", note),
            Err(End::Stopped) => {}
            Err(End::Again) => s.go(),
            Err(End::Wrong(e)) => (s.now.state, s.now.soon, s.now.note) = ("error", e == Error::Offline, if lost(&e) {
                "The copy can't be reached: its channel was deleted, or this account was removed from it. Stop this copy and set up a new one.".into()
            } else {
                e.to_string()
            }),
        }
    }

    /// Does it, waiting as long as Telegram asks.
    async fn patiently<T, F: Future<Output = Res<T>>>(&self, round: u64, ask: impl Fn() -> F) -> Result<T, End> {
        let mut tries = 0;
        let going = || lock(&self.second).round == round;
        loop {
            if !going() {
                return Err(End::Stopped);
            }
            let e = match ask().await {
                Ok(v) => return if going() { Ok(v) } else { Err(End::Stopped) },
                Err(e) => e,
            };
            let asked = match &e {
                Error::Telegram { name, value: Some(s), .. } if name.starts_with("FLOOD") => Some(u64::from(*s)),
                _ => None,
            };
            tries += u64::from(asked.is_none());
            if asked.is_none() && (lost(&e) || e.signed_out() || e == Error::Offline || tries > 3) {
                return Err(e.into());
            }
            let was = asked.map(|_| {
                let mut s = lock(&self.second);
                s.now.note = e.to_string();
                std::mem::replace(&mut s.now.state, "waiting")
            });
            let until = Instant::now() + Duration::from_secs(asked.map_or(tries * 2, |s| s + 1));
            while Instant::now() < until && going() {
                tokio::time::sleep((until - Instant::now()).min(Duration::from_millis(500))).await;
            }
            if let Some(was) = was.filter(|_| going()) {
                lock(&self.second).now.state = was;
            }
        }
    }

    /// One round. Some: what couldn't be done.
    async fn second_round(&self, to: &Channel, round: u64, full: bool) -> Result<Option<String>, End> {
        let items = lock(&self.items).clone();
        let at = lock(&self.second).notes();
        let kept: Option<Kept> = if full { None } else { std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok()) };
        let newest = self.patiently(round, || self.tg.copy_newest(to)).await?;
        let mut kept = match kept.filter(|k| k.newest == newest && (0..FULL).contains(&(edit::now() - k.full))) {
            Some(k) => k,
            None => {
                let there = self.patiently(round, || self.tg.copy_list(to)).await?;
                let docs = self.patiently(round, || self.tg.file_ids(&items)).await?;
                let k = Kept { notes: matched(&items, &docs, there), newest, full: edit::now() };
                self.second_keep(round, &at, &k)?;
                k
            }
        };
        let (add, edit): (Vec<RawItem>, Vec<(RawItem, i64)>) = {
            let p = plan(&items, &kept.notes);
            let mut s = lock(&self.second);
            if s.round != round {
                return Err(End::Stopped);
            }
            s.now = Now { state: if p.add.is_empty() && p.edit.is_empty() { "checking" } else { "copying" }, left: p.left, done: p.done, ..Default::default() };
            (p.add.into_iter().cloned().collect(), p.edit.into_iter().map(|(i, id)| (i.clone(), id)).collect())
        };
        let (mut failed, mut why, mut gone) = (0, None, false);
        let nothing = Meta::new();
        let mut saved = Instant::now();
        for (item, id) in &edit {
            let meta = item.meta.as_ref().unwrap_or(&nothing);
            match self.patiently(round, || self.tg.copy_details(to, *id, shown_name(item), meta)).await {
                Ok(true) => drop(kept.notes.insert(note_key(item), (*id, mark(item.meta.as_ref())))),
                // Deleted there: copied again next time.
                Ok(false) => {
                    kept.notes.remove(&note_key(item));
                    gone = true;
                }
                Err(End::Wrong(e)) if !lost(&e) && e != Error::Offline => {
                    failed += 1;
                    why.get_or_insert(e.to_string());
                }
                Err(e) => {
                    let _ = self.second_keep(round, &at, &kept);
                    return Err(e);
                }
            }
            if saved.elapsed().as_secs() > 5 {
                self.second_keep(round, &at, &kept)?;
                saved = Instant::now();
            }
        }
        self.second_keep(round, &at, &kept)?;
        let mut rest = &add[..];
        while !rest.is_empty() {
            // Another device copying at the same time: look again, so nothing is there twice.
            if self.patiently(round, || self.tg.copy_newest(to)).await? != kept.newest {
                return Err(End::Again);
            }
            // Telegram takes them from one place at a time.
            let n = rest.iter().take(BATCH).take_while(|i| i.src == rest[0].src).count();
            let (part, later) = rest.split_at(n);
            let ids: Vec<i64> = part.iter().map(|i| i.id).collect();
            let made = self.patiently(round, || self.tg.copy_into(to, &part[0].src, &ids)).await;
            for (item, id) in part.iter().zip(made?) {
                match id {
                    Some(id) => {
                        kept.notes.insert(note_key(item), (id, mark(item.meta.as_ref())));
                        kept.newest = kept.newest.max(id);
                    }
                    None => failed += 1,
                }
            }
            self.second_keep(round, &at, &kept)?;
            let p = plan(&items, &kept.notes);
            (lock(&self.second).now.left, lock(&self.second).now.done) = (p.left, p.done);
            rest = later;
            if !rest.is_empty() {
                tokio::time::sleep(BETWEEN).await;
            }
        }
        if gone {
            return Err(End::Again);
        }
        // Not for the few new files that follow along every day.
        if failed == 0 && add.len() >= 100 {
            self.tell("The copy on your second account is up to date".into());
        }
        Ok((failed > 0).then(|| format!("{failed} couldn't be copied and will be tried again{}", why.map_or(".".into(), |w| format!(": {w}")))))
    }
    /// Not once it was stopped: a new copy has its own notes.
    fn second_keep(&self, round: u64, at: &Path, k: &Kept) -> Result<(), End> {
        let s = lock(&self.second);
        if s.round != round && s.chosen.is_none() {
            return Err(End::Stopped);
        }
        keep(at, k).map_err(End::Wrong)
    }

    // ---- on the second account: using the copy as its library ------------------------------------------

    /// Opens a copy this account holds as its library, or (None) goes back to its own. What this device kept of the library
    /// before is let go, as when signing out. Then `ready` and `refresh`, like after signing in.
    pub async fn open_copy(&self, id: Option<&str>) -> Res<()> {
        let to = match id {
            Some(id) => Some(self.tg.copy_channels().await?.0.into_iter().find(|c| c.id == id).ok_or_else(|| other("That copy isn't there any more."))?),
            None if !self.is_copy_open() => return Ok(()),
            // Found among its chats if this device doesn't know it.
            None => lock(&self.before).clone(),
        };
        let to = match to {
            Some(c) => c,
            None => self.tg.find_or_make_channel().await?,
        };
        self.open_library(to, id.is_some()).await
    }
    /// Files go into Saved Messages from now on, or into the private channel again. What's in the channel stays there; what's in
    /// Saved Messages shows either way.
    pub async fn keep_in(&self, saved: bool) -> Res<()> {
        if saved == self.in_saved() {
            return Ok(());
        }
        let to = if saved { Channel { id: crate::telegram::SAVED.into(), hash: String::new(), title: "Saved Messages".into() } } else { self.tg.find_or_make_channel().await? };
        self.open_library(to, false).await
    }
    pub fn in_saved(&self) -> bool {
        lock(&self.channel).as_ref().is_some_and(|c| c.id == crate::telegram::SAVED)
    }
    async fn open_library(&self, to: Channel, copy: bool) -> Res<()> {
        let _one = self.editing.lock().await;
        let was = if copy && !self.is_copy_open() { lock(&self.channel).clone() } else { lock(&self.before).clone() };
        self.forget();
        self.tg.use_channel(Some(&to))?;
        *lock(&self.before) = was.filter(|_| copy);
        *lock(&self.channel) = Some(to);
        lock(&self.items).clear();
        lock(&self.since).clear();
        lock(&self.unfinished).clear();
        self.known.store(false, Relaxed);
        self.sort();
        Ok(())
    }
    pub(super) fn forget_second(&self) {
        lock(&self.second).forget();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: i64, meta: Value) -> RawItem {
        let folder_marker = meta.get("k").is_some();
        serde_json::from_value(json!({ "src": "main", "id": id, "date": id, "name": format!("{id}.jpg"), "meta": meta, "folderMarker": folder_marker })).unwrap()
    }

    #[test]
    fn what_goes_there_and_what_was_changed() {
        let items = [
            item(1, json!({ "v": 1, "p": "/" })), item(2, json!({ "v": 1, "p": "/", "g": "x", "i": 0, "c": 2 })), item(3, json!({ "v": 1, "p": "/", "g": "x", "i": 1, "c": 2 })),
            item(4, json!({ "v": 1, "p": "/", "x": 5 })), item(5, json!({ "v": 1, "p": "/A", "k": "folder" })), item(6, json!({ "v": 1, "p": "/", "k": "prefs" })),
        ];
        let p = plan(&items, &Notes::new());
        assert_eq!((p.add.iter().map(|i| i.id).collect::<Vec<_>>(), p.done, p.left), (vec![1, 2, 3, 5], 0, 2));
        // Details in another order are the same details.
        let same = json!({ "p": "/", "v": 1 });
        let notes = Notes::from([("main:1".into(), (9, mark(same.as_object()))), ("main:5".into(), (10, "old".into()))]);
        let p = plan(&items, &notes);
        assert_eq!((p.edit.iter().map(|e| (e.0.id, e.1)).collect::<Vec<_>>(), p.done, p.left), (vec![(5, 10)], 1, 1));
    }

    #[test]
    fn copies_are_found_again() {
        let (a, b) = (json!({ "v": 1, "p": "/A" }), json!({ "v": 1, "p": "/B" }));
        let items = [item(1, a.clone()), item(2, b.clone()), item(3, json!({ "v": 1, "p": "/New" })), item(5, json!({ "v": 1, "p": "/A", "k": "folder" }))];
        // 1 and 2 are the same file in two folders; 3 was moved since.
        let docs = HashMap::from([(("main".to_string(), 1), 70), (("main".to_string(), 2), 70), (("main".to_string(), 3), 71)]);
        let there = |id, doc, meta: &Value| There { id, doc, meta: meta.as_object().cloned(), folder_marker: doc.is_none() };
        let n = matched(&items, &docs, vec![there(20, Some(70), &b), there(21, Some(70), &a), there(22, Some(71), &a), there(23, None, &json!({ "v": 1, "p": "/A", "k": "folder" })), there(24, Some(99), &a)]);
        assert_eq!(n.iter().map(|(k, v)| (k.as_str(), v.0)).collect::<Vec<_>>(), [("main:1", 21), ("main:2", 20), ("main:3", 22), ("main:5", 23)]);
        assert_eq!(plan(&items, &n).edit.len(), 1);
    }
}

//! Upload links (src/core/uploadLinks.ts and uploadBot.ts): anyone with a link can send files into one folder, through the
//! person's own Telegram bot. They need Telegram, not Nimbus, and never see what's in the folder.
//!
//! There's no server. Whichever of the person's apps is open answers the bot, and has Telegram copy each file into the storage
//! channel with its folder; nothing is downloaded. Telegram holds what people send for a day, so files sent while every app is
//! closed arrive when one opens in time.
//!
//! The list of links is a message in the storage channel, pinned so the bot can read it. The bot's key is a note in the person's
//! Saved Messages, which bots can't read, and only in memory here. It's part of every address the bot is asked at, so addresses and
//! raw network errors are never shown or kept.
use super::*;
use crate::js;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const TAG: &str = "#nimbusuploadbot";
/// A Telegram message holds 4096 characters: room for its first line.
const MOST: usize = 3900;
const DAY: i64 = 86_400_000;
/// Another device's bot, or a new key, is noticed within this.
const LOOK: Duration = Duration::from_secs(60 * 60);
const RANK: &str = "Upload links";

// ---- the bot's own way of talking ------------------------------------------------------------------

/// Telegram's answer when it says no. 0: it couldn't be reached.
#[derive(Debug)]
pub struct Refused {
    pub code: i64,
    pub text: String,
    /// Seconds to wait.
    pub after: Option<u64>,
}
/// Telegram's web address for bots, or the made-up one.
pub trait BotApi: Send + Sync {
    fn ask(&self, key: &str, method: &str, form: &[(&str, String)]) -> Result<Value, Refused>;
}
pub(super) struct Web;
impl BotApi for Web {
    #[allow(deprecated)] // like in smart.rs
    fn ask(&self, key: &str, method: &str, form: &[(&str, String)]) -> Result<Value, Refused> {
        use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
        static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
        let web = AGENT.get_or_init(|| {
            let tls = TlsConfig::builder().provider(TlsProvider::Rustls).root_certs(RootCerts::WebPki).unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider())).build();
            // An answer to "anything new?" may take 25 seconds.
            ureq::Agent::config_builder().tls_config(tls).http_status_as_error(false).timeout_connect(Some(Duration::from_secs(20))).timeout_global(Some(Duration::from_secs(60))).user_agent("Nimbus").build().new_agent()
        });
        let away = || Refused { code: 0, text: "Can't reach Telegram's bot server. Check your internet connection.".into(), after: None };
        let mut got = web.post(format!("https://api.telegram.org/bot{key}/{method}")).send_form(form.iter().map(|(k, v)| (*k, v.as_str()))).map_err(|_| away())?;
        let status = i64::from(got.status().as_u16());
        let text = got.body_mut().with_config().limit(20_000_000).read_to_string().map_err(|_| away())?;
        let Ok(mut a) = serde_json::from_str::<Value>(&text) else { return Err(Refused { code: status, text: format!("Telegram's bot server answered with error {status}."), after: None }) };
        if a["ok"] == true {
            return Ok(a["result"].take());
        }
        Err(Refused { code: a["error_code"].as_i64().unwrap_or(status), text: a["description"].as_str().unwrap_or("Telegram refused the request.").into(), after: a["parameters"]["retry_after"].as_u64() })
    }
}

fn is_key(t: &str) -> bool {
    t.split_once(':').is_some_and(|(n, k)| (5..=15).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()) && (30..=64).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}

// ---- links ------------------------------------------------------------------------------------------

/// As the current app writes it.
#[derive(Clone, Serialize, Deserialize)]
struct Link {
    /// Its code.
    c: String,
    /// The folder.
    p: String,
    /// When it was made.
    #[serde(default)]
    t: i64,
    /// The name people see, if that isn't the folder's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    n: Option<String>,
    /// When it ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    off: Option<i64>,
}
impl Link {
    fn label(&self) -> &str {
        self.n.as_deref().filter(|n| !n.is_empty()).unwrap_or(if self.p == "/" { "Home" } else { last(&self.p) })
    }
    fn state(&self, now: i64) -> &'static str {
        if self.off.is_some_and(|o| o != 0) { "off" } else if self.x.is_some_and(|x| x != 0 && x <= now) { "expired" } else { "on" }
    }
    fn words(&self, now: i64) -> String {
        match (self.state(now), self.x.filter(|x| *x != 0)) {
            ("off", _) => "Off".into(),
            ("expired", _) => "Expired".into(),
            (_, None) => "No end date".into(),
            (_, Some(x)) => match (x - now + DAY - 1) / DAY {
                ..=1 => "Ends within a day".into(),
                n => format!("Ends in {n} days"),
            },
        }
    }
}

/// Which app and channel a link belongs to is in its code, so whichever app answers knows where files go.
fn make_code(channel: &str, app: App) -> Res<String> {
    const ABC: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut n: u64 = channel.strip_prefix("-100").and_then(|n| n.parse().ok()).ok_or_else(|| other("The saved channel isn't readable."))?;
    let mut digits = vec![];
    while n > 0 {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
    }
    let mut r = [0u8; 10];
    getrandom::getrandom(&mut r).map_err(|_| other("This device has no random numbers right now. Try again."))?;
    Ok(format!("{}{}_{}", if app == App::Tv { 't' } else { 'n' }, digits.iter().rev().collect::<String>(), r.map(|b| ABC[usize::from(b) % ABC.len()] as char).iter().collect::<String>()))
}
/// The app's name and the channel.
fn parse_code(code: &str) -> Option<(&'static str, String)> {
    let app = match code.chars().next()? { 'n' => "Nimbus", 't' => "Nimbus TV", _ => return None };
    let (n, r) = code[1..].split_once('_')?;
    let fine = (1..=13).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()) && r.len() == 10 && r.bytes().all(|b| b.is_ascii_alphanumeric());
    fine.then(|| u64::from_str_radix(n, 36).ok()).flatten().map(|n| (app, format!("-100{n}")))
}

// ---- what's going on ----------------------------------------------------------------------------------

#[derive(Clone)]
struct Bot {
    key: String,
    id: i64,
    username: String,
    name: String,
}
/// A channel's list, as the bot sees it.
#[derive(Clone)]
struct Listed {
    links: Vec<Link>,
    owner: String,
    at: i64,
}
pub struct Links {
    pub(super) web: Arc<dyn BotApi>,
    bot: Option<Bot>,
    /// When the note with its key was read.
    looked: Option<Instant>,
    /// starting, running, elsewhere, retrying or rejected.
    status: &'static str,
    saved: usize,
    /// The bot that's an admin of this channel already.
    admin: Option<(i64, String)>,
    /// Goes up when the bot changes, so what's still going ends.
    round: u64,
    offset: i64,
    fails: u32,
    until: Option<Instant>,
    /// Files that arrived in this library: how many times, and the last in words.
    news: (u64, String),
    /// Which link each person's chat uses, and when they were told that words aren't saved.
    guests: HashMap<i64, String>,
    told: HashMap<i64, Instant>,
    lists: HashMap<String, (Instant, Option<Listed>)>,
    /// One question for news at a time, also just after the bot was connected again.
    one: Arc<Mutex<()>>,
    wake: Arc<tokio::sync::Notify>,
    task: Option<tokio::task::AbortHandle>,
}
impl Drop for Links {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}
impl Links {
    pub fn new(web: Arc<dyn BotApi>) -> Links {
        Links {
            web, bot: None, looked: None, status: "starting", saved: 0, admin: None, round: 0, offset: 0, fails: 0, until: None, news: (0, String::new()), guests: HashMap::new(), told: HashMap::new(),
            lists: HashMap::new(), one: Default::default(), wake: Default::default(), task: None,
        }
    }
    fn set(&mut self, bot: Option<Bot>) {
        let same = matches!((&self.bot, &bot), (Some(a), Some(b)) if a.key == b.key) || (self.bot.is_none() && bot.is_none());
        self.looked = Some(Instant::now());
        self.bot = bot;
        if !same {
            self.round += 1;
            (self.status, self.offset, self.fails, self.until) = ("starting", 0, 0, None);
            (self.guests, self.lists) = Default::default();
            self.wake.notify_one();
        }
    }
}
/// How many times files arrived, and the last of it in words.
pub(super) fn news(c: &Client) -> (u64, String) {
    lock(&c.links).news.clone()
}

/// Couldn't be finished because the network or Telegram is down: Telegram hands it over again.
struct Later;
/// Why a link isn't taken, or what it is.
type Known = Result<(Link, String, String, &'static str), String>;

impl From<Refused> for Error {
    fn from(r: Refused) -> Error {
        if r.code == 0 { Error::Offline } else { Error::Other(r.text) }
    }
}
fn escaped(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}
/// Words from people who send files go into details: one line, and never something that looks like details itself.
fn clean(s: &str, most: usize) -> String {
    js::head(s.replace(['\r', '\n', '\t'], " ").replace(crate::config::META_TAG, "nimbus ").trim(), most)
}
fn sender(f: &Value) -> String {
    let name = [f["first_name"].as_str(), f["last_name"].as_str()].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let name = if name.trim().is_empty() { f["username"].as_str().map(|u| format!("@{u}")).unwrap_or_default() } else { name };
    Some(clean(&name, 64)).filter(|n| !n.is_empty()).unwrap_or_else(|| "Someone".into())
}
/// The name of what's in a message. Telegram has none for photos and voice notes.
fn file_name(m: &Value) -> Option<String> {
    let t = chrono::DateTime::from_timestamp(m["date"].as_i64().unwrap_or(0), 0).unwrap_or_default().format("%Y-%m-%d_%H-%M-%S");
    let named = |k: &str, or: String| m.get(k).map(|x| x["file_name"].as_str().filter(|n| !n.is_empty()).map_or(or, Into::into));
    named("animation", format!("animation_{t}.mp4")).or_else(|| named("document", format!("file_{t}"))).or_else(|| named("video", format!("video_{t}.mp4"))).or_else(|| {
        let a = m.get("audio")?;
        let said = [a["performer"].as_str(), a["title"].as_str()].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" - ");
        named("audio", if said.is_empty() { format!("audio_{t}.mp3") } else { format!("{said}.mp3") })
    }).or_else(|| m.get("voice").map(|_| format!("voice_{t}.ogg"))).or_else(|| m.get("photo").map(|_| format!("photo_{t}.jpg")))
}
fn start_in(url: &str) -> Option<String> {
    let at = url.find("?start=").or_else(|| url.find("&start="))? + 7;
    Some(url[at..].chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')).take(64).collect::<String>()).filter(|c| !c.is_empty())
}

impl Client {
    // ---- the list --------------------------------------------------------------------------------------

    /// The newest list, and every message that is one: an older one may be left from a change that was cut short.
    fn link_list(&self) -> (Vec<Link>, i64, Vec<RawItem>) {
        let mut all: Vec<RawItem> = lock(&self.items).iter().filter(|i| i.folder_marker && i.src == "main" && i.meta.as_ref().is_some_and(|m| m.get("k").and_then(Value::as_str) == Some("links"))).cloned().collect();
        let at = |i: &RawItem| i.meta.as_ref().and_then(|m| m.get("at")).and_then(Value::as_i64).unwrap_or(0);
        all.sort_by_key(|i| std::cmp::Reverse((at(i), i.id)));
        let links = all.first().and_then(|i| i.meta.as_ref()?.get("lk").cloned()).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
        (links, all.first().map_or(0, at), all)
    }

    /// Writes the list, pins it where the bot reads it, and removes the one before, so the bot never reads an old one.
    async fn links_write(&self, links: Vec<Link>) -> Res<()> {
        self.own_storage()?;
        let owner = self.tg.account().await.map(|a| a.name.split_whitespace().next().unwrap_or_default().chars().take(40).collect::<String>())?;
        let m: Meta = [("v", json!(1)), ("k", json!("links")), ("p", json!("/")), ("lk", json!(links)), ("o", json!(owner)), ("at", json!(edit::now()))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        if crate::config::META_TAG.len() + js::len(&Value::Object(m.clone()).to_string()) > MOST {
            return Err(other("That's more upload links than Nimbus can keep. Delete a few you don't use any more."));
        }
        let _one = self.editing.lock().await;
        let old = self.link_list().2;
        let item = self.tg.add_marker(&m).await?;
        let id = item.id;
        self.put(vec![item], vec![]);
        // A bot that's being asked this very moment goes by the new list, not by the one it read a few seconds ago.
        if let Some(c) = self.tg.storage_number() {
            let at = m.get("at").and_then(Value::as_i64).unwrap_or(0);
            lock(&self.links).lists.insert(c, (Instant::now(), Some(Listed { links, owner, at })));
        }
        self.tg.pin("main", id).await?;
        let ids: Vec<i64> = old.iter().map(|i| i.id).collect();
        // One that stays is harmless: the newest counts.
        if !ids.is_empty() && self.tg.remove("main", &ids).await.is_ok() {
            self.put(vec![], old.iter().map(edit::key_of).collect());
        }
        if let Some(c) = self.tg.storage_number() {
            lock(&self.links).lists.remove(&c);
        }
        Ok(())
    }

    fn link_shown(&self, l: &Link, bot: Option<&str>) -> Value {
        let now = edit::now();
        let place = if l.p == "/" { "Home" } else { &l.p };
        json!({ "code": l.c, "url": bot.map(|b| format!("https://t.me/{b}?start={}", l.c)), "label": l.label(), "folder": l.p, "on": l.state(now) != "off", "works": l.state(now) == "on", "ends": l.words(now), "words": format!("{place} · {}", l.words(now)) })
    }

    /// The `bot`, if one is connected, and the `links`, newest first.
    pub async fn upload_links(&self) -> Res<Value> {
        if lock(&self.links).looked.is_none() {
            self.bot_find().await?;
        }
        let (bot, status, saved) = { let s = lock(&self.links); (s.bot.clone(), s.status, s.saved) };
        let mut links = self.link_list().0;
        links.sort_by_key(|l| std::cmp::Reverse(l.t));
        let words = match status {
            "running" => "Answering on this device",
            "elsewhere" => "Another device or tab is answering",
            "retrying" => "Can't reach Telegram right now, trying again",
            "rejected" => "Telegram doesn't accept the bot's key any more. If it was changed in BotFather, disconnect and connect again with the new one.",
            _ => "Starting…",
        };
        let words = if saved == 0 { words.to_string() } else { format!("{words} · {saved} file{} saved by this device", if saved == 1 { "" } else { "s" }) };
        Ok(json!({
            "bot": bot.as_ref().map(|b| json!({ "username": b.username, "name": b.name, "status": status, "words": words })),
            "links": links.iter().map(|l| self.link_shown(l, bot.as_ref().map(|b| b.username.as_str()))).collect::<Vec<_>>(),
        }))
    }

    /// Makes one. `days`: how long it works, 0 is until it's turned off.
    pub async fn upload_link_make(&self, folder: &str, name: &str, days: i64) -> Res<Value> {
        let Some(bot) = lock(&self.links).bot.clone() else { return Err(other("Connect your upload bot first.")) };
        let channel = self.own_storage()?;
        if lock(&self.links).admin.as_ref() != Some(&(bot.id, channel.clone())) {
            self.tg.let_bot_post(&bot.username, RANK).await?;
            lock(&self.links).admin = Some((bot.id, channel.clone()));
        }
        let now = edit::now();
        let mut l = Link { c: make_code(&channel, self.app)?, p: meta::norm_path(folder), t: now, n: None, x: (days > 0).then(|| now + days * DAY), off: None };
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect::<String>();
        if !name.is_empty() && name != l.label() {
            l.n = Some(name);
        }
        let mut all = self.link_list().0;
        all.push(l.clone());
        self.links_write(all).await?;
        Ok(self.link_shown(&l, Some(&bot.username)))
    }

    /// Turns one on or off, or without `on` deletes it. What was sent already stays.
    pub async fn upload_link_set(&self, code: &str, on: Option<bool>) -> Res<Value> {
        let mut all = self.link_list().0;
        let Some(i) = all.iter().position(|l| l.c == code) else { return Err(other("That upload link is gone. It may have been deleted on another device.")) };
        match on {
            Some(on) => all[i].off = (!on).then_some(1),
            None => drop(all.remove(i)),
        }
        self.links_write(all).await?;
        self.upload_links().await
    }

    /// Links into a folder that was renamed follow it.
    pub(super) async fn links_follow(&self, from: &str, to: &str) -> Res<()> {
        let mut all = self.link_list().0;
        let mut any = false;
        for l in all.iter_mut().filter(|l| under(&l.p, from)) {
            l.p = format!("{to}{}", &l.p[from.len()..]);
            any = true;
        }
        if any { self.links_write(all).await } else { Ok(()) }
    }
    /// Links into a folder that was deleted go too, so nobody fills it again.
    pub(super) async fn links_drop(&self, folder: &str) -> Res<()> {
        let (all, ..) = self.link_list();
        let n = all.len();
        let left: Vec<Link> = all.into_iter().filter(|l| !under(&l.p, folder)).collect();
        if left.len() < n { self.links_write(left).await } else { Ok(()) }
    }

    // ---- the bot ----------------------------------------------------------------------------------------

    async fn bot(&self, key: &str, method: &'static str, form: Vec<(&'static str, String)>) -> Result<Value, Refused> {
        let (web, key) = (lock(&self.links).web.clone(), key.to_string());
        tokio::task::spawn_blocking(move || web.ask(&key, method, &form)).await.unwrap_or(Err(Refused { code: 0, text: "Something went wrong. Try again.".into(), after: None }))
    }

    /// Reads the note another device, or the other app, may have left.
    async fn bot_find(&self) -> Res<()> {
        let note = self.tg.note(TAG).await?;
        let bot = note.and_then(|n| serde_json::from_str::<Value>(&n).ok()).and_then(|j| {
            let (key, username) = (j["t"].as_str().filter(|t| is_key(t))?.to_string(), j["u"].as_str().filter(|u| !u.is_empty())?.to_string());
            Some(Bot { key, id: j["id"].as_i64().unwrap_or(0), name: j["n"].as_str().unwrap_or(&username).into(), username })
        });
        lock(&self.links).set(bot);
        Ok(())
    }

    /// Checks the key, lets the bot post into the channel, and starts answering.
    pub async fn bot_connect(&self, key: &str) -> Res<Value> {
        let key = key.trim();
        let key = key.strip_prefix("bot").unwrap_or(key).to_string();
        if !is_key(&key) {
            return Err(other("That doesn't look like a bot token. In BotFather: /mybots → your bot → API Token, then copy the whole line."));
        }
        let channel = self.own_storage()?;
        let me = match self.bot(&key, "getMe", vec![]).await {
            Err(e) if e.code == 401 || e.code == 404 => return Err(other("Telegram didn't accept that token. Copy it again from BotFather (/mybots → your bot → API Token).")),
            x => x?,
        };
        let username = me["username"].as_str().filter(|_| me["is_bot"] == true).ok_or_else(|| other("That token isn't a bot's."))?.to_string();
        // One would take the bot's messages away from the apps.
        if self.bot(&key, "getWebhookInfo", vec![]).await.is_ok_and(|h| h["url"].as_str().is_some_and(|u| !u.is_empty())) {
            self.bot(&key, "deleteWebhook", vec![("drop_pending_updates", "false".into())]).await?;
        }
        self.tg.let_bot_post(&username, RANK).await?;
        let bot = Bot { id: me["id"].as_i64().unwrap_or(0), name: me["first_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&username).into(), username, key };
        // What people see before they start it. Fine without.
        let _ = self.bot(&bot.key, "setMyShortDescription", vec![("short_description", "Collects files for Nimbus upload links.".into())]).await;
        let _ = self.bot(&bot.key, "setMyDescription", vec![("description", "This bot collects files for Nimbus upload links. Open the link you were given, then send your photos, videos and files here.".into())]).await;
        let note = json!({ "t": bot.key, "id": bot.id, "u": bot.username, "n": bot.name });
        self.tg.set_note(TAG, Some(&format!("🤖 Upload bot for Nimbus and Nimbus TV (@{}). This message holds the bot's key: keep it private, and delete it to disconnect the bot everywhere.\n{TAG} {note}", bot.username))).await?;
        {
            let mut s = lock(&self.links);
            s.admin = Some((bot.id, channel));
            s.set(None);
            s.set(Some(bot));
        }
        self.upload_links().await
    }

    /// Everywhere, and in both apps: its links stop working.
    pub async fn bot_disconnect(&self) -> Res<Value> {
        self.tg.set_note(TAG, None).await?;
        lock(&self.links).set(None);
        self.upload_links().await
    }

    /// The way a file takes, step by step, without sending anything: each with `ok` and `text`.
    pub async fn bot_check(&self) -> Res<Value> {
        let Some(bot) = lock(&self.links).bot.clone() else { return Err(other("No bot connected.")) };
        let mut out = vec![];
        let mut say = |ok: bool, text: String| { out.push(json!({ "ok": ok, "text": text })); ok };
        let go = match self.bot(&bot.key, "getMe", vec![]).await {
            Ok(me) => say(true, format!("Telegram accepts the key for @{}.", me["username"].as_str().unwrap_or(&bot.username))),
            Err(e) if e.code == 401 => say(false, "Telegram no longer accepts the bot's key. Was it changed in BotFather? Connect the bot again with the new token.".into()),
            Err(e) => say(false, e.text),
        };
        let Some(channel) = self.tg.storage_number().filter(|_| go) else { return Ok(out.into()) };
        let there = match self.bot(&bot.key, "getChatMember", vec![("chat_id", channel.clone()), ("user_id", bot.id.to_string())]).await {
            Ok(m) if m["status"] == "administrator" && m["can_post_messages"] != false => say(true, "The bot can post into your channel.".into()),
            Ok(_) => say(false, "The bot isn't an admin of your channel. Make a new link to add it again.".into()),
            Err(e) => say(false, format!("The bot can't see your channel ({}). Make a new link to add it again.", e.text)),
        };
        if !there {
            // The next link adds it.
            lock(&self.links).admin = None;
            return Ok(out.into());
        }
        if self.link_list().2.is_empty() {
            self.links_write(vec![]).await?;
        }
        let want = self.link_list().1;
        match self.links_read(&bot.key, &channel, true).await {
            Ok(Some(l)) if l.at == want => say(true, "The bot reads your list of links.".into()),
            Ok(Some(_)) => say(false, "The bot reads an old list of links. Change any link to write it again.".into()),
            Ok(None) => say(false, "The bot can't find your list of links. Change any link to write it again.".into()),
            Err(e) => say(false, format!("The bot can't read your list of links: {}", e.text)),
        };
        match lock(&self.links).status {
            "running" => say(true, "This device is answering the bot right now.".into()),
            "elsewhere" => say(true, "Another device or tab is answering the bot right now.".into()),
            _ => say(false, "No app is answering the bot on this device yet. It starts by itself while the app is open.".into()),
        };
        Ok(out.into())
    }

    // ---- a bot that puts its own downloads here ------------------------------------------------------------

    /// What such a bot needs to be told (`env`). With its `username`, it may post into the channel: `added` is its name.
    pub async fn downloader_bot(&self, username: Option<&str>) -> Res<Value> {
        let channel = self.own_storage()?;
        let added = match username { Some(u) => Some(self.tg.let_bot_post(u, "Downloader").await?), None => None };
        Ok(json!({ "env": format!("LEECH_CHAT_ID={channel}\nNIMBUS_CAPTIONS=true"), "added": added }))
    }

    // ---- answering ------------------------------------------------------------------------------------------

    /// Goes on for as long as this account is open.
    pub fn keep_links(self: &Arc<Self>) {
        let mut s = lock(&self.links);
        if s.task.as_ref().is_some_and(|t| !t.is_finished()) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), s.wake.clone());
        s.task = Some(tokio::spawn(async move {
            loop {
                let Some(c) = me.upgrade() else { return };
                let on = c.signed_in() && c.fresh.load(Relaxed) && !c.is_copy_open();
                if on && lock(&c.links).looked.is_none_or(|l| l.elapsed() > LOOK) && c.bot_find().await.is_err() {
                    // Not now: what's known stays, and it's tried again before long.
                    let mut s = lock(&c.links);
                    s.until = Some(Instant::now() + Duration::from_secs(20));
                }
                let next = {
                    let s = lock(&c.links);
                    let ready = on && s.status != "rejected" && s.until.is_none_or(|u| u <= Instant::now());
                    s.bot.clone().filter(|_| ready).map(|b| (b, s.round, s.offset, s.web.clone(), s.one.clone()))
                };
                let Some((bot, round, offset, web, one)) = next else {
                    let wait = { let s = lock(&c.links); if !on || s.looked.is_none() { Duration::from_secs(2) } else { s.until.map_or(Duration::from_secs(60), |u| u.saturating_duration_since(Instant::now()).min(Duration::from_secs(60))) } };
                    drop(c);
                    let _ = tokio::time::timeout(wait.max(Duration::from_millis(200)), wake.notified()).await;
                    continue;
                };
                // The account may be closed while Telegram is thinking.
                drop(c);
                let key = bot.key.clone();
                let got = tokio::task::spawn_blocking(move || {
                    let _one = lock(&one);
                    let mut form = vec![("timeout", "25".to_string()), ("allowed_updates", "[\"message\"]".into())];
                    if offset != 0 {
                        form.push(("offset", offset.to_string()));
                    }
                    web.ask(&key, "getUpdates", &form)
                }).await;
                let (Some(c), Ok(got)) = (me.upgrade(), got) else { return };
                if lock(&c.links).round == round {
                    c.bot_answer(&bot, round, got).await;
                }
            }
        }).abort_handle());
    }

    async fn bot_answer(&self, bot: &Bot, round: u64, got: Result<Value, Refused>) {
        let updates = match got {
            Ok(u) => u.as_array().cloned().unwrap_or_default(),
            Err(e) => {
                let mut s = lock(&self.links);
                let wait = match e.code {
                    // Another device is answering, and its question ended this one. It may; this one looks again in a while.
                    409 => { s.status = "elsewhere"; 40 + u64::from(edit::now().unsigned_abs() as u8) % 20 }
                    401 | 404 => { s.status = "rejected"; 3600 }
                    429 => { s.status = "retrying"; e.after.unwrap_or(5) + 1 }
                    _ => { s.status = "retrying"; s.fails += 1; (3 << s.fails.min(5) >> 1).min(60) }
                };
                s.until = Some(Instant::now() + Duration::from_secs(wait));
                return;
            }
        };
        {
            let mut s = lock(&self.links);
            (s.status, s.fails) = ("running", 0);
        }
        let mut arrived: BTreeMap<String, (usize, Vec<String>)> = BTreeMap::new();
        for u in &updates {
            if self.bot_handle(bot, round, u, &mut arrived).await.is_err() {
                // The rest comes again.
                let mut s = lock(&self.links);
                if s.round == round {
                    (s.status, s.until) = ("retrying", Some(Instant::now() + Duration::from_secs(10)));
                }
                break;
            }
            let mut s = lock(&self.links);
            if s.round != round {
                return;
            }
            s.offset = u["update_id"].as_i64().unwrap_or(s.offset - 1) + 1;
        }
        for (label, (n, from)) in arrived {
            let words = format!("{} from {} arrived in {label}", if n == 1 { "A file".into() } else { format!("{n} files") }, from.join(", "));
            let mut s = lock(&self.links);
            s.news = (s.news.0 + 1, words);
        }
    }

    /// Waits out what Telegram asks for: thirty photos at once are more than a bot may post in a minute.
    async fn bot_patient(&self, round: u64, key: &str, method: &'static str, form: Vec<(&'static str, String)>) -> Result<Result<Value, Refused>, Later> {
        let mut tries = 0;
        loop {
            if lock(&self.links).round != round {
                return Err(Later);
            }
            let wait = match self.bot(key, method, form.clone()).await {
                Err(e) if e.code == 429 => e.after.unwrap_or(5) * 1000 + 300,
                Err(e) if e.code == 0 || e.code >= 500 => {
                    tries += 1;
                    if tries > 4 {
                        return Err(Later);
                    }
                    1500 << (tries - 1)
                }
                x => return Ok(x),
            };
            tokio::time::sleep(Duration::from_millis(wait)).await;
        }
    }
    async fn bot_say(&self, round: u64, key: &str, chat: i64, text: String, html: bool) -> Result<Option<i64>, Later> {
        let mut form = vec![("chat_id", chat.to_string()), ("text", text), ("link_preview_options", "{\"is_disabled\":true}".into())];
        if html {
            form.push(("parse_mode", "HTML".into()));
        }
        // Someone who blocked the bot meanwhile isn't told.
        Ok(self.bot_patient(round, key, "sendMessage", form).await?.ok().and_then(|m| m["message_id"].as_i64()))
    }

    /// The pinned list of a channel, as the bot sees it. Kept for 20 seconds.
    async fn links_read(&self, key: &str, channel: &str, fresh: bool) -> Result<Option<Listed>, Refused> {
        if let Some((at, l)) = lock(&self.links).lists.get(channel).filter(|l| !fresh && l.0.elapsed() < Duration::from_secs(20)) {
            let _ = at;
            return Ok(l.clone());
        }
        let c = self.bot(key, "getChat", vec![("chat_id", channel.into())]).await?;
        let list = c["pinned_message"]["text"].as_str().and_then(meta::parse_caption).filter(|m| m.get("k").and_then(Value::as_str) == Some("links")).map(|m| Listed {
            links: m.get("lk").cloned().and_then(|l| serde_json::from_value(l).ok()).unwrap_or_default(),
            owner: m.get("o").and_then(Value::as_str).unwrap_or_default().into(),
            at: m.get("at").and_then(Value::as_i64).unwrap_or(0),
        });
        lock(&self.links).lists.insert(channel.into(), (Instant::now(), list.clone()));
        Ok(list)
    }

    async fn link_known(&self, key: &str, code: &str) -> Result<Known, Later> {
        let Some((app, channel)) = parse_code(code) else { return Ok(Err("That isn't an upload link. Open the link you were given again.".into())) };
        let list = match self.links_read(key, &channel, false).await {
            Ok(l) => l,
            Err(e) if e.code == 0 || e.code >= 500 || e.code == 429 => return Err(Later),
            // A list that can't be read lets nobody in.
            Err(_) => return Ok(Err("This upload link isn't working right now. Ask the person who sent it.".into())),
        };
        let Some((l, owner)) = list.and_then(|l| Some((l.links.iter().find(|x| x.c == code)?.clone(), l.owner))) else {
            return Ok(Err("This upload link doesn't work any more. Ask the person who sent it for a new one.".into()));
        };
        Ok(match l.state(edit::now()) {
            "off" => Err("This upload link has been turned off.".into()),
            "expired" => Err("This upload link has expired. Ask the person who sent it for a new one.".into()),
            _ => Ok((l, owner, channel, app)),
        })
    }

    async fn bot_welcome(&self, bot: &Bot, round: u64, chat: i64, code: Option<&str>) -> Result<(), Later> {
        let key = &bot.key;
        let Some(code) = code else {
            return self.bot_say(round, key, chat, "This bot collects files for Nimbus upload links. Open the upload link you were given, then send your photos, videos and files here.".into(), false).await.map(drop);
        };
        let of = || vec![("chat_id", chat.to_string())];
        let (link, owner, _, app) = match self.link_known(key, code).await? {
            Ok(l) => l,
            Err(why) => {
                lock(&self.links).guests.remove(&chat);
                let _ = self.bot(key, "unpinAllChatMessages", of()).await;
                return self.bot_say(round, key, chat, why, false).await.map(drop);
            }
        };
        let who = if owner.is_empty() { "the".into() } else { format!("{}'s", escaped(&owner)) };
        let text = format!(
            "📥 <b>Send files for “{}”</b>\nThey go straight into {who} {app}. Photos, videos and documents, up to 2 GB each.\n\nEach file gets a 👍 once it's saved. No 👍 after a day? Send it again.\n\n<a href=\"https://t.me/{}?start={code}\">Upload link</a>",
            escaped(link.label()), bot.username
        );
        let sent = self.bot_say(round, key, chat, text, true).await?;
        lock(&self.links).guests.insert(chat, code.into());
        // Pinned, it tells any of the person's apps later which link this chat uses.
        let _ = self.bot(key, "unpinAllChatMessages", of()).await;
        if let Some(id) = sent {
            let _ = self.bot(key, "pinChatMessage", [of(), vec![("message_id", id.to_string()), ("disable_notification", "true".into())]].concat()).await;
        }
        Ok(())
    }

    async fn guest_code(&self, key: &str, chat: i64) -> Result<Option<String>, Later> {
        if let Some(c) = lock(&self.links).guests.get(&chat) {
            return Ok(Some(c.clone()));
        }
        let c = match self.bot(key, "getChat", vec![("chat_id", chat.to_string())]).await {
            Ok(c) => c,
            Err(e) if e.code == 0 || e.code >= 500 || e.code == 429 => return Err(Later),
            Err(_) => return Ok(None),
        };
        let pin = &c["pinned_message"];
        let code = pin["entities"].as_array().into_iter().flatten().filter_map(|e| e["url"].as_str()).chain(pin["text"].as_str()).find_map(start_in);
        if let Some(c) = &code {
            lock(&self.links).guests.insert(chat, c.clone());
        }
        Ok(code)
    }

    /// One message from someone who has a link.
    async fn bot_handle(&self, bot: &Bot, round: u64, u: &Value, arrived: &mut BTreeMap<String, (usize, Vec<String>)>) -> Result<(), Later> {
        let (m, key) = (&u["message"], &bot.key);
        let (Some(chat), "private", false) = (m["chat"]["id"].as_i64(), m["chat"]["type"].as_str().unwrap_or_default(), m["from"]["is_bot"] == true) else { return Ok(()) };
        let text = m["text"].as_str().unwrap_or_default();
        if text.strip_prefix("/start").is_some_and(|r| r.is_empty() || r.starts_with(['@', ' ', '\n'])) {
            return self.bot_welcome(bot, round, chat, text.split_whitespace().nth(1)).await;
        }
        if m.get("video_note").is_some() {
            // It can't carry words, so it would arrive without its folder.
            return self.bot_say(round, key, chat, "Round video messages can't be saved. Send it as a normal video instead.".into(), false).await.map(drop);
        }
        let Some(name) = file_name(m) else {
            let quiet = lock(&self.links).told.get(&chat).is_some_and(|t| t.elapsed() < Duration::from_secs(600));
            if !quiet {
                lock(&self.links).told.insert(chat, Instant::now());
                self.bot_say(round, key, chat, "Send photos, videos or files here. Text messages aren't saved.".into(), false).await?;
            }
            return Ok(());
        };
        let Some(code) = self.guest_code(key, chat).await? else {
            return self.bot_say(round, key, chat, "Open the upload link you were given first, then send your files here.".into(), false).await.map(drop);
        };
        let (link, _, channel, _) = match self.link_known(key, &code).await? {
            Ok(l) => l,
            Err(why) => return self.bot_say(round, key, chat, why, false).await.map(drop),
        };
        let name = Some(clean(&name, 200)).filter(|n| !n.is_empty()).unwrap_or_else(|| "file".into());
        let (from, id) = (sender(&m["from"]), m["message_id"].as_i64().unwrap_or(0));
        let mut d: Meta = [("v", json!(1)), ("p", json!(link.p)), ("n", json!(name)), ("ul", json!({ "c": code, "g": chat, "m": id, "b": from }))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        let words = |d: &Meta| meta::build_caption(self.app, &name, d);
        let mut note = clean(m["caption"].as_str().unwrap_or_default(), 300);
        while !note.is_empty() {
            d.insert("nt".into(), json!(note));
            if js::len(&words(&d)) <= 1000 {
                break;
            }
            let shorter = note.chars().count() * 7 / 10;
            note = if shorter > 20 { note.chars().take(shorter).collect() } else { String::new() };
            d.remove("nt");
        }
        let form = vec![("chat_id", channel.clone()), ("from_chat_id", chat.to_string()), ("message_id", id.to_string()), ("caption", words(&d)), ("disable_notification", "true".into())];
        let made = match self.bot_patient(round, key, "copyMessage", form).await? {
            Ok(r) => r["message_id"].as_i64(),
            Err(e) => {
                lock(&self.links).lists.remove(&channel);
                return self.bot_say(round, key, chat, format!("Couldn't save “{name}”: {}", e.text), false).await.map(drop);
            }
        };
        let _ = self.bot(key, "setMessageReaction", vec![("chat_id", chat.to_string()), ("message_id", id.to_string()), ("reaction", "[{\"type\":\"emoji\",\"emoji\":\"👍\"}]".into())]).await;
        lock(&self.links).saved += 1;
        if self.tg.storage_number() == Some(channel) {
            // Shown at once. If that doesn't work, the next look at the library brings it.
            if let Some(id) = made {
                if let Ok(items) = self.tg.fresh_many("main", &[id]).await {
                    self.put(items, vec![]);
                }
            }
            let a = arrived.entry(link.label().into()).or_default();
            a.0 += 1;
            if !a.1.contains(&from) {
                a.1.push(from);
            }
        }
        Ok(())
    }

    pub(super) fn links_saved(&self) -> u64 {
        lock(&self.links).saved as u64
    }
    #[cfg(feature = "demo")]
    pub(crate) fn bots_at(&self, web: Arc<dyn BotApi>) {
        lock(&self.links).web = web;
    }
    /// The channel files go to. Not with a copy of the library open: that isn't where the links belong.
    pub(super) fn own_storage(&self) -> Res<String> {
        if self.is_copy_open() {
            return Err(other("This is the copy of your library. Go back to the library itself first."));
        }
        self.tg.storage_number().ok_or_else(|| other("This needs your private channel, and this library is in Saved Messages."))
    }

    pub(super) fn forget_links(&self) {
        let mut s = lock(&self.links);
        s.set(None);
        (s.looked, s.admin, s.saved) = (None, None, 0);
        s.told.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_say_where_files_go() {
        let c = make_code("-1001234567890", App::Nimbus).unwrap();
        assert!(c.starts_with("nkf12oi_") && c.len() == 18, "{c}");
        assert_eq!(parse_code(&c), Some(("Nimbus", "-1001234567890".into())));
        assert_eq!(parse_code("tkf12oi_ABCDEFGHJK"), Some(("Nimbus TV", "-1001234567890".into())));
        for bad in ["", "n", "xkf12oi_ABCDEFGHJK", "nkf12oi_short", "nKF_ABCDEFGHJK", "é_ABCDEFGHJK"] {
            assert_eq!(parse_code(bad), None, "{bad}");
        }
    }

    #[test]
    fn what_people_send_is_only_words() {
        assert!(is_key("123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8") && !is_key("123456789") && !is_key("12:short"));
        assert_eq!(clean(&format!("a\nb {}x", crate::config::META_TAG), 50), "a b nimbus x");
        assert_eq!(sender(&json!({ "username": "sam" })), "@sam");
        assert_eq!(sender(&json!({})), "Someone");
        assert_eq!(file_name(&json!({ "date": 0, "photo": [] })).unwrap(), "photo_1970-01-01_00-00-00.jpg");
        assert_eq!(file_name(&json!({ "audio": { "performer": "A", "title": "B" } })).unwrap(), "A - B.mp3");
        assert_eq!(file_name(&json!({ "text": "hello" })), None);
        assert_eq!(start_in("https://t.me/bot?start=nabc_1&x=2").as_deref(), Some("nabc_1"));
    }
}

//! The app itself rather than the files: how the person likes it, its version and what's new in it,
//! newer versions, and "Report a problem". Nothing here sends anything.
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// Which app this is, where its releases are, its version (a package.json) and the notes for each version.
pub struct Made {
    pub app: &'static str,
    pub repo: &'static str,
    pub package: &'static str,
    pub notes: &'static str,
}
const NIMBUS: Made = Made { app: "Nimbus", repo: "sadirhossain0/nimbus", package: include_str!("../../../package.json"), notes: include_str!("../../../RELEASE_NOTES.md") };
static MADE: std::sync::OnceLock<Made> = std::sync::OnceLock::new();
/// Nimbus TV says so before anything else.
pub fn made(m: Made) {
    let _ = MADE.set(m);
}
fn this() -> &'static Made {
    MADE.get().unwrap_or(&NIMBUS)
}
const HALF_A_DAY: i64 = 12 * 60 * 60 * 1000;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}
fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

// ---- settings ----------------------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// system, light or dark.
    pub theme: String,
    /// "system", or a name from ACCENTS.
    pub accent: String,
    #[serde(rename = "splitMB")]
    pub split_mb: u64,
    pub checksums: bool,
    pub thumbnails: bool,
    pub auto_update: bool,
    /// How many files are uploaded at once.
    pub uploads: u32,
    /// The first page: drive, dashboard, types or search.
    pub layout: String,
    /// Films go on where they were stopped.
    pub remember_position: bool,
    /// After a video, the next one in the list.
    pub autoplay_next: bool,
    /// How fast videos play: 1 is normal.
    pub speed: f64,
    /// On a computer: closing the window only hides it, and an icon by the clock brings it back.
    pub keep_running: bool,
    /// Before files go to the trash.
    pub confirm_delete: bool,
    /// With a PIN: asked for when the app opens, and before files are deleted or renamed and before signing out.
    pub lock_on_open: bool,
    pub protect: bool,
    /// A fingerprint or face will do instead, where the system has that.
    pub biometric: bool,
    pin: Option<Pin>,
    /// The version whose notes were seen, one the person doesn't want, and when GitHub was last asked.
    seen: String,
    pub skipped: String,
    pub checked: i64,
}
impl Default for Settings {
    fn default() -> Self {
        Settings { theme: "system".into(), accent: "system".into(), split_mb: 1990, checksums: true, thumbnails: true, auto_update: true, uploads: 2, layout: "drive".into(), remember_position: true, autoplay_next: true, speed: 1.0, keep_running: false, confirm_delete: true, lock_on_open: false, protect: false, biometric: false, pin: None, seen: String::new(), skipped: String::new(), checked: 0 }
    }
}

/// The colours to pick from, the same as in the current app. White is readable on `fill`; `light` and `dark` are for each theme.
const ACCENTS: [[&str; 5]; 5] = [
    ["blue", "Blue", "#2e6bd6", "#0b61a4", "#9ecaff"], ["green", "Green", "#147a59", "#006b55", "#7fd8be"], ["purple", "Purple", "#6f4ee0", "#6750a4", "#d0bcff"],
    ["orange", "Orange", "#b9561a", "#9a4600", "#ffb68e"], ["pink", "Pink", "#c13a70", "#984061", "#ffb0c8"],
];

static KEPT: Mutex<Option<(PathBuf, Settings)>> = Mutex::new(None);

pub fn settings() -> Settings {
    lock(&KEPT).as_ref().map(|k| k.1.clone()).unwrap_or_default()
}

/// The app's own folder, which stays.
pub fn home() -> Option<PathBuf> {
    lock(&KEPT).as_ref().and_then(|k| Some(k.0.parent()?.to_path_buf()))
}

/// Changes what's in `set`, and answers with all of them, and the `accents` to pick from. `at` is needed once: a file of the app's own, that stays after sign-out.
pub fn set(at: Option<PathBuf>, set: Map<String, Value>) -> Result<Value, String> {
    let mut kept = lock(&KEPT);
    if let Some(at) = at {
        let s = std::fs::read(&at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        *kept = Some((at, s));
    }
    let (at, s) = kept.as_mut().ok_or("The settings haven't been read yet.")?;
    if !set.is_empty() {
        let mut all = json!(s);
        // The PIN has its own calls, which ask for the one before.
        all.as_object_mut().unwrap().extend(set.into_iter().filter(|s| s.0 != "pin"));
        let new: Settings = serde_json::from_value(all).map_err(|_| "That isn't a setting.")?;
        write(at, &new)?;
        *s = new;
    }
    let mut all = json!(s);
    all["pin"] = s.pin.is_some().into();
    all["accents"] = ACCENTS.map(|[id, name, fill, light, dark]| json!({ "id": id, "name": name, "fill": fill, "light": light, "dark": dark })).into();
    Ok(all)
}
fn write(at: &Path, s: &Settings) -> Result<(), String> {
    let part = at.with_extension("part");
    at.parent().map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&part, json!(s).to_string()))
        .and_then(|()| std::fs::rename(&part, at))
        .map_err(|e| format!("This device couldn't keep your settings: {e}"))
}

// ---- the PIN ------------------------------------------------------------------------------------

/// Keeps people who pick up this device out of the app. It doesn't encrypt anything: the vault does that.
#[derive(Clone, Serialize, Deserialize)]
struct Pin {
    salt: String,
    hash: String,
    #[serde(default)]
    wrong: u32,
    /// No tries before this.
    #[serde(default)]
    until: i64,
}
const PIN_ROUNDS: u32 = 150_000;
/// Wrong tries before there's a wait, which doubles from half a minute to an hour.
const PIN_TRIES: u32 = 5;

/// Before the salt of a PIN from the earlier app, which is base64.
const EARLIER: &str = "b64:";
fn pin_hash(pin: &str, salt: &str) -> String {
    let salted = salt.strip_prefix(EARLIER).and_then(from_b64).unwrap_or_else(|| salt.as_bytes().to_vec());
    pbkdf2::pbkdf2_hmac_array::<sha2::Sha256, 32>(pin.as_bytes(), &salted, PIN_ROUNDS).iter().map(|b| format!("{b:02x}")).collect()
}
fn keep_pin(change: impl FnOnce(&mut Settings)) -> Result<(), String> {
    let mut kept = lock(&KEPT);
    let (at, s) = kept.as_mut().ok_or("The settings haven't been read yet.")?;
    let mut new = s.clone();
    change(&mut new);
    write(at, &new)?;
    *s = new;
    Ok(())
}
/// Whoever is here knew the PIN, or the system said it's them.
static UNLOCKED: AtomicBool = AtomicBool::new(false);
pub fn unlocked() {
    UNLOCKED.store(true, Relaxed);
}
/// The app waits for its PIN: then nothing else gives files away either.
pub fn locked() -> bool {
    let s = settings();
    s.lock_on_open && s.pin.is_some() && !UNLOCKED.load(Relaxed)
}
/// An error says what to tell the person.
pub fn pin_check(pin: &str) -> Result<(), String> {
    // One try at a time, or the wait could be gone around.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = lock(&ONE);
    let Some(p) = settings().pin else { return Ok(()) };
    let left = p.until - now();
    // A clock that was turned back can't make it longer than the longest wait.
    if left > 0 && left <= 3_600_000 {
        let s = (left + 999) / 1000;
        return Err(if s > 90 { format!("Too many wrong tries. Try again in {} minutes.", (s + 59) / 60) } else { format!("Too many wrong tries. Try again in {s} seconds.") });
    }
    let right = pin_hash(pin, &p.salt) == p.hash;
    if !right || p.wrong > 0 {
        keep_pin(|s| if let Some(p) = &mut s.pin {
            p.wrong = if right { 0 } else { p.wrong + 1 };
            p.until = if p.wrong < PIN_TRIES { 0 } else { now() + (30_000i64 << (p.wrong - PIN_TRIES).min(7)).min(3_600_000) };
        })?;
    }
    UNLOCKED.fetch_or(right, Relaxed);
    if right { Ok(()) } else { Err("That PIN isn't right.".into()) }
}
/// `pin` is the one there is. Without a `new` one there's none any more, and nothing asks for it.
pub fn pin_set(pin: Option<&str>, new: Option<&str>) -> Result<(), String> {
    pin_check(pin.unwrap_or_default())?;
    if new.is_some_and(|n| !(4..=8).contains(&n.len()) || !n.bytes().all(|b| b.is_ascii_digit())) {
        return Err("A PIN is 4 to 8 digits.".into());
    }
    let made = new.map(|n| {
        let salt: String = crate::telegram::random::<16>().iter().map(|b| format!("{b:02x}")).collect();
        Pin { hash: pin_hash(n, &salt), salt, wrong: 0, until: 0 }
    });
    unlocked();
    keep_pin(|s| {
        if made.is_none() {
            (s.lock_on_open, s.protect, s.biometric) = (false, false, false);
        }
        s.pin = made;
    })
}
fn from_b64(t: &str) -> Option<Vec<u8>> {
    base64::Engine::decode(&base64::engine::general_purpose::STANDARD, t).ok()
}
/// The PIN the person chose in the earlier app goes on here.
pub fn pin_from_before(salt: &str, hash: &str, lock_on_open: bool, protect: bool, biometric: bool) -> Result<(), String> {
    let bad = "That PIN can't be read.";
    let hash = from_b64(hash).filter(|h| h.len() == 32).ok_or(bad)?.iter().map(|b| format!("{b:02x}")).collect();
    from_b64(salt).filter(|s| s.len() >= 8).ok_or(bad)?;
    keep_pin(|s| {
        s.pin = Some(Pin { salt: format!("{EARLIER}{salt}"), hash, wrong: 0, until: 0 });
        (s.lock_on_open, s.protect, s.biometric) = (lock_on_open, protect, biometric);
    })
}
/// Signing out: the next person here chooses their own.
pub fn pin_forget() {
    let _ = keep_pin(|s| (s.pin, s.lock_on_open, s.protect, s.biometric) = (None, false, false, false));
}

// ---- versions and their notes ------------------------------------------------------------------

/// The version this app was made from.
pub fn version() -> String {
    let p: Value = serde_json::from_str(this().package).unwrap_or_default();
    p["version"].as_str().unwrap_or("0").into()
}

fn numbers(v: &str) -> Vec<u32> {
    let mut n: Vec<u32> = v.trim_start_matches('v').split(['.', '-']).map(|x| x.parse().unwrap_or(0)).collect();
    while n.last() == Some(&0) {
        n.pop();
    }
    n
}

/// The notes under a version's own heading, like "**Nimbus 1.5.0**" and anything after it on that line.
fn section(md: &str, version: &str) -> Option<String> {
    let mut found: Option<String> = None;
    for line in md.lines() {
        let title = line.strip_prefix("**").and_then(|l| l.split_once("**")).and_then(|(t, _)| t.strip_prefix(this().app)?.strip_prefix(' '));
        let number = title.map(|t| t.trim().trim_start_matches('v')).filter(|t| t.starts_with('(') || t.contains('.') && t.chars().all(|c| c.is_ascii_digit() || c == '.'));
        match (&mut found, number) {
            (Some(_), Some(_)) => break,
            (None, Some(n)) if n == version => found = Some(String::new()),
            (Some(text), None) => *text += &format!("{line}\n"),
            _ => {}
        }
    }
    found
}
/// What a GitHub release says about its own version, without GitHub's list of commits.
fn release_text(body: &str, version: &str) -> String {
    let mut body = body.replace('\r', "");
    // Notes to the current app, not to people (src/core/updates.ts).
    while let Some(from) = body.find("<!--") {
        let to = body[from..].find("-->").map_or(body.len(), |n| from + n + 3);
        body.replace_range(from..to, "");
    }
    section(&body, version).unwrap_or_else(|| {
        let end = body.match_indices('\n').map(|(i, _)| i).find(|&i| {
            let l = &body[i + 1..];
            l.starts_with("**Full Changelog**") || l.starts_with('#') && l.trim_start_matches('#').starts_with(" What's Changed")
        });
        body[..end.unwrap_or(body.len())].to_string()
    })
}

/// The bits of Markdown the notes use: "- " items, paragraphs, **bold**, *slanted*, `code` and [links](https://…).
fn blocks(text: &str) -> Vec<Value> {
    let mut all: Vec<(bool, String)> = vec![];
    let mut open = false;
    for line in text.lines() {
        if let Some(item) = line.strip_prefix("- ").or(line.strip_prefix("* ")) {
            all.push((true, item.trim().into()));
            open = true;
        } else if line.trim().is_empty() {
            open = false;
        } else if let Some(last) = all.last_mut().filter(|_| open) {
            last.1 += " ";
            last.1 += line.trim();
        } else {
            all.push((false, line.trim().into()));
            open = true;
        }
    }
    all.iter().map(|(item, t)| json!({ "item": item, "parts": parts(t) })).collect()
}
fn parts(s: &str) -> Vec<Value> {
    let (mut out, mut plain, mut rest) = (vec![], String::new(), s);
    while let Some(c) = rest.chars().next() {
        let between = |mark: &str| rest.strip_prefix(mark).and_then(|r| r.split_once(mark)).filter(|(t, _)| !t.is_empty() && !t.starts_with(' ') && !t.ends_with(' '));
        let link = || {
            let (t, r) = rest.strip_prefix('[')?.split_once("](")?;
            let (to, r) = r.split_once(')')?;
            (to.starts_with("https://") && !t.contains('[')).then(|| (json!({ "text": t, "link": to }), r))
        };
        let found = between("**").map(|(t, r)| (json!({ "text": t, "bold": true }), r))
            .or_else(|| between("*").map(|(t, r)| (json!({ "text": t, "slanted": true }), r)))
            .or_else(|| between("`").map(|(t, r)| (json!({ "text": t, "code": true }), r)))
            .or_else(link);
        match found {
            Some((part, r)) => {
                if !plain.is_empty() {
                    out.push(json!({ "text": std::mem::take(&mut plain) }));
                }
                out.push(part);
                rest = r;
            }
            None => {
                plain.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    if !plain.is_empty() {
        out.push(json!({ "text": plain }));
    }
    out
}

/// `opened`: the app just started. Then `updated` says whether that's the first time on this version, once.
pub fn about(opened: bool) -> Value {
    let v = version();
    let s = settings();
    let updated = opened && !s.seen.is_empty() && numbers(&v) > numbers(&s.seen);
    if opened && s.seen != v {
        // Not kept: the notes show once more.
        let _ = set(None, Map::from_iter([("seen".to_string(), json!(v))]));
    }
    json!({
        "version": v, "updated": updated, "notes": blocks(&section(this().notes, &v).unwrap_or_default()),
        "checked": s.checked, "due": s.auto_update && now() - s.checked > HALF_A_DAY,
        "ask": ask_url(), "page": format!("https://github.com/{}/releases", this().repo),
    })
}

pub(crate) fn ask_url() -> String {
    format!("https://api.github.com/repos/{}/releases?per_page=30", this().repo)
}
pub(crate) fn version_of(release: &Value) -> String {
    release["tag_name"].as_str().unwrap_or_default().trim_start_matches('v').into()
}
/// The ones after this version, newest first.
pub(crate) fn newer(all: &[Value]) -> Vec<&Value> {
    let mine = numbers(&version());
    let mut all: Vec<&Value> = all.iter().filter(|r| r["draft"] != true && r["prerelease"] != true && numbers(&version_of(r)) > mine).collect();
    all.sort_by_key(|r| std::cmp::Reverse(numbers(&version_of(r))));
    all
}
/// Older releases of Nimbus carried Nimbus TV's files too.
pub(crate) fn not_ours(name: &str) -> bool {
    this().app == NIMBUS.app && name.split(['-', '_', ' ', '.']).any(|w| w == "tv")
}

/// Reads GitHub's answer to `ask`: whether there's a newer version, what's new in all since this one, and the file for this computer.
pub fn releases(answer: &str) -> Result<Value, String> {
    #[cfg(feature = "demo")]
    if answer == "demo" {
        let r = |v: &str, body: &str| json!({ "tag_name": v, "body": body, "published_at": "2026-12-20T10:00:00Z", "html_url": format!("https://github.com/{}/releases/tag/{v}", this().repo), "assets": [] });
        return releases(&json!([r("v99.1.0", "- **Fixed:** a made-up problem."), r("v99.0.0", "- **Something new:** press *New* to see it.\n- And something smaller.")]).to_string());
    }
    let odd = || "GitHub's answer couldn't be read. Try again later.".to_string();
    let all: Vec<Value> = serde_json::from_str(answer).map_err(|_| odd())?;
    let (all, of) = (newer(&all), version_of);
    let _ = set(None, Map::from_iter([("checked".to_string(), json!(now()))]));
    let Some(newest) = all.first() else { return Ok(json!({ "newer": false })) };
    let version = of(newest);
    let changes: Vec<Value> = all.iter().map(|r| json!({ "version": of(r), "date": r["published_at"].as_str().and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok()).map(|d| d.timestamp_millis()), "notes": blocks(&release_text(r["body"].as_str().unwrap_or_default(), &of(r))) })).collect();
    Ok(json!({ "newer": true, "skipped": version == settings().skipped, "version": version, "changes": changes, "page": link(&newest["html_url"]), "download": file(&newest["assets"]), "installs": crate::update::can(), "quietly": crate::update::quietly() }))
}
/// Only this project's own addresses are ever opened.
fn link(v: &Value) -> Option<&str> {
    v.as_str().filter(|u| u.starts_with(&format!("https://github.com/{}/", this().repo)))
}
fn file(assets: &Value) -> Option<&str> {
    let ends: &[&str] = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("android", _) => &[".apk"],
        ("windows", _) => &[".exe"],
        ("macos", "aarch64") => &["arm64.dmg", ".dmg"],
        ("macos", _) => &["x64.dmg", ".dmg"],
        _ if std::env::var_os("APPIMAGE").is_some() => &[".appimage"],
        _ => &[".deb", ".appimage"],
    };
    let name = |a: &Value| a["name"].as_str().unwrap_or_default().to_lowercase();
    let all = assets.as_array()?;
    ends.iter().find_map(|end| all.iter().find(|a| name(a).ends_with(end) && !not_ours(&name(a))).and_then(|a| link(&a["browser_download_url"])))
}

// ---- report a problem --------------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Trouble {
    at: i64,
    text: String,
    code: String,
    /// The call that failed.
    during: String,
}
static TROUBLES: Mutex<(Option<PathBuf>, VecDeque<Trouble>)> = Mutex::new((None, VecDeque::new()));

/// From now on they're kept here, so they're still known after the app was closed. In the folder that's emptied on sign-out.
pub fn keep_troubles(cache: &Path, signed_in: bool) {
    let mut t = lock(&TROUBLES);
    let at = cache.join("problems.json");
    t.1 = std::fs::read(&at).ok().filter(|_| signed_in).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    t.0 = Some(at);
}
pub fn forget_troubles() {
    let mut t = lock(&TROUBLES);
    t.1.clear();
    if let Some(at) = &t.0 {
        let _ = std::fs::remove_file(at);
    }
}

/// Remembers the last few things that went wrong. Not what's nobody's fault: no internet, a mistyped code, pressing Cancel.
pub fn trouble(text: &str, code: &str, during: &str) {
    const FINE: [&str; 9] = ["CANCELLED", "OFFLINE", "PHONE_NUMBER_INVALID", "PHONE_CODE", "PASSWORD_HASH", "SESSION_PASSWORD", "FLOOD", "TIMEOUT", "APP"];
    if FINE.iter().any(|f| code.starts_with(f)) {
        return;
    }
    let mut t = lock(&TROUBLES);
    let new = Trouble { at: now(), text: scrub(text), code: scrub(code), during: during.chars().filter(char::is_ascii_alphanumeric).take(30).collect() };
    t.1.retain(|o| (&o.text, &o.code) != (&new.text, &new.code));
    t.1.push_front(new);
    t.1.truncate(4);
    if let Some(at) = &t.0 {
        let _ = std::fs::create_dir_all(at.parent().unwrap_or(at)).and_then(|()| std::fs::write(at, json!(t.1).to_string()));
    }
}

/// Takes out what could be personal: anything in quotes, addresses, paths, file names and long numbers.
fn scrub(text: &str) -> String {
    let mut plain = String::new();
    let mut until: Option<char> = None;
    for c in text.chars() {
        match until {
            Some(end) if c == end => {
                until = None;
                plain += "…";
                plain.push(c);
            }
            Some(_) => {}
            None => {
                plain.push(c);
                until = match c { '“' => Some('”'), '"' => Some('"'), '«' => Some('»'), _ => None };
            }
        }
    }
    let word = |w: &str| {
        let core = w.trim_matches(|c: char| !c.is_alphanumeric() && !"/\\@+~".contains(c));
        let ending = core.rsplit_once('.').is_some_and(|(a, b)| !a.is_empty() && (2..=5).contains(&b.len()) && b.chars().any(|c| c.is_ascii_alphabetic()) && b.chars().all(|c| c.is_ascii_alphanumeric()));
        let instead = if core.contains('@') || core.contains("://") { "[address]" }
            else if core.contains(['/', '\\']) { "[path]" }
            else if ending { "[file]" }
            else if core.chars().filter(char::is_ascii_digit).count() > 4 { "[number]" }
            else { return w.to_string() };
        w.replacen(core, instead, 1)
    };
    plain.split(' ').map(word).collect::<Vec<_>>().join(" ").chars().take(400).collect()
}

fn encoded(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// A GitHub issue for the person to read, change and send themselves. `trimmed`: it didn't all fit in the link,
/// so `text` has to be pasted there.
pub fn report(note: &str, system: &str, language: &str) -> Value {
    // Windows opens at most 2081 characters, GitHub about 8000.
    report_in(note, system, language, if cfg!(windows) { 2000 } else { 7500 })
}
/// `most`: how long the link may be.
pub fn report_in(note: &str, system: &str, language: &str, most: usize) -> Value {
    let Made { app, repo, .. } = this();
    let v = if crate::update::released() { version().to_string() } else { format!("Preview {}", version()) };
    let all = lock(&TROUBLES).1.clone();
    let note = note.trim();
    let first = all.front().map(|t| t.text.as_str()).or(note.lines().next()).filter(|l| !l.is_empty()).unwrap_or("Problem report");
    let title = format!("{app} {v}: {}", first.chars().take(90).collect::<String>());
    let when = |t: &Trouble| chrono::DateTime::from_timestamp_millis(t.at).map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default();
    let one = |t: &Trouble| format!("**{}**\n{} · {} · {}", t.text, t.code, t.during, when(t));
    let mut body = format!("### What happened\n{}\n\n### Error\n", if note.is_empty() { "_(Describe what you were doing and what went wrong.)_" } else { note });
    body += &all.front().map_or("_No error was recorded._".into(), one);
    if all.len() > 1 {
        body += &format!("\n\nEarlier:\n\n{}", all.iter().skip(1).map(one).collect::<Vec<_>>().join("\n\n"));
    }
    let os = match std::env::consts::OS { "android" => "Android", "windows" => "Windows", "macos" => "Mac", _ => "Linux" };
    body += &format!("\n\n### Device\n- App: {app} {v}, {os} ({})\n- System: {}\n- Language: {language}\n\n_The app takes names, numbers and addresses out of errors before this is written._", std::env::consts::ARCH, system);
    let url = |b: &str| format!("https://github.com/{repo}/issues/new?labels=bug&title={}&body={}", encoded(&title), encoded(b));
    let mut link = url(&body);
    let trimmed = link.len() > most;
    if trimmed {
        let letters: Vec<char> = body.chars().collect();
        let cut = |n: usize| url(&(letters[..n].iter().collect::<String>() + "\n\n…\n\n_The rest didn't fit in the link: paste the copied details here._"));
        let (mut lo, mut hi) = (0, letters.len());
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            if cut(mid).len() <= most { lo = mid } else { hi = mid - 1 }
        }
        link = cut(lo);
    }
    json!({ "error": all.front().map(|t| &t.text), "text": format!("{title}\n\n{body}"), "url": link, "trimmed": trimmed })
}

#[cfg(test)]
mod tests {
    const REPO: &str = super::NIMBUS.repo;
    use super::*;

    #[test]
    fn notes_are_read() {
        let md = "**Nimbus 1.3.0** (soon)\n- **One:** press *New* → `x`\n  and on\n\nSee [this](https://example.com/a).\n\n**Nimbus 1.2.0**\n- Old\n";
        assert_eq!(section(md, "1.2.0").unwrap(), "- Old\n");
        assert_eq!(json!(blocks(&section(md, "1.3.0").unwrap())), json!([
            { "item": true, "parts": [{ "text": "One:", "bold": true }, { "text": " press " }, { "text": "New", "slanted": true }, { "text": " → " }, { "text": "x", "code": true }, { "text": " and on" }] },
            { "item": false, "parts": [{ "text": "See " }, { "text": "this", "link": "https://example.com/a" }, { "text": "." }] },
        ]));
        assert_eq!(release_text("- New\n\n## What's Changed\n* a commit", "1.0.0"), "- New\n");
        assert_eq!(release_text("- New\n<!-- needs: glibc 2.39 -->", "1.0.0"), "- New\n");
        assert!(!blocks(&section(NIMBUS.notes, &version()).expect("this version has notes")).is_empty());
        assert_eq!(parts("2 * 3 * 4"), [json!({ "text": "2 * 3 * 4" })]);
    }

    #[test]
    fn newer_versions_are_found() {
        assert!(numbers("v1.2.10") > numbers("1.2.9") && numbers("1.2") == numbers("1.2.0"));
        let r = |v: &str| json!({ "tag_name": format!("v{v}"), "body": "- Better", "published_at": "2026-12-01T10:00:00Z", "html_url": format!("https://github.com/{REPO}/releases/tag/v{v}"),
            "assets": [{ "name": "Nimbus-TV-9.deb", "browser_download_url": "x" }, { "name": "Nimbus-9.deb", "browser_download_url": format!("https://github.com/{REPO}/releases/download/v{v}/Nimbus-9.deb") }] });
        let a = releases(&json!([r("99.0.0"), r("99.1.0"), r("0.1.0")]).to_string()).unwrap();
        assert_eq!((a["newer"].clone(), a["version"].clone(), a["changes"].as_array().unwrap().len()), (json!(true), json!("99.1.0"), 2));
        assert_eq!(a["changes"][0]["date"], 1_796_119_200_000i64);
        #[cfg(target_os = "linux")]
        assert!(a["download"].as_str().unwrap().ends_with("v99.1.0/Nimbus-9.deb"));
        assert_eq!(releases(&json!([r("0.1.0")]).to_string()).unwrap(), json!({ "newer": false }));
        assert!(releases("{}").is_err());
    }

    #[test]
    fn reports_hold_nothing_personal() {
        assert_eq!(scrub("“Holiday in Rome” can't be read at /home/sam/x: call +15550100123, sam@example.com (IMG_1.jpg). Try again."),
            "“…” can't be read at [path]: call [number], [address] ([file]). Try again.");
        assert_eq!(scrub("Telegram said FILE_PART_3_MISSING."), "Telegram said FILE_PART_3_MISSING.");
        let r = report(&"ü".repeat(3000), "Test 1", "en");
        assert!(r["trimmed"] == true && r["url"].as_str().unwrap().len() <= 7500 && r["text"].as_str().unwrap().contains("Test 1"));
    }
}

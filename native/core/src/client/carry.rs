//! Taking over from the app before this one, which this one replaces on the device: the sign-in, how the person likes the app,
//! its PIN, and what it was busy with (folder and camera backup, the drive, the copy of the library). Its sign-in and lists stay
//! as they are, so going back to it still works. The films and files it downloaded go after two weeks on a computer (`tidy`).
//!
//! It kept the sign-in in the system's protected store and, since version 1.13, a note beside it with the rest
//! (src/core/carryOver.ts). Android hands over both as text. On a computer they're in `secure.json`, locked by Electron.
use super::*;
use crate::about;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use std::time::Duration;

const MARK: &str = "carried.json";
/// More than a note can hold: something else is wrong then.
const MOST: usize = 20_000_000;

/// The earlier app's own folder on a computer, and what unlocks its store: on Windows the 32-byte key from its `Local State`,
/// after Windows opened it (base64). On a Mac and Linux the password from the system's keyring.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Earlier {
    folder: Option<PathBuf>,
    secret: Option<String>,
    /// Without a folder: what it kept, opened already.
    sign_in: Option<String>,
    note: Option<String>,
}
/// How the current app writes its sign-in.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    api_id: Value,
    api_hash: String,
    session: String,
}

/// What else an app made with this engine takes from the note.
pub static ALSO: std::sync::OnceLock<fn(&Value)> = std::sync::OnceLock::new();

fn stem(app: App) -> &'static str {
    match app { App::Nimbus => "nimbus", App::Tv => "nimbustv" }
}

/// Opens what Electron's safeStorage locked (Chromium's OSCrypt).
pub fn unlock(blob: &[u8], secret: &str) -> Option<String> {
    use aes::cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit};
    let (kind, rest) = (blob.get(..3)?, blob.get(3..)?);
    if cfg!(windows) {
        use aes_gcm::aead::Aead;
        let key = B64.decode(secret).ok().filter(|k| k.len() == 32 && kind == b"v10")?;
        let (nonce, text) = (rest.get(..12)?, rest.get(12..)?);
        let open = aes_gcm::Aes256Gcm::new_from_slice(&key).ok()?;
        return String::from_utf8(open.decrypt(aes_gcm::Nonce::from_slice(nonce), text).ok()?).ok();
    }
    // Without a keyring Linux locks with a word anyone knows ("v10"). The earlier app doesn't keep anything that way.
    let rounds = match (std::env::consts::OS, kind) { ("macos", b"v10") => 1003, ("linux", b"v11") => 1, _ => return None };
    let key = pbkdf2::pbkdf2_hmac_array::<sha1::Sha1, 16>(secret.as_bytes(), b"saltysalt", rounds);
    if rest.is_empty() || rest.len() % 16 != 0 {
        return None;
    }
    let (open, mut before, mut out) = (aes::Aes128::new(&key.into()), [b' '; 16], Vec::with_capacity(rest.len()));
    for block in rest.chunks_exact(16) {
        let mut b = *GenericArray::from_slice(block);
        open.decrypt_block(&mut b);
        out.extend(b.iter().zip(before).map(|(a, b)| a ^ b));
        before.copy_from_slice(block);
    }
    let pad = *out.last()? as usize;
    if !(1..=16).contains(&pad) || !out.iter().rev().take(pad).all(|b| *b as usize == pad) {
        return None;
    }
    out.truncate(out.len() - pad);
    String::from_utf8(out).ok()
}

/// Whether the earlier app is open. Both at once would write to the same places.
fn is_open(folder: &Path) -> bool {
    if cfg!(windows) {
        // It holds on to this one for as long as it runs.
        let f = folder.join("lockfile");
        return f.exists() && std::fs::remove_file(f).is_err();
    }
    // A link that says "computer-number".
    let Ok(to) = std::fs::read_link(folder.join("SingletonLock")) else { return false };
    let Some(n) = to.to_str().and_then(|t| t.rsplit_once('-')).and_then(|t| t.1.parse::<u32>().ok()) else { return false };
    // It's left behind when the computer is switched off, and by then another program can have the number.
    let what = match std::env::consts::OS {
        "linux" => std::fs::read(format!("/proc/{n}/cmdline")).ok(),
        _ => std::process::Command::new("/bin/ps").args(["-p", &n.to_string(), "-o", "args="]).output().ok().map(|o| o.stdout),
    };
    n != std::process::id() && what.is_some_and(|w| String::from_utf8_lossy(&w).to_lowercase().contains("nimbus"))
}

fn json_at(at: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(at).ok()?).ok()
}
fn write(to: &Path, v: &Value) -> Res<()> {
    to.parent().map_or(Ok(()), private_folder).and_then(|()| std::fs::write(beside(to), v.to_string())).and_then(|()| std::fs::rename(beside(to), to)).map_err(|e| disk(&e))
}
fn marks(home: &Path) -> Value {
    json_at(&home.join(MARK)).filter(Value::is_object).unwrap_or_else(|| json!({}))
}
fn mark(home: &Path, what: &str, v: Value) -> Res<()> {
    let mut m = marks(home);
    m[what] = v;
    write(&home.join(MARK), &m)
}

/// The app keeps the sign-in itself now, or the person signed out: the earlier app isn't asked again.
pub fn carried() -> Res<()> {
    about::home().map_or(Ok(()), |h| mark(&h, "signIn", true.into()))
}
/// Whether it's worth looking for the earlier app at all.
pub fn wanted() -> bool {
    about::home().is_some_and(|h| marks(&h)["signIn"] != true)
}

/// What a web app in Electron downloads and remembers: films and files kept on the device are in the first two.
const HEAVY: [&str; 9] = ["File System", "IndexedDB", "Service Worker", "Cache", "Code Cache", "GPUCache", "blob_storage", "WebStorage", "Shared Dictionary"];
const TWO_WEEKS: i64 = 14 * 24 * 60 * 60 * 1000;

/// Frees what the earlier app downloaded, two weeks after this one took over from it. By then it's clear this one works here.
pub fn tidy(now: i64) {
    let Some(home) = about::home() else { return };
    let m = marks(&home);
    let (Some(folder), Some(at)) = (m["from"]["folder"].as_str().map(PathBuf::from), m["from"]["at"].as_i64()) else { return };
    // Only a folder that's still what it was, with nothing of this app in it, and not while the earlier app is in use there.
    if m["signIn"] != true || now - at < TWO_WEEKS || !folder.join("secure.json").is_file() || home.starts_with(&folder) || is_open(&folder) {
        return;
    }
    // It writes this file whenever it runs. Someone who opened it again after moving over still uses it: two weeks more, from then.
    let used = std::fs::metadata(folder.join("Local State")).and_then(|f| f.modified()).ok()
        .and_then(|t| i64::try_from(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis()).ok()).unwrap_or(0);
    if used > at + 60 * 60 * 1000 {
        let _ = mark(&home, "from", json!({ "folder": folder, "at": used }));
        return;
    }
    for name in HEAVY {
        let _ = std::fs::remove_dir_all(folder.join(name));
    }
    if !HEAVY.iter().any(|n| folder.join(n).exists()) {
        let _ = mark(&home, "from", Value::Null);
    }
}

/// Text to start with (as `saved`), or null when there's nothing to take over. `own` is the key in this build.
pub fn take(app: App, from: Earlier, cache: &Path, own: Option<i64>) -> Res<Value> {
    let Some(home) = about::home().filter(|_| wanted()) else { return Ok(Value::Null) };
    let (mut sign_in, mut note) = (from.sign_in, from.note);
    if let Some(folder) = &from.folder {
        let kept = json_at(&folder.join("secure.json")).unwrap_or_default();
        let name = |end: &str| format!("{}{end}-telegram", stem(app));
        if !kept[&name("")].is_string() {
            return Ok(Value::Null);
        }
        // It may still be closing after it started this one.
        for i in 0.. {
            match is_open(folder) {
                false => break,
                true if i < 40 => std::thread::sleep(Duration::from_millis(250)),
                true => return Err(Error::Other(format!("The earlier {} is still open. Close it, then open this one again to carry on without signing in.", app.name()))),
            }
        }
        let open = |n: &str| unlock(&B64.decode(kept[n].as_str()?).ok()?, from.secret.as_deref()?);
        (sign_in, note) = (open(&name("")), open(&name("-carry")));
    }
    let Some(s) = sign_in.and_then(|s| serde_json::from_str::<Stored>(&s).ok()).filter(|s| session::import(&s.session).is_ok()) else { return Ok(Value::Null) };
    let note = note.filter(|n| n.len() < MOST).and_then(|n| serde_json::from_str::<Value>(&n).ok()).filter(|n| n["v"] == 1).unwrap_or_default();
    if marks(&home)["rest"] != true {
        rest(app, &note, from.folder.as_deref(), &home, cache);
        mark(&home, "rest", true.into())?;
        if let Some(f) = &from.folder {
            mark(&home, "from", json!({ "folder": f, "at": edit::now() }))?;
        }
    }
    let place = |v: &Value| if v["dest"] == "saved" {
        Some(Channel { id: crate::telegram::SAVED.into(), hash: String::new(), title: "Saved Messages".into() })
    } else {
        serde_json::from_value::<Channel>(v["channel"].clone()).ok()
    };
    // Someone can use a key of their own: the sign-in belongs to it.
    let id = s.api_id.as_i64().or_else(|| s.api_id.as_str()?.trim().parse().ok());
    let api = id.filter(|i| Some(*i) != own && !s.api_hash.is_empty()).and_then(|i| Some(Key { id: i32::try_from(i).ok()?, hash: s.api_hash }));
    Ok(json!(Saved { session: s.session, channel: place(&note), before: place(&note["before"]), api }).to_string().into())
}

/// Everything but the sign-in. What can't be read is left out: signing in matters more.
fn rest(app: App, note: &Value, folder: Option<&Path>, home: &Path, cache: &Path) {
    let _ = settings(app, note);
    if note["pin"].is_object() {
        let p = &note["pin"];
        let on = |k: &str| p[k] == true;
        let _ = about::pin_from_before(p["salt"].as_str().unwrap_or_default(), p["hash"].as_str().unwrap_or_default(), on("lockOnOpen"), on("protect"), on("biometric"));
    }
    if note["recent"].as_array().is_some_and(|r| !r.is_empty()) {
        let _ = write(&cache.join(home::OPENED_LAST), &json!(note["recent"].as_array().unwrap().iter().filter(|k| k.is_string()).take(30).collect::<Vec<_>>()));
    }
    let stops: Meta = note["positions"].as_object().into_iter().flatten().filter(|(_, p)| p["t"].is_number() && p["d"].is_number() && p["at"].is_i64())
        .map(|(k, p)| (k.clone(), json!({ "at": p["t"], "of": p["d"], "when": p["at"] }))).collect();
    if !stops.is_empty() {
        let _ = write(&cache.join(play::STOPPED), &json!(stops));
    }
    if app != App::Nimbus {
        if let Some(f) = ALSO.get() {
            f(note);
        }
        return;
    }
    let drive = &note["drive"];
    if drive["on"] == true && drive["token"].as_str().is_some_and(|t| t.len() >= 16 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) && drive["port"].as_u64().is_some_and(|p| (1024..65536).contains(&p)) {
        let _ = write(&home.join("drive.json"), &json!({ "on": true, "token": drive["token"], "port": drive["port"] }));
    }
    let on: Meta = ["photos", "people", "text"].iter().filter(|k| note["smart"][**k] == true).map(|k| (k.to_string(), json!(true))).collect();
    if !on.is_empty() {
        let _ = write(&home.join("smart").join(smart::CHOICES), &json!(on));
    }
    if note["names"].as_object().is_some_and(|n| !n.is_empty()) && serde_json::from_value::<HashMap<String, smart::Name>>(note["names"].clone()).is_ok() {
        let _ = write(&home.join("smart").join(smart::NAMES), &note["names"]);
    }
    if note["camera"]["on"] == true {
        let _ = camera::from_before(&home.join("backup"), &note["camera"]);
    }
    if let Some(f) = folder {
        let _ = backups(f, note["account"].as_str(), home);
        // The same file, in the same words.
        if let Some(c) = json_at(&f.join("library-copy.json")).filter(|c| c["dir"].is_string() && c["id"].is_string()) {
            let _ = write(&home.join("library-copy.json"), &c);
        }
        if json_at(&f.join("tray.json")).is_some_and(|t| t["keep"] == true) {
            let _ = about::set(None, [("keepRunning".to_string(), json!(true))].into_iter().collect());
        }
    }
}

fn settings(app: App, note: &Value) -> Res<()> {
    let pf = &note["prefs"];
    prefs::check(app, pf)?;
    let mut new = prefs::changes(pf)?;
    if let Some(l) = pf["s"]["layout"].as_str().filter(|l| ["drive", "dashboard", "types", "search"].contains(l)) {
        new.insert("layout".into(), l.into());
    }
    if let Some(n) = pf["s"]["parallelUploads"].as_u64().filter(|n| (1..=6).contains(n)) {
        new.insert("uploads".into(), n.into());
    }
    about::set(None, new).map(|_| ()).map_err(Error::Other)
}

/// Folder backup, with what was stored already, so it isn't stored again. Without that list a folder waits: the person decides.
fn backups(from: &Path, account: Option<&str>, home: &Path) -> Res<()> {
    let Some(old) = json_at(&from.join("backups.json")) else { return Ok(()) };
    let to = home.join("backup");
    let mut list = vec![];
    for b in old["list"].as_array().into_iter().flatten() {
        let (Some(id), Some(dir)) = (b["id"].as_str().filter(|i| !i.is_empty() && i.bytes().all(|b| b.is_ascii_alphanumeric())), b["dir"].as_str()) else { continue };
        let mut new = backup::Backup::new(id.into(), dir.into(), meta::norm_path(b["cloud"].as_str().unwrap_or("/Backups")));
        new.added = b["added"].as_i64().unwrap_or(new.added);
        let index = account.and_then(|a| {
            let a: String = a.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') { c } else { '_' }).collect();
            json_at(&from.join(format!("backup-index-{id}-{a}.json")))
        });
        new.paused = b["paused"] == true || index.is_none();
        let done: Meta = index.iter().filter_map(Value::as_object).flatten().filter_map(|(rel, f)| Some((rel.clone(), json!((f["size"].as_u64()?, f["mtime"].as_i64()?))))).collect();
        write(&to.join(format!("{}-done.json", plain(id))), &json!(done))?;
        list.push(new);
    }
    if list.is_empty() { Ok(()) } else { write(&to.join(LIST), &json!(list)) }
}

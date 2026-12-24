//! New versions that install themselves, as in the current app: the Windows installer, the Linux AppImage
//! and, once the person agrees, the Android app. On a Mac and with the .deb, the app opens the download page.
//! The app only says "go". Which file it is, where it comes from and whether it's the right one is settled
//! here, so nothing else can make it install something.
use crate::about;
use crate::client::Op;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Setup,
    AppImage,
    Apk,
}

/// Whether this takes the place of the app people have now. Test versions run beside it and leave it alone.
pub fn released() -> bool {
    option_env!("NIMBUS_RELEASE").is_some_and(|r| !r.is_empty())
}
/// Only in what people install: test versions would put the real app in their place. `NIMBUS_RELEASE` is read while compiling.
pub fn kind() -> Option<Kind> {
    released().then_some(())?;
    match std::env::consts::OS {
        "windows" => Some(Kind::Setup),
        "android" => Some(Kind::Apk),
        "linux" if std::env::var_os("APPIMAGE").is_some() => Some(Kind::AppImage),
        _ => None,
    }
}

#[derive(Debug, PartialEq)]
pub enum Wrong {
    Cancelled,
    Said(String),
}
fn said<T>(t: &str) -> Result<T, Wrong> {
    Err(Wrong::Said(t.into()))
}

/// Where versions come from. Tests put a stand-in there; the app always uses `github()`.
pub struct Source {
    pub list: String,
    pub trusted: fn(&str) -> bool,
}
pub fn github() -> Source {
    Source { list: about::ask_url(), trusted }
}
/// GitHub's own addresses, over https.
fn trusted(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    // Nothing like "github.com@elsewhere" or a port.
    host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && ["github.com", "githubusercontent.com"].iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// The newest version's file for this kind of app, with the checksum GitHub lists for it.
#[derive(Debug, PartialEq)]
struct Asset {
    version: String,
    name: String,
    url: String,
    size: u64,
    sha: String,
}
fn asset(releases: &[Value], kind: Kind, arm: bool) -> Result<Asset, Wrong> {
    let Some(newest) = about::newer(releases).first().copied() else { return said("This is already the newest version.") };
    let name = |a: &Value| a["name"].as_str().unwrap_or_default().to_lowercase();
    let all: Vec<&Value> = newest["assets"].as_array().into_iter().flatten().filter(|a| !about::not_ours(&name(a))).collect();
    let found = match kind {
        Kind::Setup => all.iter().find(|a| name(a).contains("setup") && name(a).ends_with(".exe")),
        Kind::AppImage => all.iter().find(|a| name(a).ends_with(".appimage") && ["arm64", "aarch64"].iter().any(|w| name(a).contains(w)) == arm),
        Kind::Apk => all.iter().find(|a| name(a).ends_with(".apk")),
    };
    let Some(a) = found else { return said("This version has no file for this device yet.") };
    let sha = a["digest"].as_str().unwrap_or_default().to_lowercase();
    let Some(sha) = sha.strip_prefix("sha256:").filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())) else {
        return said("This version doesn't list a checksum, so it can't be checked.");
    };
    Ok(Asset { version: about::version_of(newest), name: name(a), url: a["browser_download_url"].as_str().unwrap_or_default().into(), size: a["size"].as_u64().unwrap_or(0), sha: sha.into() })
}

fn away<E>(_: E) -> Wrong {
    Wrong::Said("Can't reach GitHub. Check your internet connection.".into())
}
/// Every address on the way has to be a trusted one, so redirects are followed here.
#[allow(deprecated)] // like in smart.rs
fn open(from: &Source, url: &str) -> Result<ureq::http::Response<ureq::Body>, Wrong> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    let web = AGENT.get_or_init(|| {
        let tls = TlsConfig::builder().provider(TlsProvider::Rustls).root_certs(RootCerts::WebPki).unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider())).build();
        ureq::Agent::config_builder().tls_config(tls).http_status_as_error(false).max_redirects(0).max_redirects_will_error(false).timeout_connect(Some(Duration::from_secs(20))).timeout_recv_response(Some(Duration::from_secs(30))).user_agent("Nimbus").build().new_agent()
    });
    let mut url = url.to_string();
    for _ in 0..6 {
        if !(from.trusted)(&url) {
            return said("The download is at an unexpected address, so it wasn't fetched.");
        }
        let got = web.get(&url).call().map_err(away)?;
        match got.status().as_u16() {
            200 => return Ok(got),
            301 | 302 | 303 | 307 | 308 => url = got.headers().get("location").and_then(|l| l.to_str().ok()).unwrap_or_default().into(),
            s => return Err(Wrong::Said(format!("GitHub answered with error {s}. Try again later."))),
        }
    }
    said("The download couldn't be found.")
}

/// What's new on GitHub (see `about::releases`), for an app that leaves asking to the engine.
pub fn look() -> Result<Value, String> {
    if cfg!(feature = "demo") {
        return about::releases("demo");
    }
    let from = github();
    let mut got = open(&from, &from.list).map_err(|e| match e { Wrong::Said(t) => t, Wrong::Cancelled => "Stopped.".into() })?;
    about::releases(&got.body_mut().read_to_string().map_err(|_| "Can't reach GitHub. Check your internet connection.".to_string())?)
}

/// Fetches the newest version and checks it. Answers with its `version` and the `file`, which is ready to install:
/// an AppImage already took the place of `running`, so the next start uses it.
pub fn fetch(from: &Source, kind: Kind, folder: &Path, running: Option<&Path>, op: &Op) -> Result<Value, Wrong> {
    let mut list = open(from, &from.list)?;
    let list = list.body_mut().with_config().limit(20_000_000).read_to_string().map_err(away)?;
    let list: Vec<Value> = serde_json::from_str(&list).map_err(|_| Wrong::Said("GitHub's answer couldn't be read. Try again later.".into()))?;
    let a = asset(&list, kind, std::env::consts::ARCH == "aarch64")?;
    op.total.store(a.size, Relaxed);
    let disk = |e: std::io::Error| Wrong::Said(format!("The new version couldn't be kept on this device: {e}"));
    // Next to the running one: on the same disk it can be swapped in one step.
    let (folder, file) = match running {
        Some(r) => (r.parent().unwrap_or(folder).to_path_buf(), format!(".{}.update", r.file_name().unwrap_or_default().to_string_lossy())),
        None => (folder.to_path_buf(), a.name.replace(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-', "_")),
    };
    std::fs::create_dir_all(&folder).map_err(disk)?;
    let file = folder.join(file);
    if running.is_none() {
        // Only this version is kept, and it needn't be fetched twice.
        for old in std::fs::read_dir(&folder).map_err(disk)?.flatten().filter(|f| f.path() != file) {
            let _ = std::fs::remove_file(old.path());
        }
        if hash(&file).is_ok_and(|h| h == a.sha) {
            op.done.store(a.size, Relaxed);
            return Ok(json!({ "version": a.version, "file": file }));
        }
    }
    let part = file.with_extension("part");
    if let Err(e) = download(from, &a, &part, op) {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    #[cfg(unix)]
    if kind == Kind::AppImage {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755)).map_err(disk)?;
    }
    let to = running.map_or(file, Path::to_path_buf);
    if let Err(e) = std::fs::rename(&part, &to) {
        let _ = std::fs::remove_file(&part);
        return Err(disk(e));
    }
    Ok(json!({ "version": a.version, "file": to }))
}

fn download(from: &Source, a: &Asset, part: &Path, op: &Op) -> Result<(), Wrong> {
    let got = open(from, &a.url)?;
    let mut out = std::fs::File::create(part).map_err(|e| Wrong::Said(format!("The new version couldn't be kept on this device: {e}")))?;
    // Reading can wait for ever, so it happens elsewhere: "Cancel" works at once, and a dead connection is noticed.
    let (send, pieces) = sync_channel::<std::io::Result<Vec<u8>>>(8);
    std::thread::spawn(move || {
        let mut body = got.into_body().into_reader();
        loop {
            let mut b = vec![0; 256 * 1024];
            let r = body.read(&mut b).map(|n| { b.truncate(n); b });
            let last = r.as_ref().map_or(true, Vec::is_empty);
            if send.send(r).is_err() || last {
                break;
            }
        }
    });
    let (mut sum, mut heard) = (Sha256::new(), Instant::now());
    loop {
        if op.cancelled.load(Relaxed) {
            return Err(Wrong::Cancelled);
        }
        match pieces.recv_timeout(Duration::from_millis(150)) {
            Ok(Ok(b)) if b.is_empty() => break,
            Ok(Ok(b)) => {
                heard = Instant::now();
                sum.update(&b);
                out.write_all(&b).map_err(|e| Wrong::Said(format!("The new version couldn't be kept on this device: {e}")))?;
                op.done.fetch_add(b.len() as u64, Relaxed);
            }
            Err(RecvTimeoutError::Timeout) if heard.elapsed() < Duration::from_secs(60) => {}
            _ => return said("The download stopped. Try again."),
        }
    }
    if hex(&sum.finalize()) != a.sha {
        return said("The download didn't match its checksum, so it wasn't installed.");
    }
    out.sync_all().map_err(|e| Wrong::Said(format!("The new version couldn't be kept on this device: {e}")))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}
fn hash(file: &Path) -> std::io::Result<String> {
    let mut sum = Sha256::new();
    std::io::copy(&mut std::fs::File::open(file)?, &mut sum)?;
    Ok(hex(&sum.finalize()))
}

/// For the app that's running.
pub fn update(op: &Op) -> Result<Value, Wrong> {
    #[cfg(feature = "demo")]
    if kind().is_none() {
        // Made up: something to look at, and nothing to install.
        op.total.store(60_000_000, Relaxed);
        for _ in 0..30 {
            if op.cancelled.load(Relaxed) {
                return Err(Wrong::Cancelled);
            }
            std::thread::sleep(Duration::from_millis(100));
            op.done.fetch_add(2_000_000, Relaxed);
        }
        return Ok(json!({ "version": "99.1.0", "file": null }));
    }
    let Some(kind) = kind() else { return said("New versions can't install themselves here.") };
    let Some(home) = about::home() else { return said("The settings haven't been read yet.") };
    let running = (kind == Kind::AppImage).then(|| std::env::var_os("APPIMAGE").map(PathBuf::from)).flatten();
    fetch(&github(), kind, &home.join("update"), running.as_deref(), op)
}
/// Whether `update` works here. In demo builds too, with a made-up version.
pub fn can() -> bool {
    cfg!(feature = "demo") || kind().is_some()
}
/// Whether it may be fetched before anyone asks: Android installs nothing without a question, so there it waits.
pub fn quietly() -> bool {
    kind().is_some_and(|k| k != Kind::Apk)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::sync::Mutex;

    #[test]
    fn only_github_is_trusted() {
        for u in ["https://github.com/a/b", "https://api.github.com/x", "https://release-assets.githubusercontent.com/x?y=1"] {
            assert!(trusted(u), "{u}");
        }
        for u in ["http://github.com/a", "https://github.com.example.com/a", "https://notgithub.com/a", "https://github.com@example.com/a", "https://github.com:8080@example.com/", "file:///etc/passwd", ""] {
            assert!(!trusted(u), "{u}");
        }
        assert_eq!(kind(), None, "nothing installs itself from a test build");
    }

    /// A stand-in for GitHub: answers each path with what `pages` has for it.
    type Pages = Arc<Mutex<std::collections::HashMap<String, (u16, String, Vec<u8>)>>>;
    fn stand_in() -> (String, Pages) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let (base, pages) = (format!("http://127.0.0.1:{}", l.local_addr().unwrap().port()), Pages::default());
        let all = pages.clone();
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let all = all.clone();
                std::thread::spawn(move || {
                    let (mut s, mut line) = (s, String::new());
                    let mut r = BufReader::new(s.try_clone().unwrap());
                    r.read_line(&mut line).unwrap();
                    let mut h = String::new();
                    while r.read_line(&mut h).unwrap() > 2 { h.clear(); }
                    let (code, to, body) = all.lock().unwrap().get(line.split(' ').nth(1).unwrap()).cloned().unwrap_or((404, String::new(), vec![]));
                    // "slow": the answer starts and never ends.
                    let more = if to == "slow" { 1_000_000 } else { 0 };
                    let _ = write!(s, "HTTP/1.1 {code} X\r\nlocation: {to}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len() + more);
                    let _ = s.write_all(&body);
                    if more > 0 { std::thread::sleep(Duration::from_secs(5)); }
                });
            }
        });
        (base, pages)
    }

    #[test]
    fn a_new_version_is_fetched_and_checked() {
        let (base, pages) = stand_in();
        let put = |p: &str, code: u16, to: &str, b: &[u8]| { pages.lock().unwrap().insert(p.into(), (code, to.into(), b.to_vec())); };
        let sum = |b: &[u8]| format!("sha256:{}", hex(&Sha256::digest(b)));
        let list = |v: &str, digest: Option<String>, url: &str| {
            let a = |n: &str| json!({ "name": n, "size": 9, "digest": digest, "browser_download_url": url });
            let r = json!([{ "tag_name": format!("v{v}"), "assets": [a("Nimbus-TV-Setup-99.exe"), a("Nimbus-Setup-99.exe"), a("Nimbus-99-linux-x86_64.AppImage"), a("Nimbus-99-linux-arm64.AppImage"), a("Nimbus-99.apk")] }]);
            put("/list", 200, "", r.to_string().as_bytes());
        };
        let from = Source { list: format!("{base}/list"), trusted: |u| u.starts_with("http://127.0.0.1:") };
        let home = std::env::temp_dir().join(format!("nimbus-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let kept = || std::fs::read_dir(home.join("in")).map_or(vec![], |d| d.flatten().map(|f| f.file_name().into_string().unwrap()).collect());
        let go = |k: Kind, op: &Op| fetch(&from, k, &home.join("in"), None, op);
        let wrong = |r: Result<Value, Wrong>| match r { Err(Wrong::Said(t)) => t, r => panic!("{r:?}") };

        // Through a redirect, like GitHub's own.
        put("/get", 302, &format!("{base}/file"), b"");
        put("/file", 200, "", b"installer");
        list("99.0.0", Some(sum(b"installer")), &format!("{base}/get"));
        let op = Op::default();
        let r = go(Kind::Setup, &op).unwrap();
        assert_eq!((r["version"].as_str(), std::fs::read(r["file"].as_str().unwrap()).unwrap(), op.done.load(Relaxed)), (Some("99.0.0"), b"installer".to_vec(), 9));
        assert_eq!(kept(), ["nimbus-setup-99.exe"]);
        // Not fetched again, and an older one goes.
        put("/file", 500, "", b"");
        go(Kind::Setup, &Op::default()).unwrap();
        put("/file", 200, "", b"installer");
        go(Kind::Apk, &Op::default()).unwrap();
        assert_eq!(kept(), ["nimbus-99.apk"]);

        // The AppImage takes the place of the running one.
        let running = home.join("Nimbus 1.AppImage");
        std::fs::write(&running, "old").unwrap();
        let r = fetch(&from, Kind::AppImage, &home.join("in"), Some(&running), &Op::default()).unwrap();
        assert_eq!((r["file"].as_str(), std::fs::read(&running).unwrap()), (running.to_str(), b"installer".to_vec()));
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&running).unwrap().permissions()) & 0o777, 0o755);

        // Nothing that isn't what GitHub lists is kept.
        std::fs::remove_dir_all(home.join("in")).unwrap();
        std::fs::write(&running, "old").unwrap();
        list("99.0.0", Some(sum(b"something else")), &format!("{base}/get"));
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("checksum"));
        assert!(wrong(fetch(&from, Kind::AppImage, &home.join("in"), Some(&running), &Op::default())).contains("checksum"));
        assert_eq!((kept(), std::fs::read(&running).unwrap(), std::fs::read_dir(&home).unwrap().count()), (vec![], b"old".to_vec(), 2));
        list("99.0.0", None, &format!("{base}/get"));
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("doesn't list a checksum"));
        list("99.0.0", Some(sum(b"installer")), "http://localhost:1/x");
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("unexpected address"));
        put("/get", 302, "http://localhost:1/x", b"");
        list("99.0.0", Some(sum(b"installer")), &format!("{base}/get"));
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("unexpected address"));
        put("/get", 404, "", b"");
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("404"));
        list("0.0.1", Some(sum(b"installer")), &format!("{base}/get"));
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("already the newest"));
        put("/list", 200, "", json!([{ "tag_name": "v99.0.0", "assets": [] }]).to_string().as_bytes());
        assert!(wrong(go(Kind::Setup, &Op::default())).contains("no file for this device"));

        // Cancelled while it's stuck.
        put("/get", 200, "slow", b"inst");
        list("99.0.0", Some(sum(b"installer")), &format!("{base}/get"));
        let op = Arc::new(Op::default());
        let stop = op.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(400)); stop.cancelled.store(true, Relaxed); });
        let since = Instant::now();
        assert_eq!(go(Kind::Setup, &op), Err(Wrong::Cancelled));
        assert!(since.elapsed() < Duration::from_secs(3) && kept().is_empty());
        std::fs::remove_dir_all(&home).unwrap();
    }
}

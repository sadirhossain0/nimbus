//! Nimbus as a drive, as in the current desktop app (src/core/drive.ts, desktop/dav.js): this computer's file manager and
//! its programs see the folders as a network drive (WebDAV), only for reading. It answers on this computer alone, under
//! a secret address. Not in it: the trash, earlier versions, the vault, and files with missing parts.
use super::*;
use std::fmt::Write;
use std::net::Ipv4Addr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PORT: u16 = 4918;

#[derive(Clone, Serialize, Deserialize)]
struct Chosen {
    on: bool,
    /// The secret in the address.
    token: String,
    port: u16,
}
pub struct Drive {
    /// Where the choice is kept.
    at: PathBuf,
    server: Option<tokio::task::JoinHandle<()>>,
    chosen: Option<Chosen>,
    error: Option<String>,
    /// What's shown, and which library that was.
    shown: Option<(u64, Arc<Shown>)>,
}
impl Drive {
    pub fn at(at: PathBuf) -> Drive {
        Drive { at, server: None, chosen: None, error: None, shown: None }
    }
}
impl Drop for Drive {
    fn drop(&mut self) {
        if let Some(s) = self.server.take() {
            s.abort();
        }
    }
}

#[derive(Clone)]
struct Entry {
    name: String,
    changed: i64,
    /// Not for a folder.
    file: Option<CloudFile>,
}
#[derive(Default)]
struct Shown {
    folders: HashMap<String, Vec<Entry>>,
}

fn safe(name: &str) -> String {
    let n = name.replace(['/', '\\', '\0'], "_");
    if n.trim().is_empty() { "_".into() } else { n.trim().into() }
}
fn below(folder: &str, name: &str) -> String {
    if folder == "/" { format!("/{name}") } else { format!("{folder}/{name}") }
}
impl Shown {
    fn of(files: &[CloudFile], folders: &[String]) -> Shown {
        let mut all: HashMap<String, Vec<Entry>> = [("/".to_string(), vec![])].into();
        fn dir(all: &mut HashMap<String, Vec<Entry>>, path: &str) {
            if all.contains_key(path) {
                return;
            }
            all.insert(path.into(), vec![]);
            let (up, name) = path.rsplit_once('/').unwrap_or(("", path));
            let up = if up.is_empty() { "/" } else { up };
            dir(all, up);
            all.entry(up.into()).or_default().push(Entry { name: name.into(), changed: 0, file: None });
        }
        folders.iter().for_each(|f| dir(&mut all, &meta::norm_path(f)));
        let mut files: Vec<&CloudFile> = files.iter().filter(|f| f.trashed.is_none() && f.old.is_none() && f.missing.is_empty()).collect();
        files.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.key.cmp(&b.key)));
        files.iter().for_each(|f| dir(&mut all, &meta::norm_path(&f.folder)));
        // Computers don't tell "a" from "A", and two files can have one name here: later ones get a number.
        let mut taken: HashMap<String, std::collections::HashSet<String>> = all.iter().map(|(p, l)| (p.clone(), l.iter().map(|e| e.name.to_lowercase()).collect())).collect();
        for f in files {
            let folder = meta::norm_path(&f.folder);
            let taken = taken.entry(folder.clone()).or_default();
            let name = safe(&f.name);
            let free = std::iter::once(name.clone()).chain((2..).map(|n| camera::numbered(&name, n))).find(|n| !taken.contains(&n.to_lowercase())).unwrap_or(name);
            taken.insert(free.to_lowercase());
            all.entry(folder).or_default().push(Entry { name: free, changed: f.date, file: Some(f.clone()) });
        }
        // A folder is as new as its newest file.
        let newest: HashMap<String, i64> = all.iter().map(|(p, l)| (p.clone(), l.iter().map(|e| e.changed).max().unwrap_or(0))).collect();
        for (path, list) in &mut all {
            for e in list.iter_mut().filter(|e| e.file.is_none()) {
                e.changed = newest.get(&below(path, &e.name)).copied().unwrap_or(0);
            }
        }
        Shown { folders: all }
    }
    fn at(&self, path: &str) -> Option<Entry> {
        if let Some(l) = self.folders.get(path) {
            let name = path.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or("Nimbus");
            return Some(Entry { name: name.into(), changed: l.iter().map(|e| e.changed).max().unwrap_or(0), file: None });
        }
        let (up, name) = path.rsplit_once('/')?;
        self.folders.get(if up.is_empty() { "/" } else { up })?.iter().find(|e| e.name == name && e.file.is_some()).cloned()
    }
}

impl Client {
    fn drive_chosen(&self) -> Chosen {
        let mut d = lock(&self.drive);
        let at = d.at.clone();
        d.chosen.get_or_insert_with(|| {
            std::fs::read(at).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| Chosen { on: false, token: hex(&crate::telegram::random::<16>()), port: PORT })
        }).clone()
    }
    fn drive_choose(&self, c: Chosen) -> Res<()> {
        let mut d = lock(&self.drive);
        let to = d.at.clone();
        private_folder(to.parent().unwrap_or(Path::new(""))).and_then(|()| std::fs::write(beside(&to), json!(c).to_string())).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))?;
        d.chosen = Some(c);
        Ok(())
    }

    pub fn drive(&self) -> Value {
        let c = self.drive_chosen();
        let d = lock(&self.drive);
        let runs = d.server.as_ref().is_some_and(|s| !s.is_finished());
        json!({ "on": c.on, "url": runs.then(|| format!("http://127.0.0.1:{}/{}/", c.port, c.token)), "error": d.error })
    }
    /// `renew`: another address; the one there was stops working.
    pub async fn drive_set(self: &Arc<Self>, on: bool, renew: bool) -> Res<Value> {
        let mut c = self.drive_chosen();
        c.on = on;
        if renew {
            c.token = hex(&crate::telegram::random::<16>());
        }
        self.drive_choose(c)?;
        self.drive_stop().await;
        if on {
            self.drive_start().await;
        }
        Ok(self.drive())
    }
    async fn drive_stop(&self) {
        let server = { let mut d = lock(&self.drive); d.error = None; d.server.take() };
        if let Some(s) = server {
            s.abort();
            // Only then its place is free for the next one.
            let _ = s.await;
        }
    }
    /// If it was on. Its address stays the same as long as nothing else took it.
    pub async fn drive_start(self: &Arc<Self>) {
        let mut c = self.drive_chosen();
        if !c.on || lock(&self.drive).server.as_ref().is_some_and(|s| !s.is_finished()) {
            return;
        }
        let mut l = TcpListener::bind((Ipv4Addr::LOCALHOST, c.port)).await;
        // The app was just started again, perhaps: the last one needs a moment to leave.
        for _ in 0..10 {
            if l.is_err() {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                l = TcpListener::bind((Ipv4Addr::LOCALHOST, c.port)).await;
            }
        }
        if l.is_err() {
            l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await;
        }
        let l = match l {
            Ok(l) => l,
            Err(e) => return lock(&self.drive).error = Some(format!("The drive couldn't start: {}", disk(&e))),
        };
        if let Some(port) = l.local_addr().ok().map(|a| a.port()).filter(|p| *p != c.port) {
            c.port = port;
            let _ = self.drive_choose(c);
        }
        let me = Arc::downgrade(self);
        let task = tokio::spawn(async move {
            let mut talks = tokio::task::JoinSet::new();
            loop {
                while talks.try_join_next().is_some() {}
                match l.accept().await {
                    Ok((s, _)) => drop(talks.spawn(talk(me.clone(), s))),
                    Err(_) => tokio::time::sleep(std::time::Duration::from_millis(200)).await,
                }
            }
        });
        lock(&self.drive).server = Some(task);
    }
    pub(super) fn forget_drive(&self) {
        let mut d = lock(&self.drive);
        let at = d.at.clone();
        let _ = std::fs::remove_file(&at);
        *d = Drive::at(at);
    }

    fn drive_shows(&self) -> Arc<Shown> {
        let now = self.changes.load(Relaxed);
        if let Some((_, s)) = lock(&self.drive).shown.as_ref().filter(|s| s.0 == now) {
            return s.clone();
        }
        let s = { let l = lock(&self.library); Arc::new(Shown::of(&l.files, &l.folders)) };
        lock(&self.drive).shown = Some((now, s.clone()));
        s
    }
}

struct Asked {
    method: String,
    path: String,
    host: String,
    depth: String,
    range: Option<String>,
    /// Bytes after the head. None: they come in pieces, and the connection ends instead.
    body: Option<usize>,
}
fn heard(head: &str) -> Option<Asked> {
    let mut lines = head.lines();
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?.to_string(), first.next()?.split('?').next()?.to_string());
    let all: HashMap<String, String> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())).collect();
    let get = |k: &str| all.get(k).cloned();
    Some(Asked { method, path, host: get("host").unwrap_or_default(), depth: get("depth").unwrap_or_else(|| "1".into()), range: get("range"), body: if get("transfer-encoding").is_some() { None } else { get("content-length").map_or(Some(0), |n| n.parse().ok()) } })
}

async fn talk(me: std::sync::Weak<Client>, mut s: TcpStream) {
    let _ = s.set_nodelay(true);
    let mut had = vec![];
    loop {
        let end = loop {
            if let Some(at) = had.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            if had.len() > 32 * 1024 || !matches!(s.read_buf(&mut had).await, Ok(n) if n > 0) {
                return;
            }
        };
        let head = String::from_utf8_lossy(&had[..end]).into_owned();
        had.drain(..end);
        let Some(a) = heard(&head) else { return };
        // What's in a question doesn't matter: every answer says everything. Uploads are refused before they come.
        let mut left = a.body.filter(|n| *n <= 1 << 20).unwrap_or(0);
        let last = a.body.is_none_or(|n| n > 1 << 20);
        while left > 0 {
            if had.is_empty() && !matches!(s.read_buf(&mut had).await, Ok(n) if n > 0) {
                return;
            }
            let n = left.min(had.len());
            had.drain(..n);
            left -= n;
        }
        if reply(&me, &mut s, &a).await.is_none() || last {
            return;
        }
    }
}

/// Windows and Mac look for these in every folder.
fn noise(name: &str) -> bool {
    let n = name.to_lowercase();
    n.starts_with("._") || n.starts_with(".metadata_never_index") || matches!(n.as_str(), ".ds_store" | ".localized" | ".hidden" | ".spotlight-v100" | ".trashes" | ".fseventsd" | "desktop.ini" | "thumbs.db" | "folder.jpg" | "folder.gif" | "autorun.inf")
}
fn unescaped(path: &str) -> Option<String> {
    let mut out = vec![];
    let mut bytes = path.bytes();
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' { u8::from_str_radix(std::str::from_utf8(&[bytes.next()?, bytes.next()?]).ok()?, 16).ok()? } else { b });
    }
    String::from_utf8(out).ok().filter(|s| !s.contains('\0') && !s.split('/').any(|p| p == "." || p == ".."))
}
fn escaped(path: &str) -> String {
    path.bytes().fold(String::new(), |mut s, b| {
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) { s.push(b as char) } else { let _ = write!(s, "%{b:02X}"); }
        s
    })
}
fn xml(s: &str) -> String {
    let clean: String = s.chars().filter(|c| !c.is_control()).collect();
    clean.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}
fn time(t: i64) -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp_millis(t).unwrap_or_default()
}
fn http_time(t: i64) -> String {
    time(t).format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}
fn kind(f: &CloudFile) -> String {
    let k: String = f.mime.chars().filter(|c| c.is_ascii_graphic()).collect();
    if k.is_empty() { "application/octet-stream".into() } else { k }
}
fn mark(f: &CloudFile) -> String {
    format!("{}-{}", f.key, f.size).chars().filter(|c| c.is_ascii_alphanumeric() || "-:_".contains(*c)).collect()
}
fn about_it(out: &mut String, href: &str, e: &Entry) {
    let _ = write!(out, "<d:response><d:href>{}</d:href><d:propstat><d:prop><d:displayname>{}</d:displayname><d:getlastmodified>{}</d:getlastmodified><d:creationdate>{}</d:creationdate>", xml(href), xml(&e.name), http_time(e.changed), time(e.changed).format("%Y-%m-%dT%H:%M:%SZ"));
    match &e.file {
        None => out.push_str("<d:resourcetype><d:collection/></d:resourcetype>"),
        Some(f) => { let _ = write!(out, "<d:resourcetype/><d:getcontentlength>{}</d:getcontentlength><d:getcontenttype>{}</d:getcontenttype><d:getetag>\"{}\"</d:getetag>", f.size, xml(&kind(f)), mark(f)); }
    }
    out.push_str("<d:supportedlock/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>");
}

/// None: this connection is over.
async fn reply(me: &std::sync::Weak<Client>, s: &mut TcpStream, a: &Asked) -> Option<()> {
    async fn say(s: &mut TcpStream, how: &str, more: &str, body: &str, whole: bool) -> Option<()> {
        let head = format!("HTTP/1.1 {how}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nMS-Author-Via: DAV\r\n{more}Content-Length: {}\r\n\r\n", body.len());
        s.write_all(head.as_bytes()).await.ok()?;
        if whole { s.write_all(body.as_bytes()).await.ok() } else { Some(()) }
    }
    const WORDS: &str = "Content-Type: text/plain; charset=utf-8\r\n";
    // A web page can't get in under another name for this computer.
    let host = a.host.rsplit_once(':').filter(|(_, p)| p.bytes().all(|b| b.is_ascii_digit())).map_or(a.host.as_str(), |h| h.0);
    if !["127.0.0.1", "localhost", "[::1]"].iter().any(|h| h.eq_ignore_ascii_case(host)) {
        return say(s, "403 Forbidden", "", "", true).await;
    }
    if a.method == "OPTIONS" {
        return say(s, "200 OK", "DAV: 1\r\nAllow: OPTIONS, PROPFIND, GET, HEAD\r\n", "", true).await;
    }
    let c = me.upgrade()?;
    let base = format!("/{}", c.drive_chosen().token);
    let Some(rest) = a.path.strip_prefix(&base).filter(|r| r.is_empty() || r.starts_with('/')) else { return say(s, "404 Not Found", "", "", true).await };
    let Some(path) = unescaped(rest).map(|p| format!("/{}", p.split('/').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("/"))) else { return say(s, "400 Bad Request", "", "", true).await };
    let whole = a.method != "HEAD";
    match a.method.as_str() {
        "PROPFIND" | "GET" | "HEAD" => {}
        "PUT" | "DELETE" | "MKCOL" | "MOVE" | "COPY" | "PROPPATCH" | "LOCK" | "UNLOCK" | "POST" => return say(s, "403 Forbidden", WORDS, "Nimbus drive is read-only. Upload and change files in the Nimbus app.", true).await,
        _ => return say(s, "405 Method Not Allowed", "Allow: OPTIONS, PROPFIND, GET, HEAD\r\n", "", true).await,
    }
    if crate::about::locked() {
        return say(s, "502 Bad Gateway", WORDS, "Nimbus is locked. Unlock it with your PIN to use the drive.", whole).await;
    }
    let shows = c.drive_shows();
    let Some(e) = shows.at(&path).filter(|_| !noise(path.rsplit('/').next().unwrap_or(""))) else { return say(s, "404 Not Found", "", "", true).await };
    let href = |path: &str, folder: bool| format!("{base}{}{}", escaped(path), if folder && path != "/" { "/" } else { "" });
    let inside = || shows.folders.get(&path).into_iter().flatten();

    if a.method == "PROPFIND" {
        let mut out = String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<d:multistatus xmlns:d=\"DAV:\">");
        about_it(&mut out, &href(&path, e.file.is_none()), &e);
        if a.depth != "0" {
            inside().for_each(|k| about_it(&mut out, &href(&below(&path, &k.name), k.file.is_none()), k));
        }
        out.push_str("</d:multistatus>");
        return say(s, "207 Multi-Status", "Content-Type: application/xml; charset=utf-8\r\n", &out, true).await;
    }
    let Some(f) = e.file else {
        // Someone opened the address in a browser.
        let lines: String = inside().map(|k| format!("<li><a href=\"{}\">{}</a></li>", xml(&href(&below(&path, &k.name), k.file.is_none())), xml(&k.name))).collect();
        return say(s, "200 OK", "Content-Type: text/html; charset=utf-8\r\n", &format!("<!doctype html><meta charset=\"utf-8\"><title>{0}</title><h1>{0}</h1><ul>{lines}</ul>", xml(&e.name)), whole).await;
    };
    let extra = format!("Last-Modified: {}\r\nETag: \"{}\"\r\n", http_time(f.date), mark(&f));
    drop(c);
    play::send_file(me, s, &f, a.range.as_deref(), whole, &extra).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        assert_eq!(unescaped("/a%20b/%C3%A9"), Some("/a b/é".into()));
        for bad in ["/../x", "/a/%2E%2E/b", "/a%00", "/%zz", "/%4", "/%ff"] {
            assert_eq!(unescaped(bad), None, "{bad}");
        }
        assert_eq!(escaped("/a b/é&.txt"), "/a%20b/%C3%A9%26.txt");
    }
}

//! Playing without downloading first: the system's own player gets an address on this device that answers
//! with any part of a stored file, fetched as it's asked for. Also subtitles, where you stopped, and what's next.
use super::*;
use std::net::Ipv4Addr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub(super) const STOPPED: &str = "stopped.json";
/// Pieces kept in memory: players read some places twice, and ask for the same bytes again after a jump.
const PIECES: usize = 48;
/// How far ahead of the player pieces are asked for.
const AHEAD: usize = 6;

/// Local addresses given out, and the pieces fetched last.
#[derive(Default)]
pub struct Streams {
    port: u16,
    server: Option<tokio::task::AbortHandle>,
    /// The secret in each address, and the file it's for: other programs on this device can't guess one.
    open: HashMap<String, String>,
    /// A film that's converted while it plays.
    pub(super) converted: Option<Arc<super::convert::Converted>>,
    pieces: std::collections::VecDeque<((String, i64, u64), Arc<Vec<u8>>)>,
}
impl Drop for Streams {
    fn drop(&mut self) {
        if let Some(s) = self.server.take() {
            s.abort();
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Stop {
    at: f64,
    of: f64,
    when: i64,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Off,
    All,
    One,
}
#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Next,
    Back,
    /// It played to its end.
    Ended,
}
#[derive(Clone, Copy, Deserialize)]
pub struct Queue {
    count: usize,
    index: usize,
    #[serde(default)]
    shuffle: bool,
    #[serde(default)]
    repeat: Repeat,
    step: Step,
    /// Seconds into this one.
    #[serde(default)]
    at: f64,
}

/// The place in the queue to play from its start, or nothing: then it stops. It can be the same place again.
pub fn turn_to(q: &Queue) -> Option<usize> {
    if q.count == 0 {
        return None;
    }
    match q.step {
        Step::Back => return Some(if q.at > 4.0 { q.index } else { q.index.saturating_sub(1) }),
        Step::Ended if q.repeat == Repeat::One => return Some(q.index),
        _ => {}
    }
    if q.shuffle && q.count > 1 {
        let n = u32::from_le_bytes(crate::telegram::random()) as usize % (q.count - 1);
        return Some(if n >= q.index { n + 1 } else { n });
    }
    match q.index + 1 {
        n if n < q.count => Some(n),
        _ if q.repeat == Repeat::All || q.step == Step::Next => Some(0),
        _ => None,
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Cue {
    from: f64,
    to: f64,
    text: String,
}

/// Text in the encodings people's files are in.
pub(super) fn decoded(bytes: &[u8]) -> String {
    match bytes {
        [0xff, 0xfe, rest @ ..] => String::from_utf16_lossy(&rest.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect::<Vec<_>>()),
        [0xfe, 0xff, rest @ ..] => String::from_utf16_lossy(&rest.chunks_exact(2).map(|b| u16::from_be_bytes([b[0], b[1]])).collect::<Vec<_>>()),
        // Older files aren't in Unicode; most of those are Western European.
        _ => std::str::from_utf8(bytes).map_or_else(|_| bytes.iter().map(|&b| b as char).collect(), str::to_string),
    }
}

/// The lines of an SRT or WebVTT file, in order, without their styling.
pub fn cues(bytes: &[u8]) -> Vec<Cue> {
    let text = decoded(bytes);
    fn seconds(t: &str) -> Option<f64> {
        let t = t.trim().replace(',', ".");
        t.split(':').try_fold(0.0, |sum, n| n.parse::<f64>().ok().filter(|n| *n >= 0.0).map(|n| sum * 60.0 + n))
    }
    let mut all: Vec<Cue> = vec![];
    for block in text.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n").split("\n\n") {
        let mut lines = block.lines().skip_while(|l| !l.contains("-->"));
        let Some((from, to)) = lines.next().and_then(|l| l.split_once("-->")) else { continue };
        let Some((from, to)) = seconds(from).zip(to.split_whitespace().next().and_then(seconds)) else { continue };
        let text = lines.map(plain_line).collect::<Vec<_>>().join("\n").trim().to_string();
        if to > from && !text.is_empty() {
            all.push(Cue { from, to, text });
        }
    }
    all.sort_by(|a, b| a.from.total_cmp(&b.from));
    all
}
/// Without <i>, <font …>, {\an8} and the like. A lone "<" stays.
fn plain_line(l: &str) -> String {
    let mut out = String::new();
    let mut rest = l;
    while let Some(at) = rest.find(['<', '{']) {
        let (before, tag) = rest.split_at(at);
        out += before;
        let (is_tag, end) = if tag.starts_with('<') { (tag[1..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '/'), '>') } else { (tag.starts_with("{\\"), '}') };
        match tag.find(end).filter(|_| is_tag) {
            Some(e) => rest = &tag[e + 1..],
            None => {
                out.push_str(&tag[..1]);
                rest = &tag[1..];
            }
        }
    }
    out += rest;
    out.replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ").replace("&amp;", "&")
}

fn stem(name: &str) -> String {
    name.rsplit_once('.').map_or(name, |n| n.0).to_lowercase()
}

impl Client {
    /// An address the system's player can play the file from, while this app runs. `from`: where it was stopped.
    /// `subtitles` lie next to it; with `fits`, the name says it's for this one.
    pub async fn stream(self: &Arc<Self>, key: &str) -> Res<Value> {
        let f = self.whole(key)?;
        let port = self.serve().await?;
        let secret = {
            let mut s = lock(&self.streams);
            match s.open.iter().find(|o| o.1 == key) {
                Some(o) => o.0.clone(),
                None => {
                    let new = hex(&crate::telegram::random::<16>());
                    s.open.insert(new.clone(), key.into());
                    new
                }
            }
        };
        // Some players go by the end of the address.
        let end: String = f.name.rsplit_once('.').map(|n| n.1.chars().filter(char::is_ascii_alphanumeric).take(5).collect()).unwrap_or_default();
        let fits = |s: &CloudFile| stem(&s.name).starts_with(&stem(&f.name));
        let near = if vault::sealed(&f) { self.vault_files() } else { lock(&self.library).files.iter().filter(|s| s.folder == f.folder).cloned().collect() };
        let mut subtitles: Vec<CloudFile> = near.into_iter().filter(|s| s.trashed.is_none() && s.folder == f.folder && [".srt", ".vtt"].iter().any(|e| s.name.to_lowercase().ends_with(e))).collect();
        subtitles.sort_by_key(|s| !fits(s));
        let from = self.stops().get(key).map(|s| s.at).filter(|_| f.category == Category::Audio || crate::about::settings().remember_position);
        Ok(json!({ "url": format!("http://127.0.0.1:{port}/{secret}/file.{end}"), "from": from, "subtitles": subtitles.iter().map(|s| json!({ "key": s.key, "name": s.name, "fits": fits(s) })).collect::<Vec<_>>() }))
    }

    /// The lines of a stored subtitle file, or of one on this device.
    pub async fn subtitles(&self, key: Option<&str>, path: Option<&Path>, op: &Op) -> Res<Value> {
        let at = match (key, path) {
            (Some(k), _) => {
                if self.file(k)?.size > 20 << 20 {
                    return Err(other("That's too big to be subtitles."));
                }
                PathBuf::from(self.open(k, op).await?["path"].as_str().unwrap_or_default())
            }
            (_, Some(p)) => p.into(),
            _ => return Err(other("There are no subtitles to read.")),
        };
        let mut bytes = vec![];
        std::fs::File::open(at).and_then(|f| f.take(20 << 20).read_to_end(&mut bytes)).map_err(|e| disk(&e))?;
        let all = cues(&bytes);
        if all.is_empty() { Err(other("There are no subtitles in this file.")) } else { Ok(json!(all)) }
    }

    pub(super) fn whole(&self, key: &str) -> Res<CloudFile> {
        let f = self.file(key)?;
        if f.missing.is_empty() { Ok(f) } else { Err(other("Parts of this file are missing in Telegram, so it can't be opened.")) }
    }

    // ---- where you stopped ---------------------------------------------------------------------

    fn stops(&self) -> HashMap<String, Stop> {
        std::fs::read(self.cache.join(STOPPED)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    /// The files something is left of, the last one first, and how many seconds.
    pub(super) fn stopped_at(&self) -> Vec<(String, f64)> {
        let mut all: Vec<_> = self.stops().into_iter().collect();
        all.sort_by_key(|s| std::cmp::Reverse(s.1.when));
        all.into_iter().map(|(k, s)| (k, s.of - s.at)).collect()
    }

    /// `at` seconds into something `of` seconds long. The start and the end aren't worth going back to, nor is a place in a song.
    pub fn stopped(&self, key: &str, at: f64, of: f64) -> Res<Value> {
        let f = self.file(key)?;
        let mut all = self.stops();
        let keep = if f.category == Category::Audio { of > 600.0 } else { crate::about::settings().remember_position };
        if of > 0.0 && at > 5.0 && at < of - 10.0 {
            if !keep {
                return Ok(Value::Null);
            }
            all.insert(key.into(), Stop { at, of, when: edit::now() });
        } else if all.remove(key).is_none() {
            return Ok(Value::Null);
        }
        let mut newest: Vec<_> = all.into_iter().collect();
        newest.sort_by_key(|s| -s.1.when);
        newest.truncate(100);
        let to = self.cache.join(STOPPED);
        private_folder(&self.cache).and_then(|()| std::fs::write(beside(&to), json!(newest.into_iter().collect::<HashMap<_, _>>()).to_string())).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))?;
        Ok(Value::Null)
    }

    pub(super) fn forget_playing(&self) {
        let _ = std::fs::remove_file(self.cache.join(STOPPED));
        *lock(&self.streams) = Streams::default();
    }

    // ---- the address on this device --------------------------------------------------------------

    async fn serve(self: &Arc<Self>) -> Res<u16> {
        {
            let s = lock(&self.streams);
            if s.server.as_ref().is_some_and(|t| !t.is_finished()) {
                return Ok(s.port);
            }
        }
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(|e| disk(&e))?;
        let port = l.local_addr().map_err(|e| disk(&e))?.port();
        // The server mustn't keep a signed-out account alive.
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
        let mut s = lock(&self.streams);
        // Asked twice at once: the first one stays.
        if s.server.as_ref().is_some_and(|t| !t.is_finished()) {
            task.abort();
            return Ok(s.port);
        }
        s.server = Some(task.abort_handle());
        s.port = port;
        Ok(port)
    }

    /// One stored piece, opened, from memory when it was just used.
    pub(super) async fn piece(&self, b: &vault::Bit) -> Res<Arc<Vec<u8>>> {
        let k = (b.src.clone(), b.id, b.index);
        let kept = || {
            let mut s = lock(&self.streams);
            let at = s.pieces.iter().position(|p| p.0 == k)?;
            let p = s.pieces.remove(at)?;
            s.pieces.push_back(p.clone());
            Some(p.1)
        };
        if let Some(p) = kept() {
            return Ok(p);
        }
        let one = self.one(Path::new(&format!("{}:{}:{}", b.src, b.id, b.index)));
        let _one = one.lock().await;
        if let Some(p) = kept() {
            return Ok(p);
        }
        let mut wait = 1;
        let bytes = loop {
            match self.bit(b).await {
                Ok(b) => break Arc::new(b),
                Err(e) if e.signed_out() || e.is("VAULT_DAMAGED") || wait > 4 => return Err(e),
                // A short break in the connection shouldn't end a film.
                _ => tokio::time::sleep(std::time::Duration::from_secs(wait)).await,
            }
            wait *= 2;
        };
        // Locked meanwhile: it isn't kept.
        if b.seal.is_some() && self.open_vault().is_err() {
            return Ok(bytes);
        }
        let mut s = lock(&self.streams);
        s.pieces.push_back((k, bytes.clone()));
        while s.pieces.len() > PIECES {
            s.pieces.pop_front();
        }
        Ok(bytes)
    }

    /// Nothing of these files stays in memory, and their addresses stop working.
    pub(super) fn forget_shown(&self, keys: &[String]) {
        {
            let mut s = lock(&self.streams);
            s.open.retain(|_, k| !keys.contains(k));
            s.converted = None;
            s.pieces.clear();
        }
        let mut a = lock(&self.archive);
        if a.of().is_some_and(|k| keys.iter().any(|x| x == k)) {
            *a = Default::default();
        }
    }
}

/// "bytes=0-99", "bytes=100-" or "bytes=-100". Outside: that isn't in the file. Inside: it asks for all of it.
pub(super) fn range(asked: Option<&str>, size: u64) -> Option<Option<(u64, u64)>> {
    let Some((a, b)) = asked.and_then(|r| r.trim().strip_prefix("bytes=")).filter(|r| !r.contains(',')).and_then(|r| r.split_once('-')) else { return Some(None) };
    let (from, to) = match (a.trim().parse::<u64>(), b.trim().parse::<u64>()) {
        (Ok(a), Ok(b)) if a <= b => (a, b.saturating_add(1).min(size)),
        (Ok(a), Err(_)) if b.trim().is_empty() => (a, size),
        (Err(_), Ok(n)) if a.trim().is_empty() && n > 0 => (size.saturating_sub(n), size),
        _ => return Some(None),
    };
    (from < to).then_some(Some((from, to)))
}

/// What a player wants of something: a part, and whether it wants the bytes or only to know about them.
pub(super) struct Heard<'a> {
    pub range: Option<&'a str>,
    pub body: bool,
}

/// One player's connection, which can ask for several parts, one after the other.
async fn talk(me: std::sync::Weak<Client>, mut s: TcpStream) {
    let _ = s.set_nodelay(true);
    let mut heard = vec![];
    loop {
        let end = loop {
            if let Some(at) = heard.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            if heard.len() > 16 * 1024 || !matches!(s.read_buf(&mut heard).await, Ok(n) if n > 0) {
                return;
            }
        };
        let head = String::from_utf8_lossy(&heard[..end]).into_owned();
        heard.drain(..end);
        let last = head.lines().any(|l| l.split_once(':').is_some_and(|(k, v)| k.eq_ignore_ascii_case("connection") && v.trim().eq_ignore_ascii_case("close")));
        if reply(&me, &mut s, &head).await.is_none() || last {
            return;
        }
    }
}

/// None: this connection is over.
async fn reply(me: &std::sync::Weak<Client>, s: &mut TcpStream, head: &str) -> Option<()> {
    let mut lines = head.lines();
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?, first.next()?);
    let asked = lines.filter_map(|l| l.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case("range")).map(|(_, v)| v);
    let f = {
        let c = me.upgrade()?;
        let key = path.split('/').nth(1).and_then(|secret| lock(&c.streams).open.get(secret).cloned());
        key.and_then(|k| c.whole(&k).ok())
    };
    let Some(f) = f.filter(|_| method == "GET" || method == "HEAD") else {
        return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await.ok();
    };
    match path.split('/').nth(2) {
        Some(name) if name == "play.m3u8" || name.ends_with(".ts") && !name.starts_with("file.") => super::convert::talk(me, s, &f.key, name, &Heard { range: asked, body: method == "GET" }).await,
        _ => send_file(me, s, &f, asked, method == "GET", "").await,
    }
}
/// Something that's stopped when nobody waits for it any more.
struct Going<T>(tokio::task::JoinHandle<T>);
impl<T> Drop for Going<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
/// A file, or the part of it that's asked for.
pub(super) async fn send_file(me: &std::sync::Weak<Client>, s: &mut TcpStream, f: &CloudFile, asked: Option<&str>, whole: bool, extra: &str) -> Option<()> {
    let size = f.size.max(0) as u64;
    let Some(part) = range(asked, size) else {
        return s.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\n\r\n").as_bytes()).await.ok();
    };
    let (from, to) = part.unwrap_or((0, size));
    let Ok(bits) = me.upgrade()?.bits(f, from, to) else {
        return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await.ok();
    };
    let mut left = bits.into_iter();
    let mut say = String::from(if part.is_some() { "HTTP/1.1 206 Partial Content\r\n" } else { "HTTP/1.1 200 OK\r\n" });
    if part.is_some() {
        say += &format!("Content-Range: bytes {from}-{}/{size}\r\n", to - 1);
    }
    let kind: String = f.mime.chars().filter(|c| c.is_ascii_graphic()).collect();
    say += &format!("Accept-Ranges: bytes\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{extra}\r\n", to - from);
    if !whole {
        s.write_all(say.as_bytes()).await.ok()?;
        return Some(());
    }
    // Each is fetched on its own, also while this player doesn't take what it has. A player that jumps opens the next connection
    // before it closes this one: it would wait for a piece that this one has begun, and never goes on with.
    let get = |b: vault::Bit| {
        let me = me.clone();
        let mut going = Going(tokio::spawn(async move { me.upgrade()?.piece(&b).await.ok().map(|p| (p, b.wanted)) }));
        async move { (&mut going.0).await.ok().flatten() }
    };
    let mut coming: FuturesOrdered<_> = left.by_ref().take(1).map(get).collect();
    let mut gone = [0; 1];
    loop {
        // A player that jumps elsewhere just hangs up: then stop fetching for it.
        let next = tokio::select! {
            n = coming.next() => n,
            Ok(0) | Err(_) = s.peek(&mut gone) => return None,
        };
        let Some(next) = next else { return if say.is_empty() { Some(()) } else { s.write_all(say.as_bytes()).await.ok() } };
        if next.is_none() && !say.is_empty() {
            return s.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n").await.ok();
        }
        // Only after the first piece: players look at the start and the end before they play.
        coming.extend(left.by_ref().take((AHEAD + 1).saturating_sub(coming.len()).min(2)).map(get));
        let (bytes, wanted) = next?;
        // Not before there's something to send: then a file that can't be read is an error, not a short one.
        if !say.is_empty() {
            s.write_all(std::mem::take(&mut say).as_bytes()).await.ok()?;
        }
        s.write_all(&bytes[wanted]).await.ok()?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asked_parts() {
        assert_eq!(range(None, 100), Some(None));
        assert_eq!(range(Some("bytes=0-"), 100), Some(Some((0, 100))));
        assert_eq!(range(Some(" bytes=10-19"), 100), Some(Some((10, 20))));
        assert_eq!(range(Some("bytes=90-500"), 100), Some(Some((90, 100))));
        assert_eq!(range(Some("bytes=-30"), 100), Some(Some((70, 100))));
        assert_eq!(range(Some("bytes=-300"), 100), Some(Some((0, 100))));
        assert_eq!(range(Some("bytes=100-"), 100), None);
        assert_eq!(range(Some("bytes=0-1,5-6"), 100), Some(None));
        assert_eq!(range(Some("bytes=0-"), 0), None);
    }

    #[test]
    fn what_is_next() {
        let q = |index, step, repeat, at| turn_to(&Queue { count: 3, index, shuffle: false, repeat, step, at });
        assert_eq!(q(0, Step::Next, Repeat::Off, 0.0), Some(1));
        assert_eq!(q(2, Step::Next, Repeat::Off, 0.0), Some(0));
        assert_eq!(q(2, Step::Ended, Repeat::Off, 0.0), None);
        assert_eq!(q(2, Step::Ended, Repeat::All, 0.0), Some(0));
        assert_eq!(q(1, Step::Ended, Repeat::One, 0.0), Some(1));
        assert_eq!(q(1, Step::Next, Repeat::One, 0.0), Some(2));
        assert_eq!(q(1, Step::Back, Repeat::Off, 2.0), Some(0));
        assert_eq!(q(1, Step::Back, Repeat::Off, 9.0), Some(1));
        assert_eq!(q(0, Step::Back, Repeat::Off, 0.0), Some(0));
        for _ in 0..50 {
            let n = turn_to(&Queue { count: 3, index: 1, shuffle: true, repeat: Repeat::Off, step: Step::Next, at: 0.0 });
            assert!(n == Some(0) || n == Some(2));
        }
    }

    #[test]
    fn subtitle_files() {
        let one = |from, to, text: &str| Cue { from, to, text: text.into() };
        let srt = b"\xef\xbb\xbf1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i>\r\n{\\an8}there\r\n\r\n2\r\n01:00:00,000 --> 01:00:02,250\r\n1 < 2 &amp; 3\r\n";
        assert_eq!(cues(srt), [one(1.5, 3.0, "Hello\nthere"), one(3600.0, 3602.25, "1 < 2 & 3")]);
        assert_eq!(cues(b"WEBVTT\n\nNOTE by hand\n\nintro\n00:02.000 --> 00:04.000 line:0 position:20%\n<v Ana>Hi</v>\n"), [one(2.0, 4.0, "Hi")]);
        assert_eq!(cues(b"1\n00:00:01,000 --> 00:00:02,000\nCaf\xe9\n")[0].text, "Caf\u{e9}");
        assert!(cues(b"nothing here").is_empty());
    }
}

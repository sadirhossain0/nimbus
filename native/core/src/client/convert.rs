//! Films this system's player can't open or hear, converted while they play by an ffmpeg that comes with the app.
//!
//! The player gets a list of pieces a few seconds long (HLS), so it can jump anywhere and knows how long the film is before
//! any of it is converted. ffmpeg reads the stored file from the address on this device, and writes one stream that's cut here.
//! Everything stays in memory. A jump starts ffmpeg again from there.
//!
//! The screens only name a file. Every argument is made here, ffmpeg may only open the one address it's given, and formats
//! that can point to other files (playlists) aren't read.
use super::play::Heard;
use super::*;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::process::Command;
use tokio::sync::watch;

pub(super) const FORMATS: &str = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,flv,asf,mpeg,ogg,rm,m4v,mpegvideo,h264,hevc,wav,mp3,aac,flac";
/// How long a piece is, in seconds.
const PIECE: f64 = 4.0;
/// How many pieces are made before they're asked for, and how many stay.
const AHEAD: usize = 4;
const KEPT: usize = 12;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Picture {
    pub codec: String,
    pub profile: String,
    pub pixels: String,
    pub wide: u32,
    pub high: u32,
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sound {
    pub codec: String,
    pub language: String,
    pub channels: String,
}
/// What's in a film, as ffmpeg tells it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inside {
    pub container: String,
    pub long: f64,
    pub start: f64,
    pub picture: Option<Picture>,
    pub sounds: Vec<Sound>,
}

/// Reads what ffmpeg says about a file it opens.
pub fn inside(said: &str) -> Option<Inside> {
    let mut all = Inside::default();
    for line in said.lines().map(str::trim) {
        if let Some(r) = line.strip_prefix("Input #0, ") {
            all.container = r.split(", from ").next()?.split(',').next()?.into();
        } else if let Some(r) = line.strip_prefix("Duration: ") {
            all.long = r.split(',').next()?.split(':').try_fold(0.0, |sum, n| n.trim().parse::<f64>().ok().map(|n| sum * 60.0 + n)).unwrap_or(0.0);
            all.start = r.split("start: ").nth(1).and_then(|s| s.split(',').next()?.trim().parse().ok()).unwrap_or(0.0);
        } else if let Some(r) = line.strip_prefix("Stream #0:") {
            let Some((which, kind, rest)) = [("Video"), ("Audio")].iter().find_map(|k| r.split_once(&format!(": {k}: ")).map(|(a, b)| (a, *k, b))) else { continue };
            let codec: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if kind == "Audio" {
                let language = which.split_once('(').and_then(|l| l.1.strip_suffix(')')).filter(|l| *l != "und").unwrap_or_default();
                let channels = rest.split(", ").find(|p| ["mono", "stereo", "5.1", "7.1"].iter().any(|c| p.starts_with(c)) || p.ends_with("channels")).unwrap_or_default();
                all.sounds.push(Sound { codec, language: language.into(), channels: channels.split('(').next().unwrap_or_default().trim().into() });
            } else if all.picture.is_none() && !rest.contains("attached pic") {
                let after = &rest[codec.len()..];
                let profile = after.strip_prefix(" (").and_then(|p| p.split(')').next()).filter(|p| !p.contains('/')).unwrap_or_default();
                let part = |fits: &dyn Fn(&str) -> bool| rest.split([',', ' ', '(', ')']).find(|p| fits(p)).unwrap_or_default().to_string();
                let size = part(&|p| p.split_once('x').is_some_and(|(w, h)| w.len() > 1 && h.len() > 1 && w.parse::<u32>().is_ok() && h.parse::<u32>().is_ok()));
                let (wide, high) = size.split_once('x').map_or((0, 0), |(w, h)| (w.parse().unwrap_or(0), h.parse().unwrap_or(0)));
                let pixels = part(&|p| ["yuv", "nv12", "p010", "gray", "rgb", "gbr", "bgr", "pal8"].iter().any(|k| p.starts_with(k)));
                all.picture = Some(Picture { codec, profile: profile.into(), pixels, wide, high });
            }
        }
    }
    (!all.container.is_empty()).then_some(all)
}

/// The names people know them by.
fn named(codec: &str) -> String {
    match codec {
        "h264" => "H.264", "hevc" => "HEVC", "vp9" => "VP9", "vp8" => "VP8", "av1" => "AV1", "mpeg4" => "MPEG-4 (DivX/Xvid)", "msmpeg4v3" => "DivX 3",
        "mpeg2video" => "MPEG-2", "mpeg1video" => "MPEG-1", "vc1" => "VC-1", "wmv3" | "wmv2" | "wmv1" => "Windows Media Video", "h263" => "H.263",
        "theora" => "Theora", "mjpeg" => "Motion JPEG", "rv30" | "rv40" => "RealVideo", "prores" => "ProRes", "flv1" => "Flash",
        "aac" => "AAC", "mp3" => "MP3", "mp2" => "MP2", "opus" => "Opus", "vorbis" => "Vorbis", "flac" => "FLAC", "ac3" => "Dolby Digital", "eac3" => "Dolby Digital Plus",
        "dts" => "DTS", "truehd" => "Dolby TrueHD", "wmav1" | "wmav2" | "wmapro" => "Windows Media Audio", "alac" => "ALAC",
        "avi" => "AVI", "mpegts" => "MPEG-TS", "flv" => "FLV", "asf" => "Windows Media", "mpeg" => "MPEG", "rm" => "RealMedia", "matroska" => "MKV", "mov" => "MP4", "ogg" => "Ogg",
        c if c.starts_with("pcm_") => "PCM",
        c => return c.to_uppercase(),
    }.into()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Needs {
    /// This system's player can do it.
    Nothing,
    /// The picture is fine as it is: it's only put in another box, with sound this system can play.
    Sound,
    All,
}

/// What this film needs on a Mac or on Windows. Others play it themselves.
pub fn needs(i: &Inside, mac: bool) -> Needs {
    let Some(p) = &i.picture else { return Needs::Nothing };
    let odd = ["422", "444", "p10", "p12"].iter().any(|k| p.pixels.contains(k)) || p.profile.contains("10");
    let sound = i.sounds.first().map_or("aac", |s| s.codec.as_str());
    let plain = p.codec == "h264" && !odd;
    if mac {
        // Its player opens MP4 and MOV only, whatever is inside.
        let opens = i.container == "mov" && matches!(p.codec.as_str(), "h264" | "hevc" | "prores" | "mjpeg" | "mpeg4") && (p.codec != "h264" || !odd);
        let hears = matches!(sound, "aac" | "mp3" | "ac3" | "eac3" | "alac" | "flac") || sound.starts_with("pcm_");
        return if opens && hears { Needs::Nothing } else if plain { Needs::Sound } else { Needs::All };
    }
    let shows = plain || matches!(p.codec.as_str(), "hevc" | "vp9" | "vp8" | "av1" | "mpeg4" | "msmpeg4v3" | "wmv3" | "wmv2" | "wmv1" | "vc1" | "mjpeg");
    let opens = matches!(i.container.as_str(), "mov" | "matroska" | "avi" | "asf" | "mpegts" | "3gp");
    // Newer ones come without Dolby.
    let hears = matches!(sound, "aac" | "mp3" | "alac" | "flac" | "opus" | "wmav1" | "wmav2" | "wmapro") || sound.starts_with("pcm_");
    if shows && opens && hears { Needs::Nothing } else if plain { Needs::Sound } else { Needs::All }
}
fn why(i: &Inside) -> String {
    let p = i.picture.as_ref().map(|p| format!("{} video", named(&p.codec)));
    let s = i.sounds.first().map(|s| format!("{} sound", named(&s.codec)));
    format!("{} in {} form", p.into_iter().chain(s).collect::<Vec<_>>().join(" with "), named(&i.container))
}

// ---- the program ---------------------------------------------------------------------------------

/// The ffmpeg that comes with the app: beside it, or in a Mac app's Resources.
fn program() -> Option<PathBuf> {
    // Tests and the demo use the one this computer has.
    #[cfg(any(test, feature = "demo"))]
    if let Some(p) = std::env::var_os("NIMBUS_FFMPEG") {
        return Some(p.into());
    }
    if !cfg!(any(windows, target_os = "macos")) {
        return None;
    }
    let here = std::env::current_exe().ok()?;
    let dir = here.parent()?;
    [dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }), dir.join("../Resources/ffmpeg")].into_iter().find(|p| p.is_file())
}
/// The one for looking into films, which Linux needs too though it plays them all itself: beside the app, or the computer's own.
pub(super) fn looker() -> Option<PathBuf> {
    program().or_else(|| {
        if !cfg!(target_os = "linux") { return None }
        let beside = std::env::current_exe().ok()?.with_file_name("ffmpeg");
        std::iter::once(beside).chain(std::env::split_paths(&std::env::var_os("PATH")?).filter(|p| p.is_absolute()).map(|p| p.join("ffmpeg"))).find(|p| p.is_file())
    })
}
pub(super) fn command(program: &Path) -> Command {
    let mut c = Command::new(program);
    c.args(["-hide_banner", "-nostdin"]).stdin(Stdio::null()).kill_on_drop(true);
    // No black window.
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    c
}
pub(super) fn input(url: &str) -> [String; 6] {
    ["-protocol_whitelist", "http,tcp", "-format_whitelist", FORMATS, "-i", url].map(Into::into)
}
/// This computer's own video hardware first, else x264 at a quick setting. `soft`: the hardware was tried, and made nothing.
fn encoder(all: &str, soft: bool) -> &'static [&'static str] {
    let has = |n: &str| all.split_whitespace().any(|w| w == n);
    if cfg!(target_os = "macos") && !soft && has("h264_videotoolbox") {
        &["-c:v", "h264_videotoolbox", "-b:v", "6M", "-realtime", "0", "-allow_sw", "1"]
    } else if has("libx264") {
        &["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-profile:v", "high", "-sc_threshold", "0"]
    } else {
        &["-c:v", "h264_mf", "-b:v", "6M"]
    }
}

// ---- where an MKV can be cut -----------------------------------------------------------------------

/// A number at the start of `b`: how it's written, its value, and how many bytes it takes. `id`: with its length mark.
fn number(b: &[u8], id: bool) -> Option<(u64, usize)> {
    let n = b.first()?.leading_zeros() as usize + 1;
    if n > 8 || b.len() < n {
        return None;
    }
    let first = if id { b[0] } else { b[0] & (0xffu16 >> n) as u8 };
    Some((b[1..n].iter().fold(u64::from(first), |v, x| v << 8 | u64::from(*x)), n))
}
/// The parts of `b`: what each is, and its bytes. A part that goes on past the end has what's here.
fn parts(b: &[u8]) -> impl Iterator<Item = (u64, &[u8])> {
    let mut at = 0;
    std::iter::from_fn(move || {
        let (id, n) = number(b.get(at..)?, true)?;
        let (size, m) = number(b.get(at + n..)?, false)?;
        let from = at + n + m;
        let to = from.saturating_add(usize::try_from(size).ok()?).min(b.len());
        at = to;
        Some((id, b.get(from..to)?))
    })
}
fn whole(b: &[u8]) -> u64 {
    b.iter().take(8).fold(0, |v, x| v << 8 | u64::from(*x))
}
/// From an MKV's first bytes: where its table of key frames is in the file, and how many nanoseconds one tick is.
fn table_at(start: &[u8]) -> Option<(u64, u64)> {
    let (_, head) = parts(start).next().filter(|p| p.0 == 0x1a45_dfa3)?;
    // The rest of the file is one part: places are counted from where it starts.
    let segment = head.as_ptr() as usize - start.as_ptr() as usize + head.len();
    let n = number(&start[segment..], true).filter(|n| n.0 == 0x1853_8067)?.1;
    let from = segment + n + number(&start[segment + n..], false)?.1;
    let (mut at, mut tick) = (None, 1_000_000);
    for (id, b) in parts(&start[from..]) {
        match id {
            0x114d_9b74 => for (_, seek) in parts(b).filter(|p| p.0 == 0x4dbb) {
                let get = |k: u64| parts(seek).find(|p| p.0 == k).map(|p| whole(p.1));
                if get(0x53ab) == Some(0x1c53_bb6b) { at = get(0x53ac).map(|p| p + from as u64) }
            },
            0x1549_a966 => tick = parts(b).find(|p| p.0 == 0x2ad7b1).map_or(tick, |p| whole(p.1)),
            // The film itself starts.
            0x1f43_b675 => break,
            _ => {}
        }
    }
    Some((at?, tick))
}
/// The table's own bytes: the seconds a picture can start at without the ones before it.
fn key_frames(table: &[u8], tick: u64) -> Vec<f64> {
    let Some((_, all)) = parts(table).next().filter(|p| p.0 == 0x1c53_bb6b) else { return vec![] };
    let mut out: Vec<f64> = parts(all).filter(|p| p.0 == 0xbb).filter_map(|(_, c)| parts(c).find(|p| p.0 == 0xb3).map(|t| whole(t.1) as f64 * tick as f64 / 1e9)).collect();
    out.sort_by(f64::total_cmp);
    out.dedup();
    out
}
/// Where the pieces start: at key frames, at least `PIECE` seconds apart. Nothing if they're too far apart to be of use.
fn cuts(frames: &[f64], long: f64) -> Option<Vec<f64>> {
    let mut out = vec![0.0];
    for &f in frames {
        if f - out[out.len() - 1] >= PIECE && f < long - 0.5 { out.push(f) }
    }
    let widest = out.iter().skip(1).chain([&long]).zip(&out).map(|(b, a)| b - a).fold(0.0, f64::max);
    (frames.len() > 1 && widest <= 24.0).then_some(out)
}
fn even(long: f64) -> Vec<f64> {
    (0..).map(|n| f64::from(n) * PIECE).take_while(|t| *t == 0.0 || *t < long - 0.2).collect()
}

// ---- cutting ffmpeg's stream ------------------------------------------------------------------------

const PACKET: usize = 188;
/// The stream (MPEG-TS) goes in, pieces that each start with a key frame come out.
struct Knife {
    /// Where pieces start, in seconds, from the first one wanted.
    starts: Vec<f64>,
    n: usize,
    left: Vec<u8>,
    /// The tables every piece starts with.
    tables: Vec<u8>,
    video: Option<u16>,
    piece: Vec<u8>,
    /// Something before the first piece isn't wanted.
    open: bool,
    /// What's come of a new piece, till it's known when its first picture is.
    wait: Vec<u8>,
}
impl Knife {
    fn new(starts: Vec<f64>) -> Knife {
        Knife { starts, n: 0, left: vec![], tables: vec![], video: None, piece: vec![], open: false, wait: vec![] }
    }
    fn push(&mut self, bytes: &[u8], mut done: impl FnMut(Vec<u8>)) {
        self.left.extend_from_slice(bytes);
        let all = std::mem::take(&mut self.left);
        let mut whole = all.chunks_exact(PACKET);
        for p in &mut whole {
            self.packet(p, &mut done);
        }
        self.left = whole.remainder().to_vec();
    }
    fn packet(&mut self, p: &[u8], done: &mut impl FnMut(Vec<u8>)) {
        let pid = u16::from(p[1] & 0x1f) << 8 | u16::from(p[2]);
        let begins = p[1] & 0x40 != 0;
        let extra = if p[3] & 0x20 != 0 { 1 + p[4] as usize } else { 0 };
        let body = p.get(4 + extra..).unwrap_or_default();
        if pid == 0 {
            // They come again before every key frame, and each piece gets its own.
            self.tables = p.to_vec();
            return;
        }
        if self.tables.len() == PACKET && begins && body.get(1) == Some(&2) {
            self.tables.extend_from_slice(p);
            return;
        }
        if begins && body.starts_with(&[0, 0, 1]) && body.get(3).is_some_and(|s| s & 0xf0 == 0xe0) {
            self.video = Some(pid);
        }
        let key = self.video == Some(pid) && begins && extra > 1 && p[5] & 0x40 != 0;
        if key {
            let at = stamp(body).unwrap_or(0.0);
            // A copied film's own key frames can lie a little beside what its table says.
            if self.starts.get(self.n).is_some_and(|s| at >= s - 0.12) {
                if self.open {
                    done(std::mem::take(&mut self.piece));
                }
                // One that has no key frame of its own (it can't be cut there) is empty: the one before has it.
                self.n += 1;
                while self.starts.get(self.n).is_some_and(|s| at >= s - 0.12) {
                    done(vec![]);
                    self.n += 1;
                }
                self.open = true;
                self.piece.extend_from_slice(&self.tables);
                self.piece.append(&mut self.wait);
            }
        }
        if self.open {
            self.piece.extend_from_slice(p);
        } else if self.video != Some(pid) {
            // Sound that came a moment before the first picture.
            self.wait.extend_from_slice(p);
        }
    }
    fn end(mut self, mut done: impl FnMut(Vec<u8>)) {
        if self.open { done(std::mem::take(&mut self.piece)) }
    }
}
/// When a picture is shown, in seconds, from the start of its data.
fn stamp(b: &[u8]) -> Option<f64> {
    let t = b.get(9..14).filter(|_| b[7] & 0x80 != 0)?;
    let v = u64::from(t[0] >> 1 & 7) << 30 | u64::from(t[1]) << 22 | u64::from(t[2] >> 1) << 15 | u64::from(t[3]) << 7 | u64::from(t[4] >> 1);
    Some(v as f64 / 90_000.0 - SHIFT)
}
/// Pictures before the first one (they're stored in another order) would be before zero, which a stream can't say.
const SHIFT: f64 = 10.0;

// ---- one film ------------------------------------------------------------------------------------------

/// The pieces that are ready, and what's being made.
#[derive(Default)]
struct Made {
    ready: std::collections::BTreeMap<usize, Arc<Vec<u8>>>,
    /// The next one ffmpeg makes, or nothing when it isn't running.
    next: Option<usize>,
    /// The last one asked for.
    asked: usize,
    task: Option<tokio::task::AbortHandle>,
    turn: u64,
    /// How often it stopped early lately.
    fails: Vec<Instant>,
    /// The hardware's encoder made nothing: the other one is used.
    soft: bool,
    /// What ffmpeg said last.
    said: String,
}
pub struct Converted {
    key: String,
    url: String,
    inside: Inside,
    copy: bool,
    starts: Vec<f64>,
    program: PathBuf,
    encoders: String,
    sound: AtomicU64,
    /// What's done to its sound: "night", "voices" or nothing.
    mode: String,
    /// It was tried with less and didn't play.
    raised: Option<Needs>,
    made: Mutex<Made>,
    /// Goes up whenever `made` changes.
    news: watch::Sender<u64>,
}
impl Drop for Converted {
    fn drop(&mut self) {
        if let Some(t) = lock(&self.made).task.take() { t.abort() }
    }
}
/// Loud scenes quieter and quiet voices louder, or voices lifted over music and effects: nothing in it can reach full scale.
fn louder(mode: &str) -> &'static str {
    match mode {
        "night" => ",lowshelf=f=180:g=-3,equalizer=f=2500:t=q:w=0.9:g=3,acompressor=threshold=-31dB:ratio=8:attack=3:release=250:knee=4:makeup=13dB,alimiter=limit=0.8:level=0",
        "voices" => ",lowshelf=f=180:g=-6,equalizer=f=2500:t=q:w=0.9:g=7,acompressor=threshold=-27dB:ratio=3:attack=5:release=250:knee=4:makeup=8dB,alimiter=limit=0.8:level=0",
        _ => "",
    }
}
impl Converted {
    fn list(&self) -> String {
        let ends = self.starts.iter().skip(1).copied().chain([self.inside.long]);
        let long: Vec<f64> = ends.zip(&self.starts).map(|(b, a)| (b - a).max(0.04)).collect();
        let most = long.iter().copied().fold(1.0, f64::max).ceil();
        let mut s = format!("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:{most}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n");
        for (n, l) in long.iter().enumerate() {
            s += &format!("#EXTINF:{l:.3},\n{n}.ts\n");
        }
        s + "#EXT-X-ENDLIST\n"
    }
    fn tell(&self) {
        self.news.send_modify(|n| *n += 1);
    }
    fn arguments(&self, from: usize, soft: bool) -> Vec<String> {
        let at = self.starts[from];
        let mut a: Vec<String> = vec!["-loglevel".into(), "error".into()];
        if at > 0.0 {
            a.extend(["-ss".into(), format!("{at:.3}")]);
        }
        a.extend(input(&self.url));
        // Times stay the film's own, so that pieces from different starts fit together.
        a.extend(["-map", "0:v:0", "-map"].map(Into::into));
        a.push(format!("0:a:{}?", self.sound.load(Relaxed)));
        a.extend(["-sn", "-dn", "-map_metadata", "-1"].map(Into::into));
        if self.copy {
            a.extend(["-c:v", "copy", "-bsf:v", "h264_mp4toannexb"].map(Into::into));
        } else {
            a.extend(encoder(&self.encoders, soft).iter().map(|s| s.to_string()));
            // Key frames only where they're asked for: a piece is cut at the first one near its place.
            a.extend(["-pix_fmt", "yuv420p", "-g", "600", "-vf", "yadif=deint=interlaced,scale='trunc(iw*sar/2)*2':ih,setsar=1,scale='trunc(min(1920,iw)/2)*2':-2", "-bf", "0", "-force_key_frames"].map(Into::into));
            a.push(format!("expr:gte(t,n_forced*{PIECE})"));
        }
        a.extend(["-c:a", "aac", "-b:a", "192k", "-ac", "2", "-af"].map(Into::into));
        a.push(format!("aresample=async=1:first_pts=0{}", louder(&self.mode)));
        a.extend(["-output_ts_offset".into(), format!("{:.3}", SHIFT + at), "-avoid_negative_ts".into(), "disabled".into()]);
        a.extend(["-muxdelay", "0", "-muxpreload", "0", "-max_interleave_delta", "0", "-mpegts_flags", "+pat_pmt_at_frames", "-flush_packets", "1", "-f", "mpegts", "pipe:1"].map(Into::into));
        a
    }

    /// One piece, made now if it isn't there.
    async fn piece(self: &Arc<Self>, n: usize) -> Option<Arc<Vec<u8>>> {
        if n >= self.starts.len() {
            return None;
        }
        let mut news = self.news.subscribe();
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            {
                let mut m = lock(&self.made);
                m.asked = n;
                if let Some(p) = m.ready.get(&n) {
                    let p = p.clone();
                    drop(m);
                    // It may be waiting to go on.
                    self.tell();
                    return Some(p);
                }
                if !m.next.is_some_and(|next| next <= n && n <= next + AHEAD) {
                    m.fails.retain(|f| f.elapsed() < Duration::from_secs(60));
                    if m.fails.len() > 4 {
                        return None;
                    }
                    if let Some(t) = m.task.take() { t.abort() }
                    m.turn += 1;
                    m.next = Some(n);
                    m.ready.retain(|k, _| k.abs_diff(n) < KEPT);
                    m.task = Some(tokio::spawn(run(Arc::downgrade(self), n, m.turn)).abort_handle());
                }
            }
            if !matches!(tokio::time::timeout(until.saturating_duration_since(Instant::now()), news.changed()).await, Ok(Ok(()))) {
                return None;
            }
        }
    }
    /// From a different sound track, everything is made again.
    fn hear(&self, track: usize) {
        self.sound.store(track as u64, Relaxed);
        let mut m = lock(&self.made);
        if let Some(t) = m.task.take() { t.abort() }
        m.turn += 1;
        m.next = None;
        m.ready.clear();
    }
}

/// Makes pieces from `from` on, a few more than were asked for.
async fn run(me: std::sync::Weak<Converted>, from: usize, turn: u64) {
    let Some((mut child, starts, mut news)) = me.upgrade().and_then(|c| {
        let soft = lock(&c.made).soft;
        let child = command(&c.program).args(c.arguments(from, soft)).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
        Some((child.ok()?, c.starts[from..].to_vec(), c.news.subscribe()))
    }) else { return stopped(&me, turn, true) };
    let Some(mut out) = child.stdout.take() else { return stopped(&me, turn, true) };
    if let Some(mut words) = child.stderr.take() {
        let me = me.clone();
        // Always read, or ffmpeg waits for someone to.
        tokio::spawn(async move {
            let mut b = [0; 2048];
            while let Ok(n @ 1..) = words.read(&mut b).await {
                let Some(c) = me.upgrade() else { return };
                let said = &mut lock(&c.made).said;
                said.push_str(&String::from_utf8_lossy(&b[..n]));
                if said.len() > 4000 { *said = said.chars().skip(said.chars().count() - 1000).collect() }
            }
        });
    }
    let mut knife = Knife::new(starts);
    let mut bytes = vec![0; 64 * 1024];
    let put = |all: Vec<Vec<u8>>| -> bool {
        let Some(c) = me.upgrade() else { return false };
        if all.is_empty() { return true }
        let mut m = lock(&c.made);
        if m.turn != turn { return false }
        for p in all {
            let n = m.next.unwrap_or(from);
            m.ready.insert(n, Arc::new(p));
            m.next = Some(n + 1);
        }
        let asked = m.asked;
        m.ready.retain(|k, _| *k + KEPT / 2 > asked && *k < asked + KEPT);
        drop(m);
        c.tell();
        true
    };
    loop {
        // Enough for now: ffmpeg waits when nobody takes what it says.
        loop {
            let Some(c) = me.upgrade() else { return };
            let enough = { let m = lock(&c.made); m.turn != turn || m.next.is_some_and(|n| n > m.asked + AHEAD) };
            if !enough { break }
            drop(c);
            if news.changed().await.is_err() { return }
        }
        match out.read(&mut bytes).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let mut all = vec![];
                knife.push(&bytes[..n], |p| all.push(p));
                if !put(all) { return }
            }
        }
    }
    let mut last = vec![];
    knife.end(|p| last.push(p));
    if !put(last) { return }
    let early = me.upgrade().is_some_and(|c| lock(&c.made).next.is_some_and(|n| n < c.starts.len()));
    // A film's told length is often a little more than there is of it.
    if early && child.wait().await.is_ok_and(|s| s.success()) {
        if let Some(c) = me.upgrade() {
            let mut m = lock(&c.made);
            if m.turn == turn {
                for n in m.next.unwrap_or(0)..c.starts.len() { m.ready.insert(n, Default::default()); }
            }
        }
        return stopped(&me, turn, false);
    }
    stopped(&me, turn, early);
}
fn stopped(me: &std::sync::Weak<Converted>, turn: u64, badly: bool) {
    let Some(c) = me.upgrade() else { return };
    {
        let mut m = lock(&c.made);
        if m.turn != turn { return }
        let nothing = m.ready.is_empty();
        m.next = None;
        if badly { m.fails.push(Instant::now()) }
        // Listed isn't the same as there: some computers' video hardware is busy or missing.
        if badly && nothing && !c.copy { m.soft = true }
    }
    c.tell();
}

impl Client {
    /// Looks into a film and, if this system's player can't do it all, gives an address that has it converted. `again`: it was
    /// tried as it is, or with only its sound converted, and didn't play. Nothing: play it as it is, or it can't be helped.
    /// `mode`: what's done to its sound ("night", "voices"), which also needs converting.
    pub async fn convert(self: &Arc<Self>, key: &str, again: bool, mode: &str) -> Res<Value> {
        let f = self.whole(key)?;
        let Some(program) = program().filter(|_| f.category == Category::Video) else { return Ok(Value::Null) };
        let url = self.stream(key).await?["url"].as_str().unwrap_or_default().to_string();
        let was = lock(&self.streams).converted.as_ref().filter(|c| c.key == key).cloned();
        let inside = match &was {
            Some(c) => c.inside.clone(),
            None => {
                let look = command(&program).args(input(&url)).stdout(Stdio::null()).stderr(Stdio::piped()).output();
                let Ok(Ok(said)) = tokio::time::timeout(Duration::from_secs(40), look).await else { return Ok(Value::Null) };
                match inside(&String::from_utf8_lossy(&said.stderr)) { Some(i) => i, None => return Ok(Value::Null) }
            }
        };
        if inside.long <= 0.0 || inside.picture.is_none() {
            return Ok(Value::Null);
        }
        let mut needs = needs(&inside, cfg!(target_os = "macos"));
        if again {
            needs = match &was { Some(c) if !c.copy => return Ok(Value::Null), Some(_) => Needs::All, None => needs.max(Needs::Sound) };
        }
        let raised = if again { Some(needs) } else { was.as_ref().and_then(|c| c.raised) };
        if let Some(r) = raised { needs = needs.max(r) }
        if !louder(mode).is_empty() { needs = needs.max(Needs::Sound) }
        if needs == Needs::Nothing {
            return Ok(Value::Null);
        }
        // Copied pieces have to start where the film itself has a key frame. Only MKV tells where they are without reading it all.
        let plain = inside.picture.as_ref().is_some_and(|p| p.codec == "h264");
        let own = if needs == Needs::Sound && plain && inside.container == "matroska" { self.film_cuts(&f, inside.long).await } else { None };
        let encoders = command(&program).arg("-encoders").stderr(Stdio::null()).output().await.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let made = Arc::new(Converted {
            key: key.into(), url: url.clone(), copy: own.is_some(), starts: own.unwrap_or_else(|| even(inside.long)), program, encoders, mode: mode.into(), raised,
            sound: AtomicU64::new(was.map_or(0, |w| w.sound.load(Relaxed))), made: Mutex::default(), news: watch::channel(0).0, inside,
        });
        let i = &made.inside;
        let sounds: Vec<String> = i.sounds.iter().enumerate().map(|(n, s)| {
            [if s.language.is_empty() { format!("Track {}", n + 1) } else { s.language.to_uppercase() }, named(&s.codec), s.channels.clone()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ")
        }).collect();
        let answer = json!({ "url": format!("{}/play.m3u8", url.rsplit_once('/').map_or(url.as_str(), |u| u.0)), "why": why(i), "all": !made.copy, "long": i.long, "sounds": sounds });
        lock(&self.streams).converted = Some(made);
        Ok(answer)
    }
    /// Which of its sound tracks a converted film has, from 0. It has to be opened again to be heard.
    pub fn convert_sound(&self, track: usize) {
        let c = lock(&self.streams).converted.clone();
        if let Some(c) = c.filter(|c| track < c.inside.sounds.len()) { c.hear(track) }
    }
    /// What ffmpeg said about it last, for finding out why something doesn't play.
    #[cfg(feature = "demo")]
    pub fn convert_said(&self) -> String {
        lock(&self.streams).converted.as_ref().map(|c| { let m = lock(&c.made); format!("soft {} fails {} {}", m.soft, m.fails.len(), m.said) }).unwrap_or_default()
    }
    /// Nobody watches it any more.
    pub fn convert_stop(&self) {
        lock(&self.streams).converted = None;
    }

    /// How long a film is, if this app comes with something that can look into it.
    pub async fn film_long(self: &Arc<Self>, key: &str) -> Option<f64> {
        let program = looker()?;
        let url = self.stream(key).await.ok()?["url"].as_str()?.to_string();
        let look = command(&program).args(input(&url)).stdout(Stdio::null()).stderr(Stdio::piped()).output();
        let said = tokio::time::timeout(Duration::from_secs(40), look).await.ok()?.ok()?;
        inside(&String::from_utf8_lossy(&said.stderr)).filter(|i| i.picture.is_some() && i.long > 0.0).map(|i| i.long)
    }
    /// `n` small RGB pictures of a film, a second apart, from `from` on; until `each` says no. False when they didn't all come.
    pub async fn glances(self: &Arc<Self>, key: &str, from: f64, n: usize, (wide, high): (usize, usize), mut each: impl FnMut(&[u8]) -> bool) -> bool {
        let Some(program) = looker() else { return false };
        let Ok(s) = self.stream(key).await else { return false };
        let how = format!("fps=1,scale={wide}:{high}:flags=bilinear,format=rgb24");
        let made = command(&program).args(["-loglevel", "error", "-ss", &from.to_string()]).args(input(s["url"].as_str().unwrap_or_default()))
            .args(["-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", &n.to_string(), "-vf", &how, "-f", "rawvideo", "-"]).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
        let Some((mut child, mut out)) = made.ok().and_then(|mut c| { let o = c.stdout.take()?; Some((c, o)) }) else { return false };
        let (mut px, mut got) = (vec![0; wide * high * 3], 0);
        while got < n {
            match tokio::time::timeout(Duration::from_secs(60), out.read_exact(&mut px)).await {
                Ok(Ok(_)) if each(&px) => got += 1,
                _ => break,
            }
        }
        let _ = child.kill().await;
        // The last second or two may have no picture of their own.
        got + 3 >= n
    }

    async fn film_cuts(&self, f: &CloudFile, long: f64) -> Option<Vec<f64>> {
        let size = f.size.max(0) as u64;
        let (at, tick) = table_at(&self.film_part(f, 0, size.min(256 << 10)).await?)?;
        if at >= size { return None }
        let start = self.film_part(f, at, size.min(at + 16)).await?;
        let (_, n) = number(&start, true)?;
        let (long_table, m) = number(start.get(n..)?, false)?;
        let to = at + (n + m) as u64 + long_table.min(8 << 20);
        cuts(&key_frames(&self.film_part(f, at, to.min(size)).await?, tick), long)
    }
    async fn film_part(&self, f: &CloudFile, from: u64, to: u64) -> Option<Vec<u8>> {
        let mut out = vec![];
        for b in self.bits(f, from, to).ok()? {
            out.extend_from_slice(&self.piece(&b).await.ok()?[b.wanted.clone()]);
        }
        Some(out)
    }
}

/// The list, or one piece of it.
pub(super) async fn talk(me: &std::sync::Weak<Client>, s: &mut TcpStream, key: &str, name: &str, asks: &Heard<'_>) -> Option<()> {
    let of = me.upgrade().and_then(|c| lock(&c.streams).converted.clone()).filter(|c| c.key == key);
    let Some(of) = of else { return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await.ok() };
    let (kind, bytes) = if name == "play.m3u8" {
        ("application/vnd.apple.mpegurl", Some(Arc::new(of.list().into_bytes())))
    } else {
        let n = name.strip_suffix(".ts").and_then(|n| n.parse().ok()).unwrap_or(usize::MAX);
        // A player that jumped elsewhere hangs up: then this one isn't made for it.
        let mut gone = [0; 1];
        let got = tokio::select! {
            p = of.piece(n) => p,
            Ok(0) | Err(_) = s.peek(&mut gone) => return None,
        };
        ("video/mp2t", got)
    };
    let Some(bytes) = bytes else { return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await.ok() };
    let Some(part) = super::play::range(asks.range, bytes.len() as u64) else {
        return s.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\n\r\n", bytes.len()).as_bytes()).await.ok();
    };
    let (from, to) = part.unwrap_or((0, bytes.len() as u64));
    let mut say = String::from(if part.is_some() { "HTTP/1.1 206 Partial Content\r\n" } else { "HTTP/1.1 200 OK\r\n" });
    if part.is_some() { say += &format!("Content-Range: bytes {from}-{}/{}\r\n", to - 1, bytes.len()) }
    say += &format!("Accept-Ranges: bytes\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\r\n", to - from);
    s.write_all(say.as_bytes()).await.ok()?;
    if asks.body { s.write_all(&bytes[from as usize..to as usize]).await.ok()? }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_ffmpeg_says() {
        let i = inside("Input #0, matroska,webm, from 'http://x':\n  Metadata:\n  Duration: 01:02:03.50, start: 1.400000, bitrate: 1 kb/s\n    Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 1920x1080 [SAR 1:1 DAR 16:9], 24 fps\n    Stream #0:1(ben): Audio: eac3 (Dolby Digital Plus + Dolby Atmos), 48000 Hz, 5.1(side), fltp, 640 kb/s (default)\n    Stream #0:2: Audio: aac (LC), 48000 Hz, stereo, fltp\n    Stream #0:3: Video: mjpeg (Baseline), yuvj420p(pc), 600x900, 90k tbr (attached pic)\n").unwrap();
        assert_eq!((i.container.as_str(), i.long, i.start), ("matroska", 3723.5, 1.4));
        assert_eq!(i.picture, Some(Picture { codec: "hevc".into(), profile: "Main 10".into(), pixels: "yuv420p10le".into(), wide: 1920, high: 1080 }));
        assert_eq!(i.sounds, [Sound { codec: "eac3".into(), language: "ben".into(), channels: "5.1".into() }, Sound { codec: "aac".into(), language: "".into(), channels: "stereo".into() }]);
        let xvid = inside("Input #0, avi, from 'x':\n  Duration: 00:20:00.00, start: 0.000000, bitrate: 1 kb/s\n  Stream #0:0: Video: mpeg4 (Advanced Simple Profile) (XVID / 0x44495658), yuv420p, 640x352 [SAR 1:1], 23.98 fps\n  Stream #0:1: Audio: mp3 (U[0][0][0] / 0x0055), 48000 Hz, stereo, fltp, 128 kb/s\n").unwrap();
        assert_eq!((xvid.picture.as_ref().unwrap().wide, xvid.sounds[0].codec.as_str()), (640, "mp3"));
        assert_eq!((needs(&xvid, true), needs(&xvid, false)), (Needs::All, Needs::Nothing));
        assert_eq!((needs(&i, true), needs(&i, false)), (Needs::All, Needs::All));
        assert!(inside("x: Invalid data found when processing input").is_none());
    }

    #[test]
    fn places_to_cut() {
        assert_eq!(cuts(&[0.0, 2.0, 5.0, 8.0, 10.0, 29.8], 30.0), Some(vec![0.0, 5.0, 10.0]));
        assert_eq!(cuts(&[0.0, 60.0], 90.0), None);
        assert_eq!(cuts(&[], 90.0), None);
        assert_eq!(even(12.0), [0.0, 4.0, 8.0]);
        assert_eq!(even(1.0), [0.0]);
        // Bytes that aren't an MKV, or a broken one.
        for b in [&b""[..], b"\x1a\x45\xdf\xa3", b"\x1a\x45\xdf\xa3\x80\x18\x53\x80\x67\xff", &[0xff; 64], &[0; 64]] {
            assert_eq!(table_at(b), None);
            assert!(key_frames(b, 1).is_empty());
        }
    }
}

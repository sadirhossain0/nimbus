//! Pictures of a film, made by the ffmpeg that comes with the app: one to show it with, a wide one, and sheets of small ones for
//! finding a place in it. From a file on this device, or from one in Telegram.
use super::convert::{command, inside, FORMATS};
use super::*;
use image::{codecs::jpeg::JpegEncoder, DynamicImage, GenericImage, RgbImage};
use std::ffi::OsString;
use std::process::Stdio;
use std::time::Duration;

const COLS: u32 = 10;
const ROWS: u32 = 10;
/// How wide the small ones are.
const SMALL: u32 = 240;

/// Which film: a file here, or the key of one in Telegram.
pub enum Film<'a> { Here(&'a Path), Stored(&'a str) }

#[derive(Clone, Debug, Default)]
pub struct Looks {
    pub long: f64,
    pub wide: u32,
    pub high: u32,
    /// JPEGs.
    pub thumb: Vec<u8>,
    pub backdrop: Vec<u8>,
    pub sheets: Vec<Vec<u8>>,
    /// One small picture's width and height, how many next to and under each other, seconds between them, and how many in all.
    pub tile: (u32, u32, u32, u32, f64, u32),
}
/// A film that can be looked at.
pub struct Look { from: Vec<OsString>, program: PathBuf, pub long: f64, pub wide: u32, pub high: u32, here: bool }

fn jpeg(p: &RgbImage, quality: u8) -> Vec<u8> {
    let mut out = vec![];
    // Written to memory: it can't fail.
    let _ = JpegEncoder::new_with_quality(&mut out, quality).encode_image(p);
    out
}
/// Mostly black or mostly white ones (fades, credits) don't show what a film is.
fn interesting(p: &DynamicImage) -> bool {
    let l: Vec<f64> = p.thumbnail_exact(32, 18).to_rgb8().pixels().map(|p| 0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2])).collect();
    let n = l.len() as f64;
    let mean = l.iter().sum::<f64>() / n;
    let sd = (l.iter().map(|x| x * x).sum::<f64>() / n - mean * mean).max(0.0).sqrt();
    mean > 24.0 && mean < 235.0 && sd > 12.0
}

impl Look {
    /// The picture at `at` seconds, `wide` pixels wide. `near`: the closest one that's quick to get will do.
    async fn at(&self, at: f64, wide: u32, near: bool) -> Option<DynamicImage> {
        let mut c = command(&self.program);
        c.args(["-loglevel", "error"]);
        if near { c.arg("-noaccurate_seek"); }
        c.args(["-ss", &format!("{:.3}", at.clamp(0.0, (self.long - 0.1).max(0.0)))]).args(&self.from)
            .args(["-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", &format!("scale={wide}:-2:flags=bilinear"), "-pix_fmt", "bgr24", "-c:v", "bmp", "-f", "image2pipe", "-"]);
        let made = tokio::time::timeout(Duration::from_secs(60), c.stdout(Stdio::piped()).stderr(Stdio::null()).output()).await.ok()?.ok()?;
        image::load_from_memory_with_format(&made.stdout, image::ImageFormat::Bmp).ok()
    }
    async fn best(&self, parts: [f64; 4], wide: u32) -> Option<RgbImage> {
        let mut first = None;
        for f in parts {
            let Some(p) = self.at((self.long * f).max(0.5), wide, false).await else { continue };
            if interesting(&p) { return Some(p.to_rgb8()) }
            first = first.or(Some(p));
        }
        first.map(|p| p.to_rgb8())
    }
    /// The one to show it with: a small wide JPEG.
    pub async fn thumb(&self) -> Option<Vec<u8>> {
        Some(jpeg(&self.best([0.12, 0.2, 0.3, 0.45], 480).await?, 82))
    }
    /// All of them. `each` hears how far it is, 0 to 1, and stops it with no.
    pub async fn all(&self, thumb: Vec<u8>, mut each: impl FnMut(f64) -> bool) -> Option<Looks> {
        let backdrop = jpeg(&self.best([0.33, 0.5, 0.25, 0.6], 1280).await?, 80);
        if !each(0.05) { return None }
        // Every ten seconds of a file here. From Telegram each costs data: about sixty.
        let every = if self.here { (self.long / 60.0).clamp(1.0, 10.0) } else { (self.long / 60.0).max(10.0) };
        let every = (every * 10.0).round() / 10.0;
        let n = ((self.long / every) as u32 + 1).min(10_000);
        let (mut sheets, mut sheet, mut high) = (vec![], None::<RgbImage>, 0);
        let mut last: Option<RgbImage> = None;
        for k in 0..n {
            let slot = k % (COLS * ROWS);
            let p = self.at(f64::from(k) * every, SMALL, true).await.map(|p| p.to_rgb8());
            // The film may be a little shorter than it says: the last picture stays.
            let p = match p.or_else(|| last.clone()) { Some(p) => p, None => return None };
            if high == 0 { high = p.height() }
            if slot == 0 {
                if let Some(s) = sheet.take() { sheets.push(jpeg(&s, 60)) }
                let left = (n - k).min(COLS * ROWS);
                sheet = Some(RgbImage::new(SMALL * left.min(COLS), high * left.div_ceil(COLS)));
            }
            if let Some(s) = &mut sheet { let _ = s.copy_from(&p, slot % COLS * SMALL, slot / COLS * high); }
            last = Some(p);
            if !each(0.05 + 0.95 * f64::from(k + 1) / f64::from(n)) { return None }
        }
        sheets.extend(sheet.map(|s| jpeg(&s, 60)));
        Some(Looks { long: self.long, wide: self.wide, high: self.high, thumb, backdrop, sheets, tile: (SMALL, high, COLS, ROWS, every, n) })
    }
}

impl Client {
    /// Opens a film for looking at. None: this device can't.
    pub async fn look_at(self: &Arc<Self>, film: Film<'_>) -> Option<Look> {
        let program = convert::looker()?;
        let (from, here): (Vec<OsString>, bool) = match film {
            Film::Here(p) => {
                // "file:" in front: nothing in a name can mean something else.
                let mut name = OsString::from("file:");
                name.push(std::path::absolute(p).ok()?);
                (["-protocol_whitelist", "file", "-format_whitelist", FORMATS, "-i"].map(OsString::from).into_iter().chain([name]).collect(), true)
            }
            Film::Stored(key) => (convert::input(self.stream(key).await.ok()?["url"].as_str()?).map(OsString::from).to_vec(), false),
        };
        let asks = command(&program).args(&from).stdout(Stdio::null()).stderr(Stdio::piped()).output();
        let said = tokio::time::timeout(Duration::from_secs(40), asks).await.ok()?.ok()?;
        let i = inside(&String::from_utf8_lossy(&said.stderr)).filter(|i| i.long > 0.0)?;
        let p = i.picture?;
        Some(Look { from, program, long: i.long, wide: p.wide, high: p.high, here })
    }
}

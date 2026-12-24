//! Finding files by what's in them: photos by what they show, by who's in them, and photos and PDFs by the words in them
//! (src/core/photoAI.ts, people.ts, textSearch.ts). Each is turned on by the person, fetches its models once, and then goes
//! through the library a file at a time. What it learns, and the names people get, stay on this device. The vault is never looked at.
use super::*;
use crate::smart::{eyes, faces, pdf, words, Small};
use base64::{prelude::BASE64_STANDARD as B64, Engine};
use image::DynamicImage;
use std::collections::HashSet;
use std::sync::atomic::AtomicUsize;
use std::time::{Duration, Instant};
use tokio::sync::Notify;

pub(super) const CHOICES: &str = "on.json";
pub(super) const NAMES: &str = "names.json";
/// What was learned with other models doesn't fit these.
const VERSION: &str = "clip-b32-q8/1 yunet-2023mar+sface-2021dec/1 ppocr-v6-tiny/1";
const BIG_PHOTO: i64 = 25_000_000;
const BIG_PDF: i64 = 60_000_000;
const PHOTO_TEXT: usize = 4_000;
const PDF_TEXT: usize = 20_000;
/// Faces smaller than this in the small picture are looked at again in the photo itself.
const CLOSER: f32 = 32.0;
/// The longest side of a photo that's read, or looked at for faces.
const SIDE: u32 = 2_000;
const FOUND: usize = 120;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Photos,
    People,
    Text,
}
use Kind::{People, Photos, Text};

struct Part {
    name: &'static str,
    url: &'static str,
    sha: &'static str,
    size: u64,
}
impl Kind {
    /// Its models: from where, and what they must be. MIT (CLIP, YuNet) and Apache-2.0 (SFace, PP-OCR).
    fn models(self) -> &'static [Part] {
        const PHOTOS: &[Part] = &[
            Part { name: "eyes.onnx", url: "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_quantized.onnx", sha: "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299", size: 89_117_001 },
            Part { name: "words.onnx", url: "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/text_model_quantized.onnx", sha: "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a", size: 64_504_507 },
            Part { name: "pieces.json", url: "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/tokenizer.json", sha: "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd", size: 2_224_119 },
        ];
        const PEOPLE: &[Part] = &[
            Part { name: "faces.onnx", url: "https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx", sha: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4", size: 232_589 },
            Part { name: "people.onnx", url: "https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec.onnx", sha: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79", size: 38_696_353 },
        ];
        const TEXT: &[Part] = &[
            Part { name: "lines.onnx", url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx", sha: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8", size: 1_780_590 },
            Part { name: "letters.onnx", url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.onnx", sha: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6", size: 4_462_639 },
            Part { name: "letters.yml", url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.yml", sha: "66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1", size: 55_571 },
        ];
        match self { Photos => PHOTOS, People => PEOPLE, Text => TEXT }
    }
    fn size(self) -> u64 {
        self.models().iter().map(|m| m.size).sum()
    }
    fn learned(self) -> &'static str {
        match self { Photos => "photos.json", People => "faces.json", Text => "text.json" }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Choices {
    photos: bool,
    people: bool,
    text: bool,
    /// Also fetch files to read them on mobile data.
    mobile: bool,
}
impl Choices {
    fn has(&self, k: Kind) -> bool {
        match k { Photos => self.photos, People => self.people, Text => self.text }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Face {
    at: [f32; 4],
    score: f32,
    size: f32,
    #[serde(with = "small")]
    v: Small,
}
#[derive(Serialize, Deserialize)]
struct Shows {
    /// How the photo was turned when it was looked at.
    r: i64,
    #[serde(with = "small")]
    v: Small,
}
#[derive(Serialize, Deserialize)]
struct Faces {
    r: i64,
    f: Vec<Face>,
}
#[derive(Default, Serialize, Deserialize)]
struct Words {
    t: String,
}
/// What someone said about a person: a name (may be empty), hidden or not, faces that are and aren't them.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Name {
    name: String,
    hidden: bool,
    yes: Vec<String>,
    no: Vec<String>,
}
mod small {
    use super::*;
    pub fn serialize<S: serde::Serializer>(v: &Small, s: S) -> Result<S::Ok, S::Error> {
        (v.s, B64.encode(v.q.iter().map(|x| *x as u8).collect::<Vec<_>>())).serialize(s)
    }
    pub fn deserialize<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Small, D::Error> {
        let (s, q): (f32, String) = Deserialize::deserialize(d)?;
        Ok(Small { s, q: B64.decode(q).map_err(serde::de::Error::custom)?.into_iter().map(|x| x as i8).collect() })
    }
}

#[derive(Default)]
struct Going {
    /// Its models are here.
    ready: bool,
    error: String,
    done: usize,
    total: usize,
    /// It was counted, all of it was looked at, and faces were put together.
    settled: bool,
}

pub struct Smart {
    folder: PathBuf,
    on: Choices,
    /// Read from this device already.
    loaded: bool,
    photos: HashMap<String, Shows>,
    faces: HashMap<String, Faces>,
    text: HashMap<String, Words>,
    names: HashMap<String, Name>,
    people: Vec<faces::Person>,
    going: [Going; 3],
    /// Not to be tried again until the app starts anew.
    failed: HashSet<(usize, String)>,
    unsaved: [usize; 3],
    ungrouped: bool,
    metered: bool,
    /// Made-up answers for the made-up account.
    #[cfg(feature = "demo")]
    pub(super) made_up: bool,
    asked: HashMap<String, Arc<Vec<f32>>>,
    pieces: Option<Arc<eyes::Pieces>>,
    /// Goes up when something's turned off, so what's going on ends.
    round: Arc<AtomicUsize>,
    got: Arc<AtomicU64>,
    wake: Arc<Notify>,
    task: Option<tokio::task::JoinHandle<()>>,
}
#[derive(Default)]
struct Tools {
    eyes: Option<Arc<eyes::Eyes>>,
    finder: Option<Arc<faces::Finder>>,
    reader: Option<Arc<words::Reader>>,
}
enum Step {
    Did,
    Nothing,
    /// No connection, or only one that costs money.
    Later,
}

fn read<T: serde::de::DeserializeOwned>(at: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(at).ok()?).ok()
}
fn learned<T: serde::de::DeserializeOwned>(at: &Path) -> HashMap<String, T> {
    read::<(String, HashMap<String, T>)>(at).filter(|x| x.0 == VERSION).map(|x| x.1).unwrap_or_default()
}
fn write(at: &Path, what: &impl Serialize) -> std::io::Result<()> {
    private_folder(at.parent().unwrap_or(at))?;
    std::fs::write(beside(at), serde_json::to_vec(what)?)?;
    std::fs::rename(beside(at), at)
}

impl Smart {
    pub fn at(folder: PathBuf) -> Smart {
        let on = read(&folder.join(CHOICES)).unwrap_or_default();
        let _ = std::fs::remove_dir_all(folder.join("coming"));
        Smart {
            on, folder, loaded: false, photos: HashMap::new(), faces: HashMap::new(), text: HashMap::new(), names: HashMap::new(), people: vec![], going: Default::default(), failed: HashSet::new(), unsaved: [0; 3], ungrouped: false, metered: false,
            #[cfg(feature = "demo")]
            made_up: false,
            asked: HashMap::new(), pieces: None, round: Default::default(), got: Default::default(), wake: Default::default(), task: None,
        }
    }
    fn made_up(&self) -> bool {
        #[cfg(feature = "demo")]
        return self.made_up;
        #[cfg(not(feature = "demo"))]
        false
    }
    fn model(&self, name: &str) -> PathBuf {
        self.folder.join("models").join(name)
    }
    fn here(&self, k: Kind) -> bool {
        self.made_up() || k.models().iter().all(|m| std::fs::metadata(self.model(m.name)).is_ok_and(|f| f.len() == m.size))
    }
    fn load(&mut self) {
        if !self.loaded {
            let f = self.folder.clone();
            (self.photos, self.faces, self.text) = (learned(&f.join(Photos.learned())), learned(&f.join(People.learned())), learned(&f.join(Text.learned())));
            self.names = read(&f.join(NAMES)).unwrap_or_default();
            self.loaded = true;
            self.ungrouped = true;
        }
    }
    fn save(&mut self, k: Kind) -> std::io::Result<()> {
        if self.loaded {
            let at = self.folder.join(k.learned());
            match k {
                Photos => write(&at, &(VERSION, &self.photos)),
                People => write(&at, &(VERSION, &self.faces)),
                Text => write(&at, &(VERSION, &self.text)),
            }?;
        }
        self.unsaved[k as usize] = 0;
        Ok(())
    }
    fn halt(&mut self) {
        self.round.fetch_add(1, Relaxed);
        self.wake.notify_one();
    }
    /// What putting faces together needs, so that can happen while others look something up here.
    fn to_group(&mut self) -> (Vec<faces::Known>, Vec<(String, Small, f32, f32)>) {
        self.ungrouped = false;
        let named = self.names.iter().map(|(id, n)| faces::Known { id: id.clone(), yes: n.yes.clone(), no: n.no.clone() }).collect();
        (named, self.faces.iter().flat_map(|(k, f)| f.f.iter().enumerate().map(move |(i, f)| (format!("{k}#{i}"), f.v.clone(), f.size, f.score))).collect())
    }
    fn face<'a>(&'a self, id: &'a str) -> Option<(&'a str, &'a Face)> {
        let (key, i) = id.rsplit_once('#')?;
        Some((key, self.faces.get(key)?.f.get(i.parse::<usize>().ok()?)?))
    }
    /// Nothing about the account's files stays; what was turned on does, with its models.
    fn forget(&mut self) {
        self.halt();
        for f in [Photos.learned(), People.learned(), Text.learned(), NAMES] {
            let _ = std::fs::remove_file(self.folder.join(f));
        }
        (self.photos, self.faces, self.text, self.names, self.people, self.loaded) = (HashMap::new(), HashMap::new(), HashMap::new(), HashMap::new(), vec![], false);
        (self.going, self.unsaved, self.ungrouped) = (Default::default(), [0; 3], false);
        self.failed.clear();
    }
}

/// Fetches a model. When the connection drops, or the server is busy, it waits a while and tries again, a few times.
fn fetch(m: &Part, to: &Path, got: &AtomicU64, stop: impl Fn() -> bool) -> Result<(), String> {
    let before = got.load(Relaxed);
    for wait in [5, 30, 90] {
        match fetch_once(m, to, got, &stop) {
            Err((_, true)) => got.store(before, Relaxed),
            r => return r.map_err(|e| e.0),
        }
        for _ in 0..wait * 4 {
            if stop() {
                return Err(String::new());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    fetch_once(m, to, got, &stop).map_err(|e| e.0)
}
/// Once, checked against what it must be. `stop` ends it. An error says whether it may go better later.
// The other provider needs more tools to build on every system; these are public files, and their contents are checked.
#[allow(deprecated)]
fn fetch_once(m: &Part, to: &Path, got: &AtomicU64, stop: &impl Fn() -> bool) -> Result<(), (String, bool)> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    const AGAIN: &str = "The download didn't finish. Check the internet connection and try again.";
    let tls = TlsConfig::builder().provider(TlsProvider::Rustls).root_certs(RootCerts::WebPki).unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider())).build();
    let web = ureq::Agent::config_builder().tls_config(tls).timeout_connect(Some(Duration::from_secs(20))).timeout_recv_response(Some(Duration::from_secs(30))).timeout_recv_body(Some(Duration::from_secs(3600))).user_agent("Nimbus").build().new_agent();
    let mut answer = web.get(m.url).call().map_err(|e| match e {
        ureq::Error::StatusCode(c) => (format!("The download isn't available right now ({c}). Try again later."), c == 429 || c >= 500),
        _ => (AGAIN.to_string(), true),
    })?;
    let mut from = answer.body_mut().with_config().limit(m.size + 1).reader();
    let part = beside(to);
    let mut out = private_folder(to.parent().unwrap_or(to)).and_then(|()| std::fs::File::create(&part)).map_err(|e| (disk(&e).to_string(), false))?;
    let (mut hash, mut b, mut n) = (Sha256::new(), vec![0; 64 * 1024], 0);
    let r = loop {
        if stop() {
            break Err((String::new(), false));
        }
        match from.read(&mut b) {
            Ok(0) if n == m.size && hex(&hash.finalize_reset()) == m.sha => break out.sync_all().and_then(|()| std::fs::rename(&part, to)).map_err(|e| (disk(&e).to_string(), false)),
            // The whole of it, but not what it must be: again wouldn't help.
            Ok(0) if n >= m.size => break Err((AGAIN.into(), false)),
            Ok(0) | Err(_) => break Err((AGAIN.into(), true)),
            Ok(l) => {
                hash.update(&b[..l]);
                n += l as u64;
                got.fetch_add(l as u64, Relaxed);
                if let Err(e) = out.write_all(&b[..l]) {
                    break Err((disk(&e).to_string(), false));
                }
            }
        }
    };
    if r.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    r
}

fn photo_kind(f: &CloudFile) -> bool {
    f.category == Category::Photo && matches!(f.mime.as_str(), "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/bmp")
}
fn is_pdf(f: &CloudFile) -> bool {
    f.mime == "application/pdf" || meta::ext_of(&f.name) == "pdf"
}
/// Whether this kind looks at the file at all.
fn suits(k: Kind, f: &CloudFile) -> bool {
    f.trashed.is_none() && f.missing.is_empty() && !vault::sealed(f) && match k {
        Photos | People => f.category == Category::Photo && f.parts.first().is_some_and(|p| p.has_thumb),
        Text => (photo_kind(f) && f.size <= BIG_PHOTO) || (is_pdf(f) && f.size <= BIG_PDF),
    }
}
fn megabytes(n: u64) -> u64 {
    (n as f64 / 1e6).round().max(1.0) as u64
}
fn photos_text(n: usize) -> String {
    format!("{n} photo{}", if n == 1 { "" } else { "s" })
}
fn turned(f: &CloudFile) -> i64 {
    crate::retouch::quarter(f.rot.unwrap_or(0))
}
async fn off<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Res<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| other("This file couldn't be looked at."))
}

/// Someone seen in the photos.
struct One {
    id: String,
    name: String,
    hidden: bool,
    /// The clearest face, and the photos, newest first.
    cover: String,
    files: Vec<CloudFile>,
}
impl One {
    fn shown(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "hidden": self.hidden, "face": format!("face:{}", self.cover), "count": self.files.len(), "photos": photos_text(self.files.len()) })
    }
}

impl Client {
    // ---- on and off -----------------------------------------------------------------------------

    /// How each of the three is doing: its words for people (`name`, `about`, `hint`, and `removeTitle`, `removeAbout`, `removed`), `on`, `state` (off, downloading, looking, ready, waiting, error), a `title` in words, how far it is
    /// (`part`, null when that isn't known), the `error`, whether anything of it is `kept` on this device, and the `mb` it fetches the first time.
    pub fn smart(&self) -> Value {
        let s = lock(&self.smart);
        let of = |k: Kind| {
            let g = &s.going[k as usize];
            let (on, got, size) = (s.on.has(k), s.got.load(Relaxed), k.size());
            let left = g.total - g.done.min(g.total);
            let (state, part, title) = if !on {
                ("off", None, String::new())
            } else if !g.error.is_empty() {
                ("error", None, String::new())
            } else if !g.ready {
                let what = match k { Photos => "the photo model", People => "the face finder", Text => "the text reader" };
                ("downloading", (got > 0).then(|| got as f64 / size as f64), if got == 0 { "Getting ready…".into() } else { format!("Downloading {what}… {} of {} MB", megabytes(got), megabytes(size)) })
            } else if g.total == 0 && !g.settled {
                ("looking", None, "Getting ready…".into())
            } else if left == 0 && g.settled {
                ("ready", None, match k { Photos => format!("Ready · {}", photos_text(g.total)), People => format!("Ready · {} looked at", photos_text(g.total)), Text => format!("Ready · {} file{}", g.total, if g.total == 1 { "" } else { "s" }) })
            } else if k == Text && s.metered && !s.on.mobile {
                ("waiting", Some(g.done as f64 / g.total as f64), format!("Waiting for Wi-Fi · {} of {} read", g.done, g.total))
            } else {
                ("looking", Some(g.done as f64 / g.total as f64), match k { Photos => format!("Looking at your photos… {} of {}", g.done, g.total), People => format!("Looking for faces… {} of {} photos", g.done, g.total), Text => format!("Reading your photos and PDFs… {} of {}", g.done, g.total) })
            };
            let kept = on || k.models().iter().any(|m| s.model(m.name).exists());
            let once = format!("The first time, about {} MB is downloaded once.", megabytes(size));
            let (name, about, hint, remove, removed) = match k {
                Photos => ("Search photos by what's in them", format!("Type things like “beach”, “dog” or “birthday cake” in search. Works on this device: your photos and searches aren't sent anywhere. {once}"), "Things and places work best (“dog”, “pizza”, “snow”, “Eiffel Tower”); English words only. New photos are added while Nimbus is open.", ("Remove photo search?", "The photo model and what it learned about your photos are deleted from this device. Your photos stay as they are."), "Photo search removed from this device"),
                People => ("Group photos by the people in them", format!("Finds faces and puts photos of the same person together, under People. Works on this device: photos, faces and names aren't sent anywhere or included in settings backups. {once}"), "", ("Remove people in photos?", "The face finder, the faces it found and the names you gave are deleted from this device. Your photos stay as they are."), "People in photos removed from this device"),
                Text => ("Search text in photos and PDFs", format!("Find a receipt, a ticket or a screenshot by the words written in it. Read on this device: your files and searches aren't sent anywhere. {once}"), "Each file is downloaded once to read it, so on a big library this can be a lot of data. PDFs are searched in any language, photos in English and other languages with Latin letters, Chinese and Japanese. Vault files are never read.", ("Remove text search?", "The text reader and the words it found in your files are deleted from this device. Your files stay as they are."), "Text search removed from this device"),
            };
            json!({ "name": name, "about": about, "hint": hint, "removeTitle": remove.0, "removeAbout": remove.1, "removed": removed, "on": on, "state": state, "title": title, "part": part.map(|p: f64| p.clamp(0.0, 1.0)), "error": if g.error.is_empty() { Value::Null } else { json!(g.error) }, "kept": kept, "mb": megabytes(size) })
        };
        json!({ "photos": of(Photos), "people": of(People), "text": of(Text), "mobile": s.on.mobile })
    }
    /// Turns one on or off; on again also tries once more after an error. Off, what it learned is kept, except the words.
    pub fn smart_set(self: &Arc<Self>, k: Kind, on: bool) -> Res<Value> {
        {
            let mut s = lock(&self.smart);
            match k { Photos => s.on.photos = on, People => s.on.people = on, Text => s.on.text = on }
            write(&s.folder.join(CHOICES), &s.on).map_err(|e| disk(&e))?;
            s.going[k as usize] = Going::default();
            s.failed.retain(|f| f.0 != k as usize);
            if !on && k == Text {
                s.text.clear();
                let _ = std::fs::remove_file(s.folder.join(Text.learned()));
            }
            s.halt();
        }
        self.keep_smart();
        Ok(self.smart())
    }
    /// Turns it off and takes everything of it from this device: models, what it learned, and for people their names.
    pub fn smart_remove(self: &Arc<Self>, k: Kind) -> Res<Value> {
        self.smart_set(k, false)?;
        let mut s = lock(&self.smart);
        match k {
            Photos => s.photos.clear(),
            People => { s.faces.clear(); s.names.clear(); s.people.clear(); let _ = std::fs::remove_file(s.folder.join(NAMES)); }
            Text => s.text.clear(),
        }
        s.unsaved[k as usize] = 0;
        let _ = std::fs::remove_file(s.folder.join(k.learned()));
        for m in k.models() {
            let _ = std::fs::remove_file(s.model(m.name));
        }
        drop(s);
        Ok(self.smart())
    }
    /// `mobile`: whether files are fetched to read them on mobile data too. `metered`: whether that's the connection now.
    pub fn smart_network(&self, mobile: Option<bool>, metered: Option<bool>) -> Res<Value> {
        {
            let mut s = lock(&self.smart);
            s.metered = metered.unwrap_or(s.metered);
            if let Some(m) = mobile {
                s.on.mobile = m;
                write(&s.folder.join(CHOICES), &s.on).map_err(|e| disk(&e))?;
            }
            s.wake.notify_one();
        }
        Ok(self.smart())
    }
    pub(super) fn forget_smart(&self) {
        lock(&self.smart).forget();
    }

    // ---- going through the library ----------------------------------------------------------------

    /// Goes on for as long as this account is open, and follows changes in the library.
    pub fn keep_smart(self: &Arc<Self>) {
        let mut s = lock(&self.smart);
        if s.task.as_ref().is_some_and(|t| !t.is_finished()) || !(s.on.photos || s.on.people || s.on.text) {
            return;
        }
        let (me, wake) = (Arc::downgrade(self), s.wake.clone());
        s.task = Some(tokio::spawn(async move {
            let (mut tools, mut seen, mut idle) = (Tools::default(), None, 0);
            loop {
                let Some(c) = me.upgrade() else { return };
                let now = (c.changes.load(Relaxed), lock(&c.smart).round.load(Relaxed));
                let begun = Instant::now();
                let step = c.smart_step(&mut tools, seen != Some(now)).await;
                seen = Some(now);
                drop(c);
                let rest = match step {
                    // The device has other things to do: half of the time at most.
                    Step::Did => { idle = 0; begun.elapsed().clamp(Duration::from_millis(20), Duration::from_secs(2)) }
                    Step::Nothing => {
                        idle += 1;
                        if idle == 3 {
                            // They take a lot of memory.
                            tools = Tools::default();
                        }
                        Duration::from_secs(3)
                    }
                    Step::Later => Duration::from_secs(20),
                };
                let _ = tokio::time::timeout(rest, wake.notified()).await;
            }
        }));
    }

    /// One thing at a time: models that are missing, then a photo to look at, then a file to read.
    async fn smart_step(self: &Arc<Self>, tools: &mut Tools, changed: bool) -> Step {
        if !self.signed_in() || !self.known() {
            return Step::Nothing;
        }
        let on = lock(&self.smart).on.clone();
        let me = self.clone();
        if !lock(&self.smart).loaded && off(move || lock(&me.smart).load()).await.is_err() {
            return Step::Later;
        }
        if changed {
            self.smart_prune();
        }
        for k in [Photos, People, Text] {
            if on.has(k) && !lock(&self.smart).going[k as usize].ready && lock(&self.smart).going[k as usize].error.is_empty() {
                return self.smart_fetch(k).await;
            }
        }
        let mut later = false;
        for k in [Photos, People, Text] {
            if !on.has(k) || !lock(&self.smart).going[k as usize].ready {
                continue;
            }
            let next = self.smart_next(k);
            let Some(f) = next else {
                self.smart_settle(k).await;
                continue;
            };
            if k == Text && lock(&self.smart).metered && !on.mobile {
                later = true;
                continue;
            }
            let round = lock(&self.smart).round.load(Relaxed);
            let r = self.smart_look(k, &f, tools).await;
            let mut s = lock(&self.smart);
            if s.round.load(Relaxed) != round {
                return Step::Did;
            }
            match r {
                Ok(()) => {
                    s.unsaved[k as usize] += 1;
                    let known = match k { Photos => s.photos.len(), People => s.faces.len(), Text => s.text.len() };
                    if s.unsaved[k as usize] > (known / 20).max(25) {
                        let _ = s.save(k);
                    }
                }
                // Without a connection the rest waits; anything else is this file's own trouble.
                Err(Error::Offline | Error::NotHere) => return Step::Later,
                Err(e) if e.signed_out() => return Step::Later,
                Err(_) => { s.failed.insert((k as usize, f.key)); }
            }
            return Step::Did;
        }
        if later { Step::Later } else { Step::Nothing }
    }
    /// The newest file that hasn't been looked at: those are the ones people look for. Also counts how far it is.
    fn smart_next(&self, k: Kind) -> Option<CloudFile> {
        let lib = lock(&self.library);
        let mut s = lock(&self.smart);
        let done = |f: &CloudFile| match k {
            Photos => s.photos.get(&f.key).is_some_and(|x| x.r == turned(f)),
            People => s.faces.get(&f.key).is_some_and(|x| x.r == turned(f)),
            Text => s.text.contains_key(&f.key),
        } || s.failed.contains(&(k as usize, f.key.clone()));
        let (mut n, mut total, mut next) = (0, 0, None::<&CloudFile>);
        for f in lib.files.iter().filter(|f| suits(k, f)) {
            total += 1;
            if done(f) {
                n += 1;
            } else if next.is_none_or(|x| when(f) > when(x)) {
                next = Some(f);
            }
        }
        let next = next.cloned();
        (s.going[k as usize].done, s.going[k as usize].total) = (n, total);
        if next.is_some() {
            s.going[k as usize].settled = false;
        }
        next
    }
    /// All of it has been looked at: written down, and faces put together.
    async fn smart_settle(self: &Arc<Self>, k: Kind) {
        let me = self.clone();
        let _ = off(move || {
            let mut s = lock(&me.smart);
            if s.unsaved[k as usize] > 0 {
                let _ = s.save(k);
            }
            drop(s);
            if k == People {
                me.smart_group();
            }
            lock(&me.smart).going[k as usize].settled = true;
        }).await;
    }
    /// Which faces are the same person, if there's something new.
    fn smart_group(&self) {
        let _one = lock(&self.grouping);
        let (named, all) = {
            let mut s = lock(&self.smart);
            if !s.ungrouped {
                return;
            }
            s.to_group()
        };
        let seen: Vec<faces::Seen> = all.iter().map(|(id, v, size, score)| faces::Seen { id, v, size: *size, score: *score }).collect();
        let people = faces::people(&seen, &named);
        let mut s = lock(&self.smart);
        // Forgotten meanwhile: then there's no one.
        s.people = if s.faces.is_empty() { vec![] } else { people };
    }
    /// What was learned about files that are gone goes too. Not before the whole list is there.
    fn smart_prune(&self) {
        if !self.fresh.load(Relaxed) {
            return;
        }
        let lib = lock(&self.library);
        let mut s = lock(&self.smart);
        let keep = |k: Kind| lib.files.iter().filter(|f| suits(k, f)).map(|f| f.key.as_str()).collect::<HashSet<_>>();
        let (photos, people, text) = (keep(Photos), keep(People), keep(Text));
        let before = (s.photos.len(), s.faces.len(), s.text.len());
        s.photos.retain(|k, _| photos.contains(k.as_str()));
        s.faces.retain(|k, _| people.contains(k.as_str()));
        s.text.retain(|k, _| text.contains(k.as_str()));
        s.unsaved[0] += before.0 - s.photos.len();
        s.unsaved[1] += before.1 - s.faces.len();
        s.unsaved[2] += before.2 - s.text.len();
        s.ungrouped |= before.1 != s.faces.len();
    }

    async fn smart_fetch(self: &Arc<Self>, k: Kind) -> Step {
        let (here, round, got, folder) = { let s = lock(&self.smart); (s.here(k), s.round.clone(), s.got.clone(), s.folder.clone()) };
        got.store(0, Relaxed);
        let r = if here {
            Ok(())
        } else {
            let was = round.load(Relaxed);
            let (r2, g) = (round.clone(), got.clone());
            off(move || k.models().iter().try_for_each(|m| {
                let to = folder.join("models").join(m.name);
                if std::fs::metadata(&to).is_ok_and(|f| f.len() == m.size) {
                    g.fetch_add(m.size, Relaxed);
                    return Ok(());
                }
                fetch(m, &to, &g, || r2.load(Relaxed) != was)
            })).await.unwrap_or_else(|e| Err(e.to_string()))
        };
        // Counted before it says it's ready.
        let _ = self.smart_next(k);
        let mut s = lock(&self.smart);
        got.store(0, Relaxed);
        if s.on.has(k) {
            match r {
                Ok(()) => s.going[k as usize].ready = true,
                // Stopped: the next step begins again.
                Err(e) => s.going[k as usize].error = e,
            }
        }
        Step::Did
    }

    /// The whole photo or PDF, in memory only.
    pub(super) async fn smart_bytes(&self, f: &CloudFile) -> Res<Vec<u8>> {
        let mut coming = futures_util::stream::iter(self.bits(f, 0, u64::MAX)?).map(|b| async move { self.bit(&b).await }).buffered(2);
        let mut all = Vec::with_capacity(f.size.max(0) as usize);
        while let Some(b) = coming.next().await {
            all.extend(b?);
        }
        Ok(all)
    }
    /// A photo's own picture, turned like it's shown.
    async fn smart_photo(&self, f: &CloudFile) -> Res<DynamicImage> {
        let (bytes, turn) = (self.smart_bytes(f).await?, turned(f));
        off(move || {
            let i = crate::retouch::read(&mut std::io::Cursor::new(bytes))?;
            let i = if i.width().max(i.height()) > SIDE { i.thumbnail(SIDE, SIDE) } else { i };
            Some(crate::retouch::turned(i, turn))
        }).await?.ok_or_else(|| other("This photo can't be read."))
    }
    async fn smart_small(&self, f: &CloudFile) -> Res<DynamicImage> {
        let at = Box::pin(self.thumbnail(&f.key)).await?;
        let at = PathBuf::from(at.as_str().ok_or_else(|| other("This photo has no small picture."))?);
        off(move || crate::retouch::read(&mut std::fs::File::open(at).ok()?)).await?.ok_or_else(|| other("This photo can't be read."))
    }

    async fn smart_look(self: &Arc<Self>, k: Kind, f: &CloudFile, tools: &mut Tools) -> Res<()> {
        let (made_up, metered) = { let s = lock(&self.smart); (s.made_up(), s.metered) };
        let model = |n: &str| lock(&self.smart).model(n);
        let bad = |e: String| Error::Other(e);
        match k {
            Photos => {
                let photo = self.smart_small(f).await?;
                let v = if made_up {
                    pretend::shows(&f.name)
                } else {
                    let e = match &tools.eyes { Some(e) => e.clone(), None => { let m = model("eyes.onnx"); let e = Arc::new(off(move || eyes::Eyes::at(&m)).await?.map_err(bad)?); tools.eyes = Some(e.clone()); e } };
                    off(move || e.look(&photo)).await?.map_err(bad)?
                };
                lock(&self.smart).photos.insert(f.key.clone(), Shows { r: turned(f), v: Small::of(&v) });
            }
            People => {
                let photo = self.smart_small(f).await?;
                let found = if made_up {
                    pretend::faces(&f.name)
                } else {
                    let t = match &tools.finder { Some(t) => t.clone(), None => { let (a, b) = (model("faces.onnx"), model("people.onnx")); let t = Arc::new(off(move || faces::Finder::at(&a, &b)).await?.map_err(bad)?); tools.finder = Some(t.clone()); t } };
                    let t2 = t.clone();
                    let mut found = off(move || t2.faces(&photo)).await?.map_err(bad)?;
                    if found.iter().any(|x| x.size < CLOSER) && photo_kind(f) && f.size <= BIG_PHOTO && !metered {
                        if let Ok(big) = self.smart_photo(f).await {
                            found = off(move || t.faces(&big)).await?.unwrap_or(found);
                        }
                    }
                    found
                };
                let now = {
                    let mut s = lock(&self.smart);
                    s.ungrouped |= !found.is_empty() || s.faces.get(&f.key).is_some_and(|x| !x.f.is_empty());
                    s.faces.insert(f.key.clone(), Faces { r: turned(f), f: found.into_iter().map(|x| Face { at: x.at, score: x.score, size: x.size, v: Small::of(&x.v) }).collect() });
                    s.ungrouped && s.unsaved[People as usize] % 25 == 24
                };
                if now {
                    let me = self.clone();
                    off(move || me.smart_group()).await?;
                }
            }
            Text => {
                let reader = if made_up { None } else {
                    Some(match &tools.reader { Some(r) => r.clone(), None => { let (a, b, c) = (model("lines.onnx"), model("letters.onnx"), model("letters.yml")); let r = Arc::new(off(move || words::Reader::at(&a, &b, &c)).await?.map_err(bad)?); tools.reader = Some(r.clone()); r } })
                };
                let t = if is_pdf(f) {
                    let bytes = self.smart_bytes(f).await?;
                    off(move || {
                        let mut read = |i: DynamicImage| reader.as_ref().and_then(|r| r.text(&i).ok()).map(|t| words::tidy(&t, PHOTO_TEXT)).unwrap_or_default();
                        pdf::text(bytes, PDF_TEXT, Some(&mut read)).map(|t| t.0)
                    }).await?.ok_or_else(|| other("This PDF can't be read."))?
                } else if let Some(r) = reader {
                    let photo = self.smart_photo(f).await?;
                    words::tidy(&off(move || r.text(&photo)).await?.map_err(bad)?, PHOTO_TEXT)
                } else {
                    pretend::written(&f.name)
                };
                lock(&self.smart).text.insert(f.key.clone(), Words { t });
            }
        }
        Ok(())
    }

    // ---- finding --------------------------------------------------------------------------------

    /// Next to what `list` finds by name, in the same place: `photos` that show the words, best first, and files they're `written` in,
    /// each with a `file` and the line around the word (`before`, `word`, `after`). `looked` and `read` say how far that is, while it isn't done.
    pub async fn smart_found(self: &Arc<Self>, view: View, folder: &str, query: &str, filters: Filters) -> Res<Value> {
        let typed = search::parse(query, chrono::Local::now().date_naive());
        let filters = filters.and(typed.filters);
        let nothing = json!({ "photos": [], "written": [], "looked": null, "read": null });
        if typed.words.is_empty() || matches!(view, View::Vault | View::Trash | View::Person) {
            return Ok(nothing);
        }
        let on = lock(&self.smart).on.clone();
        if !(on.photos || on.text) {
            return Ok(nothing);
        }
        let folder = meta::norm_path(folder);
        let pool: Vec<CloudFile> = lock(&self.library).files.iter().filter(|f| (suits(Photos, f) || suits(Text, f)) && view.shows(f) && (view != View::Folder || under(&f.folder, &folder)) && filters.fits(f, when(f)))
            .filter(|f| !(filters.offline || view == View::Offline) || lock(&self.offline).has(&f.key)).cloned().collect();
        let vector = if on.photos && lock(&self.smart).going[0].ready { self.smart_words(&typed.words.join(" ")).await? } else { None };
        let me = self.clone();
        off(move || {
            let s = lock(&me.smart);
            let mut photos = vec![];
            if let Some((v, plain)) = vector {
                let all: Vec<(&CloudFile, f32)> = pool.iter().filter(|f| suits(Photos, f)).filter_map(|f| { let x = s.photos.get(&f.key)?; Some((f, x.v.dot(&v) - x.v.dot(&plain))) }).collect();
                photos = eyes::best(all, FOUND);
            }
            let mut written: Vec<(&CloudFile, [String; 3])> = pool.iter().filter_map(|f| Some((f, words::found(&s.text.get(&f.key)?.t, &typed.words)?))).collect();
            written.sort_by_key(|x| std::cmp::Reverse(when(x.0)));
            written.truncate(60);
            let far = |k: Kind, what: &str| { let g = &s.going[k as usize]; (s.on.has(k) && g.ready && g.done < g.total).then(|| format!("{} of {} {what}", g.done, g.total)) };
            let (looked, read) = (far(Photos, "photos looked at"), far(Text, "read"));
            drop(s);
            json!({
                "photos": photos.into_iter().map(|f| me.shown(f)).collect::<Vec<_>>(), "looked": looked, "read": read,
                "written": written.into_iter().map(|(f, [a, b, c])| json!({ "file": me.shown(f), "before": a, "word": b, "after": c })).collect::<Vec<_>>(),
            })
        }).await
    }
    /// The words as numbers, and those of a neutral phrase.
    async fn smart_words(&self, w: &str) -> Res<Option<(Arc<Vec<f32>>, Arc<Vec<f32>>)>> {
        let (made_up, need, model, about, pieces) = {
            let s = lock(&self.smart);
            let need: Vec<String> = [w, eyes::NEUTRAL].into_iter().filter(|x| !s.asked.contains_key(*x)).map(Into::into).collect();
            (s.made_up(), need, s.model("words.onnx"), s.model("pieces.json"), s.pieces.clone())
        };
        if !need.is_empty() {
            let (new, pieces) = off(move || -> Result<_, String> {
                if made_up {
                    return Ok((need.iter().map(|n| (n.clone(), pretend::asked(n))).collect::<Vec<_>>(), pieces));
                }
                let p = match pieces { Some(p) => p, None => Arc::new(std::fs::read(about).ok().and_then(|b| eyes::Pieces::read(&b)).ok_or("no words")?) };
                let v = eyes::words(&model, &p, &need.iter().map(String::as_str).collect::<Vec<_>>())?;
                Ok((need.into_iter().zip(v).collect(), Some(p)))
            }).await?.map_err(Error::Other)?;
            let mut s = lock(&self.smart);
            if s.asked.len() > 50 {
                s.asked.retain(|k, _| k == eyes::NEUTRAL);
            }
            s.asked.extend(new.into_iter().map(|(k, v)| (k, Arc::new(v))));
            s.pieces = pieces;
        }
        let s = lock(&self.smart);
        Ok(s.asked.get(w).cloned().zip(s.asked.get(eyes::NEUTRAL).cloned()))
    }

    // ---- people ---------------------------------------------------------------------------------

    /// Anyone someone said something about, or seen in two photos at least. Those with a name first, then by how often they're seen.
    fn everyone(&self) -> Vec<One> {
        let lib = lock(&self.library);
        let s = lock(&self.smart);
        let files: HashMap<&str, &CloudFile> = lib.files.iter().filter(|f| suits(People, f)).map(|f| (f.key.as_str(), f)).collect();
        let mut out: Vec<One> = s.people.iter().filter_map(|p| {
            let mut best: Option<(f32, &str)> = None;
            let mut mine: HashMap<&str, &CloudFile> = HashMap::new();
            for id in &p.faces {
                let Some((key, face)) = s.face(id) else { continue };
                let Some(f) = files.get(key) else { continue };
                mine.insert(key, f);
                if best.is_none_or(|b| face.size * face.score > b.0) {
                    best = Some((face.size * face.score, id));
                }
            }
            let n = s.names.get(&p.id);
            let cover = best.filter(|_| n.is_some() || mine.len() > 1)?.1.to_string();
            let mut files: Vec<CloudFile> = mine.into_values().cloned().collect();
            files.sort_by(|a, b| when(b).cmp(&when(a)).then_with(|| a.key.cmp(&b.key)));
            Some(One { id: p.id.clone(), name: n.map(|n| n.name.clone()).unwrap_or_default(), hidden: n.is_some_and(|n| n.hidden), cover, files })
        }).collect();
        out.sort_by(|a, b| b.name.is_empty().cmp(&a.name.is_empty()).reverse().then(b.files.len().cmp(&a.files.len())).then_with(|| a.id.cmp(&b.id)));
        out
    }
    /// Everyone (`id`, `name`, `hidden`, `count`, `photos` in words, and `face`, a key for `thumb`), and with `key` only those in that photo, without the hidden ones.
    pub fn people(&self, key: Option<&str>) -> Value {
        let all = self.everyone();
        match key {
            Some(k) => json!(all.iter().filter(|p| !p.hidden && p.files.iter().any(|f| f.key == k)).map(One::shown).collect::<Vec<_>>()),
            None => json!(all.iter().map(One::shown).collect::<Vec<_>>()),
        }
    }
    /// For `list`: the person, and the keys of the photos they're in.
    pub(super) fn person_seen(&self, id: &str) -> (Value, HashSet<String>) {
        self.everyone().into_iter().find(|p| p.id == id).map_or((Value::Null, HashSet::new()), |p| (p.shown(), p.files.iter().map(|f| f.key.clone()).collect()))
    }
    /// The names of who's in a photo, in words. Null when there's nobody with a name.
    pub(super) fn who(&self, key: &str) -> Value {
        let s = lock(&self.smart);
        let mut names: Vec<&str> = s.people.iter().filter(|p| p.faces.iter().any(|f| f.rsplit_once('#').is_some_and(|x| x.0 == key))).filter_map(|p| s.names.get(&p.id)).filter(|n| !n.hidden && !n.name.is_empty()).map(|n| n.name.as_str()).collect();
        names.sort();
        if names.is_empty() { Value::Null } else { json!(names.join(", ")) }
    }
    /// What's said about a person, begun with the faces they have now.
    fn said(s: &Smart, id: &str) -> Name {
        let mut n = s.names.get(id).cloned().unwrap_or_default();
        for f in s.people.iter().filter(|p| p.id == id).flat_map(|p| &p.faces) {
            if !n.yes.contains(f) {
                n.yes.push(f.clone());
            }
        }
        n
    }
    fn say(&self, change: impl FnOnce(&mut Smart)) -> Res<()> {
        let mut s = lock(&self.smart);
        s.load();
        change(&mut s);
        s.ungrouped = true;
        drop(s);
        self.smart_group();
        let s = lock(&self.smart);
        write(&s.folder.join(NAMES), &s.names).map_err(|e| disk(&e))
    }
    /// Someone else with this name is the same person then. Answers with the `id` they have now.
    pub fn person_name(&self, id: &str, name: &str) -> Res<Value> {
        let name: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
        let same = self.everyone().into_iter().find(|p| p.id != id && !name.is_empty() && p.name.to_lowercase() == name.to_lowercase());
        match same {
            Some(o) => self.person_join(id, &o.id),
            None => {
                self.say(|s| { let mut n = Self::said(s, id); n.name = name; s.names.insert(id.into(), n); })?;
                Ok(json!({ "id": id }))
            }
        }
    }
    pub fn person_hide(&self, id: &str, hidden: bool) -> Res<Value> {
        self.say(|s| { let mut n = Self::said(s, id); n.hidden = hidden; s.names.insert(id.into(), n); }).map(|()| Value::Null)
    }
    pub fn person_join(&self, id: &str, into: &str) -> Res<Value> {
        if id != into {
            self.say(|s| {
                let (a, mut b) = (Self::said(s, id), Self::said(s, into));
                b.no.retain(|f| !a.yes.contains(f));
                if b.name.is_empty() {
                    b.name = a.name;
                }
                for f in a.yes {
                    if !b.yes.contains(&f) {
                        b.yes.push(f);
                    }
                }
                s.names.remove(id);
                s.names.insert(into.into(), b);
            })?;
        }
        Ok(json!({ "id": into }))
    }
    /// These photos don't show them.
    pub fn person_not(&self, id: &str, keys: &[String]) -> Res<Value> {
        self.say(|s| {
            let mut n = Self::said(s, id);
            let theirs = |f: &String| f.rsplit_once('#').is_some_and(|(k, _)| keys.iter().any(|x| x == k));
            let (no, yes) = n.yes.into_iter().partition(theirs);
            n.yes = yes;
            n.no.extend::<Vec<String>>(no);
            s.names.insert(id.into(), n);
        }).map(|()| Value::Null)
    }
    /// A square picture of one face, kept like the small pictures.
    pub(super) async fn face_picture(&self, id: &str) -> Res<Value> {
        let (key, at, size, made_up, metered) = {
            let s = lock(&self.smart);
            let Some((key, f)) = s.face(id) else { return Ok(Value::Null) };
            (key.to_string(), f.at, f.at[2], s.made_up(), s.metered)
        };
        let f = self.file(&key)?;
        let to = self.cache.join(PICTURES).join(format!("{}-{}-face", plain(id), turned(&f)));
        let one = self.one(&to);
        let _one = one.lock().await;
        if to.exists() {
            return Ok(json!(to));
        }
        let small = self.smart_small(&f).await?;
        // A small face is cut from the photo itself, so it's sharp.
        let from = if !made_up && size * (small.width() as f32) < 90.0 && photo_kind(&f) && f.size <= BIG_PHOTO && !metered { self.smart_photo(&f).await.unwrap_or(small) } else { small };
        let (name, path) = (f.name, to.clone());
        off(move || {
            let p = if made_up { pretend::face(&name, at) } else { faces::portrait(&from, &at, 224) };
            let mut jpeg = vec![];
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 88).encode_image(&p).map_err(|_| other("This photo can't be read."))?;
            private_folder(path.parent().unwrap_or(&path)).and_then(|()| std::fs::write(beside(&path), jpeg)).and_then(|()| std::fs::rename(beside(&path), &path)).map_err(|e| disk(&e))
        }).await??;
        Ok(json!(to))
    }
}

/// The made-up account's photos are drawings: what they show, who's in them and what's written on them is made up too.
#[cfg(feature = "demo")]
mod pretend {
    use crate::smart::{faces::Face, unit};
    use image::{Rgb, RgbImage};

    /// The demo's photos and what's on the drawings (src/demo.rs).
    fn says(name: &str) -> &'static [&'static str] {
        match name {
            "IMG_2047.jpg" => &["mountains", "sunrise", "sky"],
            "IMG_2046.jpg" => &["lake", "mountains", "water"],
            "IMG_2045.jpg" | "Old town.jpg" => &["desert", "hills", "sand"],
            "IMG_2044.jpg" => &["forest", "trees", "hills"],
            "Harbour.jpg" => &["sunset", "sky", "mountains"],
            "IMG_2043.jpg" => &["field", "grass", "hills"],
            "IMG_2042.jpg" => &["snow", "mountains", "winter"],
            "IMG_2041.jpg" => &["night", "stars", "sky"],
            _ => &[],
        }
    }
    fn spot(w: &str) -> usize {
        w.bytes().fold(7usize, |h, b| h.wrapping_mul(131) ^ usize::from(b)) % 512
    }
    pub fn shows(name: &str) -> Vec<f32> {
        let mut v = vec![0.001; 512];
        says(name).iter().for_each(|w| v[spot(w)] = 1.0);
        unit(&v)
    }
    pub fn asked(words: &str) -> Vec<f32> {
        let mut v = vec![0.0; 512];
        words.split(' ').for_each(|w| v[spot(w)] = 1.0);
        unit(&v)
    }
    pub fn written(name: &str) -> String {
        if name == "Harbour.jpg" { "Harbour Café\nOpen every day from 9".into() } else { String::new() }
    }
    /// Three people: in four photos, in three, and in two.
    fn who(name: &str) -> &'static [usize] {
        match name {
            "IMG_2047.jpg" => &[0, 1],
            "IMG_2046.jpg" => &[0],
            "Harbour.jpg" => &[0, 1, 2],
            "Old town.jpg" => &[1],
            "IMG_2044.jpg" => &[2],
            "IMG_2042.jpg" => &[0],
            _ => &[],
        }
    }
    pub fn faces(name: &str) -> Vec<Face> {
        who(name).iter().enumerate().map(|(i, p)| {
            let mut v = vec![0.0; 128];
            (v[*p * 10], v[100 + name.len() + i]) = (1.0, 0.2);
            Face { at: [0.15 + 0.25 * i as f32, 0.3, 0.12, 0.18], score: 0.9, size: 60.0 + *p as f32, v: unit(&v) }
        }).collect()
    }
    /// A drawing of someone.
    pub fn face(name: &str, at: [f32; 4]) -> RgbImage {
        let i = ((at[0] - 0.15) / 0.25).round() as usize;
        let p = who(name).get(i).copied().unwrap_or(0);
        let (back, skin, hair, shirt) = [([196, 224, 250], [241, 194, 158], [92, 58, 38], [54, 105, 201]), ([250, 224, 190], [168, 112, 78], [34, 26, 26], [214, 92, 74]), ([208, 238, 214], [252, 216, 188], [214, 150, 66], [48, 146, 104])][p];
        let inside = |x: f32, y: f32, cx: f32, cy: f32, rx: f32, ry: f32| ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2) < 1.0;
        let colour = |x: f32, y: f32| {
            if (inside(x, y, 0.42, 0.46, 0.022, 0.03) || inside(x, y, 0.58, 0.46, 0.022, 0.03)) || (inside(x, y, 0.5, 0.555, 0.07, 0.045) && y > 0.56) { [60, 40, 40] }
            else if inside(x, y, 0.5, 0.47, 0.17, 0.21) && !(y < 0.36 + 0.05 * (x * 9.0).sin().abs()) { skin }
            else if inside(x, y, 0.5, 0.42, 0.21, 0.23) && (y < 0.5 || p == 2) { hair }
            else if inside(x, y, 0.5, 0.7, 0.07, 0.12) { skin }
            else if inside(x, y, 0.5, 1.02, 0.36, 0.28) { shirt }
            else { back }
        };
        RgbImage::from_fn(224, 224, |x, y| {
            let mut sum = [0u32; 3];
            for (dx, dy) in [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)] {
                let c: [u8; 3] = colour((x as f32 + dx) / 224.0, (y as f32 + dy) / 224.0);
                (0..3).for_each(|i| sum[i] += u32::from(c[i]));
            }
            Rgb(sum.map(|s| (s / 4) as u8))
        })
    }
}
#[cfg(not(feature = "demo"))]
mod pretend {
    use crate::smart::faces::Face;
    pub fn shows(_: &str) -> Vec<f32> { vec![] }
    pub fn asked(_: &str) -> Vec<f32> { vec![] }
    pub fn written(_: &str) -> String { String::new() }
    pub fn faces(_: &str) -> Vec<Face> { vec![] }
    pub fn face(_: &str, _: [f32; 4]) -> image::RgbImage { image::RgbImage::new(1, 1) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With a real connection, into `NIMBUS_MODELS` for tests/models.rs: `NIMBUS_MODELS=folder cargo test --lib fetches -- --ignored`.
    #[test]
    #[ignore]
    fn fetches_and_checks_models() {
        let room = PathBuf::from(std::env::var("NIMBUS_MODELS").expect("NIMBUS_MODELS"));
        for m in [Photos, People, Text].iter().flat_map(|k| k.models()) {
            let (to, got) = (room.join(m.name), AtomicU64::new(0));
            if std::fs::metadata(&to).is_ok_and(|f| f.len() == m.size) {
                continue;
            }
            assert_eq!(fetch(m, &to, &got, || false), Ok(()), "{}", m.name);
            assert_eq!((got.load(Relaxed), std::fs::metadata(to).unwrap().len()), (m.size, m.size));
        }
        // Something else at that address is never used, and what's stopped leaves nothing.
        let m = &People.models()[0];
        let got = AtomicU64::new(0);
        assert!(fetch(&Part { sha: "00", ..*m }, &room.join("other"), &got, || false).is_err());
        assert!(fetch(m, &room.join("other"), &got, || true).is_err());
        assert!(!room.join("other").exists() && !room.join("other.part").exists());
    }
}

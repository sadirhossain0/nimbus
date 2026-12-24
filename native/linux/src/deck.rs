//! One film or song being played, by the system's own media parts (GStreamer), from the address the engine gives. Nimbus TV
//! plays with this same file, so it knows nothing about the app around it.
use gst::prelude::*;
use gtk::{gdk, glib};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

pub fn clock(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
}

/// The languages films mostly come in.
fn language(code: &str) -> Option<&'static str> {
    Some(match code.to_lowercase().split('-').next()? {
        "en" | "eng" => "English", "ja" | "jpn" => "Japanese", "bn" | "ben" => "Bangla", "hi" | "hin" => "Hindi", "ur" | "urd" => "Urdu", "ta" | "tam" => "Tamil", "te" | "tel" => "Telugu",
        "es" | "spa" => "Spanish", "fr" | "fre" | "fra" => "French", "de" | "ger" | "deu" => "German", "it" | "ita" => "Italian", "pt" | "por" => "Portuguese", "ru" | "rus" => "Russian",
        "ko" | "kor" => "Korean", "zh" | "chi" | "zho" => "Chinese", "ar" | "ara" => "Arabic", "tr" | "tur" => "Turkish", "nl" | "dut" | "nld" => "Dutch", "pl" | "pol" => "Polish", "sv" | "swe" => "Swedish",
        "id" | "ind" => "Indonesian", "th" | "tha" => "Thai", "vi" | "vie" => "Vietnamese", "fa" | "per" | "fas" => "Persian", "uk" | "ukr" => "Ukrainian",
        _ => return None,
    })
}

/// What a film's sound goes through on its way out, if the app has something for that.
pub static THROUGH: std::sync::OnceLock<fn(gst::Element) -> gst::Element> = std::sync::OnceLock::new();

pub enum Word {
    /// It can be shown now; or it does something else than a moment ago.
    News,
    Ended,
    Broken,
}

/// One file being played.
pub struct Deck {
    pub bin: gst::Element,
    _watch: gst::bus::BusWatchGuard,
    /// The person wants it to play; it may still be waiting for more of the file.
    pub on: Cell<bool>,
    pub ready: Cell<bool>,
    filling: Cell<bool>,
    pub speed: Cell<f64>,
    /// Where to go once it can: at first where it was stopped, later while a jump is still running.
    to: Cell<Option<f64>>,
    jumping: Cell<bool>,
    /// Where the running jump goes: until it's there, the player still tells the place before.
    aim: Cell<f64>,
    /// Its sound tracks (the player's name for each, what it's called, its language), its picture, and the track that's heard.
    pub tracks: RefCell<Vec<(String, String, String)>>,
    film: RefCell<Option<String>>,
    pub heard: RefCell<String>,
}
impl Deck {
    pub fn new(url: &str, picture: Option<&gtk::Picture>, from: f64, speed: f64, tell: impl Fn(Word) + 'static) -> Option<Rc<Deck>> {
        gst::init().ok()?;
        let bin = gst::ElementFactory::make("playbin3").property("uri", url).build().ok()?;
        bin.set_property_from_str("flags", "video+audio+soft-volume+deinterlace+buffering");
        match picture {
            Some(p) => {
                gstgtk4::plugin_register_static().ok()?;
                let sink = gst::ElementFactory::make("gtk4paintablesink").build().ok()?;
                p.set_paintable(Some(&sink.property::<gdk::Paintable>("paintable")));
                bin.set_property("video-sink", &sink);
            }
            None => bin.set_property("video-sink", gst::ElementFactory::make("fakesink").build().ok()?),
        }
        // Voices keep their pitch at other speeds.
        if let Ok(f) = gst::ElementFactory::make("scaletempo").build() {
            bin.set_property("audio-filter", THROUGH.get().map_or(f.clone(), |t| t(f)));
        }
        let deck = Rc::new_cyclic(|me: &std::rc::Weak<Deck>| {
            let me = me.clone();
            let watch = bin.bus().unwrap().add_watch_local(move |_, m| {
                let Some(d) = me.upgrade() else { return glib::ControlFlow::Break };
                use gst::MessageView::*;
                match m.view() {
                    AsyncDone(_) => {
                        d.jumping.set(false);
                        let first = !d.ready.replace(true);
                        match d.to.take() {
                            Some(t) => d.jump(t),
                            None if first && d.speed.get() != 1.0 => d.jump(0.0),
                            None => d.go(),
                        }
                        tell(Word::News);
                    }
                    Buffering(b) => {
                        d.filling.set(b.percent() < 100);
                        d.go();
                        tell(Word::News);
                    }
                    Eos(_) => { d.on.set(false); tell(Word::Ended) }
                    Error(_) => { d.on.set(false); tell(Word::Broken) }
                    StreamCollection(c) => {
                        let mut all = vec![];
                        for s in c.stream_collection().iter() {
                            let Some(id) = s.stream_id() else { continue };
                            if s.stream_type().contains(gst::StreamType::VIDEO) { d.film.borrow_mut().get_or_insert(id.to_string()); }
                            if !s.stream_type().contains(gst::StreamType::AUDIO) { continue }
                            let tags = s.tags();
                            let lang = tags.as_ref().and_then(|t| t.get::<gst::tags::LanguageCode>().map(|l| l.get().to_string())).filter(|l| l != "und").unwrap_or_default();
                            let name = tags.as_ref().and_then(|t| t.get::<gst::tags::Title>().map(|l| l.get().to_string())).filter(|t| !t.is_empty());
                            let name = name.or_else(|| language(&lang).map(String::from)).unwrap_or_else(|| format!("Track {}", all.len() + 1));
                            all.push((id.to_string(), name, lang));
                        }
                        *d.tracks.borrow_mut() = all;
                    }
                    StreamsSelected(m) => {
                        if let Some(s) = m.streams().iter().find(|s| s.stream_type().contains(gst::StreamType::AUDIO)).and_then(|s| s.stream_id()) { *d.heard.borrow_mut() = s.to_string() }
                        tell(Word::News);
                    }
                    ClockLost(_) => { let _ = d.bin.set_state(gst::State::Paused); d.go() }
                    _ => {}
                }
                // Telling may have ended this one: it isn't taken apart inside its own message.
                glib::idle_add_local_once(move || drop(d));
                glib::ControlFlow::Continue
            }).unwrap();
            Deck { bin, _watch: watch, on: Cell::new(true), ready: Cell::new(false), filling: Cell::new(false), speed: Cell::new(speed), to: Cell::new((from > 0.0).then_some(from)), jumping: Cell::new(false), aim: Cell::new(0.0), tracks: RefCell::default(), film: RefCell::default(), heard: RefCell::default() }
        });
        deck.bin.set_state(gst::State::Paused).ok()?;
        Some(deck)
    }
    /// Another sound track.
    #[allow(dead_code)]
    pub fn hear(&self, id: &str) {
        let film = self.film.borrow();
        let all: Vec<&str> = film.as_deref().into_iter().chain([id]).collect();
        self.bin.send_event(gst::event::SelectStreams::new(&all));
    }
    fn go(&self) {
        if self.ready.get() {
            let _ = self.bin.set_state(if self.on.get() && !self.filling.get() { gst::State::Playing } else { gst::State::Paused });
        }
    }
    pub fn play(&self, on: bool) {
        // From its end it starts again.
        if on && !self.on.get() && self.long() > 0.0 && self.at() >= self.long() - 0.3 {
            self.jump(0.0);
        }
        self.on.set(on);
        self.go();
    }
    pub fn waiting(&self) -> bool {
        !self.ready.get() || self.on.get() && (self.filling.get() || self.jumping.get())
    }
    pub fn long(&self) -> f64 {
        self.bin.query_duration::<gst::ClockTime>().map_or(0.0, |t| t.nseconds() as f64 / 1e9)
    }
    pub fn at(&self) -> f64 {
        self.to.get().or(self.jumping.get().then(|| self.aim.get())).unwrap_or_else(|| self.bin.query_position::<gst::ClockTime>().map_or(0.0, |t| t.nseconds() as f64 / 1e9))
    }
    pub fn jump(&self, to: f64) {
        let long = self.long();
        let to = if long > 0.0 { to.clamp(0.0, (long - 0.1).max(0.0)) } else { to.max(0.0) };
        // One at a time: while dragging only the newest place matters.
        if !self.ready.get() || self.jumping.get() {
            return self.to.set(Some(to));
        }
        self.jumping.set(true);
        self.aim.set(to);
        let t = gst::ClockTime::from_nseconds((to * 1e9) as u64);
        if self.bin.seek(self.speed.get(), gst::SeekFlags::FLUSH | gst::SeekFlags::ACCURATE, gst::SeekType::Set, t, gst::SeekType::None, gst::ClockTime::NONE).is_err() {
            self.jumping.set(false);
        }
    }
    pub fn speed(&self, r: f64) {
        self.speed.set(r);
        self.jump(self.at());
    }
}
impl Drop for Deck {
    fn drop(&mut self) {
        let _ = self.bin.set_state(gst::State::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// DECK_FILM: the address of a film with two sound tracks, English and Bangla.
    #[test]
    #[ignore = "needs a film"]
    fn another_sound_track() {
        let d = Deck::new(&std::env::var("DECK_FILM").unwrap(), None, 0.0, 1.0, |_| ()).unwrap();
        let until = |what: &str, ok: &dyn Fn() -> bool| {
            let end = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while !ok() { assert!(std::time::Instant::now() < end, "{what}"); glib::MainContext::default().iteration(false); std::thread::sleep(std::time::Duration::from_millis(5)); }
        };
        until("it doesn't start", &|| d.ready.get() && d.tracks.borrow().len() == 2 && !d.heard.borrow().is_empty());
        let all = d.tracks.borrow().clone();
        assert_eq!(all.iter().map(|t| t.1.as_str()).collect::<Vec<_>>(), ["English", "Bangla"]);
        assert_eq!(*d.heard.borrow(), all[0].0);
        d.hear(&all[1].0);
        until("the other isn't heard", &|| *d.heard.borrow() == all[1].0);
        let at = d.at();
        until("it stands still", &|| d.at() > at + 1.0);
    }
}

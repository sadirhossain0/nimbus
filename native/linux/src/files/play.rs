//! Films over everything, and music that goes on while you look around. The system's own media parts
//! (GStreamer) play them from the address the engine gives.
use super::outside::{Act, Now};
use super::*;
use gst::prelude::*;

const SPEEDS: [f64; 7] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const REPEATS: [(&str, &str, &str); 3] = [("off", "media-playlist-repeat-symbolic", "Repeat"), ("all", "media-playlist-repeat-symbolic", "Repeats all"), ("one", "media-playlist-repeat-song-symbolic", "Repeats this one")];

fn clock(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
}
fn speed_words(r: f64) -> String {
    format!("{r}×")
}
fn setting(name: &str) -> Value {
    crate::engine::now(json!({ "call": "settings" })).map(|s| s[name].clone()).unwrap_or_default()
}
fn stopped(key: &str, at: f64, of: f64) {
    let _ = crate::engine::now(json!({ "call": "stopped", "key": key, "at": at, "of": of }));
}

enum Word {
    /// It can be shown now; or it does something else than a moment ago.
    News,
    Ended,
    Broken,
}

/// One file being played.
struct Deck {
    bin: gst::Element,
    _watch: gst::bus::BusWatchGuard,
    /// The person wants it to play; it may still be waiting for more of the file.
    on: Cell<bool>,
    ready: Cell<bool>,
    filling: Cell<bool>,
    speed: Cell<f64>,
    /// Where to go once it can: at first where it was stopped, later while a jump is still running.
    to: Cell<Option<f64>>,
    jumping: Cell<bool>,
    /// Where the running jump goes: until it's there, the player still tells the place before.
    aim: Cell<f64>,
}
impl Deck {
    fn new(url: &str, picture: Option<&gtk::Picture>, from: f64, speed: f64, tell: impl Fn(Word) + 'static) -> Option<Rc<Deck>> {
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
            bin.set_property("audio-filter", &f);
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
                    ClockLost(_) => { let _ = d.bin.set_state(gst::State::Paused); d.go() }
                    _ => {}
                }
                // Telling may have ended this one: it isn't taken apart inside its own message.
                glib::idle_add_local_once(move || drop(d));
                glib::ControlFlow::Continue
            }).unwrap();
            Deck { bin, _watch: watch, on: Cell::new(true), ready: Cell::new(false), filling: Cell::new(false), speed: Cell::new(speed), to: Cell::new((from > 0.0).then_some(from)), jumping: Cell::new(false), aim: Cell::new(0.0) }
        });
        deck.bin.set_state(gst::State::Paused).ok()?;
        Some(deck)
    }
    fn go(&self) {
        if self.ready.get() {
            let _ = self.bin.set_state(if self.on.get() && !self.filling.get() { gst::State::Playing } else { gst::State::Paused });
        }
    }
    fn play(&self, on: bool) {
        // From its end it starts again.
        if on && !self.on.get() && self.long() > 0.0 && self.at() >= self.long() - 0.3 {
            self.jump(0.0);
        }
        self.on.set(on);
        self.go();
    }
    fn waiting(&self) -> bool {
        !self.ready.get() || self.on.get() && (self.filling.get() || self.jumping.get())
    }
    fn long(&self) -> f64 {
        self.bin.query_duration::<gst::ClockTime>().map_or(0.0, |t| t.nseconds() as f64 / 1e9)
    }
    fn at(&self) -> f64 {
        self.to.get().or(self.jumping.get().then(|| self.aim.get())).unwrap_or_else(|| self.bin.query_position::<gst::ClockTime>().map_or(0.0, |t| t.nseconds() as f64 / 1e9))
    }
    fn jump(&self, to: f64) {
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
    fn speed(&self, r: f64) {
        self.speed.set(r);
        self.jump(self.at());
    }
}
impl Drop for Deck {
    fn drop(&mut self) {
        let _ = self.bin.set_state(gst::State::Null);
    }
}

fn button(icon: &str, tip: &str, action: &str) -> gtk::Button {
    gtk::Button::builder().icon_name(icon).tooltip_text(tip).action_name(action).css_classes(["flat", "circular"]).valign(gtk::Align::Center).focusable(false).build()
}
fn place_bar() -> gtk::Scale {
    let s = gtk::Scale::with_range(gtk::Orientation::Horizontal, 0.0, 1.0, 1.0);
    s.set_hexpand(true);
    s.set_draw_value(false);
    s.set_focusable(false);
    s.update_property(&[gtk::accessible::Property::Label("Position")]);
    s
}
fn time_label() -> gtk::Label {
    gtk::Label::builder().label("0:00").css_classes(["caption", "time"]).build()
}
fn speeds(action: &str) -> gio::Menu {
    let m = gio::Menu::new();
    for r in SPEEDS {
        let i = gio::MenuItem::new(Some(&speed_words(r)), None);
        i.set_action_and_target_value(Some(action), Some(&r.to_variant()));
        m.append_item(&i);
    }
    m
}
fn show_play(b: &gtk::Button, on: bool) {
    b.set_icon_name(if on { "media-playback-pause-symbolic" } else { "media-playback-start-symbolic" });
    b.set_tooltip_text(Some(if on { "Pause (Space)" } else { "Play (Space)" }));
}

/// A film in a small window of its own, while the rest of the app does something else.
struct Small {
    window: adw::Window,
    words: gtk::Label,
    play: gtk::Button,
    tools: gtk::Revealer,
}
impl Small {
    fn new(big: &gtk::Picture, acts: &gio::SimpleActionGroup) -> Small {
        let picture = gtk::Picture::builder().content_fit(gtk::ContentFit::Contain).hexpand(true).vexpand(true).focusable(true).build();
        big.bind_property("paintable", &picture, "paintable").sync_create().build();
        let words = gtk::Label::builder().css_classes(["subtitles", "small"]).visible(false).wrap(true).justify(gtk::Justification::Center).halign(gtk::Align::Center).valign(gtk::Align::End).margin_bottom(12).margin_start(12).margin_end(12).build();
        let play = button("media-playback-pause-symbolic", "Pause (Space)", "film.play");
        play.add_css_class("small-play");
        let top = gtk::CenterBox::builder().valign(gtk::Align::Start).hexpand(true).build();
        top.set_start_widget(Some(&button("view-fullscreen-symbolic", "Back to the big window (I)", "film.small")));
        top.set_end_widget(Some(&button("window-close-symbolic", "Close (Escape)", "film.close")));
        let row = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).valign(gtk::Align::Center).vexpand(true).build();
        for w in [&button("media-seek-backward-symbolic", "Back 10 seconds (Left)", "film.less"), &play, &button("media-seek-forward-symbolic", "On 10 seconds (Right)", "film.more")] {
            row.append(w);
        }
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).css_classes(["small-tools"]).build();
        all.append(&top);
        all.append(&row);
        let tools = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::Crossfade).child(&all).build();
        let over = gtk::Overlay::builder().child(&picture).build();
        over.add_overlay(&words);
        over.add_overlay(&tools);
        // It's moved by its picture and resized at its edges.
        let window = adw::Window::builder().title("Nimbus").default_width(420).default_height(236).width_request(260).height_request(146).css_classes(["film-page"]).content(&gtk::WindowHandle::builder().child(&over).build()).build();
        window.insert_action_group("film", Some(acts));
        let motion = gtk::EventControllerMotion::new();
        let (a, b) = (tools.clone(), tools.clone());
        motion.connect_enter(move |_, _, _| a.set_reveal_child(true));
        motion.connect_leave(move |_| b.set_reveal_child(false));
        window.add_controller(motion);
        Small { window, words, play, tools }
    }
}

// ---- films -------------------------------------------------------------------------------------

pub struct Film {
    pub all: adw::ToolbarView,
    acts: gio::SimpleActionGroup,
    title: adw::WindowTitle,
    picture: gtk::Picture,
    words: gtk::Label,
    small: Small,
    wait: gtk::Spinner,
    sorry: gtk::Box,
    sorry_words: gtk::Label,
    play: gtk::Button,
    before: gtk::Button,
    after: gtk::Button,
    place: gtk::Scale,
    at_words: gtk::Label,
    long_words: gtk::Label,
    fast: gtk::MenuButton,
    subs: gtk::MenuButton,
    loud: gtk::ScaleButton,
    list: RefCell<Vec<Shared>>,
    n: Cell<usize>,
    deck: RefCell<Option<Rc<Deck>>>,
    lines: RefCell<Vec<(f64, f64, String)>>,
    /// Which one was asked for last.
    turn: Cell<u64>,
    /// When the mouse or a key was last used: the bars go away after a while.
    used: Cell<std::time::Instant>,
    kept: Cell<std::time::Instant>,
    awake: Cell<u32>,
    /// "Continuing from …", while it's there.
    note: RefCell<Option<adw::Toast>>,
}
impl Film {
    pub fn new() -> Film {
        let title = adw::WindowTitle::new("", "");
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        bar.pack_start(&button("go-previous-symbolic", "Back (Escape)", "film.close"));
        bar.pack_end(&button("folder-download-symbolic", "Save a copy", "film.save"));
        let picture = gtk::Picture::builder().content_fit(gtk::ContentFit::Contain).hexpand(true).vexpand(true).focusable(true).build();
        let words = gtk::Label::builder().css_classes(["subtitles"]).visible(false).wrap(true).justify(gtk::Justification::Center).halign(gtk::Align::Center).valign(gtk::Align::End).margin_bottom(96).margin_start(32).margin_end(32).build();
        let wait = spinner();
        let sorry = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).visible(false).halign(gtk::Align::Center).valign(gtk::Align::Center).margin_start(48).margin_end(48).build();
        let sorry_words = gtk::Label::builder().wrap(true).justify(gtk::Justification::Center).build();
        sorry.append(&sorry_words);
        sorry.append(&gtk::Button::builder().label("Open in another app").css_classes(["pill"]).halign(gtk::Align::Center).action_name("film.outside").build());

        let (play, before, after) = (button("media-playback-pause-symbolic", "Pause (Space)", "film.play"), button("media-skip-backward-symbolic", "Previous video (P)", "film.before"), button("media-skip-forward-symbolic", "Next video (N)", "film.after"));
        let (place, at_words, long_words) = (place_bar(), time_label(), time_label());
        let fast = gtk::MenuButton::builder().label("1×").tooltip_text("Speed").menu_model(&speeds("film.speed")).css_classes(["flat"]).focusable(false).valign(gtk::Align::Center).build();
        let subs = gtk::MenuButton::builder().icon_name("media-view-subtitles-symbolic").tooltip_text("Subtitles").css_classes(["flat", "circular"]).focusable(false).valign(gtk::Align::Center).build();
        let loud = gtk::ScaleButton::new(0.0, 1.0, 0.05, &["audio-volume-muted-symbolic", "audio-volume-high-symbolic", "audio-volume-low-symbolic", "audio-volume-medium-symbolic"]);
        loud.set_value(1.0);
        loud.set_tooltip_text(Some("Volume"));
        loud.set_focusable(false);
        let first = gtk::Box::builder().spacing(10).build();
        for w in [at_words.upcast_ref::<gtk::Widget>(), place.upcast_ref(), long_words.upcast_ref()] {
            first.append(w);
        }
        let second = gtk::CenterBox::new();
        let left = gtk::Box::builder().spacing(4).build();
        left.append(&loud);
        let middle = gtk::Box::builder().spacing(8).build();
        for (icon, tip, act) in [("media-seek-backward-symbolic", "Back 10 seconds (Left)", "film.less"), ("media-seek-forward-symbolic", "On 10 seconds (Right)", "film.more")] {
            let b = button(icon, tip, act);
            if act == "film.less" { middle.append(&before); middle.append(&b); middle.append(&play) } else { middle.append(&b); middle.append(&after) }
        }
        let right = gtk::Box::builder().spacing(4).build();
        for w in [subs.upcast_ref::<gtk::Widget>(), fast.upcast_ref(), button("view-restore-symbolic", "Small window (I)", "film.small").upcast_ref(), button("view-fullscreen-symbolic", "Fullscreen (F)", "film.fullscreen").upcast_ref()] {
            right.append(w);
        }
        second.set_start_widget(Some(&left));
        second.set_center_widget(Some(&middle));
        second.set_end_widget(Some(&right));
        let tools = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).css_classes(["film-tools"]).build();
        tools.append(&first);
        tools.append(&second);

        let over = gtk::Overlay::builder().child(&picture).build();
        for w in [words.upcast_ref::<gtk::Widget>(), wait.upcast_ref(), sorry.upcast_ref()] {
            over.add_overlay(w);
        }
        let all = adw::ToolbarView::builder().content(&over).extend_content_to_top_edge(true).extend_content_to_bottom_edge(true).css_classes(["film-page"]).build();
        all.add_top_bar(&bar);
        all.add_bottom_bar(&tools);
        let acts = gio::SimpleActionGroup::new();
        all.insert_action_group("film", Some(&acts));
        let now = std::time::Instant::now();
        let small = Small::new(&picture, &acts);
        Film { all, acts, title, picture, words, small, wait, sorry, sorry_words, play, before, after, place, at_words, long_words, fast, subs, loud, list: RefCell::default(), n: Cell::new(0), deck: RefCell::default(), lines: RefCell::default(), turn: Cell::new(0), used: Cell::new(now), kept: Cell::new(now), awake: Cell::new(0), note: RefCell::default() }
    }
    pub(super) fn now(&self) -> Option<Shared> {
        self.list.borrow().get(self.n.get()).cloned()
    }
    fn deck(&self) -> Option<Rc<Deck>> {
        self.deck.borrow().clone()
    }
    pub fn forget(&self) {
        self.turn.set(self.turn.get() + 1);
        self.deck.take();
        self.picture.set_paintable(gdk::Paintable::NONE);
        self.lines.take();
        self.list.take();
        self.small.window.set_visible(false);
        self.unnote();
    }
    fn unnote(&self) {
        let t = self.note.take();
        if let Some(t) = t { t.dismiss() }
    }
    fn keep(&self) {
        self.kept.set(std::time::Instant::now());
        if let (Some(e), Some(d)) = (self.now(), self.deck()) {
            if d.ready.get() && d.long() > 0.0 { stopped(&e.id, d.at(), d.long()) }
        }
    }
    fn used(&self) {
        self.used.set(std::time::Instant::now());
        self.bars(true);
    }
    fn bars(&self, on: bool) {
        self.all.set_reveal_top_bars(on);
        self.all.set_reveal_bottom_bars(on);
        if on { self.all.remove_css_class("quiet") } else { self.all.add_css_class("quiet") }
        self.all.set_cursor_from_name(if on { None } else { Some("none") });
    }
    /// The bars, the time and the line being said, as they are now.
    fn draw(&self) {
        let Some(d) = self.deck() else { return };
        let (at, long) = (d.at(), d.long());
        self.place.set_range(0.0, long.max(1.0));
        self.place.set_value(at);
        self.at_words.set_label(&clock(at));
        self.long_words.set_label(&clock(long));
        show_play(&self.play, d.on.get());
        show_play(&self.small.play, d.on.get());
        self.wait.set_visible(d.waiting() && !self.sorry.is_visible());
        let said = self.lines.borrow().iter().filter(|l| l.0 <= at && at < l.1).map(|l| l.2.as_str()).collect::<Vec<_>>().join("\n");
        self.words.set_visible(!said.is_empty());
        // Above the bar and the note.
        self.words.set_margin_bottom(if self.note.borrow().is_some() { 110 } else if self.all.reveals_bottom_bars() { 104 } else { 36 });
        if self.words.label() != said {
            self.words.set_label(&said);
            self.small.words.set_label(&said);
        }
        self.small.words.set_visible(!said.is_empty() && !self.small.tools.reveals_child());
        if d.on.get() && !d.waiting() && self.used.get().elapsed() > Duration::from_secs(3) && !self.fast.is_active() && !self.subs.is_active() && !self.loud.is_active() {
            self.bars(false);
        }
        if d.on.get() && self.kept.get().elapsed() > Duration::from_secs(5) {
            self.keep();
        }
    }
}

impl Ui {
    pub(super) fn filming(&self) -> bool {
        self.files.over.visible_child_name().as_deref() == Some("film")
    }

    pub(super) fn small(&self) -> bool {
        self.files.film.small.window.is_visible()
    }
    /// Out into a small window, or back.
    fn small_film(self: &Rc<Self>) {
        let (f, v) = (&self.files, &self.files.film);
        if self.small() {
            v.small.window.set_visible(false);
            if let Some(e) = v.now() { self.window.set_title(Some(&e.name)) }
            f.over.set_visible_child_name("film");
            v.used();
            v.picture.grab_focus();
            return self.window.present();
        }
        self.window.set_fullscreened(false);
        // As wide as the film: no black beside it.
        if let Some((w, h)) = v.picture.paintable().map(|p| (p.intrinsic_width(), p.intrinsic_height())).filter(|s| s.0 > 0 && s.1 > 0) {
            let wide = (420.0 * (f64::from(w) / f64::from(h) / (16.0 / 9.0)).sqrt()).clamp(260.0, 560.0);
            v.small.window.set_default_size(wide as i32, (wide * f64::from(h) / f64::from(w)) as i32);
        }
        if let Some(e) = v.now() { v.small.window.set_title(Some(&if e.vault { "Nimbus".into() } else { e.name.clone() })) }
        f.over.set_visible_child_name("files");
        self.title();
        self.focus_files();
        v.small.window.present();
    }

    // ---- for the rest of the computer ----------------------------------------------------------

    /// The one that's heard, or was last: a film before music.
    fn on_now(&self) -> Option<(Shared, Rc<Deck>, bool)> {
        let (v, m) = (&self.files.film, &self.files.music);
        let film = v.now().zip(v.deck()).map(|(e, d)| (e, d, true));
        let song = m.now().zip(m.deck()).map(|(e, d)| (e, d, false));
        match (film, song) {
            (Some(f), Some(s)) => Some(if s.1.on.get() && !f.1.on.get() { s } else { f }),
            (f, s) => f.or(s),
        }
    }
    /// What's in the vault doesn't say its name out there.
    pub(super) fn playing(&self) -> Option<Now> {
        let (e, d, film) = self.on_now()?;
        let v = &self.files.film;
        let title = if e.vault { "Private file".into() } else { song_name(&e) };
        let n = v.list.borrow().len();
        // Which one it is stays between it and this app.
        let key = if e.vault { "private".into() } else { e.id.clone() };
        Some(Now {
            key, title, on: d.on.get(), long: d.long(), speed: d.speed.get(), loud: if film { v.loud.value() } else { 1.0 },
            before: !film || v.n.get() > 0, after: !film || v.n.get() + 1 < n,
        })
    }
    pub(super) fn playing_at(&self) -> f64 {
        self.on_now().map_or(0.0, |n| n.1.at())
    }
    pub(super) fn playing_picture(&self) -> Option<gdk::Texture> {
        self.on_now().filter(|n| !n.0.vault).and_then(|n| items::seen(&n.0))
    }
    pub(super) fn playing_act(self: &Rc<Self>, act: Act) {
        let Some((_, d, film)) = self.on_now() else { return };
        let does = |name: &str| if film { self.files.film.acts.activate_action(name, None) } else { self.files.music.acts.activate_action(name, None) };
        match act {
            Act::Turn => does("play"),
            Act::Play(on) => if d.on.get() != on { does("play") },
            Act::Stop => does(if film { "close" } else { "stop" }),
            Act::Before => does("before"),
            Act::After => does("after"),
            Act::Jump(to) => {
                d.jump(to);
                if film { self.files.film.draw() } else { self.files.music.draw() }
            }
        }
    }

    /// With the others of its kind from where it was opened.
    pub(super) fn play(self: &Rc<Self>, e: &Shared) {
        let f = &self.files;
        let all: Vec<Shared> = if f.listing() {
            (0..f.store.n_items()).filter_map(|i| Entry::of(f.store.item(i))).collect()
        } else {
            f.shown.borrow().1["recent"].as_array().map(|r| r.iter().map(Entry::file).collect()).unwrap_or_default()
        };
        let mut list: Vec<Shared> = all.into_iter().filter(|x| x.plays() && x.is_music() == e.is_music() && x.complete).collect();
        if !list.iter().any(|x| x.id == e.id) {
            list = vec![e.clone()];
        }
        let n = list.iter().position(|x| x.id == e.id).unwrap_or(0);
        if e.is_music() {
            *f.music.list.borrow_mut() = list;
            return self.song(n);
        }
        if let Some(d) = f.music.deck() {
            d.play(false);
        }
        f.film.small.window.set_visible(false);
        *f.film.list.borrow_mut() = list;
        f.film.n.set(n);
        f.over.set_visible_child_name("film");
        self.roll();
        f.film.picture.grab_focus();
    }
    pub(super) fn close_film(self: &Rc<Self>) {
        let f = &self.files;
        let big = self.filming();
        f.film.keep();
        f.film.forget();
        self.awake(false);
        if !big { return }
        self.window.set_fullscreened(false);
        f.over.set_visible_child_name("files");
        self.title();
        self.focus_files();
    }
    /// The screen doesn't go dark during a film.
    fn awake(&self, on: bool) {
        let v = &self.files.film;
        let Some(app) = self.window.application() else { return };
        if on && v.awake.get() == 0 {
            v.awake.set(app.inhibit(Some(&self.window), gtk::ApplicationInhibitFlags::IDLE, Some("A video is playing")));
        } else if !on && v.awake.get() != 0 {
            app.uninhibit(v.awake.replace(0));
        }
    }
    fn next_film(self: &Rc<Self>, by: i64) {
        let v = &self.files.film;
        let to = v.n.get() as i64 + by;
        if to >= 0 && (to as usize) < v.list.borrow().len() {
            v.keep();
            v.n.set(to as usize);
            self.roll();
        }
    }
    fn roll(self: &Rc<Self>) {
        let v = &self.files.film;
        let Some(e) = v.now() else { return self.close_film() };
        v.turn.set(v.turn.get() + 1);
        let turn = v.turn.get();
        v.deck.take();
        v.unnote();
        v.lines.take();
        v.words.set_visible(false);
        v.sorry.set_visible(false);
        v.wait.set_visible(true);
        v.picture.set_paintable(items::seen(&e).as_ref());
        v.used();
        let n = v.list.borrow().len();
        v.title.set_title(&e.name);
        v.title.set_subtitle(&if n > 1 { format!("{} of {n}", v.n.get() + 1) } else { String::new() });
        if self.filming() { self.window.set_title(Some(&e.name)) }
        for b in [&v.before, &v.after] {
            b.set_visible(n > 1);
        }
        v.before.set_sensitive(v.n.get() > 0);
        v.after.set_sensitive(v.n.get() + 1 < n);
        v.place.set_value(0.0);
        for l in [&v.at_words, &v.long_words] {
            l.set_label("0:00");
        }
        self.subtitle_menu(&json!([]), "");
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "stream", "key": e.id })).await;
            let v = &ui.files.film;
            if v.turn.get() != turn {
                return;
            }
            let a = match r {
                Ok(a) => a,
                Err(p) if p.signed_out => return ui.trouble(p),
                Err(p) => return ui.film_broken(&p.text),
            };
            let speed = setting("speed").as_f64().unwrap_or(1.0);
            ui.show_speed(speed);
            let from = a["from"].as_f64().unwrap_or(0.0);
            let me = Rc::downgrade(&ui);
            let deck = Deck::new(&text(&a, "url"), Some(&v.picture), from, speed, move |w| {
                let Some(ui) = me.upgrade() else { return };
                match w {
                    Word::News => ui.files.film.draw(),
                    // Not from inside the player's own message.
                    Word::Ended => drop(glib::spawn_future_local(async move { ui.film_ended() })),
                    Word::Broken => ui.film_broken("This computer can't play this video. It may be a kind it has no player parts for, or be damaged."),
                }
            });
            let Some(deck) = deck else { return ui.film_broken("This computer is missing the parts to play videos (GStreamer).") };
            deck.bin.set_property("volume", v.loud.value());
            *v.deck.borrow_mut() = Some(deck);
            ui.awake(true);
            ui.watch_playing();
            if from > 0.0 && !ui.small() {
                let t = adw::Toast::builder().title(format!("Continuing from {}", clock(from))).button_label("Start over").build();
                let me = Rc::downgrade(&ui);
                t.connect_button_clicked(move |_| if let Some(d) = me.upgrade().and_then(|ui| ui.files.film.deck()) { d.jump(0.0) });
                let me = Rc::downgrade(&ui);
                t.connect_dismissed(move |_| if let Some(ui) = me.upgrade() { ui.files.film.note.take(); });
                *v.note.borrow_mut() = Some(t.clone());
                ui.files.all.add_toast(t);
            }
            let subs = a["subtitles"].clone();
            let fits = subs.as_array().and_then(|s| s.iter().find(|s| s["fits"] == true)).map(|s| text(s, "key")).unwrap_or_default();
            ui.subtitle_menu(&subs, &fits);
            if !fits.is_empty() {
                ui.read_subtitles(json!({ "key": fits }), true);
            }
            // As often as a line of subtitles needs.
            glib::timeout_add_local(Duration::from_millis(200), move || {
                let v = &ui.files.film;
                if v.turn.get() != turn {
                    return glib::ControlFlow::Break;
                }
                v.draw();
                glib::ControlFlow::Continue
            });
        });
    }
    fn film_broken(self: &Rc<Self>, why: &str) {
        let v = &self.files.film;
        if self.small() { self.small_film() }
        v.wait.set_visible(false);
        v.sorry_words.set_label(why);
        v.sorry.set_visible(true);
        v.bars(true);
        self.awake(false);
    }
    fn film_ended(self: &Rc<Self>) {
        let v = &self.files.film;
        if let Some(e) = v.now() { stopped(&e.id, 0.0, 0.0) }
        if v.n.get() + 1 < v.list.borrow().len() && setting("autoplayNext") != false {
            v.n.set(v.n.get() + 1);
            return self.roll();
        }
        self.awake(false);
        v.used();
        v.draw();
    }

    fn show_speed(&self, r: f64) {
        let v = &self.files.film;
        v.fast.set_label(&speed_words(r));
        if let Some(a) = v.acts.lookup_action("speed").and_downcast::<gio::SimpleAction>() { a.set_state(&r.to_variant()) }
    }
    fn subtitle_menu(&self, all: &Value, on: &str) {
        let v = &self.files.film;
        let menu = gio::Menu::new();
        let first = gio::Menu::new();
        let add = |words: &str, key: &str| {
            let i = gio::MenuItem::new(Some(&words.replace('_', "__")), None);
            i.set_action_and_target_value(Some("film.subtitles"), Some(&key.to_variant()));
            first.append_item(&i);
        };
        add("Off", "");
        for s in all.as_array().into_iter().flatten() {
            add(&text(s, "name"), &text(s, "key"));
        }
        menu.append_section(None, &first);
        let second = gio::Menu::new();
        second.append(Some("From this computer…"), Some("film.subtitles-file"));
        menu.append_section(None, &second);
        v.subs.set_menu_model(Some(&menu));
        if let Some(a) = v.acts.lookup_action("subtitles").and_downcast::<gio::SimpleAction>() { a.set_state(&on.to_variant()) }
    }
    /// `quiet`: nobody asked for these, so nobody needs to hear that they don't work.
    fn read_subtitles(self: &Rc<Self>, which: Value, quiet: bool) {
        let (ui, turn) = (self.clone(), self.files.film.turn.get());
        let mut request = which;
        request["call"] = "subtitles".into();
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            let v = &ui.files.film;
            if v.turn.get() != turn {
                return;
            }
            match r {
                Ok(a) => {
                    *v.lines.borrow_mut() = a.as_array().into_iter().flatten().map(|l| (l["from"].as_f64().unwrap_or(0.0), l["to"].as_f64().unwrap_or(0.0), text(l, "text"))).collect();
                    v.draw();
                }
                Err(_) if quiet => {}
                Err(p) => ui.trouble(p),
            }
        });
    }

    pub(super) fn connect_playing(self: &Rc<Self>) {
        let v = &self.files.film;
        let add = |name: &str, act: fn(&Rc<Ui>)| {
            let a = gio::SimpleAction::new(name, None);
            let ui = Rc::downgrade(self);
            a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() {
                ui.files.film.used();
                act(&ui);
                ui.files.film.draw();
            });
            v.acts.add_action(&a);
        };
        add("close", |ui| ui.close_film());
        add("play", |ui| if let Some(d) = ui.files.film.deck() {
            d.play(!d.on.get());
            if let Some(m) = ui.files.music.deck().filter(|m| d.on.get() && m.on.get()) { m.play(false); ui.files.music.draw() }
            ui.files.film.keep();
            ui.awake(d.on.get());
        });
        add("less", |ui| if let Some(d) = ui.files.film.deck() { d.jump(d.at() - 10.0) });
        add("more", |ui| if let Some(d) = ui.files.film.deck() { d.jump(d.at() + 10.0) });
        add("before", |ui| ui.next_film(-1));
        add("after", |ui| ui.next_film(1));
        add("small", |ui| ui.small_film());
        add("fullscreen", |ui| if ui.small() { ui.small_film(); ui.window.fullscreen() } else { ui.window.set_fullscreened(!ui.window.is_fullscreen()) });
        add("save", |ui| if let Some(e) = ui.files.film.now() { ui.save_copy(&e) });
        add("outside", |ui| if let Some(e) = ui.files.film.now() { ui.close_film(); ui.open_outside(&e) });
        add("subtitles-file", |ui| {
            let ui = ui.clone();
            glib::spawn_future_local(async move {
                let kinds = gtk::FileFilter::new();
                kinds.set_name(Some("Subtitles"));
                for k in ["srt", "vtt"] { kinds.add_suffix(k) }
                let d = gtk::FileDialog::builder().title("Subtitles").default_filter(&kinds).build();
                if let Ok(Some(path)) = d.open_future(Some(&ui.window)).await.map(|f| f.path()) {
                    if let Some(a) = ui.files.film.acts.lookup_action("subtitles").and_downcast::<gio::SimpleAction>() { a.set_state(&"file".to_variant()) }
                    ui.read_subtitles(json!({ "path": path }), false);
                }
            });
        });
        let speed = gio::SimpleAction::new_stateful("speed", Some(glib::VariantTy::DOUBLE), &1.0.to_variant());
        let ui = Rc::downgrade(self);
        speed.connect_activate(move |_, r| if let (Some(ui), Some(r)) = (ui.upgrade(), r.and_then(|r| r.get::<f64>())) {
            ui.show_speed(r);
            let _ = crate::engine::now(json!({ "call": "settings", "set": { "speed": r } }));
            if let Some(d) = ui.files.film.deck() { d.speed(r) }
        });
        v.acts.add_action(&speed);
        let subs = gio::SimpleAction::new_stateful("subtitles", Some(glib::VariantTy::STRING), &"".to_variant());
        let ui = Rc::downgrade(self);
        subs.connect_activate(move |a, k| if let (Some(ui), Some(k)) = (ui.upgrade(), k.and_then(|k| k.get::<String>())) {
            a.set_state(&k.to_variant());
            ui.files.film.lines.take();
            if !k.is_empty() { ui.read_subtitles(json!({ "key": k }), false) }
        });
        v.acts.add_action(&subs);

        let ui = Rc::downgrade(self);
        v.place.connect_change_value(move |_, _, to| {
            if let Some(ui) = ui.upgrade() {
                ui.files.film.used();
                if let Some(d) = ui.files.film.deck() { d.jump(to) }
                ui.files.film.draw();
            }
            glib::Propagation::Stop
        });
        let ui = Rc::downgrade(self);
        v.loud.connect_value_changed(move |_, x| if let Some(d) = ui.upgrade().and_then(|ui| ui.files.film.deck()) { d.bin.set_property("volume", x) });
        for all in [v.all.upcast_ref::<gtk::Widget>(), v.small.window.upcast_ref()] {
        let press = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, held| {
            let Some(ui) = ui.upgrade() else { return glib::Propagation::Proceed };
            if gtk::prelude::RootExt::focus(&ui.window).is_some_and(|w| w.ancestor(gtk::Popover::static_type()).is_some()) || held.intersects(gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::ALT_MASK) {
                return glib::Propagation::Proceed;
            }
            let v = &ui.files.film;
            let name = match key {
                gdk::Key::space | gdk::Key::k | gdk::Key::AudioPlay | gdk::Key::AudioPause => "play",
                gdk::Key::Left | gdk::Key::j => "less",
                gdk::Key::Right | gdk::Key::l => "more",
                gdk::Key::n | gdk::Key::AudioNext => "after",
                gdk::Key::p | gdk::Key::AudioPrev => "before",
                gdk::Key::Escape if ui.window.is_fullscreen() => "fullscreen",
                gdk::Key::Escape => "close",
                gdk::Key::F11 | gdk::Key::f => "fullscreen",
                gdk::Key::i => "small",
                gdk::Key::Up | gdk::Key::Down => {
                    v.used();
                    v.loud.set_value(v.loud.value() + if key == gdk::Key::Up { 0.05 } else { -0.05 });
                    return glib::Propagation::Stop;
                }
                gdk::Key::m => {
                    v.used();
                    v.loud.set_value(if v.loud.value() > 0.0 { 0.0 } else { 1.0 });
                    return glib::Propagation::Stop;
                }
                _ => return glib::Propagation::Proceed,
            };
            let _ = v.all.activate_action(&format!("film.{name}"), None);
            glib::Propagation::Stop
        });
        all.add_controller(press);
        }
        let ui = Rc::downgrade(self);
        v.small.window.connect_close_request(move |_| { if let Some(ui) = ui.upgrade() { ui.close_film() } glib::Propagation::Stop });
        let motion = gtk::EventControllerMotion::new();
        let (ui, last) = (Rc::downgrade(self), Cell::new((0.0, 0.0)));
        motion.connect_motion(move |_, x, y| {
            let was = last.replace((x, y));
            if (was.0 - x).abs() + (was.1 - y).abs() > 2.0 {
                if let Some(ui) = ui.upgrade() { ui.files.film.used() }
            }
        });
        v.all.add_controller(motion);
        let click = gtk::GestureClick::new();
        let ui = Rc::downgrade(self);
        click.connect_pressed(move |_, n, _, _| if let Some(ui) = ui.upgrade() {
            ui.files.film.picture.grab_focus();
            let _ = ui.files.film.all.activate_action("film.play", None);
            // The first click of two paused it; this one goes on with it.
            if n == 2 { let _ = ui.files.film.all.activate_action("film.fullscreen", None); }
        });
        v.picture.add_controller(click);
        self.connect_music();
    }
}

// ---- music -------------------------------------------------------------------------------------

struct Player {
    dialog: adw::Dialog,
    cover: gtk::Stack,
    title: gtk::Label,
    folder: gtk::Label,
    play: gtk::Button,
    place: gtk::Scale,
    at_words: gtk::Label,
    long_words: gtk::Label,
    fast: gtk::MenuButton,
    again: gtk::Button,
    queue: gtk::ListBox,
}
pub struct Music {
    pub small_at: gtk::Revealer,
    cover: gtk::Stack,
    name: gtk::Label,
    about: gtk::Label,
    play: gtk::Button,
    far: gtk::ProgressBar,
    open: gtk::Button,
    big: Player,
    acts: gio::SimpleActionGroup,
    list: RefCell<Vec<Shared>>,
    n: Cell<usize>,
    deck: RefCell<Option<Rc<Deck>>>,
    trouble: Cell<bool>,
    speed: Cell<f64>,
    repeat: Cell<usize>,
    turn: Cell<u64>,
    kept: Cell<std::time::Instant>,
    setting: Cell<bool>,
}
/// Its picture, or a note.
fn cover(size: i32) -> gtk::Stack {
    let s = gtk::Stack::builder().width_request(size).height_request(size).overflow(gtk::Overflow::Hidden).css_classes(["picture"]).valign(gtk::Align::Center).halign(gtk::Align::Center).build();
    s.add_named(&gtk::Image::builder().icon_name("audio-x-generic-symbolic").pixel_size(size / 2).css_classes(["kind-audio"]).build(), Some("note"));
    s.add_named(&gtk::Picture::builder().content_fit(gtk::ContentFit::Cover).build(), Some("picture"));
    s
}
fn set_cover(s: &gtk::Stack, e: &Shared) {
    let t = items::seen(e);
    s.child_by_name("picture").and_downcast::<gtk::Picture>().unwrap().set_paintable(t.as_ref());
    s.set_visible_child_name(if t.is_some() { "picture" } else { "note" });
}
fn song_name(e: &Shared) -> String {
    e.name.rsplit_once('.').map_or(e.name.as_str(), |n| n.0).into()
}

impl Music {
    pub fn new() -> Music {
        let (name, about) = (gtk::Label::builder().xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).css_classes(["heading"]).build(), gtk::Label::builder().xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).css_classes(["caption", "dim-label", "time"]).build());
        let words = gtk::Box::builder().orientation(gtk::Orientation::Vertical).valign(gtk::Align::Center).hexpand(true).build();
        words.append(&name);
        words.append(&about);
        let small_cover = cover(40);
        let inside = gtk::Box::builder().spacing(12).build();
        inside.append(&small_cover);
        inside.append(&words);
        let open = gtk::Button::builder().child(&inside).css_classes(["flat"]).hexpand(true).tooltip_text("Now playing").build();
        let play = button("media-playback-pause-symbolic", "Pause", "music.play");
        let row = gtk::Box::builder().spacing(4).margin_start(8).margin_end(8).margin_top(4).margin_bottom(4).build();
        row.append(&open);
        for w in [&button("media-skip-backward-symbolic", "Previous", "music.before"), &play, &button("media-skip-forward-symbolic", "Next", "music.after"), &button("window-close-symbolic", "Stop", "music.stop")] {
            w.set_focusable(true);
            row.append(w);
        }
        let far = gtk::ProgressBar::builder().css_classes(["now-playing"]).build();
        let small = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
        small.append(&far);
        small.append(&row);
        let small_at = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideUp).child(&small).build();
        let acts = gio::SimpleActionGroup::new();
        small_at.insert_action_group("music", Some(&acts));

        let big = {
            let line = |class: &str| gtk::Label::builder().ellipsize(gtk::pango::EllipsizeMode::End).css_classes([class]).build();
            let (title, folder, place, at_words, long_words) = (line("title-3"), line("dim-label"), place_bar(), time_label(), time_label());
            place.set_focusable(true);
            let (play, art) = (button("media-playback-pause-symbolic", "Pause (Space)", "music.play"), cover(200));
            play.set_css_classes(&["circular", "suggested-action", "big-play"]);
            play.set_size_request(56, 56);
            let shuffle = gtk::ToggleButton::builder().icon_name("media-playlist-shuffle-symbolic").tooltip_text("Shuffle").action_name("music.shuffle").css_classes(["flat", "circular"]).valign(gtk::Align::Center).build();
            let again = button(REPEATS[0].1, REPEATS[0].2, "music.repeat");
            let times = gtk::CenterBox::new();
            times.set_start_widget(Some(&at_words));
            times.set_end_widget(Some(&long_words));
            let row = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).margin_top(6).margin_bottom(12).build();
            for w in [shuffle.upcast_ref::<gtk::Widget>(), button("media-skip-backward-symbolic", "Previous", "music.before").upcast_ref(), play.upcast_ref(), button("media-skip-forward-symbolic", "Next", "music.after").upcast_ref(), again.upcast_ref()] {
                w.set_focusable(true);
                row.append(w);
            }
            let queue = gtk::ListBox::builder().css_classes(["boxed-list"]).selection_mode(gtk::SelectionMode::None).valign(gtk::Align::Start).build();
            let b = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).build();
            for w in [art.upcast_ref::<gtk::Widget>(), title.upcast_ref(), folder.upcast_ref(), place.upcast_ref(), times.upcast_ref(), row.upcast_ref(), queue.upcast_ref()] {
                b.append(w);
            }
            art.set_margin_bottom(12);
            let fast = gtk::MenuButton::builder().label("1×").tooltip_text("Speed").menu_model(&speeds("music.speed")).build();
            let bar = adw::HeaderBar::new();
            bar.pack_start(&fast);
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&b).build()).build();
            view.add_top_bar(&bar);
            view.insert_action_group("music", Some(&acts));
            Player { dialog: adw::Dialog::builder().title("Now playing").content_width(420).content_height(620).child(&view).build(), cover: art, title, folder, play, place, at_words, long_words, fast, again, queue }
        };
        Music { small_at, cover: small_cover, name, about, play, far, open, big, acts, list: RefCell::default(), n: Cell::new(0), deck: RefCell::default(), trouble: Cell::new(false), speed: Cell::new(1.0), repeat: Cell::new(0), turn: Cell::new(0), kept: Cell::new(std::time::Instant::now()), setting: Cell::new(false) }
    }
    pub(super) fn now(&self) -> Option<Shared> {
        self.list.borrow().get(self.n.get()).cloned()
    }
    fn deck(&self) -> Option<Rc<Deck>> {
        self.deck.borrow().clone()
    }
    pub fn forget(&self) {
        self.turn.set(self.turn.get() + 1);
        self.deck.take();
        self.list.take();
        self.small_at.set_reveal_child(false);
        self.big.dialog.force_close();
    }
    fn keep(&self) {
        self.kept.set(std::time::Instant::now());
        if let (Some(e), Some(d)) = (self.now(), self.deck()) {
            if d.ready.get() && d.long() > 0.0 { stopped(&e.id, d.at(), d.long()) }
        }
    }
    fn shuffles(&self) -> bool {
        self.acts.action_state("shuffle").and_then(|s| s.get()).unwrap_or(false)
    }
    fn draw(&self) {
        let Some(d) = self.deck() else { return };
        let (at, long) = (d.at(), d.long());
        self.about.set_label(&if self.trouble.get() { "This computer can't play this file".into() } else if d.waiting() { "Loading…".into() } else { format!("{} / {}", clock(at), clock(long)) });
        self.far.set_fraction(if long > 0.0 { (at / long).clamp(0.0, 1.0) } else { 0.0 });
        self.big.place.set_range(0.0, long.max(1.0));
        self.big.place.set_value(at);
        self.big.at_words.set_label(&clock(at));
        self.big.long_words.set_label(&clock(long));
        show_play(&self.play, d.on.get());
        show_play(&self.big.play, d.on.get());
        if d.on.get() && self.kept.get().elapsed() > Duration::from_secs(5) {
            self.keep();
        }
    }
    fn draw_queue(&self) {
        let b = &self.big;
        self.setting.set(true);
        b.queue.remove_all();
        for (i, e) in self.list.borrow().iter().enumerate() {
            let r = adw::ActionRow::builder().title(glib::markup_escape_text(&song_name(e))).activatable(true).build();
            r.set_title_lines(1);
            if i == self.n.get() {
                r.add_suffix(&gtk::Image::builder().icon_name("audio-volume-high-symbolic").css_classes(["accent"]).build());
            }
            b.queue.append(&r);
        }
        self.setting.set(false);
    }
}

impl Ui {
    fn song(self: &Rc<Self>, n: usize) {
        let m = &self.files.music;
        m.n.set(n);
        let Some(e) = m.now() else { return };
        m.turn.set(m.turn.get() + 1);
        let turn = m.turn.get();
        m.deck.take();
        m.trouble.set(false);
        let name = song_name(&e);
        for l in [&m.name, &m.big.title] {
            l.set_label(&name);
        }
        m.big.folder.set_label(if e.folder == "/" { "My files" } else { e.folder.trim_start_matches('/') });
        m.about.set_label("Loading…");
        m.far.set_fraction(0.0);
        for c in [&m.cover, &m.big.cover] {
            set_cover(c, &e);
        }
        m.draw_queue();
        m.small_at.set_reveal_child(true);
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "stream", "key": e.id })).await;
            let m = &ui.files.music;
            if m.turn.get() != turn {
                return;
            }
            let a = match r { Ok(a) => a, Err(p) => { ui.stop_music(); return ui.trouble(p) } };
            let me = Rc::downgrade(&ui);
            let deck = Deck::new(&text(&a, "url"), None, a["from"].as_f64().unwrap_or(0.0), m.speed.get(), move |w| {
                let Some(ui) = me.upgrade() else { return };
                match w {
                    Word::News => ui.files.music.draw(),
                    Word::Ended => drop(glib::spawn_future_local(async move { ui.turn_to("ended") })),
                    Word::Broken => { ui.files.music.trouble.set(true); ui.files.music.draw() }
                }
            });
            let Some(deck) = deck else {
                ui.stop_music();
                return ui.open_outside(&e);
            };
            *m.deck.borrow_mut() = Some(deck);
            if let Some(d) = ui.files.film.deck().filter(|d| d.on.get()) { d.play(false); ui.awake(false); ui.files.film.draw() }
            ui.watch_playing();
            glib::timeout_add_local(Duration::from_millis(300), move || {
                let m = &ui.files.music;
                if m.turn.get() != turn {
                    return glib::ControlFlow::Break;
                }
                m.draw();
                glib::ControlFlow::Continue
            });
        });
    }
    fn turn_to(self: &Rc<Self>, step: &str) {
        let m = &self.files.music;
        let at = m.deck().map_or(0.0, |d| d.at());
        if let (Some(e), "ended") = (m.now(), step) { stopped(&e.id, 0.0, 0.0) } else { m.keep() }
        let to = crate::engine::now(json!({ "call": "queue", "count": m.list.borrow().len(), "index": m.n.get(), "shuffle": m.shuffles(), "repeat": REPEATS[m.repeat.get()].0, "step": step, "at": at }));
        match to.ok().and_then(|n| n.as_u64()) {
            Some(n) if n as usize == m.n.get() && m.deck().is_some_and(|d| d.ready.get()) => if let Some(d) = m.deck() { d.jump(0.0); d.play(true) },
            Some(n) => self.song(n as usize),
            None => m.draw(),
        }
    }
    /// Nothing plays on with the window gone.
    pub fn hush(self: &Rc<Self>) {
        if self.filming() || self.small() { self.close_film() }
        self.stop_music();
    }
    fn stop_music(&self) {
        self.files.music.keep();
        self.files.music.forget();
    }
    fn connect_music(self: &Rc<Self>) {
        let m = &self.files.music;
        let add = |name: &str, act: fn(&Rc<Ui>)| {
            let a = gio::SimpleAction::new(name, None);
            let ui = Rc::downgrade(self);
            a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() { act(&ui) });
            m.acts.add_action(&a);
        };
        add("play", |ui| if let Some(d) = ui.files.music.deck() {
            d.play(!d.on.get());
            if let Some(f) = ui.files.film.deck().filter(|f| d.on.get() && f.on.get()) { f.play(false); ui.awake(false); ui.files.film.draw() }
            ui.files.music.keep();
            ui.files.music.draw()
        });
        add("before", |ui| ui.turn_to("back"));
        add("after", |ui| ui.turn_to("next"));
        add("stop", |ui| ui.stop_music());
        add("repeat", |ui| {
            let m = &ui.files.music;
            m.repeat.set((m.repeat.get() + 1) % 3);
            let (id, icon, tip) = REPEATS[m.repeat.get()];
            m.big.again.set_icon_name(icon);
            m.big.again.set_tooltip_text(Some(tip));
            if id == "off" { m.big.again.remove_css_class("accent") } else { m.big.again.add_css_class("accent") }
        });
        m.acts.add_action(&gio::SimpleAction::new_stateful("shuffle", None, &false.to_variant()));
        let speed = gio::SimpleAction::new_stateful("speed", Some(glib::VariantTy::DOUBLE), &1.0.to_variant());
        let ui = Rc::downgrade(self);
        speed.connect_activate(move |a, r| if let (Some(ui), Some(r)) = (ui.upgrade(), r.and_then(|r| r.get::<f64>())) {
            a.set_state(&r.to_variant());
            let m = &ui.files.music;
            m.speed.set(r);
            m.big.fast.set_label(&speed_words(r));
            if let Some(d) = m.deck() { d.speed(r) }
        });
        m.acts.add_action(&speed);
        let ui = Rc::downgrade(self);
        m.open.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.files.music.big.dialog.present(Some(&ui.window)) });
        let ui = Rc::downgrade(self);
        m.big.place.connect_change_value(move |_, _, to| {
            if let Some(ui) = ui.upgrade() {
                if let Some(d) = ui.files.music.deck() { d.jump(to) }
                ui.files.music.draw();
            }
            glib::Propagation::Stop
        });
        let ui = Rc::downgrade(self);
        m.big.queue.connect_row_activated(move |_, r| if let Some(ui) = ui.upgrade() {
            if !ui.files.music.setting.get() { ui.files.music.keep(); ui.song(r.index() as usize) }
        });
        let press = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, _| match ui.upgrade() {
            Some(ui) if key == gdk::Key::space => { ui.files.music.acts.activate_action("play", None); glib::Propagation::Stop }
            _ => glib::Propagation::Proceed,
        });
        m.big.dialog.add_controller(press);
    }
}

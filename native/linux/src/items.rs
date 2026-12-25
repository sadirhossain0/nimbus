//! One folder or file in a list, and how it's drawn as a tile and as a row.
use crate::engine::{ask, text};
use adw::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;
use std::time::Duration;

pub struct Entry {
    /// A folder's path, or a file's key.
    pub id: String,
    pub is_folder: bool,
    pub name: String,
    /// Where a file is.
    pub folder: String,
    pub size: String,
    pub date: String,
    pub complete: bool,
    pub thumb: bool,
    pub favorite: bool,
    pub tags: Vec<String>,
    pub note: Option<String>,
    /// Degrees a photo is shown turned.
    pub turn: i64,
    /// In the private vault.
    pub vault: bool,
    /// There's a copy on this computer.
    pub offline: bool,
    /// In a Telegram chat, not stored. Its note is what was written with it.
    pub chat: bool,
    /// In a shared space: who added it, and whether this account may change it and delete it.
    pub by: String,
    pub mine: bool,
    pub can_remove: bool,
    /// An earlier version of a file.
    pub older: bool,
    /// Stored twice, and this isn't the one to keep.
    pub copy: bool,
    seconds: Option<u64>,
    kind: String,
    /// What it opens with in this app; nothing: another app.
    pub opens: String,
    colour: String,
}
pub type Shared = Rc<Entry>;

pub fn count(n: u64) -> String {
    format!("{n} file{}", if n == 1 { "" } else { "s" })
}
pub fn size(n: &Value) -> String {
    glib::format_size(n.as_u64().unwrap_or(0)).into()
}

impl Entry {
    pub fn folder(f: &Value) -> Shared {
        Rc::new(Entry {
            id: text(f, "path"), is_folder: true, name: text(f, "name"), folder: String::new(), size: count(f["files"].as_u64().unwrap_or(0)), date: String::new(), complete: true, thumb: false, favorite: false, tags: vec![], note: None, turn: 0, vault: false, offline: false, chat: text(f, "path").starts_with("/space:"), by: String::new(), mine: false, can_remove: false, copy: false, older: false,
            seconds: None, kind: "folder".into(), opens: String::new(), colour: text(f, "colour"),
        })
    }
    pub fn file(f: &Value) -> Shared {
        let date = glib::DateTime::from_unix_local(f["date"].as_i64().unwrap_or(0) / 1000).and_then(|d| d.format("%e %b %Y")).unwrap_or_default();
        Rc::new(Entry {
            id: text(f, "key"), is_folder: false, name: text(f, "name"), folder: text(f, "folder"), size: size(&f["size"]), date: date.trim().into(), complete: f["complete"] == true, thumb: f["hasThumb"] == true,
            favorite: f["favorite"] == true, tags: f["tags"].as_array().map(|t| t.iter().filter_map(|t| t.as_str().map(Into::into)).collect()).unwrap_or_default(),
            note: f["note"].as_str().or(f["text"].as_str().filter(|t| !t.is_empty())).map(Into::into), chat: f["chat"] == true, by: text(&f["space"], "by"), mine: f["space"]["mine"] == true, can_remove: f["space"]["remove"] == true, turn: f["turn"].as_i64().unwrap_or(0), vault: f["vault"] == true, offline: f["offline"] == true, copy: f["copy"] == true, older: false, seconds: f["seconds"].as_u64(), kind: text(f, "category"), opens: text(f, "opens"), colour: String::new(),
        })
    }
    /// One of its earlier versions, to open or save.
    pub fn version(&self, key: &str) -> Shared {
        Rc::new(Entry { id: key.into(), is_folder: false, name: self.name.clone(), folder: self.folder.clone(), size: String::new(), date: String::new(), complete: true, thumb: false, favorite: false, tags: vec![], note: None, turn: 0, vault: self.vault, offline: false, chat: false, by: String::new(), mine: false, can_remove: false, copy: false, older: true, seconds: None, kind: self.kind.clone(), opens: self.opens.clone(), colour: String::new() })
    }
    pub fn boxed(self: Rc<Self>) -> glib::BoxedAnyObject {
        glib::BoxedAnyObject::new(self)
    }
    pub fn of(o: Option<glib::Object>) -> Option<Shared> {
        Some(o?.downcast_ref::<glib::BoxedAnyObject>()?.borrow::<Shared>().clone())
    }
    pub fn is_photo(&self) -> bool {
        self.kind == "photo"
    }
    /// A film or music.
    pub fn plays(&self) -> bool {
        self.kind == "video" || self.is_music()
    }
    pub fn is_music(&self) -> bool {
        self.kind == "audio"
    }
    /// Turned, it's another small picture.
    pub fn picture(&self) -> String {
        format!("{} {}", self.id, self.turn)
    }
    fn icon(&self) -> &'static str {
        match self.kind.as_str() {
            "folder" => "folder-symbolic",
            "photo" => "image-x-generic-symbolic",
            "video" => "video-x-generic-symbolic",
            "audio" => "audio-x-generic-symbolic",
            "archive" => "package-x-generic-symbolic",
            "document" => "x-office-document-symbolic",
            _ => "text-x-generic-symbolic",
        }
    }
    /// The style of its icon: the folder's own colour, or one for its kind of file.
    fn style(&self) -> String {
        if self.is_folder { format!("tint-{}", self.colour.trim_start_matches('#')) } else { format!("kind-{}", self.kind) }
    }
    fn about(&self) -> String {
        if !self.complete { "Parts are missing".into() } else if self.is_folder { self.size.clone() } else if !self.by.is_empty() { format!("{} · {} · {}", self.by, self.size, self.date) } else { format!("{}{} · {}", if self.favorite { "★ " } else { "" }, self.size, if self.copy { "Extra copy" } else if self.offline { "Offline" } else { &self.date }) }
    }
}

/// The colours the engine gives folders, and the app's own few styles. Everything else is the system's.
pub fn style() {
    let mut css = String::from(
        ".picture { border-radius: 12px; background: alpha(currentColor, .07); }
        .face { border-radius: 999px; }
        .tile { padding: 6px; border-radius: 16px; }
        gridview, listview { background: transparent; }
        gridview > child { border-radius: 16px; padding: 0; }
        .bare { padding: 0; border-radius: 16px; font-weight: normal; }
        .badge { background: rgba(0,0,0,.6); color: white; border-radius: 6px; padding: 1px 6px; font-size: .8em; }
        .sheet { background: white; box-shadow: 0 1px 4px alpha(black, 0.3); }
        .kind-photo { color: #2bb3c9; } .kind-video { color: #9a6bf2; } .kind-audio { color: #e45fa5; } .kind-document { color: #4b8df8; } .kind-archive { color: #f08a3c; }
        .folder-card { padding: 14px; } .badge { border-radius: 9px; padding: 8px 7px; font-size: .75em; font-weight: 800; } .home-action { padding: 10px 14px; }
        .search-look { border-radius: 99px; padding: 10px 18px; font-weight: normal; color: alpha(currentColor, .7); } .search-look.big { padding: 16px 24px; font-size: 1.1em; } .small-pill { padding: 2px 10px; font-weight: normal; font-size: .9em; }
        .side-count { opacity: .55; font-size: .9em; }
        .colour { min-width: 26px; min-height: 26px; padding: 3px; border-radius: 99px; } .colour > radio, .colour > check { min-width: 24px; min-height: 24px; margin: 0; padding: 0; border: none; box-shadow: none; border-radius: 99px; color: white; -gtk-icon-size: 14px; }
        .colour:checked { box-shadow: 0 0 0 2px alpha(currentColor, .7); }
        .colour-system > radio, .colour-system > check { background: linear-gradient(135deg, #ffffff 50%, #303030 50%); color: transparent; }
        .colour-blue > radio, .colour-blue > check { background: #2e6bd6; } .colour-green > radio, .colour-green > check { background: #147a59; } .colour-purple > radio, .colour-purple > check { background: #6f4ee0; }
        .colour-orange > radio, .colour-orange > check { background: #b9561a; } .colour-pink > radio, .colour-pink > check { background: #c13a70; }
        .memory { padding: 28px 12px 10px; color: white; background: linear-gradient(transparent, rgba(0,0,0,.75)); }
        .photo-page { background: black; color: white; } .photo-page headerbar { background: black; color: white; box-shadow: none; } .photo-page .go { background: alpha(black, .45); color: white; }
        .film-page { background: black; color: white; } .film-page headerbar { background: linear-gradient(rgba(0,0,0,.7), transparent); color: white; box-shadow: none; } .film-tools { padding: 24px 14px 10px; color: white; background: linear-gradient(transparent, rgba(0,0,0,.75)); }
        .film-tools scale trough { background: alpha(white, .3); } .film-tools scale highlight { background: white; }
        .small-tools { padding: 6px; background: rgba(0,0,0,.45); } .small-play { min-width: 48px; min-height: 48px; background: alpha(white, .18); } .subtitles.small { font-size: 1em; }
        .subtitles { font-size: 1.5em; font-weight: 600; color: white; background: rgba(0,0,0,.6); border-radius: 8px; padding: 4px 12px; }
        .time { font-feature-settings: \"tnum\"; } .now-playing { min-height: 3px; } .now-playing progress, .now-playing trough { min-height: 3px; border-radius: 0; }
        .recovery { padding: 14px; font-size: 1.1em; }
        progressbar.plain progress { background: @accent_bg_color; }
        .code { background: white; border-radius: 16px; }
        .pin { padding: 3px; min-width: 0; min-height: 0; border-radius: 15px; background: white; box-shadow: 0 2px 8px rgba(0,0,0,.35); } .pin:hover { background: @accent_color; }
        .pin-count { background: @accent_bg_color; color: @accent_fg_color; border-radius: 99px; padding: 1px 7px; font-size: .8em; font-weight: bold; margin: 2px; }
        .drop-here { box-shadow: inset 0 0 0 3px @accent_bg_color; }",
    );
    for c in ["4b8df8", "f2b538", "ef5b6b", "34c17b", "9a6bf2", "f08a3c", "2bb3c9", "e45fa5"] {
        css += &format!(".badge-{c} {{ color: #{c}; background: alpha(#{c}, .16); }}");
        css += &format!(".tint-{c} {{ color: #{c}; }} progressbar.tint-{c} progress {{ background: #{c}; }}");
    }
    for (k, c) in [("photo", "2bb3c9"), ("video", "9a6bf2"), ("audio", "e45fa5"), ("document", "4b8df8"), ("archive", "f08a3c"), ("other", "8a8f98")] {
        css += &format!("progressbar.kind-{k} progress {{ background: #{c}; }}");
    }
    css += "progressbar.tint-8a8f98 progress { background: #8a8f98; }";
    css += crate::moves::CSS;
    css += crate::welcome::CSS;
    css += &crate::moves::after();
    let p = gtk::CssProvider::new();
    p.load_from_string(&css);
    gtk::style_context_add_provider_for_display(&gdk::Display::default().expect("no screen"), &p, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
}

type Place = (glib::WeakRef<gtk::Overlay>, std::rc::Weak<RefCell<String>>);
thread_local! {
    /// Every picture there is, and of which file it is now.
    static PLACES: RefCell<Vec<Place>> = RefCell::default();
    /// Small pictures already read, so scrolling back shows them at once.
    static SEEN: RefCell<(HashMap<String, gdk::Texture>, VecDeque<String>)> = RefCell::default();
}
/// The small picture of this one, when it was on screen before.
pub fn seen(e: &Entry) -> Option<gdk::Texture> {
    SEEN.with_borrow(|s| s.0.get(&e.picture()).cloned())
}
/// Where this one's picture is on screen: the one that has the focus, if it's there more than once.
pub fn place(e: &Entry, focus: Option<&gtk::Widget>) -> Option<gtk::Overlay> {
    let id = e.picture();
    let all: Vec<gtk::Overlay> = PLACES.with_borrow_mut(|p| {
        p.retain(|(w, _)| w.upgrade().is_some());
        p.iter().filter(|(_, now)| now.upgrade().is_some_and(|n| *n.borrow() == id)).filter_map(|(w, _)| w.upgrade()).filter(|w| w.is_mapped()).collect()
    });
    all.iter().find(|w| focus.is_some_and(|f| w.is_ancestor(f))).or(all.first()).cloned()
}
pub fn forget_pictures() {
    SEEN.take();
}

fn label(classes: &[&str]) -> gtk::Label {
    gtk::Label::builder().ellipsize(gtk::pango::EllipsizeMode::Middle).xalign(0.0).css_classes(classes).build()
}
fn restyle(w: &impl IsA<gtk::Widget>, style: &str) {
    for c in w.css_classes().iter().filter(|c| c.starts_with("tint-") || c.starts_with("kind-")) {
        w.remove_css_class(c);
    }
    w.add_css_class(style);
}

/// An icon that a small picture takes the place of. The same one is used again for other files while scrolling.
#[derive(Clone)]
pub struct Preview {
    pub all: gtk::Overlay,
    icon: gtk::Image,
    picture: gtk::Picture,
    badge: gtk::Label,
    now: Rc<RefCell<String>>,
    small: bool,
}
impl Preview {
    pub fn new(width: i32, height: i32, icon: i32) -> Preview {
        let icon = gtk::Image::builder().pixel_size(icon).build();
        let picture = gtk::Picture::builder().content_fit(gtk::ContentFit::Cover).can_shrink(true).visible(false).build();
        let badge = gtk::Label::builder().css_classes(["badge"]).halign(gtk::Align::End).valign(gtk::Align::End).margin_end(8).margin_bottom(8).visible(false).build();
        // The picture lies over the icon and takes no room of its own, so nothing moves when it arrives.
        let all = gtk::Overlay::builder().child(&icon).overflow(gtk::Overflow::Hidden).width_request(width).height_request(height).css_classes(["picture"]).build();
        all.add_overlay(&picture);
        all.add_overlay(&badge);
        let now: Rc<RefCell<String>> = Rc::default();
        PLACES.with_borrow_mut(|p| p.push((all.downgrade(), Rc::downgrade(&now))));
        Preview { all, icon, picture, badge, now, small: width < 100 }
    }

    pub fn set(&self, e: &Shared) {
        *self.now.borrow_mut() = e.picture();
        self.icon.set_icon_name(Some(e.icon()));
        restyle(&self.icon, &e.style());
        self.badge.set_visible(e.seconds.is_some() && !self.small);
        if let Some(s) = e.seconds {
            self.badge.set_label(&if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) });
        }
        let seen = SEEN.with_borrow(|s| s.0.get(&e.picture()).cloned());
        self.picture.set_paintable(seen.as_ref());
        self.picture.remove_css_class("comes");
        self.picture.set_visible(seen.is_some());
        if !e.thumb || seen.is_some() {
            return;
        }
        let (me, key, id) = (self.clone(), e.id.clone(), e.picture());
        glib::spawn_future_local(async move {
            // Only for what stays in view: flicking past a thousand photos shouldn't fetch them all.
            glib::timeout_future(Duration::from_millis(80)).await;
            if *me.now.borrow() != id {
                return;
            }
            // The internet may have been away for a moment: it's asked for again after 5, 20 and 80 seconds, while it's in view.
            let mut wait = 5;
            let path = loop {
                match ask(json!({ "call": "thumb", "key": key })).await {
                    Ok(Value::String(path)) => break path,
                    Err(_) if wait <= 80 => glib::timeout_future_seconds(wait).await,
                    _ => return,
                }
                wait *= 4;
                if *me.now.borrow() != id {
                    return;
                }
            };
            let Ok(Ok(t)) = gio::spawn_blocking(move || gdk::Texture::from_filename(path)).await else { return };
            SEEN.with_borrow_mut(|s| {
                // The oldest ones go first: each takes up to a megabyte.
                if s.1.len() >= 250 {
                    let old = s.1.pop_front().unwrap_or_default();
                    s.0.remove(&old);
                }
                if s.0.insert(id.clone(), t.clone()).is_none() {
                    s.1.push_back(id.clone());
                }
            });
            if *me.now.borrow() == id {
                me.picture.set_paintable(Some(&t));
                me.picture.add_css_class("comes");
                me.picture.set_visible(true);
            }
        });
    }
    fn clear(&self) {
        self.now.borrow_mut().clear();
    }
}

/// A tile: the picture, and the name and size under it.
pub struct Tile {
    pub all: gtk::Box,
    preview: Preview,
    name: gtk::Label,
    about: gtk::Label,
}
impl Tile {
    pub fn new() -> Tile {
        let preview = Preview::new(150, 118, 44);
        let (name, about) = (label(&["penned"]), label(&["dim-label", "caption"]));
        name.set_margin_top(8);
        for l in [&name, &about] {
            l.set_margin_start(4);
            l.set_margin_end(4);
            l.set_max_width_chars(14);
        }
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).css_classes(["tile"]).build();
        all.append(&preview.all);
        all.append(&name);
        all.append(&about);
        Tile { all, preview, name, about }
    }
    pub fn set(&self, e: &Shared) {
        self.preview.set(e);
        self.name.set_label(&e.name);
        self.name.set_tooltip_text(Some(&e.name));
        self.about.set_label(&e.about());
    }
    /// Something else than its size and date.
    pub fn say(&self, about: &str) {
        self.about.set_label(about);
    }
}

/// A line: a small picture, the name, and its folder, date and size at the side.
pub struct Line {
    pub all: gtk::Box,
    preview: Preview,
    name: gtk::Label,
    place: gtk::Label,
    date: gtk::Label,
    size: gtk::Label,
}
impl Line {
    fn new() -> Line {
        let preview = Preview::new(36, 36, 20);
        preview.all.set_valign(gtk::Align::Center);
        let (name, place) = (label(&[]), label(&["dim-label", "caption"]));
        let names = gtk::Box::builder().orientation(gtk::Orientation::Vertical).valign(gtk::Align::Center).hexpand(true).build();
        names.append(&name);
        names.append(&place);
        let (date, size) = (label(&["dim-label", "numeric"]), label(&["dim-label", "numeric"]));
        date.set_width_chars(12);
        size.set_width_chars(9);
        size.set_xalign(1.0);
        let all = gtk::Box::builder().spacing(12).margin_start(6).margin_end(12).margin_top(4).margin_bottom(4).build();
        for w in [preview.all.upcast_ref::<gtk::Widget>(), names.upcast_ref(), date.upcast_ref(), size.upcast_ref()] {
            all.append(w);
        }
        Line { all, preview, name, place, date, size }
    }
    fn set(&self, e: &Shared, places: bool) {
        self.preview.set(e);
        self.name.set_label(&e.name);
        self.place.set_visible(places && !e.is_folder);
        self.place.set_label(if e.folder == "/" { "My files" } else { e.folder.trim_start_matches('/') });
        self.date.set_label(&if e.favorite { format!("★ {}", e.date) } else { e.date.clone() });
        self.size.set_label(&if !e.complete { "Parts missing".into() } else if e.offline { format!("{} · Offline", e.size) } else { e.size.clone() });
    }
}

/// Makes the few widgets that are on screen, and fills them again while scrolling. `menu` opens the right-click menu.
pub fn factory(grid: bool, places: Rc<std::cell::Cell<bool>>, menu: Rc<dyn Fn(Shared, &gtk::Widget, f64, f64)>) -> gtk::SignalListItemFactory {
    enum Drawn { Tile(Tile), Line(Line) }
    let all: Rc<RefCell<HashMap<gtk::ListItem, Drawn>>> = Rc::default();
    let f = gtk::SignalListItemFactory::new();
    let item = |o: &glib::Object| o.downcast_ref::<gtk::ListItem>().cloned();
    let made = all.clone();
    f.connect_setup(move |_, o| {
        let Some(li) = item(o) else { return };
        let d = if grid { Drawn::Tile(Tile::new()) } else { Drawn::Line(Line::new()) };
        let w: gtk::Widget = match &d { Drawn::Tile(t) => t.all.clone().upcast(), Drawn::Line(l) => l.all.clone().upcast() };
        let click = gtk::GestureClick::builder().button(gdk::BUTTON_SECONDARY).build();
        let (li2, menu) = (li.downgrade(), menu.clone());
        click.connect_pressed(move |g, _, x, y| {
            if let (Some(e), Some(w)) = (li2.upgrade().and_then(|l| Entry::of(l.item())), g.widget()) { menu(e, &w, x, y) }
        });
        w.add_controller(click);
        li.set_child(Some(&w));
        made.borrow_mut().insert(li, d);
    });
    let made = all.clone();
    f.connect_bind(move |_, o| {
        let Some(li) = item(o) else { return };
        let Some(e) = Entry::of(li.item()) else { return };
        li.set_accessible_label(&format!("{}, {}", e.name, e.about()));
        match made.borrow().get(&li) {
            Some(Drawn::Tile(t)) => t.set(&e),
            Some(Drawn::Line(l)) => l.set(&e, places.get()),
            None => {}
        }
    });
    let made = all.clone();
    f.connect_unbind(move |_, o| {
        let Some(li) = item(o) else { return };
        match made.borrow().get(&li) {
            Some(Drawn::Tile(t)) => t.preview.clear(),
            Some(Drawn::Line(l)) => l.preview.clear(),
            None => {}
        }
    });
    f.connect_teardown(move |_, o| if let Some(li) = item(o) { all.borrow_mut().remove(&li); });
    f
}

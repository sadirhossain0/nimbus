//! The files: the side list, the first page, tiles and lines, search, and what's being moved.
use crate::engine::{ask, simple, text, Likes, Problem};
use crate::items::{self, count, size, Entry, Shared, Tile};
use crate::window::{spinner, Ui};
use adw::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant};

mod changes;
mod chats;
mod details;
mod finding;
mod links;
mod map;
mod people;
mod photo;
mod play;
mod read;
mod scan;
mod sending;
mod spaces;
mod storage;
mod vault;

/// Name for the engine ("home" is only here), words for people, icon, and its number in the overview.
const PLACES: [(&str, &str, &str, &str); 16] = [
    ("home", "Home", "user-home-symbolic", ""),
    ("recent", "Recent", "document-open-recent-symbolic", ""),
    ("favorites", "Favorites", "starred-symbolic", "favorites"),
    ("all", "All files", "view-list-symbolic", "files"),
    ("photos", "Photos", "image-x-generic-symbolic", "photos"),
    ("videos", "Videos", "video-x-generic-symbolic", "videos"),
    ("places", "Places", "mark-location-symbolic", ""),
    ("people", "People", "avatar-default-symbolic", ""),
    ("music", "Music", "audio-x-generic-symbolic", "music"),
    ("documents", "Documents", "x-office-document-symbolic", "documents"),
    ("vault", "Private vault", "system-lock-screen-symbolic", ""),
    ("offline", "Offline files", "folder-download-symbolic", "offline"),
    ("trash", "Trash", "user-trash-symbolic", "trash"),
    ("storage", "Storage", "drive-harddisk-symbolic", ""),
    ("chats", "Telegram chats", "user-available-symbolic", ""),
    ("spaces", "Shared spaces", "system-users-symbolic", ""),
];
const SORTS: [(&str, &str); 4] = [("newest", "Newest first"), ("oldest", "Oldest first"), ("name", "Name"), ("largest", "Largest first")];

#[derive(Clone, PartialEq)]
struct Place {
    view: String,
    folder: String,
}
impl Place {
    fn view(v: &str) -> Place {
        Place { view: v.into(), folder: "/".into() }
    }
    fn folder(p: &str) -> Place {
        // A shared space's folders have its number in their path.
        Place { view: if p.starts_with("/space:") { "space" } else { "folder" }.into(), folder: p.into() }
    }
    fn title(&self) -> String {
        match self.view.as_str() {
            "duplicates" => return "Stored twice".into(),
            "missing" => return "Missing parts".into(),
            _ => {}
        }
        match PLACES.iter().find(|p| p.0 == self.view) {
            Some(p) => p.1.into(),
            None => self.folder.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or("My files").into(),
        }
    }
}

pub struct Files {
    pub all: adw::ToastOverlay,
    /// The files, or a viewer over them.
    over: gtk::Stack,
    pub photo: photo::Viewer,
    pub film: play::Film,
    pub music: play::Music,
    atlas: map::Atlas,
    scanner: scan::Scanner,
    door: vault::Door,
    people: people::People,
    storage: storage::Storage,
    chats: chats::Chats,
    spaces: spaces::Spaces,
    /// Locks the vault.
    lock: gtk::Button,
    split: adw::OverlaySplitView,
    side: gtk::ListBox,
    side_places: RefCell<Vec<Place>>,
    account: adw::WindowTitle,
    total: gtk::Label,
    busy: gtk::Spinner,
    title: adw::WindowTitle,
    back: gtk::Button,
    search: gtk::ToggleButton,
    search_bar: gtk::SearchBar,
    search_box: gtk::SearchEntry,
    /// What was picked in the filter window, and chips for it and for what was understood of the words.
    picks: RefCell<finding::Picks>,
    filter: gtk::Button,
    chips: gtk::Box,
    chips_at: gtk::Revealer,
    look: gtk::Button,
    upload: adw::SplitButton,
    /// Uploads that stopped half-way.
    /// There is a newer version.
    pub newer: adw::Banner,
    left: adw::Banner,
    sending: Cell<u32>,
    /// When something that took a while ended: what's said right after it is also said outside the window.
    long: Cell<Option<Instant>>,
    new_folder: gtk::Button,
    trash_note: adw::Banner,
    copies_note: adw::Banner,
    sorter: gtk::MenuButton,
    chosen_at: gtk::Revealer,
    chosen_words: gtk::Label,
    chosen_acts: gtk::Box,
    selection: gtk::MultiSelection,
    offline: adw::Banner,
    content: gtk::Stack,
    nothing: adw::StatusPage,
    again: gtk::Button,
    home: gtk::Box,
    store: gio::ListStore,
    grid: gtk::GridView,
    lines: gtk::ListView,
    grid_at: gtk::ScrolledWindow,
    lines_at: gtk::ScrolledWindow,
    /// Whether lines say which folder a file is in.
    places: Rc<Cell<bool>>,
    jobs: gtk::Box,
    jobs_at: gtk::Revealer,
    drop_area: gtk::Widget,

    place: RefCell<Place>,
    before: RefCell<Vec<Place>>,
    likes: Likes,
    /// What the side list and the first page show now: they're only made again when it changes.
    shown: RefCell<(Value, Value)>,
    loaded: Cell<bool>,
    refreshing: Cell<bool>,
    /// Which listing was asked for last: a slow earlier answer must not replace a later one.
    turn: Cell<u64>,
    next_job: Cell<u64>,
    /// Enter was pressed in the search box: once its results are there, open the only one, or go on to them.
    enter: Cell<bool>,
    menu: Rc<RefCell<Option<Box<dyn Fn(Shared, &gtk::Widget, f64, f64)>>>>,
}

fn icon_button(icon: &str, tip: &str) -> gtk::Button {
    gtk::Button::builder().icon_name(icon).tooltip_text(tip).build()
}
fn heading(t: &str) -> gtk::Label {
    gtk::Label::builder().label(t).xalign(0.0).css_classes(["title-4"]).margin_top(12).margin_bottom(6).build()
}

impl Files {
    pub fn new() -> Files {
        // The side list
        let side = gtk::ListBox::builder().css_classes(["navigation-sidebar"]).build();
        let account = adw::WindowTitle::new("Nimbus", "");
        let total = gtk::Label::builder().xalign(0.0).css_classes(["caption", "dim-label"]).hexpand(true).build();
        let busy = gtk::Spinner::new();
        let foot = gtk::Box::builder().spacing(8).margin_start(18).margin_end(18).margin_top(12).margin_bottom(12).build();
        foot.append(&total);
        foot.append(&busy);
        let menu = gio::Menu::new();
        menu.append(Some("Refresh"), Some("win.refresh"));
        menu.append(Some("Keyboard shortcuts"), Some("win.keys"));
        menu.append(Some("Settings"), Some("win.settings"));
        menu.append(Some("Report a problem"), Some("win.report"));
        menu.append(Some("Sign out"), Some("win.sign-out"));
        let more = gtk::MenuButton::builder().icon_name("open-menu-symbolic").tooltip_text("Menu").menu_model(&menu).primary(true).build();
        let side_bar = adw::HeaderBar::builder().title_widget(&account).build();
        side_bar.pack_end(&more);
        let side_view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&side).build()).build();
        side_view.add_top_bar(&side_bar);
        side_view.add_bottom_bar(&foot);

        // The bar on top
        let title = adw::WindowTitle::new("Home", "");
        let show_side = gtk::ToggleButton::builder().icon_name("sidebar-show-symbolic").tooltip_text("Side list").visible(false).build();
        let back = icon_button("go-previous-symbolic", "Back");
        let search = gtk::ToggleButton::builder().icon_name("system-search-symbolic").tooltip_text("Search (Ctrl+F)").build();
        let look = icon_button("view-list-symbolic", "Show as a list");
        let sorts = gio::Menu::new();
        for (id, words) in SORTS {
            sorts.append(Some(words), Some(&format!("win.sort::{id}")));
        }
        let sort = gtk::MenuButton::builder().icon_name("view-sort-descending-symbolic").tooltip_text("Sort").menu_model(&sorts).build();
        let ways = gio::Menu::new();
        ways.append(Some("Upload files…"), Some("win.upload"));
        ways.append(Some("Upload a folder…"), Some("win.upload-folder"));
        ways.append(Some("Scan a document…"), Some("win.scan"));
        ways.append(Some("Paste"), Some("win.paste"));
        let upload = adw::SplitButton::builder().child(&adw::ButtonContent::builder().icon_name("document-send-symbolic").label("Upload").build()).tooltip_text("Upload files to this folder (Ctrl+O)").dropdown_tooltip("More ways to upload").menu_model(&ways).css_classes(["suggested-action"]).build();
        let new_folder = icon_button("folder-new-symbolic", "New folder (Ctrl+Shift+N)");
        new_folder.set_action_name(Some("win.new-folder"));
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        bar.pack_start(&show_side);
        bar.pack_start(&back);
        bar.pack_end(&upload);
        bar.pack_end(&new_folder);
        let lock = icon_button("system-lock-screen-symbolic", "Lock the vault");
        lock.set_visible(false);
        bar.pack_end(&lock);
        let people = people::People::new();
        bar.pack_end(&people.menu);
        let spaces = spaces::Spaces::new();
        bar.pack_end(&spaces.menu);
        bar.pack_end(&sort);
        bar.pack_end(&look);
        bar.pack_end(&search);
        let search_box = gtk::SearchEntry::builder().placeholder_text("Search names and tags").hexpand(true).build();
        let filter = gtk::Button::builder().label("Filters").tooltip_text("Kind, day, size, tags (Ctrl+Shift+F)").action_name("win.filters").build();
        let looking = gtk::Box::builder().spacing(6).build();
        looking.append(&search_box);
        looking.append(&filter);
        let chips = gtk::Box::builder().spacing(6).margin_start(12).margin_end(12).margin_bottom(6).halign(gtk::Align::Center).build();
        let chips_at = gtk::Revealer::builder().child(&chips).build();
        let search_bar = gtk::SearchBar::builder().child(&adw::Clamp::builder().maximum_size(560).child(&looking).build()).build();
        search_bar.connect_entry(&search_box);
        search.bind_property("active", &search_bar, "search-mode-enabled").bidirectional().sync_create().build();
        let offline = adw::Banner::builder().title("You're offline. Showing your files as they were last time.").button_label("Try again").build();

        let trash_note = adw::Banner::builder().title("Files stay here until you empty the trash.").button_label("Empty trash").build();

        // The pages
        let store = gio::ListStore::new::<glib::BoxedAnyObject>();
        let places = Rc::new(Cell::new(false));
        let menu: Rc<RefCell<Option<Box<dyn Fn(Shared, &gtk::Widget, f64, f64)>>>> = Rc::default();
        let open_menu = |m: &Rc<RefCell<Option<Box<dyn Fn(Shared, &gtk::Widget, f64, f64)>>>>| -> Rc<dyn Fn(Shared, &gtk::Widget, f64, f64)> {
            let m = m.clone();
            Rc::new(move |e, w, x, y| if let Some(f) = m.borrow().as_ref() { f(e, w, x, y) })
        };
        let selection = gtk::MultiSelection::new(Some(store.clone()));
        let grid = gtk::GridView::builder().enable_rubberband(true).model(&selection).factory(&items::factory(true, places.clone(), open_menu(&menu)))
            .min_columns(2).max_columns(12).margin_start(12).margin_end(12).margin_top(6).margin_bottom(12).build();
        let lines = gtk::ListView::builder().enable_rubberband(true).model(&selection).factory(&items::factory(false, places.clone(), open_menu(&menu)))
            .margin_start(12).margin_end(12).margin_top(6).margin_bottom(12).build();
        let scroll = |w: &gtk::Widget| gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(w).build();
        let (grid_at, lines_at) = (scroll(grid.upcast_ref()), scroll(lines.upcast_ref()));
        let home = gtk::Box::builder().orientation(gtk::Orientation::Vertical).margin_start(18).margin_end(18).margin_bottom(18).build();
        let nothing = adw::StatusPage::new();
        let again = gtk::Button::builder().label("Try again").css_classes(["pill"]).halign(gtk::Align::Center).build();
        let content = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).transition_duration(120).vexpand(true).build();
        content.add_named(&spinner(), Some("loading"));
        content.add_named(&scroll(home.upcast_ref()), Some("home"));
        content.add_named(&grid_at, Some("grid"));
        content.add_named(&lines_at, Some("lines"));
        content.add_named(&nothing, Some("nothing"));
        let atlas = map::Atlas::new();
        let door = vault::Door::new();
        content.add_named(&door.all, Some("vault"));
        content.add_named(&people.all, Some("people"));
        let storage = storage::Storage::new();
        content.add_named(&storage.all, Some("storage"));
        let chats = chats::Chats::new();
        content.add_named(&chats.all, Some("chats"));
        content.add_named(&spaces.all, Some("spaces"));
        content.add_named(&atlas.all, Some("places"));
        content.add_named(&adw::StatusPage::builder().icon_name("network-offline-symbolic").title("Your files couldn't be loaded").child(&again).build(), Some("failed"));

        let jobs = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).margin_start(12).margin_end(12).margin_top(8).margin_bottom(8).build();
        let jobs_at = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideUp).child(&jobs).build();
        let main = adw::ToolbarView::builder().content(&content).build();
        main.add_top_bar(&bar);
        main.add_top_bar(&search_bar);
        main.add_top_bar(&chips_at);
        main.add_top_bar(&people.found_at);
        main.add_top_bar(&chats.bar);
        main.add_top_bar(&chats.copies_at);
        main.add_top_bar(&offline);
        let left = adw::Banner::builder().button_label("Show").build();
        main.add_top_bar(&left);
        let newer = adw::Banner::builder().button_label("What's new").build();
        main.add_top_bar(&newer);
        let chosen_words = gtk::Label::builder().margin_start(8).css_classes(["heading"]).ellipsize(gtk::pango::EllipsizeMode::End).build();
        let chosen_acts = gtk::Box::builder().spacing(2).build();
        let chosen_bar = gtk::ActionBar::new();
        chosen_bar.pack_start(&chosen_words);
        chosen_bar.pack_end(&chosen_acts);
        let chosen_at = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideUp).transition_duration(150).child(&chosen_bar).build();
        main.add_top_bar(&trash_note);
        let copies_note = adw::Banner::builder().button_label("Choose extra copies").build();
        main.add_top_bar(&copies_note);
        main.add_bottom_bar(&chosen_at);
        main.add_bottom_bar(&jobs_at);
        let music = play::Music::new();
        main.add_bottom_bar(&music.small_at);

        let split = adw::OverlaySplitView::builder().sidebar(&side_view).content(&main).min_sidebar_width(200.0).max_sidebar_width(260.0).build();
        split.bind_property("collapsed", &show_side, "visible").sync_create().build();
        split.bind_property("show-sidebar", &show_side, "active").bidirectional().sync_create().build();
        let (photo, film) = (photo::Viewer::new(), play::Film::new());
        let over = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).transition_duration(150).build();
        over.add_named(&split, Some("files"));
        over.add_named(&photo.all, Some("photo"));
        over.add_named(&photo.desk.all, Some("edit"));
        over.add_named(&film.all, Some("film"));
        let scanner = scan::Scanner::new();
        over.add_named(&scanner.all, Some("scan"));
        Files {
            all: { let t = adw::ToastOverlay::new(); t.set_child(Some(&over)); t }, over, photo, film, music, atlas, scanner, door, people, storage, chats, spaces, copies_note, sorter: sort, lock, split, side, side_places: RefCell::default(), account, total, busy, title, back, search, search_bar, search_box, picks: RefCell::default(), filter, chips, chips_at, look, upload, left, newer, sending: Cell::new(0), long: Cell::new(None), new_folder, trash_note, chosen_at, chosen_words, chosen_acts, selection, offline, content, nothing, again,
            home, store, grid, lines, grid_at, lines_at, places, jobs, jobs_at, drop_area: main.upcast(), place: RefCell::new(Place::view("home")), before: RefCell::default(), likes: Likes::read(), shown: RefCell::default(), loaded: Cell::new(false),
            refreshing: Cell::new(false), turn: Cell::new(0), next_job: Cell::new(0), enter: Cell::new(false), menu,
        }
    }

    /// On a narrow window the side list slides over the files.
    pub fn fold_when_narrow(&self, w: &adw::ApplicationWindow) {
        let b = adw::Breakpoint::new(adw::BreakpointCondition::new_length(adw::BreakpointConditionLengthType::MaxWidth, 720.0, adw::LengthUnit::Sp));
        b.add_setter(&self.split, "collapsed", Some(&true.to_value()));
        w.add_breakpoint(b);
        self.search_bar.set_key_capture_widget(Some(w));
    }

    /// Nothing of the last account stays on screen.
    pub fn reset(&self) {
        *self.place.borrow_mut() = Place::view("home");
        self.before.borrow_mut().clear();
        self.store.remove_all();
        self.search.set_active(false);
        self.loaded.set(false);
        self.offline.set_revealed(false);
        self.left.set_revealed(false);
        self.account.set_subtitle("");
        self.total.set_label("");
        self.side.remove_all();
        self.side_places.borrow_mut().clear();
        self.shown.take();
        self.photo.forget();
        self.film.forget();
        self.music.forget();
        self.atlas.forget();
        self.scanner.forget();
        self.door.forget();
        self.people.forget();
        self.storage.forget();
        self.chats.forget();
        self.spaces.forget();
        self.over.set_visible_child_name("files");
    }
    /// Whether a viewer is over the files.
    pub fn viewing(&self) -> bool {
        self.over.visible_child_name().is_some_and(|n| n != "files")
    }

    pub fn whose(&self) -> String {
        Some(self.account.subtitle().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "Telegram account".into())
    }
    fn as_grid(&self) -> bool {
        self.likes.get("look").as_deref() != Some("list")
    }
    fn sort(&self) -> String {
        self.likes.get("sort").filter(|s| SORTS.iter().any(|x| x.0 == s)).unwrap_or_else(|| "newest".into())
    }
    pub fn toast(&self, words: &str) {
        self.after_long(words);
        self.all.add_toast(adw::Toast::new(&glib::markup_escape_text(words)));
    }
}

impl Ui {
    /// Connects every button, key and gesture of the files.
    pub fn connect_files(self: &Rc<Self>) {
        let f = &self.files;
        self.connect_photos();
        self.connect_playing();
        self.connect_map();
        self.connect_scanner();
        self.connect_vault();
        self.connect_people();
        self.connect_storage();
        self.connect_chats();
        self.connect_spaces();
        self.on(&f.back, |ui| ui.back());
        self.on(&f.again, |ui| ui.refresh());
        let ui = Rc::downgrade(self);
        f.upload.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.pick(false) });
        self.on(&f.look, |ui| ui.set_look(!ui.files.as_grid()));
        self.action("search", |ui| if ui.showing_files() { ui.files.search.set_active(!ui.files.search.is_active()) });
        self.action("upload", |ui| if ui.files.upload.is_sensitive() && ui.showing_files() { ui.pick(false) });
        self.action("refresh", |ui| if ui.showing_files() { ui.refresh() });
        // F5 refreshes files, and over a photo it starts the slideshow.
        self.action("f5", |ui| if ui.showing_files() { ui.refresh() } else if ui.files.over.visible_child_name().as_deref() == Some("photo") { ui.slideshow() });
        self.action("back", |ui| if ui.filming() { ui.close_film() } else if ui.scanning() { ui.back_in_scanner() } else if ui.files.viewing() { ui.close_photo() } else { ui.back() });
        self.action("up", |ui| if !ui.files.viewing() { ui.up() });
        self.connect_changes();
        self.connect_sending();
        self.connect_finding();
        self.connect_details();
        self.action("keys", |ui| ui.keys());

        let grid = gio::SimpleAction::new("grid", Some(glib::VariantTy::BOOLEAN));
        let ui = Rc::downgrade(self);
        grid.connect_activate(move |_, v| if let (Some(ui), Some(on)) = (ui.upgrade(), v.and_then(|v| v.get::<bool>())) { ui.set_look(on) });
        self.window.add_action(&grid);
        let sort = gio::SimpleAction::new_stateful("sort", Some(glib::VariantTy::STRING), &f.sort().to_variant());
        let ui = Rc::downgrade(self);
        sort.connect_activate(move |a, v| if let (Some(ui), Some(v)) = (ui.upgrade(), v) {
            a.set_state(v);
            ui.files.likes.set("sort", v.str().unwrap_or("newest"));
            ui.show(true);
        });
        self.window.add_action(&sort);

        let ui = Rc::downgrade(self);
        f.offline.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.refresh() });
        let ui = Rc::downgrade(self);
        f.search_box.connect_search_changed(move |_| if let Some(ui) = ui.upgrade() { ui.show(true) });
        let ui = Rc::downgrade(self);
        f.search_box.connect_activate(move |_| if let Some(ui) = ui.upgrade() {
            // The results of the last letters may still be on their way: never take an earlier search's.
            ui.files.enter.set(true);
            ui.show(true);
        });
        let ui = Rc::downgrade(self);
        f.side.connect_row_activated(move |_, r| if let Some(ui) = ui.upgrade() {
            let to = ui.files.side_places.borrow().get(r.index() as usize).cloned();
            if ui.files.split.is_collapsed() { ui.files.split.set_show_sidebar(false) }
            if let Some(p) = to { ui.go(p) }
        });
        let open_at = |ui: &std::rc::Weak<Ui>, at: u32| if let Some(ui) = ui.upgrade() {
            if let Some(e) = Entry::of(ui.files.store.item(at)) { ui.open(&e) }
        };
        let ui = Rc::downgrade(self);
        f.grid.connect_activate(move |_, at| open_at(&ui, at));
        let ui = Rc::downgrade(self);
        f.lines.connect_activate(move |_, at| open_at(&ui, at));
        let ui = Rc::downgrade(self);
        *f.menu.borrow_mut() = Some(Box::new(move |e, w, x, y| if let Some(ui) = ui.upgrade() { ui.item_menu(e, w, x, y) }));

        // The mouse's own back button.
        let click = gtk::GestureClick::builder().button(8).build();
        let ui = Rc::downgrade(self);
        click.connect_pressed(move |_, _, _, _| if let Some(ui) = ui.upgrade() { ui.back() });
        f.drop_area.add_controller(click);
        // Files dropped on the window are uploaded to the folder that's open.
        let drop = gtk::DropTarget::new(gdk::FileList::static_type(), gdk::DragAction::COPY);
        let area = f.drop_area.downgrade();
        drop.connect_enter(move |_, _, _| { if let Some(a) = area.upgrade() { a.add_css_class("drop-here") } gdk::DragAction::COPY });
        let area = f.drop_area.downgrade();
        drop.connect_leave(move |_| if let Some(a) = area.upgrade() { a.remove_css_class("drop-here") });
        let ui = Rc::downgrade(self);
        drop.connect_drop(move |_, value, _, _| {
            let (Some(ui), Ok(files)) = (ui.upgrade(), value.get::<gdk::FileList>()) else { return false };
            ui.files.drop_area.remove_css_class("drop-here");
            ui.files.loaded.get() && { ui.send(files.files().iter().filter_map(|f| f.path()).collect()); true }
        });
        f.drop_area.add_controller(drop);
    }

    // ---- loading -------------------------------------------------------------------------------

    /// With a list from last time it's on screen at once, and only changes if something did.
    pub fn open_library(self: &Rc<Self>, known: bool) {
        self.files.content.set_visible_child_name("loading");
        self.files.upload.set_sensitive(known);
        self.files.loaded.set(known);
        self.title();
        if known {
            self.show(true);
        }
        self.refresh();
    }

    pub fn refresh(self: &Rc<Self>) {
        let f = &self.files;
        if f.refreshing.replace(true) {
            return;
        }
        f.busy.set_spinning(true);
        self.read_space(true);
        if !f.loaded.get() {
            f.content.set_visible_child_name("loading");
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = async {
                let a = simple("ready").await?;
                ui.save(text(&a, "saved"));
                ui.files.account.set_subtitle(a["account"]["name"].as_str().unwrap_or_default());
                simple("refresh").await
            };
            let r = r.await;
            let f = &ui.files;
            f.refreshing.set(false);
            f.busy.set_spinning(false);
            match r {
                Ok(a) => {
                    f.offline.set_revealed(false);
                    f.upload.set_sensitive(true);
                    ui.look_for_unfinished();
                    if !f.loaded.replace(true) || a["changed"] == true {
                        ui.show(false);
                    }
                }
                Err(p) if p.code == "OFFLINE" && f.loaded.get() => f.offline.set_revealed(true),
                Err(p) => {
                    if !f.loaded.get() {
                        f.content.set_visible_child_name("failed");
                    }
                    ui.trouble(p);
                }
            }
        });
    }

    // ---- going around --------------------------------------------------------------------------

    pub fn open_folder(self: &Rc<Self>, folder: &str) {
        self.go(Place::folder(folder));
    }
    fn go(self: &Rc<Self>, to: Place) {
        let f = &self.files;
        let from = f.place.replace(to.clone());
        if from != to {
            f.before.borrow_mut().push(from);
        }
        f.atlas.leave();
        // What was looked for belongs to the place before.
        if f.search.is_active() {
            f.search.set_active(false);
        }
        self.title();
        self.show(true);
    }
    fn back(self: &Rc<Self>) {
        let f = &self.files;
        if f.search.is_active() {
            return f.search.set_active(false);
        }
        let Some(p) = f.before.borrow_mut().pop() else { return };
        *f.place.borrow_mut() = p;
        f.atlas.leave();
        self.title();
        self.show(true);
    }
    fn up(self: &Rc<Self>) {
        let p = self.files.place.borrow().clone();
        if p.view == "space" {
            let up = p.folder.rsplit_once('/').map_or("", |x| x.0);
            self.go(if up.is_empty() { Place::view("spaces") } else { Place::folder(up) });
        } else if p.view == "folder" {
            let up = p.folder.rsplit_once('/').map_or("", |x| x.0);
            self.go(if up.is_empty() { Place::view("home") } else { Place::folder(up) });
        }
    }
    fn title(&self) {
        let f = &self.files;
        let p = f.place.borrow();
        f.lock.set_visible(p.view == "vault" && f.vault_open());
        let person = p.view == "person";
        let title = if person { Some(text(&f.people.now.borrow(), "name")).filter(|n| !n.is_empty()).unwrap_or_else(|| "No name yet".into()) } else if let Some(id) = p.chat() { f.chats.name(id).unwrap_or_else(|| "Telegram chat".into()) } else { p.title() };
        f.people.menu.set_visible(person && f.people.now.borrow().is_object());
        f.title.set_title(&title);
        f.title.set_subtitle(&if person { text(&f.people.now.borrow(), "photos") } else { String::new() });
        if !person { f.title.set_subtitle(p.folder.rsplit_once('/').map_or("", |x| x.0).trim_start_matches('/')); }
        f.spaces.menu.set_visible(p.view == "space" && f.spaces.menu.menu_model().is_some());
        let title = if p.view == "space" {
            let (name, above) = self.space_title(&p);
            f.title.set_title(&name);
            f.title.set_subtitle(&above);
            name
        } else { title };
        self.window.set_title(Some(&title));
        f.back.set_visible(!f.before.borrow().is_empty());
        let at = f.side_places.borrow().iter().position(|x| *x == *p || person && x.view == "people" || matches!(p.view.as_str(), "duplicates" | "missing") && x.view == "storage" || p.chat().is_some() && x.view == "chats" || p.view == "space" && x.view == "spaces");
        f.side.select_row(at.and_then(|i| f.side.row_at_index(i as i32)).as_ref());
    }
    /// After a viewer: the keys are for the files again. Only something on screen may have them, or typing doesn't search.
    fn focus_files(&self) {
        let f = &self.files;
        match f.content.visible_child_name().as_deref() {
            Some("grid") => { f.grid.grab_focus(); }
            Some("lines") => { f.lines.grab_focus(); }
            _ => { if let Some(r) = f.side.selected_row() { r.grab_focus(); } }
        }
    }
    fn set_look(self: &Rc<Self>, grid: bool) {
        self.files.likes.set("look", if grid { "grid" } else { "list" });
        self.show(false);
    }

    // ---- showing -------------------------------------------------------------------------------

    /// `top`: a new place or order, so from the start of the list.
    pub(crate) fn show(self: &Rc<Self>, top: bool) {
        let f = &self.files;
        if !f.loaded.get() {
            return;
        }
        let turn = f.turn.get() + 1;
        let (chat, chats) = (f.place.borrow().chat().map(String::from), f.place.borrow().view == "chats");
        let (space, spaces) = (f.place.borrow().view == "space", f.place.borrow().view == "spaces");
        f.search_box.set_placeholder_text(Some(if spaces { "Find a space" } else if space { "Search this space" } else if chats { "Find a chat" } else if chat.is_some() { "Search this chat" } else { "Search names and tags" }));
        f.search_box.set_search_delay(if chat.is_some() { 500 } else { 150 });
        f.filter.set_visible(!chats && !spaces && chat.is_none());
        f.chats.bar.set_reveal_child(chat.is_some());
        if !chats && chat.is_none() { f.chats.copies_at.set_reveal_child(false) }
        f.turn.set(turn);
        let place = f.place.borrow().clone();
        let words = if f.search.is_active() { f.search_box.text().trim().to_string() } else { String::new() };
        let picks = if f.search.is_active() && !chats && !spaces && chat.is_none() { f.picks.borrow().clone() } else { Default::default() };
        let home = place.view == "home" && words.is_empty() && !picks.any();
        let (grid, map) = (f.as_grid(), place.view == "places" && words.is_empty() && !picks.any());
        let people = place.view == "people" && words.is_empty() && !picks.any();
        let storage = place.view == "storage" && words.is_empty() && !picks.any();
        f.look.set_visible(!home && !map && !people && !storage && !chats && !spaces);
        f.sorter.set_visible(!map && !people && !storage && !chats && !spaces && chat.is_none() && place.view != "duplicates");
        f.people.clear_found();
        let (folder, vault) = (matches!(place.view.as_str(), "home" | "folder"), place.view == "vault");
        f.upload.set_visible(folder || vault && f.vault_open() || space && f.spaces.takes());
        f.new_folder.set_visible(folder || space && f.spaces.takes());
        f.trash_note.set_revealed(false);
        f.copies_note.set_revealed(false);
        f.look.set_icon_name(if grid { "view-list-symbolic" } else { "view-grid-symbolic" });
        f.look.set_tooltip_text(Some(if grid { "Show as a list" } else { "Show as tiles" }));
        let view = match &*place.view { "home" | "storage" => "all", "places" | "people" => "photos", v => v };
        let request = json!({ "call": "list", "view": view, "folder": place.folder, "query": words, "filters": picks.request(), "sort": f.sort() });
        let (ui, inside) = (self.clone(), request.clone());
        glib::spawn_future_local(async move {
            let r = async {
                let mut over = simple("overview").await?;
                if chats {
                    ui.show_side(&over);
                    ui.show_chats(&words, top && words.is_empty()).await?;
                    return Ok((over, Value::Null));
                }
                if spaces {
                    ui.show_side(&over);
                    ui.show_spaces(&words).await?;
                    return Ok((over, Value::Null));
                }
                if space {
                    ui.show_side(&over);
                    let a = ui.space_files(request).await?;
                    return Ok((over, a));
                }
                if let Some(id) = &chat {
                    ui.show_side(&over);
                    let a = ui.chat_files(id, &words).await?;
                    return Ok((over, a));
                }
                if home {
                    over["memories"] = simple("memories").await?;
                }
                Ok::<_, Problem>((over.clone(), if storage { simple("storage").await? } else if home || map || people || vault && over["vault"] != "open" { Value::Null } else { ask(request).await? }))
            };
            let r = r.await;
            let f = &ui.files;
            if f.turn.get() != turn {
                return;
            }
            let (over, list) = match r {
                Ok(x) => x,
                Err(p) => {
                    if chats || spaces || space || chat.is_some() {
                        f.nothing.set_icon_name(Some("network-offline-symbolic"));
                        f.nothing.set_title("This couldn't be loaded");
                        f.nothing.set_description(None);
                        f.content.set_visible_child_name("nothing");
                    }
                    return ui.trouble(p);
                }
            };
            if chats || spaces {
                return ui.show_chosen();
            }
            if space {
                ui.show_space(&list["space"]);
            }
            if chat.is_some() {
                ui.show_chat_bar(&list);
            }
            ui.show_side(&over);
            ui.show_chips(&picks, &list["understood"]);
            if vault {
                f.upload.set_visible(f.vault_open());
                f.look.set_visible(f.vault_open());
                if !f.vault_open() {
                    ui.show_door(&text(&over, "vault"));
                    return ui.show_chosen();
                }
            }
            if home {
                return ui.show_home(&over);
            }
            if map {
                ui.show_map();
                return ui.show_chosen();
            }
            if people {
                ui.show_people();
                return ui.show_chosen();
            }
            if storage {
                ui.show_storage(&list);
                return ui.show_chosen();
            }
            if place.view == "person" {
                ui.show_person(&list["person"]);
            }
            let none = vec![];
            let of = |k: &str| list[k].as_array().unwrap_or(&none).clone();
            let all: Vec<_> = of("folders").iter().map(Entry::folder).chain(of("files").iter().map(Entry::file)).map(Entry::boxed).collect();
            if vault && !all.is_empty() {
                f.title.set_subtitle("Encrypted on this computer");
            }
            f.places.set(!vault && !space && chat.is_none() && (place.view != "folder" || !words.is_empty() || picks.any()));
            let chosen = if top { vec![] } else { f.chosen() };
            f.store.splice(0, f.store.n_items(), &all);
            f.choose_again(&chosen);
            f.trash_note.set_revealed(place.view == "trash" && !all.is_empty());
            if place.view == "duplicates" && !all.is_empty() {
                f.copies_note.set_title(&format!("Deleting extra copies frees {}", size(&list["freed"])));
                f.copies_note.set_revealed(true);
            }
            if all.is_empty() {
                let (icon, title, about) = if chat.is_some() {
                    if words.is_empty() { ("user-available-symbolic", "Nothing here yet".to_string(), "There are no files of this kind in this chat.".to_string()) } else { ("system-search-symbolic", "Nothing found".into(), format!("No file in this chat fits “{words}”.")) }
                } else if space && words.is_empty() && !picks.any() {
                    ("system-users-symbolic", if place.folder.matches('/').count() == 1 { "Nothing here yet" } else { "This folder is empty" }.to_string(), if f.spaces.takes() { "Drop files here, press Upload, or choose “Add to a space” for files you have." } else { "Files the owner adds show up here." }.into())
                } else if !words.is_empty() {
                    ("system-search-symbolic", "Nothing found".to_string(), format!("No file here is called “{words}”."))
                } else if picks.any() {
                    ("system-search-symbolic", "Nothing found".into(), "No file here fits the filters.".into())
                } else if place.view == "folder" {
                    ("folder-symbolic", "This folder is empty".into(), "Drop files here, or press Upload.".into())
                } else if vault {
                    ("system-lock-screen-symbolic", "Your vault is empty".into(), "Files you add here are encrypted on this computer before they're uploaded.".into())
                } else if place.view == "offline" {
                    ("folder-download-symbolic", "No offline files".into(), "Right-click a file and choose “Keep offline” to use it without internet.".into())
                } else if place.view == "person" {
                    ("avatar-default-symbolic", "Nobody here".into(), "This person isn't in your photos any more.".into())
                } else if place.view == "duplicates" {
                    ("object-select-symbolic", "Nothing is stored twice".into(), String::new())
                } else if place.view == "missing" {
                    ("object-select-symbolic", "Every file is complete".into(), String::new())
                } else if place.view == "trash" {
                    ("user-trash-symbolic", "The trash is empty".into(), String::new())
                } else {
                    (PLACES.iter().find(|p| p.0 == place.view).map_or("folder-symbolic", |p| p.2), format!("No {} yet", place.title().to_lowercase()), String::new())
                };
                f.nothing.set_icon_name(Some(icon));
                f.nothing.set_title(&title);
                f.nothing.set_description(Some(&glib::markup_escape_text(&about)));
            }
            f.content.set_visible_child_name(if all.is_empty() { "nothing" } else if grid { "grid" } else { "lines" });
            ui.show_chosen();
            if !words.is_empty() && chat.is_none() && !space {
                ui.look_inside(inside, turn);
            }
            if f.enter.take() && !words.is_empty() {
                match (all.len(), Entry::of(f.store.item(0))) {
                    (1, Some(e)) => ui.open(&e),
                    _ => drop(f.content.child_focus(gtk::DirectionType::TabForward)),
                }
            }
            if top {
                for s in [&f.grid_at, &f.lines_at] {
                    s.vadjustment().set_value(0.0);
                }
            }
        });
    }

    fn show_side(&self, over: &Value) {
        let f = &self.files;
        if f.shown.borrow().0 == *over {
            return;
        }
        f.shown.borrow_mut().0 = over.clone();
        let mut places = vec![];
        f.side.remove_all();
        let mut add = |icon: &str, style: &str, words: &str, n: Option<u64>, p: Place| {
            let image = gtk::Image::from_icon_name(icon);
            if !style.is_empty() {
                image.add_css_class(style);
            }
            let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
            row.append(&image);
            row.append(&gtk::Label::builder().label(words).xalign(0.0).hexpand(true).ellipsize(gtk::pango::EllipsizeMode::End).build());
            if let Some(n) = n.filter(|n| *n > 0) {
                row.append(&gtk::Label::builder().label(n.to_string()).css_classes(["side-count", "numeric"]).build());
            }
            f.side.append(&row);
            places.push(p);
        };
        for (id, words, icon, number) in PLACES {
            let n = if number == "files" { over["files"].as_u64() } else { over["counts"][number].as_u64() };
            add(icon, "", words, n, Place::view(id));
        }
        let folders = over["folders"].as_array().cloned().unwrap_or_default();
        for d in &folders {
            add("folder-symbolic", &format!("tint-{}", text(d, "colour").trim_start_matches('#')), &text(d, "name"), d["files"].as_u64(), Place::folder(&text(d, "path")));
        }
        *f.side_places.borrow_mut() = places;
        f.side.set_header_func(|row, _| {
            let words = match row.index() as usize { 3 => "Library", n if n == PLACES.len() - 2 => "Sharing", n if n == PLACES.len() => "Folders", _ => return row.set_header(gtk::Widget::NONE) };
            row.set_header(Some(&gtk::Label::builder().label(words).xalign(0.0).css_classes(["caption-heading", "dim-label"]).margin_top(14).margin_bottom(4).margin_start(12).build()));
        });
        f.total.set_label(&format!("{} · {}", size(&over["bytes"]), count(over["files"].as_u64().unwrap_or(0))));
        self.title();
    }

    fn show_home(self: &Rc<Self>, over: &Value) {
        let f = &self.files;
        if f.shown.borrow().1 == *over && f.home.first_child().is_some() {
            f.content.set_visible_child_name("home");
            return self.show_chosen();
        }
        f.shown.borrow_mut().1 = over.clone();
        while let Some(w) = f.home.first_child() {
            f.home.remove(&w);
        }
        let none = vec![];
        let (folders, recent) = (over["folders"].as_array().unwrap_or(&none), over["recent"].as_array().unwrap_or(&none));
        if folders.is_empty() && recent.is_empty() {
            f.nothing.set_icon_name(Some("document-send-symbolic"));
            f.nothing.set_title("No files yet");
            f.nothing.set_description(Some("Drop files here, or press Upload."));
            return f.content.set_visible_child_name("nothing");
        }
        let flow = || gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).homogeneous(true).row_spacing(12).column_spacing(12).min_children_per_line(2).max_children_per_line(8).build();
        let button = |child: &gtk::Widget, e: Shared, class: &[&str]| {
            let b = gtk::Button::builder().child(child).css_classes(class).build();
            b.update_property(&[gtk::accessible::Property::Label(&e.name)]);
            let (ui, x) = (Rc::downgrade(self), e.clone());
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.open(&x) });
            let click = gtk::GestureClick::builder().button(gdk::BUTTON_SECONDARY).build();
            let ui = Rc::downgrade(self);
            click.connect_pressed(move |g, _, x, y| if let (Some(ui), Some(w)) = (ui.upgrade(), g.widget()) { ui.item_menu(e.clone(), &w, x, y) });
            b.add_controller(click);
            // The box around it isn't something to stop at with Tab.
            gtk::FlowBoxChild::builder().child(&b).focusable(false).build()
        };
        if !folders.is_empty() {
            f.home.append(&heading("Folders"));
            let row = flow();
            for d in folders {
                let e = Entry::folder(d);
                let card = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).css_classes(["folder-card"]).build();
                card.append(&gtk::Image::builder().icon_name("folder-symbolic").pixel_size(36).halign(gtk::Align::Start).margin_bottom(6).css_classes([format!("tint-{}", text(d, "colour").trim_start_matches('#'))]).build());
                let line = |t: &str, c: &[&str]| gtk::Label::builder().label(t).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).width_chars(14).css_classes(c).build();
                card.append(&line(&e.name, &["heading"]));
                card.append(&line(&format!("{} · {}", e.size, size(&d["bytes"])), &["caption", "dim-label"]));
                row.append(&button(card.upcast_ref(), e, &["card"]));
            }
            f.home.append(&row);
        }
        self.show_memories(&over["memories"]);
        f.home.append(&heading("Recent"));
        let row = flow();
        row.set_row_spacing(2);
        row.set_column_spacing(4);
        for d in recent {
            let (e, tile) = (Entry::file(d), Tile::new());
            tile.set(&e);
            row.append(&button(tile.all.upcast_ref(), e, &["flat", "bare"]));
        }
        f.home.append(&row);
        f.content.set_visible_child_name("home");
        self.show_chosen();
    }

    // ---- one item ------------------------------------------------------------------------------

    fn item_menu(self: &Rc<Self>, e: Shared, at: &gtk::Widget, x: f64, y: f64) {
        // On something that's chosen it's for everything chosen, like in every file manager. Else for this one.
        let f = &self.files;
        let listed = f.listing();
        if listed && !f.chosen().iter().any(|c| c.id == e.id) {
            if let Some(i) = (0..f.store.n_items()).find(|i| Entry::of(f.store.item(*i)).is_some_and(|x| x.id == e.id)) {
                f.selection.select_item(i, true);
            }
        }
        let all = if listed { f.chosen() } else { vec![e.clone()] };
        let files: Rc<Vec<Shared>> = Rc::new(all.iter().filter(|e| !e.is_folder).cloned().collect());
        let (menu, group) = (gio::Menu::new(), gio::SimpleActionGroup::new());
        let part = Cell::new(gio::Menu::new());
        let next_part = || { let new = gio::Menu::new(); menu.append_section(None, &new); part.set(new); };
        next_part();
        let add = |name: &str, words: &str, act: Box<dyn Fn(&Rc<Ui>)>| {
            let m = part.take();
            m.append(Some(words), Some(&format!("item.{name}")));
            part.set(m);
            let a = gio::SimpleAction::new(name, None);
            let ui = Rc::downgrade(self);
            a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() { act(&ui) });
            group.add_action(&a);
        };
        let given = |act: fn(&Rc<Ui>, Vec<Shared>)| -> Box<dyn Fn(&Rc<Ui>)> { let files = files.clone(); Box::new(move |ui| act(ui, files.to_vec())) };
        if f.in_trash() {
            add("restore", "Restore", given(|ui, f| ui.restore(f)));
            add("gone", "Delete for good…", given(|ui, f| ui.ask_delete_forever(Some(f))));
        } else if e.chat {
            if let [x] = &files[..] {
                let x = x.clone();
                add("open", "Open", Box::new(move |ui| ui.open(&x)));
            }
            if e.is_folder {
                let x = e.clone();
                add("open", "Open", Box::new(move |ui| ui.open(&x)));
            }
            if !files.is_empty() {
                add("save", if files.len() == 1 { "Save a copy…" } else { "Save copies…" }, given(|ui, f| ui.save_copies(f)));
                add("take", if e.by.is_empty() { "Copy to Nimbus…" } else { "Copy to my files…" }, given(|ui, f| ui.ask_take(f)));
                next_part();
                if files.iter().all(|f| f.mine) {
                    if files.len() == 1 { add("rename", "Rename…", given(|ui, f| ui.rename_shared(f))) }
                    add("move", "Move to…", given(|ui, f| ui.move_shared(f)));
                }
                if files.iter().all(|f| f.can_remove) { add("remove", "Delete…", given(|ui, f| ui.ask_remove_shared(f))) }
            }
        } else {
            if all.len() == 1 {
                let x = e.clone();
                add("open", "Open", Box::new(move |ui| ui.open(&x)));
            }
            if let ([f], 1) = (&files[..], all.len()) {
                let x = f.clone();
                add("save", "Save a copy…", Box::new(move |ui| ui.save_copy(&x)));
                if !f.vault && *self.files.place.borrow() != Place::folder(&f.folder) {
                    let to = f.folder.clone();
                    add("folder", "Show in its folder", Box::new(move |ui| ui.go(Place::folder(&to))));
                }
                let x = f.clone();
                add("details", "Details", Box::new(move |ui| ui.show_details(&x.id)));
            }
            if files.len() > 1 && files.len() == all.len() {
                add("save", "Save copies…", given(|ui, f| ui.save_copies(f)));
            }
            next_part();
            if !files.is_empty() {
                add("favorite", if files.iter().all(|f| f.favorite) { "Remove from favorites" } else { "Add to favorites" }, given(|ui, f| ui.favorite(f)));
                add("tags", if files.len() == 1 { "Tags and note…" } else { "Add tags…" }, given(|ui, f| ui.ask_tags(f)));
                if files.iter().all(|f| f.complete) {
                    add("offline", if files.iter().all(|f| f.offline) { if files.len() == 1 { "Remove offline copy" } else { "Remove offline copies" } } else { "Keep offline" }, given(|ui, f| ui.keep_offline(f)));
                }
                if !e.vault {
                add("move", "Move to…", given(|ui, f| ui.ask_place(f, false)));
                add("copy", "Copy to…", given(|ui, f| ui.ask_place(f, true)));
                add("zip", "Make a ZIP…", given(|ui, f| ui.ask_zip(f)));
                add("send", "Send to a chat…", given(|ui, f| ui.ask_send(f)));
                add("share", "Add to a space…", given(|ui, f| ui.ask_add_to_space(f)));
                }
            }
            if all.len() == 1 || files.len() == all.len() {
                let x = all.clone();
                add("rename", "Rename…", Box::new(move |ui| ui.ask_rename(x.clone())));
            }
            if all.len() == 1 && e.is_folder {
                let x = e.clone();
                add("uploads", "Upload link…", Box::new(move |ui| ui.ask_upload_link(&x)));
                let x = e.clone();
                add("album", "Album link…", Box::new(move |ui| ui.ask_album_link(&x.id, &x.name)));
            }
            next_part();
            if f.place.borrow().view == "person" && !files.is_empty() {
                add("not", &self.not_words(), given(|ui, f| ui.not_person(f)));
            }
            add("trash", if e.vault { "Delete for good…" } else { "Move to trash" }, Box::new(move |ui| ui.trash(all.clone())));
        }
        let p = gtk::PopoverMenu::from_model(Some(&menu));
        p.insert_action_group("item", Some(&group));
        p.set_parent(at);
        p.set_has_arrow(false);
        p.set_halign(gtk::Align::Start);
        p.set_pointing_to(Some(&gdk::Rectangle::new(x as i32, y as i32, 1, 1)));
        // After the chosen action has run.
        p.connect_closed(|p| { let p = p.clone(); glib::idle_add_local_once(move || p.unparent()); });
        p.popup();
    }

    fn open(self: &Rc<Self>, e: &Shared) {
        if e.is_folder {
            return self.go(Place::folder(&e.id));
        }
        // In the trash nothing opens.
        if self.files.in_trash() {
            return;
        }
        if !e.complete {
            return self.trouble(Problem::new("Parts of this file are missing in Telegram, so it can't be opened.", "MISSING"));
        }
        if e.is_photo() && !e.older {
            return self.open_photo(e);
        }
        if e.plays() && !e.older {
            return self.play(e);
        }
        if self.read(e) {
            return;
        }
        self.open_outside(e);
    }
    /// In the app the system opens this kind of file with.
    fn open_outside(self: &Rc<Self>, e: &Shared) {
        let (ui, e) = (self.clone(), e.clone());
        let job = Job::new(&self.files, &format!("Opening {}", e.name));
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "open", "key": e.id, "op": job.op })).await;
            job.done(&ui.files);
            match r {
                Ok(a) => {
                    let file = gio::File::for_path(text(&a, "path"));
                    if gtk::FileLauncher::new(Some(&file)).launch_future(Some(&ui.window)).await.is_err() {
                        ui.trouble(Problem::new("No app on this computer opened this file.", "NO_APP"));
                    }
                }
                Err(p) => ui.trouble(p),
            }
        });
    }

    fn save_copy(self: &Rc<Self>, e: &Shared) {
        let (ui, e) = (self.clone(), e.clone());
        glib::spawn_future_local(async move {
            let downloads = glib::user_special_dir(glib::UserDirectory::Downloads).map(gio::File::for_path);
            let mut d = gtk::FileDialog::builder().title("Save a copy").initial_name(e.name.replace('/', "_"));
            if let Some(f) = &downloads {
                d = d.initial_folder(f);
            }
            // An error here means the person closed the window without choosing.
            let Ok(Some(to)) = d.build().save_future(Some(&ui.window)).await.map(|f| f.path()) else { return };
            let job = Job::new(&ui.files, &format!("Saving {}", e.name));
            let r = ask(json!({ "call": "download", "key": e.id, "to": to, "op": job.op })).await;
            job.done(&ui.files);
            match r {
                Ok(_) => ui.files.toast(&format!("Saved {}", e.name)),
                Err(p) => ui.trouble(p),
            }
        });
    }

    pub fn keys(self: &Rc<Self>) {
        let all = [("Search", "<Ctrl>f"), ("Filters", "<Ctrl><Shift>f"), ("Upload", "<Ctrl>o"), ("Paste files or a picture", "<Ctrl>v"), ("New folder", "<Ctrl><Shift>n"), ("Details", "<Alt>Return"), ("Rename", "F2"), ("Move to trash", "Delete"), ("Choose all", "<Ctrl>a"), ("Settings", "<Ctrl>comma"), ("Refresh", "F5"), ("Back", "<Alt>Left"), ("Up to the folder around", "<Alt>Up"), ("Tiles", "<Ctrl>1"), ("List", "<Ctrl>2"), ("Close", "<Ctrl>w")];
        let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).valign(gtk::Align::Start).margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).build();
        for (words, key) in all {
            let r = adw::ActionRow::builder().title(words).build();
            r.add_suffix(&gtk::ShortcutLabel::builder().accelerator(key).valign(gtk::Align::Center).build());
            list.append(&r);
        }
        let view = adw::ToolbarView::builder().content(&list).build();
        view.add_top_bar(&adw::HeaderBar::new());
        adw::Dialog::builder().title("Keyboard shortcuts").content_width(420).child(&view).build().present(Some(&self.window));
    }
}

impl Files {
    /// Said outside the window when nobody is looking at it.
    pub fn notice(&self, words: &str) {
        let Some(w) = self.all.root().and_downcast::<gtk::Window>().filter(|w| !w.is_active()) else { return };
        let n = gio::Notification::new("Nimbus");
        n.set_body(Some(words));
        if let Some(app) = w.application() { app.send_notification(Some("finished"), &n) }
    }
    pub fn after_long(&self, words: &str) {
        if self.long.take().is_some_and(|at| at.elapsed() < Duration::from_secs(1)) {
            self.notice(words);
        }
    }
}

/// One upload or download, with its progress and a way to stop it, at the bottom of the window.
struct Job {
    op: String,
    row: gtk::Box,
    title: gtk::Label,
    going: Rc<Cell<bool>>,
    /// Of several files, the bytes of those before this one, and of all of them.
    batch: Rc<Cell<(u64, Option<u64>)>>,
    began: Instant,
}
impl Job {
    fn new(f: &Files, words: &str) -> Job {
        let n = f.next_job.get() + 1;
        f.next_job.set(n);
        let op = format!("job{n}");
        let title = gtk::Label::builder().label(words).ellipsize(gtk::pango::EllipsizeMode::Middle).xalign(0.0).hexpand(true).build();
        let about = gtk::Label::builder().css_classes(["caption", "dim-label", "numeric"]).build();
        let line = gtk::Box::builder().spacing(12).build();
        line.append(&title);
        line.append(&about);
        let progress = gtk::ProgressBar::new();
        let texts = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).hexpand(true).valign(gtk::Align::Center).build();
        texts.append(&line);
        texts.append(&progress);
        let cancel = gtk::Button::builder().icon_name("process-stop-symbolic").tooltip_text("Cancel").css_classes(["flat", "circular"]).valign(gtk::Align::Center).build();
        let row = gtk::Box::builder().spacing(12).build();
        row.append(&texts);
        row.append(&cancel);
        // Files that are already on this computer open at once: nothing flashes up for those.
        row.set_visible(false);
        f.jobs.append(&row);
        let id = op.clone();
        cancel.connect_clicked(move |_| drop(glib::spawn_future_local(ask(json!({ "call": "cancel", "op": id })))));
        let going = Rc::new(Cell::new(true));
        let batch = Rc::new(Cell::new((0, None)));
        let (on, id, r, at, all) = (going.clone(), op.clone(), row.clone(), f.jobs_at.clone(), batch.clone());
        glib::spawn_future_local(async move {
            glib::timeout_future(Duration::from_millis(250)).await;
            while on.get() {
                r.set_visible(true);
                at.set_reveal_child(true);
                if let Ok(p) = ask(json!({ "call": "progress", "op": id, "before": all.get().0, "whole": all.get().1 })).await {
                    if let Some(w) = p["words"].as_str() { about.set_label(w) }
                    if let (Some(d), Some(t)) = (p["done"].as_f64(), p["total"].as_f64().filter(|t| *t > 0.0)) {
                        progress.set_fraction((d / t).min(1.0));
                    }
                }
                glib::timeout_future(Duration::from_millis(200)).await;
            }
        });
        Job { op, row, title, going, batch, began: Instant::now() }
    }
    fn say(&self, words: &str) {
        self.title.set_label(words);
    }
    fn done(&self, f: &Files) {
        self.going.set(false);
        if self.began.elapsed() > Duration::from_secs(10) { f.long.set(Some(Instant::now())) }
        f.jobs.remove(&self.row);
        f.jobs_at.set_reveal_child(f.jobs.first_child().is_some());
    }
}

//! Filters: the window to pick them in, and chips for what's being looked for.
use super::*;

const KINDS: [(&str, &str); 6] = [("", "Any"), ("photo", "Photos"), ("video", "Videos"), ("audio", "Audio"), ("document", "Documents"), ("archive", "Archives")];
/// The last one shows two days to pick.
const WHEN: [&str; 7] = ["Any time", "Today", "This week", "This month", "Last month", "This year", "Between days"];
const MB: u64 = 1 << 20;
const SIZES: [(&str, Option<u64>, Option<u64>); 4] = [("Any size", None, None), ("Under 10 MB", None, Some(10 * MB)), ("Over 100 MB", Some(100 * MB), None), ("Over 1 GB", Some(1024 * MB), None)];

/// Numbers are places in the lists above.
#[derive(Clone, Default, PartialEq)]
pub struct Picks {
    kind: usize,
    when: usize,
    size: usize,
    ext: Option<String>,
    tag: Option<String>,
    favorites: bool,
    offline: bool,
    since: Option<String>,
    until: Option<String>,
}
impl Picks {
    pub fn any(&self) -> bool {
        self.request() != Picks::default().request()
    }
    pub fn request(&self) -> Value {
        let days = self.when == WHEN.len() - 1;
        let list = |x: &Option<String>| x.iter().cloned().collect::<Vec<_>>();
        json!({
            "cats": (self.kind > 0).then(|| KINDS[self.kind].0).into_iter().collect::<Vec<_>>(), "when": (self.when > 0 && !days).then(|| WHEN[self.when].to_lowercase()),
            "minSize": SIZES[self.size].1, "maxSize": SIZES[self.size].2, "exts": list(&self.ext), "tags": list(&self.tag), "fav": self.favorites, "offline": self.offline,
            "since": self.since.as_ref().filter(|_| days), "until": self.until.as_ref().filter(|_| days),
        })
    }
    /// Words for each, and what's left without it.
    fn parts(&self) -> Vec<(String, Picks)> {
        let mut all = vec![];
        let mut add = |on: bool, words: String, change: &dyn Fn(&mut Picks)| if on {
            let mut rest = self.clone();
            change(&mut rest);
            all.push((words, rest));
        };
        add(self.kind > 0, KINDS[self.kind].1.into(), &|p| p.kind = 0);
        if self.when == WHEN.len() - 1 {
            let words = match (&self.since, &self.until) {
                (Some(a), Some(b)) => format!("{a} – {b}"),
                (Some(a), None) => format!("From {a}"),
                (None, Some(b)) => format!("Until {b}"),
                _ => String::new(),
            };
            add(!words.is_empty(), words, &|p| (p.when, p.since, p.until) = (0, None, None));
        } else {
            add(self.when > 0, WHEN[self.when].into(), &|p| p.when = 0);
        }
        add(self.size > 0, SIZES[self.size].0.into(), &|p| p.size = 0);
        add(self.ext.is_some(), format!(".{}", self.ext.clone().unwrap_or_default()), &|p| p.ext = None);
        add(self.tag.is_some(), format!("#{}", self.tag.clone().unwrap_or_default()), &|p| p.tag = None);
        add(self.favorites, "Favorites".into(), &|p| p.favorites = false);
        add(self.offline, "Available offline".into(), &|p| p.offline = false);
        all
    }
}

impl Ui {
    pub(super) fn connect_finding(self: &Rc<Self>) {
        self.action("filters", |ui| if ui.showing_files() && ui.files.loaded.get() { ui.ask_filters() });
        // Closing the search takes the filters away with the words.
        let ui = Rc::downgrade(self);
        self.files.search.connect_toggled(move |b| if let Some(ui) = ui.upgrade().filter(|_| !b.is_active()) {
            if ui.files.picks.take().any() {
                ui.show(true);
            }
        });
    }

    /// In Videos, with the filter for them.
    pub(super) fn show_big_videos(self: &Rc<Self>) {
        self.go(Place::view("videos"));
        self.files.search.set_active(true);
        self.pick_filters(Picks { size: SIZES.len() - 1, ..Default::default() });
    }
    fn pick_filters(self: &Rc<Self>, p: Picks) {
        if *self.files.picks.borrow() != p {
            *self.files.picks.borrow_mut() = p;
            self.show(true);
        }
    }

    /// A chip for each thing that's looked for; a click takes it away.
    pub(super) fn show_chips(self: &Rc<Self>, picks: &Picks, understood: &Value) {
        let f = &self.files;
        while let Some(w) = f.chips.first_child() {
            f.chips.remove(&w);
        }
        let add = |words: &str, act: Box<dyn Fn(&Rc<Ui>)>| {
            let b = gtk::Button::builder().child(&adw::ButtonContent::builder().icon_name("window-close-symbolic").label(words).build()).tooltip_text(format!("Don't look for “{words}”")).css_classes(["pill", "small-pill"]).build();
            let ui = Rc::downgrade(self);
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { act(&ui) });
            f.chips.append(&b);
        };
        for (words, rest) in picks.parts() {
            add(&words, Box::new(move |ui| ui.pick_filters(rest.clone())));
        }
        for u in understood.as_array().into_iter().flatten() {
            let rest = text(u, "rest");
            add(&text(u, "label"), Box::new(move |ui| { ui.files.search_box.set_text(&rest); }));
        }
        f.chips_at.set_reveal_child(f.chips.first_child().is_some());
        if picks.any() { f.filter.add_css_class("accent") } else { f.filter.remove_css_class("accent") }
    }

    fn ask_filters(self: &Rc<Self>) {
        let f = &self.files;
        f.search.set_active(true);
        let now = f.picks.borrow().clone();
        let over = f.shown.borrow().0.clone();
        let words = |k: &str, none: &str| -> Vec<String> { std::iter::once(none.to_string()).chain(over[k].as_array().into_iter().flatten().filter_map(Value::as_str).map(Into::into)).collect() };
        let row = |title: &str, all: &[String], at: usize| {
            let names: Vec<&str> = all.iter().map(String::as_str).collect();
            adw::ComboRow::builder().title(title).model(&gtk::StringList::new(&names)).selected(at as u32).build()
        };
        let strings = |all: &mut dyn Iterator<Item = &str>| all.map(String::from).collect::<Vec<_>>();
        let (exts, tags) = (words("exts", "Any"), words("tags", "Any"));
        let place = |all: &[String], x: &Option<String>| x.as_ref().and_then(|x| all.iter().position(|a| a == x)).unwrap_or(0);
        let kind = row("Kind", &strings(&mut KINDS.iter().map(|k| k.1)), now.kind);
        let when = row("Day", &strings(&mut WHEN.iter().copied()), now.when);
        let size = row("Size", &strings(&mut SIZES.iter().map(|s| s.0)), now.size);
        let ext = row("File type", &exts, place(&exts, &now.ext));
        let tag = row("Tag", &tags, place(&tags, &now.tag));
        let favorites = adw::SwitchRow::builder().title("Favorites only").active(now.favorites).build();
        let offline = adw::SwitchRow::builder().title("Available offline").active(now.offline).build();
        let since = Day::new("From", now.since.clone());
        let until = Day::new("Until", now.until.clone());

        let group = adw::PreferencesGroup::builder().margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).valign(gtk::Align::Start).build();
        for w in [kind.upcast_ref::<gtk::Widget>(), when.upcast_ref(), since.row.upcast_ref(), until.row.upcast_ref(), size.upcast_ref(), ext.upcast_ref(), tag.upcast_ref(), favorites.upcast_ref(), offline.upcast_ref()] {
            group.add(w);
        }
        tag.set_visible(tags.len() > 1);
        let clear = gtk::Button::builder().label("Clear").sensitive(now.any()).build();
        let bar = adw::HeaderBar::new();
        bar.pack_start(&clear);
        let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&group).build()).build();
        view.add_top_bar(&bar);
        let d = adw::Dialog::builder().title("Filters").content_width(420).child(&view).build();

        // The files behind the window follow every change.
        let changed = {
            let (kind, when, size, ext, tag, favorites, offline, since, until, clear) = (kind.clone(), when.clone(), size.clone(), ext.clone(), tag.clone(), favorites.clone(), offline.clone(), since.clone(), until.clone(), clear.clone());
            let ui = Rc::downgrade(self);
            Rc::new(move || {
                let Some(ui) = ui.upgrade() else { return };
                let of = |all: &[String], r: &adw::ComboRow| Some(r.selected() as usize).filter(|i| *i > 0).and_then(|i| all.get(i).cloned());
                let p = Picks { kind: kind.selected() as usize, when: when.selected() as usize, size: size.selected() as usize, ext: of(&exts, &ext), tag: of(&tags, &tag), favorites: favorites.is_active(), offline: offline.is_active(), since: since.day.borrow().clone(), until: until.day.borrow().clone() };
                let days = p.when == WHEN.len() - 1;
                since.row.set_visible(days);
                until.row.set_visible(days);
                clear.set_sensitive(p.any());
                ui.pick_filters(p);
            })
        };
        changed();
        for r in [&kind, &when, &size, &ext, &tag] {
            let c = changed.clone();
            r.connect_selected_notify(move |_| c());
        }
        let c = changed.clone();
        favorites.connect_active_notify(move |_| c());
        let c = changed.clone();
        offline.connect_active_notify(move |_| c());
        since.connect(changed.clone());
        until.connect(changed);
        clear.connect_clicked(move |_| {
            for r in [&kind, &when, &size, &ext, &tag] {
                r.set_selected(0);
            }
            favorites.set_active(false);
            offline.set_active(false);
        });
        d.present(Some(&self.window));
    }
}

/// A row with a day to pick from a calendar.
#[derive(Clone)]
struct Day {
    row: adw::ActionRow,
    day: Rc<RefCell<Option<String>>>,
    calendar: gtk::Calendar,
    open: gtk::MenuButton,
}
impl Day {
    fn new(title: &str, day: Option<String>) -> Day {
        let calendar = gtk::Calendar::new();
        if let Some(d) = day.as_ref().and_then(|d| glib::DateTime::from_iso8601(&format!("{d}T12:00:00"), Some(&glib::TimeZone::local())).ok()) {
            calendar.select_day(&d);
        }
        let open = gtk::MenuButton::builder().label(day.as_deref().unwrap_or("Pick a day")).popover(&gtk::Popover::builder().child(&calendar).build()).valign(gtk::Align::Center).css_classes(["flat"]).build();
        let row = adw::ActionRow::builder().title(title).activatable_widget(&open).visible(false).build();
        row.add_suffix(&open);
        Day { row, day: Rc::new(RefCell::new(day)), calendar, open }
    }
    fn connect(&self, changed: Rc<impl Fn() + 'static>) {
        let (day, open) = (self.day.clone(), self.open.clone());
        self.calendar.connect_day_selected(move |c| {
            let d = c.date().format("%Y-%m-%d").map(String::from).unwrap_or_default();
            open.set_label(&d);
            *day.borrow_mut() = Some(d);
            changed();
        });
    }
}

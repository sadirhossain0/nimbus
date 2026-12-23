//! Storage: how the library is doing, what takes the room, and what could go.
use super::*;

pub(super) struct Storage {
    pub all: gtk::ScrolledWindow,
    page: gtk::Box,
    seen: RefCell<Value>,
}
impl Storage {
    pub fn new() -> Storage {
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(24).margin_start(18).margin_end(18).margin_top(18).margin_bottom(32).build();
        let all = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&adw::Clamp::builder().maximum_size(720).child(&page).build()).build();
        Storage { all, page, seen: RefCell::default() }
    }
    pub fn forget(&self) {
        self.seen.take();
        while let Some(w) = self.page.first_child() {
            self.page.remove(&w);
        }
    }
}

fn group(title: &str, all: &gtk::Box) -> gtk::ListBox {
    let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
    let part = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).build();
    part.append(&gtk::Label::builder().label(title).xalign(0.0).css_classes(["heading"]).build());
    part.append(&list);
    all.append(&part);
    list
}
/// A name, how much, and how that compares with the largest.
fn bar(name: &str, files: &Value, bytes: &Value, most: f64, style: &str) -> gtk::Box {
    let words = gtk::Box::builder().spacing(8).build();
    words.append(&gtk::Label::builder().label(name).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).build());
    words.append(&gtk::Label::builder().label(count(files.as_u64().unwrap_or(0))).xalign(0.0).hexpand(true).css_classes(["dim-label", "caption"]).build());
    words.append(&gtk::Label::builder().label(size(bytes)).css_classes(["numeric"]).build());
    let part = gtk::ProgressBar::builder().fraction(if most > 0.0 { bytes.as_f64().unwrap_or(0.0) / most } else { 0.0 }).build();
    part.add_css_class(style);
    part.update_property(&[gtk::accessible::Property::Label(name)]);
    let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(8).margin_start(14).margin_end(14).margin_top(12).margin_bottom(14).build();
    all.append(&words);
    all.append(&part);
    all
}
/// "{}" is where the size goes.
fn said(v: &Value, k: &str) -> String {
    text(v, k).replace("{}", &size(&v["bytes"]))
}

impl Ui {
    /// On the first page: how much, how it's doing, and the largest kinds. The rest is one press away.
    pub(super) fn home_storage(self: &Rc<Self>, s: &Value) {
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).margin_top(12).margin_bottom(6).build();
        let list = group(&format!("{} · {}", size(&s["bytes"]), count(s["files"].as_u64().unwrap_or(0))), &page);
        let none = vec![];
        let kinds = s["kinds"].as_array().unwrap_or(&none);
        let most = kinds.iter().filter_map(|x| x["bytes"].as_f64()).fold(0.0, f64::max);
        for x in kinds.iter().take(3) {
            list.append(&gtk::ListBoxRow::builder().child(&bar(&text(x, "name"), &x["files"], &x["bytes"], most, &format!("kind-{}", text(x, "category")))).activatable(false).build());
        }
        let r = adw::ActionRow::builder().title("Storage").subtitle("What takes the room, and what could go").activatable(true).build();
        r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
        let ui = Rc::downgrade(self);
        r.connect_activated(move |_| if let Some(ui) = ui.upgrade() { ui.go(Place::view("storage")) });
        list.append(&r);
        self.files.home.append(&page);
    }
    pub(super) fn connect_storage(self: &Rc<Self>) {
        let ui = Rc::downgrade(self);
        self.files.copies_note.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.files.choose_copies() });
    }
    pub(super) fn show_storage(self: &Rc<Self>, s: &Value) {
        let f = &self.files;
        f.content.set_visible_child_name("storage");
        if *f.storage.seen.borrow() == *s {
            return;
        }
        f.storage.forget();
        f.storage.seen.replace(s.clone());
        let page = &f.storage.page;
        let none = vec![];
        let of = |k: &str| s[k].as_array().unwrap_or(&none).clone();
        let row = |list: &gtk::ListBox, title: &str, about: &str, icon: &str, style: &str, act: Option<Box<dyn Fn(&Rc<Ui>)>>| {
            let r = adw::ActionRow::builder().title(title).subtitle(about).use_markup(false).build();
            let i = gtk::Image::from_icon_name(icon);
            i.add_css_class(style);
            r.add_prefix(&i);
            if let Some(act) = act {
                r.set_activatable(true);
                r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
                let ui = Rc::downgrade(self);
                r.connect_activated(move |_| if let Some(ui) = ui.upgrade() { act(&ui) });
            }
            list.append(&r);
        };

        let top = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(2).build();
        top.append(&gtk::Label::builder().label(size(&s["bytes"])).xalign(0.0).css_classes(["title-1"]).build());
        top.append(&gtk::Label::builder().label(format!("{} on Telegram", count(s["files"].as_u64().unwrap_or(0)))).xalign(0.0).css_classes(["dim-label"]).build());
        page.append(&top);

        let health = group("Health", page);
        for h in of("health") {
            let (icon, style) = match h["tone"].as_str() { Some("ok") => ("object-select-symbolic", "success"), Some("busy") => ("view-refresh-symbolic", "accent"), Some("warn") => ("dialog-warning-symbolic", "warning"), _ => ("dialog-error-symbolic", "error") };
            let act: Option<Box<dyn Fn(&Rc<Ui>)>> = match h["open"].as_str() {
                Some("backups") => Some(Box::new(|ui| gtk::prelude::ActionGroupExt::activate_action(&ui.window, "settings", None))),
                Some(v) => { let v = v.to_string(); Some(Box::new(move |ui| ui.go(Place::view(&v)))) }
                None => None,
            };
            row(&health, &text(&h, "title"), &text(&h, "about"), icon, style, act);
        }

        let tips = of("tips");
        if !tips.is_empty() {
            let list = group("Free up space", page);
            for t in tips {
                let id = text(&t, "id");
                let icon = match id.as_str() { "missing" => "dialog-warning-symbolic", "duplicates" => "edit-copy-symbolic", "trash" => "user-trash-symbolic", "versions" => "document-open-recent-symbolic", _ => "video-x-generic-symbolic" };
                row(&list, &said(&t, "title"), &said(&t, "about"), icon, "dim-label", Some(Box::new(move |ui| match id.as_str() {
                    "versions" => ui.ask_delete_versions(),
                    "videos" => ui.show_big_videos(),
                    v => ui.go(Place::view(v)),
                })));
            }
        }

        let most = |all: &[Value]| all.iter().filter_map(|x| x["bytes"].as_f64()).fold(0.0, f64::max);
        for (key, title) in [("kinds", "By kind"), ("folders", "Biggest folders"), ("months", "Added each month")] {
            let all = of(key);
            if all.is_empty() {
                continue;
            }
            let (list, most) = (group(title, page), most(&all));
            for x in &all {
                let (name, style) = match key {
                    "kinds" => (text(x, "name"), format!("kind-{}", text(x, "category"))),
                    "folders" => (text(x, "name"), format!("tint-{}", text(x, "colour").trim_start_matches('#'))),
                    _ => (glib::DateTime::from_iso8601(&format!("{}-01T00:00:00", text(x, "month")), Some(&glib::TimeZone::local())).and_then(|d| d.format("%B %Y")).map(Into::into).unwrap_or_else(|_| text(x, "month")), "plain".into()),
                };
                let r = gtk::ListBoxRow::builder().child(&bar(&name, &x["files"], &x["bytes"], most, &style)).activatable(false).build();
                r.set_activatable(!text(x, "path").is_empty());
                list.append(&r);
            }
            let ui = Rc::downgrade(self);
            list.connect_row_activated(move |_, r| if let (Some(ui), Some(x)) = (ui.upgrade(), all.get(r.index() as usize)) { ui.go(Place::folder(&text(x, "path"))) });
        }

        let largest = of("largest");
        if !largest.is_empty() {
            let list = group("Largest files", page);
            for x in &largest {
                let e = Entry::file(x);
                let r = adw::ActionRow::builder().title(&e.name).subtitle(if e.folder == "/" { "My files" } else { e.folder.trim_start_matches('/') }).use_markup(false).activatable(true).build();
                let p = items::Preview::new(36, 36, 20);
                p.all.set_valign(gtk::Align::Center);
                p.all.set_margin_top(6);
                p.all.set_margin_bottom(6);
                p.set(&e);
                r.add_prefix(&p.all);
                r.add_suffix(&gtk::Label::builder().label(&e.size).css_classes(["numeric", "dim-label"]).build());
                let (ui, x) = (Rc::downgrade(self), e.clone());
                r.connect_activated(move |_| if let Some(ui) = ui.upgrade() { ui.open(&x) });
                let click = gtk::GestureClick::builder().button(gdk::BUTTON_SECONDARY).build();
                let ui = Rc::downgrade(self);
                click.connect_pressed(move |g, _, x, y| if let (Some(ui), Some(w)) = (ui.upgrade(), g.widget()) { ui.item_menu(e.clone(), &w, x, y) });
                r.add_controller(click);
                list.append(&r);
            }
        }
    }
    fn ask_delete_versions(self: &Rc<Self>) {
        self.sure("Delete all earlier versions?", "The files as they are now stay. This can't be undone.", "Delete", true, None, |ui| {
            ui.guard("Delete earlier versions", |ui| ui.change("Deleting earlier versions", json!({ "call": "deleteVersions" }), Self::said("Earlier versions deleted".into())));
        });
    }
}
impl Files {
    /// Every copy but the one to keep of each.
    fn choose_copies(&self) {
        self.selection.unselect_all();
        for i in 0..self.store.n_items() {
            if Entry::of(self.store.item(i)).is_some_and(|e| e.copy) {
                self.selection.select_item(i, false);
            }
        }
    }
}

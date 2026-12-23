//! People in photos: everyone, one person and what to do when a face is someone else's, and their part of Settings with the other
//! two ways of finding (by what photos show, and by words written in files). Also what those two found for a search.
use super::*;
use crate::engine::now;

pub(super) struct People {
    pub all: gtk::Stack,
    about: adw::StatusPage,
    on: gtk::Button,
    status: gtk::Label,
    part: gtk::ProgressBar,
    again: gtk::Button,
    nobody: gtk::Label,
    grid: gtk::FlowBox,
    hidden: gtk::ToggleButton,
    /// What the page shows now, and how many times it was asked for.
    seen: RefCell<Value>,
    waiting: Cell<bool>,
    /// The person whose photos are on screen.
    pub now: RefCell<Value>,
    pub menu: gtk::MenuButton,
    /// Its lines. Always the same menu: with another one in its place, GTK can crash on the popover that just closed.
    acts: gio::Menu,
    /// What was found in files, over the names.
    pub found: gtk::Box,
    pub found_at: gtk::Revealer,
}
impl People {
    pub fn new() -> People {
        let on = gtk::Button::builder().label("Turn on").css_classes(["pill", "suggested-action"]).halign(gtk::Align::Center).build();
        let about = adw::StatusPage::builder().icon_name("avatar-default-symbolic").title("See your photos by who's in them").child(&on).build();
        let status = gtk::Label::builder().xalign(0.0).wrap(true).css_classes(["dim-label"]).build();
        let part = gtk::ProgressBar::new();
        let again = gtk::Button::builder().label("Try again").halign(gtk::Align::Start).build();
        let nobody = gtk::Label::builder().wrap(true).margin_top(48).margin_bottom(48).css_classes(["dim-label"]).build();
        let grid = gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).homogeneous(true).row_spacing(12).column_spacing(12).min_children_per_line(2).max_children_per_line(10).valign(gtk::Align::Start).margin_top(12).build();
        let hidden = gtk::ToggleButton::builder().css_classes(["flat"]).halign(gtk::Align::Start).margin_top(12).build();
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(8).margin_start(18).margin_end(18).margin_top(12).margin_bottom(18).build();
        for w in [status.upcast_ref::<gtk::Widget>(), part.upcast_ref(), again.upcast_ref(), nobody.upcast_ref(), grid.upcast_ref(), hidden.upcast_ref()] {
            page.append(w);
        }
        page.append(&gtk::Label::builder().label("Faces are found on this computer and stay here. Names you give are only on this computer too.").xalign(0.0).wrap(true).margin_top(12).css_classes(["caption", "dim-label"]).build());
        let all = gtk::Stack::new();
        all.add_named(&about, Some("off"));
        all.add_named(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&page).build(), Some("on"));
        let found = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).margin_start(18).margin_end(18).margin_top(4).margin_bottom(8).build();
        let found_at = gtk::Revealer::builder().transition_duration(150).child(&found).build();
        let acts = gio::Menu::new();
        let menu = gtk::MenuButton::builder().menu_model(&acts).icon_name("view-more-symbolic").tooltip_text("This person").visible(false).build();
        People { all, about, on, status, part, again, nobody, grid, hidden, seen: RefCell::default(), waiting: Cell::new(false), now: RefCell::default(), menu, acts, found, found_at }
    }
    pub fn forget(&self) {
        self.seen.take();
        self.now.take();
        self.clear_found();
    }
    pub fn clear_found(&self) {
        self.found_at.set_reveal_child(false);
        while let Some(w) = self.found.first_child() {
            self.found.remove(&w);
        }
    }
    /// Their name, or what stands in for it.
    fn called(&self) -> String {
        Some(text(&self.now.borrow(), "name")).filter(|n| !n.is_empty()).unwrap_or_else(|| "this person".into())
    }
}

/// Someone's face, round.
fn face(p: &Value, side: i32) -> items::Preview {
    let f = items::Preview::new(side, side, side / 2);
    f.all.add_css_class("face");
    f.all.set_halign(gtk::Align::Center);
    f.set(&Entry::file(&json!({ "key": p["face"], "hasThumb": true, "category": "photo" })));
    f
}
fn short(t: &str, class: &[&str]) -> gtk::Label {
    gtk::Label::builder().label(t).ellipsize(gtk::pango::EllipsizeMode::End).max_width_chars(16).css_classes(class).build()
}

impl Ui {
    pub(super) fn connect_people(self: &Rc<Self>) {
        let p = &self.files.people;
        for b in [&p.on, &p.again] {
            self.on(b, |ui| ui.ask_then(json!({ "call": "smartSet", "what": "people", "on": true }), |ui, _| { ui.files.people.seen.take(); ui.show_people() }));
        }
        let ui = Rc::downgrade(self);
        p.hidden.connect_toggled(move |_| if let Some(ui) = ui.upgrade() { ui.files.people.seen.take(); ui.show_people() });
        self.action("person-name", |ui| ui.name_person());
        self.action("person-join", |ui| ui.join_person());
        self.action("person-not", |ui| ui.not_person(ui.files.chosen()));
        self.action("person-hide", |ui| ui.hide_person());
    }
    fn ask_then(self: &Rc<Self>, request: Value, then: impl FnOnce(&Rc<Ui>, &Value) + 'static) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            match ask(request).await {
                Ok(a) => then(&ui, &a),
                Err(p) => ui.trouble(p),
            }
        });
    }

    // ---- everyone ------------------------------------------------------------------------------

    /// Everyone, and again every second while there's still something to look at.
    pub(super) fn show_people(self: &Rc<Self>) {
        self.files.content.set_visible_child_name("people");
        if self.files.people.waiting.replace(true) {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = async { Ok::<_, Problem>((simple("smart").await?["people"].take(), simple("people").await?)) };
            let r = r.await;
            let p = &ui.files.people;
            p.waiting.set(false);
            if ui.files.place.borrow().view != "people" {
                return;
            }
            let (s, all) = match r {
                Ok(x) => x,
                Err(e) => return ui.trouble(e),
            };
            let busy = !matches!(s["state"].as_str(), Some("off" | "ready" | "error"));
            let now = json!([s, all]);
            if *p.seen.borrow() != now {
                ui.draw_people(&s, &all);
                p.seen.replace(now);
            }
            // Settled can still mean that the last faces are being put together.
            if busy || s["state"] == "ready" {
                glib::timeout_future(Duration::from_millis(if busy { 1000 } else { 3000 })).await;
                if ui.files.place.borrow().view == "people" && ui.files.content.visible_child_name().as_deref() == Some("people") {
                    ui.show_people();
                }
            }
        });
    }
    fn draw_people(self: &Rc<Self>, s: &Value, all: &Value) {
        let p = &self.files.people;
        p.all.set_visible_child_name(if s["on"] == true { "on" } else { "off" });
        p.about.set_description(Some(&format!("Nimbus finds the faces in your photos and puts photos of the same person together. It all happens on this computer: your photos and faces aren't sent anywhere. The first time, about {} MB is downloaded once.", s["mb"])));
        let trouble = s["error"].as_str();
        p.status.set_label(trouble.unwrap_or(&text(s, "title")));
        p.status.set_visible(trouble.is_some() || s["state"] != "ready");
        p.again.set_visible(trouble.is_some());
        p.part.set_visible(s["part"].is_number());
        p.part.set_fraction(s["part"].as_f64().unwrap_or(0.0));
        let none = vec![];
        let all = all.as_array().unwrap_or(&none);
        let hidden = all.iter().filter(|x| x["hidden"] == true).count();
        let too = p.hidden.is_active();
        p.hidden.set_visible(hidden > 0);
        p.hidden.set_label(&if too { "Don't show hidden people".to_string() } else { format!("Show hidden people ({hidden})") });
        p.nobody.set_visible(all.is_empty() && trouble.is_none() && s["state"] != "downloading");
        p.nobody.set_label(if s["state"] == "ready" { "No one yet. People seen in at least two photos show up here." } else { "People show up here as their faces are found." });
        while let Some(w) = p.grid.first_child() {
            p.grid.remove(&w);
        }
        for x in all.iter().filter(|x| too || x["hidden"] != true) {
            let card = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).margin_top(8).margin_bottom(8).build();
            card.append(&face(x, 108).all);
            let name = text(x, "name");
            card.append(&short(if name.is_empty() { "Add a name" } else { &name }, if name.is_empty() { &["dim-label"] } else { &["heading"] }));
            card.append(&short(&text(x, "photos"), &["caption", "dim-label"]));
            card.set_opacity(if x["hidden"] == true { 0.5 } else { 1.0 });
            let b = gtk::Button::builder().child(&card).css_classes(["flat"]).build();
            b.update_property(&[gtk::accessible::Property::Label(&format!("{}, {}", if name.is_empty() { "No name yet" } else { &name }, text(x, "photos")))]);
            let (ui, x) = (Rc::downgrade(self), x.clone());
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.open_person(&x) });
            p.grid.append(&gtk::FlowBoxChild::builder().child(&b).focusable(false).build());
        }
    }

    // ---- one person ----------------------------------------------------------------------------

    fn open_person(self: &Rc<Self>, p: &Value) {
        self.files.people.now.replace(p.clone());
        self.go(Place { view: "person".into(), folder: text(p, "id") });
    }
    /// After the list of their photos came: what they're called now, and what can be done.
    pub(super) fn show_person(&self, now: &Value) {
        let p = &self.files.people;
        p.now.replace(now.clone());
        let menu = &p.acts;
        menu.remove_all();
        menu.append(Some(if text(now, "name").is_empty() { "Add a name…" } else { "Rename…" }), Some("win.person-name"));
        menu.append(Some("Same person as…"), Some("win.person-join"));
        menu.append(Some(&format!("The chosen photos aren't {}", p.called())), Some("win.person-not"));
        menu.append(Some(if now["hidden"] == true { "Show in People" } else { "Hide from People" }), Some("win.person-hide"));
        p.menu.set_visible(now.is_object());
        self.title();
    }
    /// They may be someone else now, who was there before.
    fn became(self: &Rc<Self>, id: &str) {
        self.files.people.seen.take();
        self.files.place.replace(Place { view: "person".into(), folder: id.into() });
        self.show(true);
    }
    fn name_person(self: &Rc<Self>) {
        let now = self.files.people.now.borrow().clone();
        let (id, name) = (text(&now, "id"), text(&now, "name"));
        let e = gtk::Entry::builder().text(&name).activates_default(true).build();
        e.update_property(&[gtk::accessible::Property::Label("Name")]);
        let field = e.clone();
        self.sure(if name.is_empty() { "Add a name" } else { "Rename" }, "If someone else already has this name, they're joined into one person.", "Save", false, Some(e.upcast_ref()), move |ui| {
            ui.ask_then(json!({ "call": "personName", "id": id, "name": field.text().as_str() }), |ui, a| ui.became(&text(a, "id")));
        });
        glib::timeout_add_local_once(Duration::from_millis(60), move || { e.grab_focus(); });
    }
    fn join_person(self: &Rc<Self>) {
        let id = text(&self.files.people.now.borrow(), "id");
        self.ask_then(json!({ "call": "people" }), move |ui, all| {
            let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).valign(gtk::Align::Start).margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).build();
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&list).build()).build();
            view.add_top_bar(&adw::HeaderBar::new());
            let d = adw::Dialog::builder().title("Same person as…").content_width(380).child(&view).build();
            for o in all.as_array().into_iter().flatten().filter(|o| o["hidden"] != true && o["id"] != id.as_str()) {
                let name = text(o, "name");
                let r = adw::ActionRow::builder().title(if name.is_empty() { "No name yet" } else { &name }).use_markup(false).subtitle(text(o, "photos")).activatable(true).build();
                let f = face(o, 40).all;
                f.set_valign(gtk::Align::Center);
                f.set_margin_top(6);
                f.set_margin_bottom(6);
                r.add_prefix(&f);
                let (ui, d, id, into) = (Rc::downgrade(ui), d.downgrade(), id.clone(), text(o, "id"));
                r.connect_activated(move |_| if let Some(ui) = ui.upgrade() {
                    if let Some(d) = d.upgrade() { d.close(); }
                    let to = if name.is_empty() { "that person".to_string() } else { name.clone() };
                    ui.ask_then(json!({ "call": "personJoin", "id": id, "into": into }), move |ui, a| { ui.files.toast(&format!("Joined with {to}")); ui.became(&text(a, "id")) });
                });
                list.append(&r);
            }
            if list.first_child().is_none() {
                return ui.files.toast("There's nobody else in your photos yet");
            }
            d.present(Some(&ui.window));
        });
    }
    /// These photos don't show them.
    pub(super) fn not_person(self: &Rc<Self>, all: Vec<Shared>) {
        let (id, who) = (text(&self.files.people.now.borrow(), "id"), self.files.people.called());
        if all.is_empty() {
            return self.files.toast(&format!("Choose the photos that aren't {who} first"));
        }
        let n = all.len();
        self.ask_then(json!({ "call": "personNot", "id": id, "keys": all.iter().map(|e| e.id.clone()).collect::<Vec<_>>() }), move |ui, _| {
            ui.files.toast(&format!("{n} photo{} removed from {who}", if n == 1 { "" } else { "s" }));
            ui.files.people.seen.take();
            ui.show(true);
        });
    }
    pub(super) fn not_words(&self) -> String {
        match self.files.people.called().as_str() { "this person" => "This is someone else".into(), who => format!("This isn't {who}") }
    }
    fn hide_person(self: &Rc<Self>) {
        let now = self.files.people.now.borrow().clone();
        let (id, hide) = (text(&now, "id"), now["hidden"] != true);
        let go = move |ui: &Rc<Ui>| ui.ask_then(json!({ "call": "personHide", "id": id, "hidden": hide }), move |ui, _| {
            ui.files.people.seen.take();
            if hide { ui.back() } else { ui.show(false) }
        });
        if !hide {
            return go(self);
        }
        self.sure(&format!("Hide {}?", self.files.people.called()), "They won't be shown in People. Their photos stay where they are.", "Hide", false, None, go);
    }

    // ---- what a search finds in files ----------------------------------------------------------

    /// Photos that show the words, and files they're written in, over the names that were found.
    pub(super) fn look_inside(self: &Rc<Self>, mut request: Value, turn: u64) {
        request["call"] = json!("smartFound");
        let ui = self.clone();
        glib::spawn_future_local(async move {
            // Not for every letter.
            glib::timeout_future(Duration::from_millis(250)).await;
            if ui.files.turn.get() != turn {
                return;
            }
            let r = ask(request.clone()).await;
            if ui.files.turn.get() != turn {
                return;
            }
            match r {
                Ok(a) => ui.show_found(&text(&request, "query"), &a),
                Err(p) => ui.trouble(p),
            }
        });
    }
    fn show_found(self: &Rc<Self>, words: &str, a: &Value) {
        let p = &self.files.people;
        p.clear_found();
        let none = vec![];
        let of = |k: &str| a[k].as_array().unwrap_or(&none).clone();
        let strip = |title: &str, far: &Value| {
            let head = gtk::Box::builder().spacing(8).build();
            head.append(&gtk::Label::builder().label(title).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).css_classes(["heading"]).build());
            if let Some(t) = far.as_str() {
                head.append(&gtk::Label::builder().label(t).css_classes(["caption", "dim-label"]).build());
            }
            p.found.append(&head);
            let row = gtk::Box::builder().spacing(8).margin_bottom(8).build();
            p.found.append(&gtk::ScrolledWindow::builder().vscrollbar_policy(gtk::PolicyType::Never).child(&row).build());
            row
        };
        let button = |child: &gtk::Widget, e: &Shared, all: Rc<Vec<Shared>>, class: &[&str]| {
            let b = gtk::Button::builder().child(child).tooltip_text(&e.name).css_classes(class).build();
            b.update_property(&[gtk::accessible::Property::Label(&e.name)]);
            let (ui, x) = (Rc::downgrade(self), e.clone());
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { if x.is_photo() && x.complete { ui.open_photos(&x, all.to_vec()) } else { ui.open(&x) } });
            b
        };
        let photos: Rc<Vec<Shared>> = Rc::new(of("photos").iter().map(Entry::file).collect());
        if !photos.is_empty() {
            let row = strip(&format!("Photos showing “{words}”"), &a["looked"]);
            for e in photos.iter() {
                let t = items::Preview::new(112, 88, 32);
                t.set(e);
                row.append(&button(t.all.upcast_ref(), e, photos.clone(), &["flat", "bare"]));
            }
        }
        let written = of("written");
        if !written.is_empty() {
            let row = strip("Written in photos and PDFs", &a["read"]);
            let all: Rc<Vec<Shared>> = Rc::new(written.iter().map(|w| Entry::file(&w["file"])).collect());
            for (w, e) in written.iter().zip(all.iter()) {
                let t = items::Preview::new(44, 44, 24);
                t.set(e);
                let safe = |k: &str| glib::markup_escape_text(&text(w, k));
                let lines = gtk::Box::builder().orientation(gtk::Orientation::Vertical).valign(gtk::Align::Center).build();
                lines.append(&gtk::Label::builder().label(&e.name).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::Middle).max_width_chars(30).build());
                lines.append(&gtk::Label::builder().label(format!("{}<b>{}</b>{}", safe("before"), safe("word"), safe("after"))).use_markup(true).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).max_width_chars(34).css_classes(["caption"]).build());
                let card = gtk::Box::builder().spacing(10).margin_top(6).margin_bottom(6).margin_start(4).margin_end(8).build();
                card.append(&t.all);
                card.append(&lines);
                row.append(&button(card.upcast_ref(), e, all.clone(), &["card"]));
            }
        }
        p.found_at.set_reveal_child(p.found.first_child().is_some());
        if p.found.first_child().is_some() && self.files.content.visible_child_name().as_deref() == Some("nothing") {
            self.files.nothing.set_title("No names match");
        }
    }

    // ---- settings ------------------------------------------------------------------------------

    /// The three switches, how far each is, and taking it off this computer.
    pub fn smart_group(self: &Rc<Self>, page: &adw::PreferencesPage, d: &adw::PreferencesDialog) {
        let group = adw::PreferencesGroup::builder().title("Search inside files").build();
        page.add(&group);
        let seen = now(json!({ "call": "smart" })).unwrap_or_default();
        let mut rows = vec![];
        for id in ["photos", "people", "text"] {
            let s = &seen[id];
            let on = adw::SwitchRow::builder().title(text(s, "name")).subtitle(text(s, "about")).active(s["on"] == true).build();
            let state = adw::ActionRow::builder().use_markup(false).build();
            let again = gtk::Button::builder().label("Try again").valign(gtk::Align::Center).build();
            let remove = gtk::Button::builder().label("Remove").tooltip_text("Remove from this device").valign(gtk::Align::Center).build();
            let part = gtk::ProgressBar::builder().valign(gtk::Align::Center).width_request(90).build();
            for w in [part.upcast_ref::<gtk::Widget>(), again.upcast_ref(), remove.upcast_ref()] {
                state.add_suffix(w);
            }
            group.add(&on);
            group.add(&state);
            let ui = self.clone();
            on.connect_active_notify(move |r| {
                // Also when the switch only follows what is.
                if now(json!({ "call": "smart" })).is_ok_and(|s| s[id]["on"] != r.is_active()) {
                    ui.ask_then(json!({ "call": "smartSet", "what": id, "on": r.is_active() }), |_, _| {});
                }
            });
            let ui = self.clone();
            again.connect_clicked(move |_| ui.ask_then(json!({ "call": "smartSet", "what": id, "on": true }), |_, _| {}));
            let (ui, s) = (self.clone(), s.clone());
            remove.connect_clicked(move |_| {
                let done = text(&s, "removed");
                ui.sure(&text(&s, "removeTitle"), &text(&s, "removeAbout"), "Remove", true, None, move |ui| {
                    let done = done.clone();
                    ui.ask_then(json!({ "call": "smartRemove", "what": id }), move |ui, _| { ui.files.people.seen.take(); ui.files.toast(&done) });
                });
            });
            rows.push((id, on, state, part, again, remove));
        }
        let draw = move |all: &Value| for (id, on, state, part, again, remove) in &rows {
            let s = &all[*id];
            on.set_active(s["on"] == true);
            state.set_visible(s["kept"] == true);
            state.set_title(&s["error"].as_str().map_or_else(|| if s["on"] == true { text(s, "title") } else { "Turned off, and still on this computer".into() }, Into::into));
            state.set_subtitle(&if s["on"] == true && s["error"].is_null() { text(s, "hint") } else { String::new() });
            part.set_visible(s["part"].is_number());
            part.set_fraction(s["part"].as_f64().unwrap_or(0.0));
            again.set_visible(!s["error"].is_null());
            remove.set_visible(true);
        };
        draw(&seen);
        let d = d.downgrade();
        glib::spawn_future_local(async move {
            loop {
                glib::timeout_future(Duration::from_millis(700)).await;
                if d.upgrade().is_none_or(|d| !d.is_mapped()) { return }
                if let Ok(s) = simple("smart").await { draw(&s) }
            }
        });
    }
}

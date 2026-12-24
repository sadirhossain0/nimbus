//! The first page. The engine says what's on it, in one of four looks; here it's drawn.
use super::*;

impl Ui {
    pub(super) fn show_home(self: &Rc<Self>, over: &Value) {
        let f = &self.files;
        if f.shown.borrow().1 == *over && f.home.first_child().is_some() {
            f.content.set_visible_child_name("home");
            return self.show_chosen();
        }
        f.shown.borrow_mut().1 = over.clone();
        while let Some(w) = f.home.first_child() {
            f.home.remove(&w);
        }
        let (page, none) = (&over["home"], vec![]);
        let of = |v: &Value, k: &str| v[k].as_array().unwrap_or(&none).clone();
        if page["files"] == 0 && of(over, "folders").is_empty() {
            f.nothing.set_icon_name(Some("document-send-symbolic"));
            f.nothing.set_title("No files yet");
            f.nothing.set_description(Some("Drop files here, or press Upload."));
            return f.content.set_visible_child_name("nothing");
        }
        if let Some(t) = page["title"].as_str() {
            let middle = page["layout"] == "search";
            let x = if middle { 0.5 } else { 0.0 };
            f.home.append(&gtk::Label::builder().label(t).xalign(x).css_classes(["title-1"]).margin_top(if middle { 48 } else { 18 }).build());
            if let Some(t) = page["status"].as_str() {
                f.home.append(&gtk::Label::builder().label(t).xalign(x).wrap(true).css_classes(["dim-label"]).margin_top(2).build());
            }
        }
        for p in of(page, "parts") {
            match p["is"].as_str().unwrap_or_default() {
                "folders" => self.home_folders(&text(&p, "title"), &of(&p, "folders")),
                "memories" => self.show_memories(&over["memories"]),
                "files" => self.home_files(&text(&p, "title"), &of(&p, "files")),
                "types" => self.home_types(&text(&p, "title"), &of(&p, "types")),
                "chips" => self.home_chips(&of(&p, "chips")),
                "search" => self.home_search(p["big"] == true),
                "actions" => self.home_actions(),
                "storage" => self.home_storage(&p),
                _ => {}
            }
        }
        f.content.set_visible_child_name("home");
        self.show_chosen();
    }

    /// Something to press that opens a file or folder, with its menu on a right click.
    fn home_button(self: &Rc<Self>, child: &gtk::Widget, e: Shared, class: &[&str]) -> gtk::FlowBoxChild {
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
    }

    fn home_folders(self: &Rc<Self>, title: &str, folders: &[Value]) {
        if folders.is_empty() {
            return;
        }
        self.files.home.append(&heading(title));
        let row = flow();
        for d in folders {
            let e = Entry::folder(d);
            let icon = gtk::Image::builder().icon_name("folder-symbolic").pixel_size(36).css_classes([format!("tint-{}", text(d, "colour").trim_start_matches('#'))]).build();
            let card = card(icon.upcast_ref(), &e.name, &format!("{} · {}", e.size, size(&d["bytes"])));
            row.append(&self.home_button(card.upcast_ref(), e, &["card"]));
        }
        self.files.home.append(&row);
    }

    fn home_files(self: &Rc<Self>, title: &str, files: &[Value]) {
        if files.is_empty() {
            return;
        }
        self.files.home.append(&heading(title));
        let row = flow();
        row.set_row_spacing(2);
        row.set_column_spacing(4);
        for d in files {
            let (e, tile) = (Entry::file(d), Tile::new());
            tile.set(&e);
            if let Some(why) = d["why"].as_str() { tile.say(why) }
            row.append(&self.home_button(tile.all.upcast_ref(), e, &["flat", "bare"]));
        }
        self.files.home.append(&row);
    }

    fn home_types(self: &Rc<Self>, title: &str, types: &[Value]) {
        self.files.home.append(&heading(title));
        let row = flow();
        row.set_max_children_per_line(4);
        for t in types {
            let (name, query) = (text(t, "name"), text(t, "query"));
            let badge = gtk::Label::builder().label(text(t, "badge")).css_classes(["badge".to_string(), format!("badge-{}", text(t, "colour").trim_start_matches('#'))]).build();
            let top = gtk::Box::builder().spacing(8).build();
            top.append(&badge);
            top.append(&crate::moves::relay());
            let b = gtk::Button::builder().child(&card(top.upcast_ref(), &name, &count(t["files"].as_u64().unwrap_or(0)))).css_classes(["card"]).build();
            b.update_property(&[gtk::accessible::Property::Label(&name)]);
            let ui = Rc::downgrade(self);
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.look_for(&query) });
            row.append(&gtk::FlowBoxChild::builder().child(&b).focusable(false).build());
        }
        self.files.home.append(&row);
    }

    fn home_chips(self: &Rc<Self>, chips: &[Value]) {
        let row = gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).row_spacing(8).column_spacing(8).min_children_per_line(2).max_children_per_line(3).build();
        for c in chips {
            let query = text(c, "query");
            let b = gtk::Button::builder().label(text(c, "label")).css_classes(["pill", "small-pill"]).build();
            let ui = Rc::downgrade(self);
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.look_for(&query) });
            row.append(&gtk::FlowBoxChild::builder().child(&b).focusable(false).build());
        }
        self.files.home.append(&adw::Clamp::builder().maximum_size(640).child(&row).margin_top(12).margin_bottom(12).build());
    }

    /// Looks like the search box, and opens it: that has the suggestions and filters.
    fn home_search(self: &Rc<Self>, big: bool) {
        let line = gtk::Box::builder().spacing(10).build();
        line.append(&gtk::Image::from_icon_name("system-search-symbolic"));
        line.append(&gtk::Label::builder().label("Search files, photos and text inside documents").ellipsize(gtk::pango::EllipsizeMode::End).build());
        let b = gtk::Button::builder().child(&line).css_classes(if big { ["search-look", "big"] } else { ["search-look", "small"] }).build();
        b.update_property(&[gtk::accessible::Property::Label("Search")]);
        let ui = Rc::downgrade(self);
        b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.look_for("") });
        self.files.home.append(&adw::Clamp::builder().maximum_size(if big { 640 } else { 1400 }).child(&b).margin_top(18).margin_bottom(6).build());
    }

    fn home_actions(self: &Rc<Self>) {
        let row = gtk::Box::builder().homogeneous(true).spacing(8).margin_top(18).margin_bottom(6).build();
        let all: [(&str, &str, fn(&Rc<Ui>)); 5] = [
            ("Upload", "document-send-symbolic", |ui| ui.pick(false)), ("New folder", "list-add-symbolic", |ui| ui.ask_new_folder()), ("Private vault", "system-lock-screen-symbolic", |ui| ui.go(Place::view("vault"))),
            ("Telegram chats", "user-available-symbolic", |ui| ui.go(Place::view("chats"))), ("Shared spaces", "system-users-symbolic", |ui| ui.go(Place::view("spaces"))),
        ];
        for (i, (name, icon, act)) in all.into_iter().enumerate() {
            let b = {
                let inside = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).build();
                let sign = gtk::Image::from_icon_name(icon);
                inside.append(&sign);
                if i == 0 { inside.append(&crate::moves::roll(name)) } else { inside.append(&gtk::Label::builder().label(name).ellipsize(gtk::pango::EllipsizeMode::End).build()) }
                let b = gtk::Button::builder().child(&inside).build();
                b.update_property(&[gtk::accessible::Property::Label(name)]);
                if i == 1 { crate::moves::plus(&b, &sign); b.connect_clicked(|b| crate::moves::pressed(b.upcast_ref())); }
                b
            };
            b.add_css_class(if i == 0 { "suggested-action" } else { "traced" });
            b.add_css_class("home-action");
            let ui = Rc::downgrade(self);
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { act(&ui) });
            row.append(&b);
        }
        self.files.home.append(&row);
    }

    /// Someone looks for this: like typing it into the search box.
    pub(super) fn look_for(self: &Rc<Self>, query: &str) {
        let f = &self.files;
        f.search.set_active(true);
        f.search_box.set_text(query);
        f.search_box.grab_focus();
        f.search_box.set_position(-1);
    }
}

fn flow() -> gtk::FlowBox {
    gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).homogeneous(true).row_spacing(12).column_spacing(12).min_children_per_line(2).max_children_per_line(8).build()
}
fn card(icon: &gtk::Widget, name: &str, about: &str) -> gtk::Box {
    let card = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).css_classes(["folder-card"]).build();
    icon.set_halign(gtk::Align::Start);
    icon.set_margin_bottom(6);
    card.append(icon);
    for (t, c) in [(name, ["heading"].as_slice()), (about, &["caption", "dim-label"])] {
        card.append(&gtk::Label::builder().label(t).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).width_chars(14).css_classes(c.to_vec()).build());
    }
    card
}

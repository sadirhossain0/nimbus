//! Everything there is to know about one file, and its earlier versions.
use super::*;

fn moment(ms: &Value) -> Option<String> {
    glib::DateTime::from_unix_local(ms.as_i64()? / 1000).and_then(|d| d.format("%e %B %Y, %H:%M")).ok().map(|d| d.trim().into())
}
fn length(s: u64) -> String {
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
}

impl Ui {
    pub(super) fn connect_details(self: &Rc<Self>) {
        self.action("details", |ui| if let ([f], true) = (&ui.files.chosen()[..], ui.files.listing()) { if !f.is_folder && !f.chat { ui.show_details(&f.id) } });
    }

    pub(super) fn show_details(self: &Rc<Self>, key: &str) {
        let (ui, key) = (self.clone(), key.to_string());
        glib::spawn_future_local(async move {
            match ask(json!({ "call": "details", "key": key })).await {
                Ok(d) => ui.details_window(&d),
                Err(p) => ui.trouble(p),
            }
        });
    }

    fn details_window(self: &Rc<Self>, d: &Value) {
        let e = Entry::file(d);
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).margin_start(18).margin_end(18).margin_top(6).margin_bottom(24).build();
        let picture = items::Preview::new(260, 180, 64);
        picture.set(&e);
        picture.all.set_halign(gtk::Align::Center);
        all.append(&picture.all);
        all.append(&gtk::Label::builder().label(&e.name).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).justify(gtk::Justification::Center).selectable(true).can_focus(false).css_classes(["title-3"]).build());

        let group = adw::PreferencesGroup::new();
        let row = |title: &str, words: &str| group.add(&adw::ActionRow::builder().title(title).subtitle(glib::markup_escape_text(words)).subtitle_selectable(true).css_classes(["property"]).build());
        let kind = gio::content_type_from_mime_type(&text(d, "mime")).map_or_else(|| text(d, "mime"), |t| gio::content_type_get_description(&t).into());
        row("Kind", &kind);
        row("Size", &e.size);
        if let (Some(w), Some(h)) = (d["width"].as_i64(), d["height"].as_i64()) {
            row("Dimensions", &format!("{w} × {h}"));
        }
        if let Some(s) = d["seconds"].as_u64().filter(|s| *s > 0) {
            row("Length", &length(s));
        }
        row("Folder", if e.vault { "Private vault" } else if e.folder == "/" { "My files" } else { e.folder.trim_start_matches('/') });
        if let Some(t) = moment(&d["taken"]) {
            row("Taken", &t);
        }
        row("Uploaded", &moment(&d["uploaded"]).unwrap_or_default());
        if let Some(t) = moment(&d["trashed"]) {
            row("Moved to the trash", &t);
        }
        if let Some(who) = d["who"].as_str() {
            row("People", who);
        }
        if !e.tags.is_empty() {
            row("Tags", &e.tags.iter().map(|t| format!("#{t}")).collect::<Vec<_>>().join(" "));
        }
        if let Some(n) = e.note.as_ref().filter(|n| !n.is_empty()) {
            row("Note", n);
        }
        if let Some(n) = d["parts"].as_u64().filter(|n| *n > 1) {
            let missing = d["missing"].as_u64().unwrap_or(0);
            row("Stored as", &if missing > 0 { format!("{n} parts, {missing} missing") } else { format!("{n} parts") });
        }
        if d["missing"].as_u64().unwrap_or(0) == 0 {
            group.add(&self.check_row(&e.id));
        }
        all.append(&group);

        let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&all).build()).build();
        view.add_top_bar(&adw::HeaderBar::builder().show_title(false).build());
        let window = adw::Dialog::builder().title("Details").content_width(420).content_height(620).child(&view).build();

        let older = d["versions"].as_array().cloned().unwrap_or_default();
        if !older.is_empty() {
            let list = adw::PreferencesGroup::builder().title("Earlier versions").description("Kept when a file is replaced by one with the same name. The ten newest stay.").build();
            for v in &older {
                let key = text(v, "key");
                let r = adw::ActionRow::builder().title(format!("Replaced {}", moment(&v["replaced"]).unwrap_or_default())).subtitle(size(&v["size"])).build();
                let button = |icon: &str, tip: &str, act: Box<dyn Fn(&Rc<Ui>)>| {
                    let b = gtk::Button::builder().icon_name(icon).tooltip_text(tip).valign(gtk::Align::Center).css_classes(["flat"]).build();
                    let (ui, w) = (Rc::downgrade(self), window.downgrade());
                    b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                        if let Some(w) = w.upgrade() { w.close(); }
                        act(&ui);
                    });
                    r.add_suffix(&b);
                };
                let old = e.version(&key);
                let x = old.clone();
                button("document-open-symbolic", "Open", Box::new(move |ui| ui.open(&x)));
                button("document-save-symbolic", "Save a copy…", Box::new(move |ui| ui.save_copy(&old)));
                let k = key.clone();
                button("edit-undo-symbolic", "Make it the current one", Box::new(move |ui| ui.change("Restoring", json!({ "call": "restoreVersion", "key": k }), Self::said("The earlier version is the current one again".into()))));
                button("user-trash-symbolic", "Delete for good…", Box::new(move |ui| {
                    let k = key.clone();
                    ui.sure("Delete this version?", "This deletes from Telegram and can't be undone.", "Delete for good", true, None, move |ui| { let k = k.clone(); ui.guard("Delete forever", move |ui| ui.change("Deleting", json!({ "call": "deleteVersion", "key": k }), Self::said("Version deleted".into()))) });
                }));
                list.add(&r);
            }
            all.append(&list);
        }
        window.present(Some(&self.window));
    }
}

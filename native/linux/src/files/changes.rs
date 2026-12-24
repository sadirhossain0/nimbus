//! Changing files: what's chosen, what can be done with it, and the small windows that ask first.
use super::*;

/// What a change says when it worked, and what takes it back.
pub(super) struct Done {
    words: String,
    undo: Option<Value>,
}
impl Done {
    pub fn said(words: String) -> Done {
        Done { words, undo: None }
    }
}

fn of(files: &[Shared]) -> String {
    if let [f] = files { format!("“{}”", f.name) } else { count(files.len() as u64) }
}
fn keys(files: &[Shared]) -> Vec<&str> {
    files.iter().map(|f| f.id.as_str()).collect()
}
fn place_name(p: &str) -> &str {
    p.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or("My files")
}

impl Files {
    pub(super) fn chosen(&self) -> Vec<Shared> {
        let set = self.selection.selection();
        (0..set.size() as u32).filter_map(|i| Entry::of(self.store.item(set.nth(i)))).collect()
    }
    fn chosen_files(&self) -> Vec<Shared> {
        self.chosen().into_iter().filter(|e| !e.is_folder).collect()
    }
    /// What was chosen stays chosen when the list is filled again.
    pub(super) fn choose_again(&self, before: &[Shared]) {
        if before.is_empty() {
            return;
        }
        let ids: std::collections::HashSet<&str> = before.iter().map(|e| e.id.as_str()).collect();
        for i in 0..self.store.n_items() {
            if Entry::of(self.store.item(i)).is_some_and(|e| ids.contains(e.id.as_str())) {
                self.selection.select_item(i, false);
            }
        }
    }
    /// What's on the page with the one that's opened: the list, or everything the first page shows.
    pub(super) fn around(&self) -> Vec<Shared> {
        if self.listing() {
            return (0..self.store.n_items()).filter_map(|i| Entry::of(self.store.item(i))).collect();
        }
        let shown = self.shown.borrow();
        let parts = shown.1["home"]["parts"].as_array().into_iter().flatten().filter(|p| p["is"] == "files");
        let mut all: Vec<Shared> = vec![];
        for e in parts.flat_map(|p| p["files"].as_array().into_iter().flatten()).map(Entry::file) {
            if !all.iter().any(|x| x.id == e.id) { all.push(e) }
        }
        all
    }
    /// Whether there are tiles or lines to choose from.
    pub(super) fn listing(&self) -> bool {
        self.content.visible_child_name().is_some_and(|n| n == "grid" || n == "lines")
    }
    pub(super) fn in_trash(&self) -> bool {
        self.place.borrow().view == "trash"
    }
}

impl Ui {
    pub(super) fn connect_changes(self: &Rc<Self>) {
        let f = &self.files;
        self.action("new-folder", |ui| if ui.showing_files() && ui.files.new_folder.is_visible() { ui.ask_new_folder() });
        self.action("rename", |ui| if ui.in_space() { ui.rename_shared(ui.files.chosen()) } else if ui.can_change() { ui.ask_rename(ui.files.chosen()) });
        self.action("trash", |ui| if ui.in_space() { ui.ask_remove_shared(ui.files.chosen_files()) } else if ui.can_change() { ui.trash(ui.files.chosen()) });
        self.action("favorite", |ui| if ui.can_change() { ui.favorite(ui.files.chosen_files()) });
        self.action("move", |ui| if ui.in_space() { ui.move_shared(ui.files.chosen_files()) } else if ui.can_change() { ui.ask_place(ui.files.chosen_files(), false) });
        self.action("copy-to", |ui| if ui.can_change() { ui.ask_place(ui.files.chosen_files(), true) });
        self.action("zip", |ui| if ui.can_change() { ui.ask_zip(ui.files.chosen_files()) });
        self.action("tags", |ui| if ui.can_change() { ui.ask_tags(ui.files.chosen_files()) });
        self.action("restore", |ui| ui.restore(ui.files.chosen_files()));
        self.action("delete-forever", |ui| ui.ask_delete_forever(Some(ui.files.chosen_files())));
        self.action("choose-none", |ui| { ui.files.selection.unselect_all(); });
        let ui = Rc::downgrade(self);
        f.trash_note.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.ask_delete_forever(None) });
        let ui = Rc::downgrade(self);
        f.selection.connect_selection_changed(move |_, _, _| if let Some(ui) = ui.upgrade() { ui.show_chosen() });
        // Not while typing: in a text these keys mean something else.
        // Before the side list sees them, which has a "choose all" of its own.
        let press = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, held| {
            let Some(ui) = ui.upgrade().filter(|ui| ui.showing_files() && !gtk::prelude::RootExt::focus(&ui.window).is_some_and(|w| w.is::<gtk::Text>() || w.ancestor(gtk::Popover::static_type()).is_some())) else { return glib::Propagation::Proceed };
            let held = held & (gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::ALT_MASK | gdk::ModifierType::SHIFT_MASK);
            if held == gdk::ModifierType::CONTROL_MASK && key == gdk::Key::a && ui.files.listing() {
                ui.files.selection.select_all();
                return glib::Propagation::Stop;
            }
            if held == gdk::ModifierType::CONTROL_MASK && key == gdk::Key::v && ui.showing_files() {
                ui.paste();
                return glib::Propagation::Stop;
            }
            let all = if held.is_empty() && ui.files.listing() { ui.files.chosen() } else { vec![] };
            let theirs = ui.files.place.borrow().chat().is_some();
            match key {
                _ if all.is_empty() || theirs && key != gdk::Key::Escape => return glib::Propagation::Proceed,
                gdk::Key::Delete if ui.in_space() => ui.ask_remove_shared(ui.files.chosen_files()),
                gdk::Key::F2 if ui.in_space() => ui.rename_shared(all),
                gdk::Key::Delete if ui.files.in_trash() => ui.ask_delete_forever(Some(all)),
                gdk::Key::Delete => ui.trash(all),
                gdk::Key::F2 if !ui.files.in_trash() => ui.ask_rename(all),
                gdk::Key::Escape => { ui.files.selection.unselect_all(); }
                _ => return glib::Propagation::Proceed,
            }
            glib::Propagation::Stop
        });
        f.all.add_controller(press);
    }
    /// Keys for changes mean the files, not a text being typed, and not something in the trash.
    fn can_change(&self) -> bool {
        self.showing_files() && self.files.listing() && !self.files.in_trash() && !self.in_space() && self.files.place.borrow().chat().is_none() && !self.files.chosen().is_empty()
    }

    /// The bar with what can be done, while anything is chosen.
    pub(super) fn show_chosen(self: &Rc<Self>) {
        let f = &self.files;
        let (all, files) = (f.chosen(), f.chosen_files());
        let visible = !all.is_empty() && f.listing();
        f.chosen_at.set_reveal_child(visible);
        if !visible {
            return;
        }
        let folders = all.len() - files.len();
        let mut words = vec![];
        if folders > 0 {
            words.push(if folders == 1 { "1 folder".to_string() } else { format!("{folders} folders") });
        }
        if !files.is_empty() {
            words.push(count(files.len() as u64));
        }
        f.chosen_words.set_label(&format!("{} chosen", words.join(", ")));
        while let Some(w) = f.chosen_acts.first_child() {
            f.chosen_acts.remove(&w);
        }
        let add = |icon: &str, tip: &str, action: &str| f.chosen_acts.append(&gtk::Button::builder().icon_name(icon).tooltip_text(tip).action_name(format!("win.{action}")).css_classes(["flat"]).build());
        if f.in_trash() {
            add("edit-undo-symbolic", "Restore", "restore");
            add("edit-delete-symbolic", "Delete for good", "delete-forever");
        } else if self.in_space() {
            if !files.is_empty() {
                add("document-save-symbolic", if files.len() == 1 { "Save a copy…" } else { "Save copies…" }, "save-all");
                add("edit-copy-symbolic", "Copy to my files…", "take");
                if folders == 0 && files.iter().all(|f| f.mine) {
                    add("go-jump-symbolic", "Move to…", "move");
                    if files.len() == 1 { add("document-edit-symbolic", "Rename (F2)", "rename") }
                }
                if files.iter().all(|f| f.can_remove) { add("user-trash-symbolic", "Delete (Delete)", "trash") }
            }
        } else if f.place.borrow().chat().is_some() {
            add("document-save-symbolic", if files.len() == 1 { "Save a copy…" } else { "Save copies…" }, "save-all");
            add("edit-copy-symbolic", "Copy to Nimbus…", "take");
        } else {
            if !files.is_empty() {
                let on = files.iter().all(|f| f.favorite);
                add(if on { "starred-symbolic" } else { "non-starred-symbolic" }, if on { "Remove from favorites" } else { "Add to favorites" }, "favorite");
                if !files[0].vault {
                add("go-jump-symbolic", "Move to…", "move");
                add("edit-copy-symbolic", "Copy to…", "copy-to");
                add("package-x-generic-symbolic", "Make a ZIP…", "zip");
                add("document-send-symbolic", "Send to a chat…", "send-to");
                add("system-users-symbolic", "Add to a space…", "space-add");
                }
                if files.len() > 1 { add("document-save-symbolic", "Save copies…", "save-all") }
                add("user-bookmarks-symbolic", if files.len() == 1 { "Tags and note…" } else { "Add tags…" }, "tags");
            }
            if folders == 0 || all.len() == 1 {
                add("document-edit-symbolic", "Rename (F2)", "rename");
            }
            let private = files.first().is_some_and(|f| f.vault);
            add(if private { "edit-delete-symbolic" } else { "user-trash-symbolic" }, if private { "Delete for good (Delete)" } else { "Move to trash (Delete)" }, "trash");
        }
        if let ([_], 0, None, false) = (&files[..], folders, f.place.borrow().chat(), self.in_space()) {
            add("help-about-symbolic", "Details (Alt+Enter)", "details");
        }
        add("window-close-symbolic", "Choose nothing", "choose-none");
    }

    /// Asks the engine for a change, and shows what's there after it: also after a problem half-way.
    pub(super) fn change(self: &Rc<Self>, title: &str, request: Value, done: impl FnOnce(&Rc<Ui>, &Value) -> Option<Done> + 'static) {
        self.change_boxed(title, request, Box::new(done));
    }
    #[allow(clippy::type_complexity)]
    fn change_boxed(self: &Rc<Self>, title: &str, mut request: Value, done: Box<dyn FnOnce(&Rc<Ui>, &Value) -> Option<Done>>) {
        let (ui, job) = (self.clone(), Job::new(&self.files, title));
        request["op"] = json!(job.op);
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            job.done(&ui.files);
            match r {
                Ok(a) => if let Some(d) = done(&ui, &a) {
                    ui.files.after_long(&d.words);
                    let t = adw::Toast::builder().title(glib::markup_escape_text(&d.words)).priority(adw::ToastPriority::High).build();
                    if let Some(undo) = d.undo {
                        t.set_button_label(Some("Undo"));
                        t.set_timeout(8);
                        let ui = Rc::downgrade(&ui);
                        t.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.change("Restoring", undo.clone(), |_, _| None) });
                    }
                    ui.files.all.add_toast(t);
                },
                Err(p) => ui.trouble(p),
            }
            ui.show(false);
            ui.follow_photos();
        });
    }
    pub(super) fn said(words: String) -> impl FnOnce(&Rc<Ui>, &Value) -> Option<Done> {
        move |_, _| Some(Done { words, undo: None })
    }

    pub(super) fn favorite(self: &Rc<Self>, files: Vec<Shared>) {
        if files.is_empty() {
            return;
        }
        let on = files.iter().any(|f| !f.favorite);
        self.change("Changing favorites", json!({ "call": "favorite", "keys": keys(&files), "on": on }), Self::said(if on { "Added to favorites" } else { "Removed from favorites" }.into()));
    }
    /// Copies on this computer, or none of them any more if they're all here.
    pub(super) fn keep_offline(self: &Rc<Self>, files: Vec<Shared>) {
        if files.is_empty() {
            return;
        }
        if files.iter().all(|f| f.offline) {
            let words = if files.len() == 1 { "Offline copy removed" } else { "Offline copies removed" };
            return self.change("Removing offline copies", json!({ "call": "dropOffline", "keys": keys(&files) }), Self::said(words.into()));
        }
        let words = format!("{} opens without internet now", of(&files));
        self.change("Saving for offline", json!({ "call": "keepOffline", "keys": keys(&files) }), Self::said(if files.len() == 1 { words } else { words.replace("opens", "open") }));
    }
    pub(super) fn restore(self: &Rc<Self>, files: Vec<Shared>) {
        if !files.is_empty() && self.files.in_trash() {
            self.change("Restoring", json!({ "call": "restore", "keys": keys(&files) }), Self::said(format!("{} restored", of(&files))));
        }
    }
    pub(super) fn trash(self: &Rc<Self>, all: Vec<Shared>) {
        let files: Vec<Shared> = all.iter().filter(|e| !e.is_folder).cloned().collect();
        for d in all.iter().filter(|e| e.is_folder) {
            self.ask_delete_folder(d);
        }
        if files.first().is_some_and(|f| f.vault) {
            return self.ask_delete_private(files);
        }
        if files.is_empty() {
            return;
        }
        let go = move |ui: &Rc<Ui>| {
            let files = files.clone();
            ui.guard(&format!("Delete {}", count(files.len() as u64)), move |ui| {
                let undo = json!({ "call": "restore", "keys": keys(&files) });
                let words = format!("{} moved to the trash", of(&files));
                ui.change("Moving to the trash", json!({ "call": "trash", "keys": keys(&files) }), move |_, _| Some(Done { words, undo: Some(undo) }));
            });
        };
        if !crate::lock::setting("confirmDelete") {
            return go(self);
        }
        let n = all.iter().filter(|e| !e.is_folder).count() as u64;
        let title = if let (1, Some(f)) = (n, all.iter().find(|e| !e.is_folder)) { format!("Move “{}” to the trash?", f.name) } else { format!("Move {} to the trash?", count(n)) };
        self.sure(&title, "You can put it back from the trash.", "Move to trash", true, None, go).set_default_response(Some("yes"));
    }

    // ---- windows that ask ----------------------------------------------------------------------

    /// `yes` runs when the button with `words` is pressed. Red: it takes something away.
    pub(super) fn sure(self: &Rc<Self>, title: &str, about: &str, words: &str, red: bool, child: Option<&gtk::Widget>, yes: impl Fn(&Rc<Ui>) + 'static) -> adw::AlertDialog {
        let d = adw::AlertDialog::builder().heading(title).body(about).close_response("no").default_response(if red { "no" } else { "yes" }).build();
        d.add_responses(&[("no", "Cancel"), ("yes", words)]);
        d.set_response_appearance("yes", if red { adw::ResponseAppearance::Destructive } else { adw::ResponseAppearance::Suggested });
        d.set_extra_child(child);
        let ui = Rc::downgrade(self);
        d.connect_response(Some("yes"), move |_, _| if let Some(ui) = ui.upgrade() { yes(&ui) });
        d.present(Some(&self.window));
        d
    }

    /// Asks for one name. The ending of a file's name isn't selected, so typing keeps it.
    pub(super) fn ask_name(self: &Rc<Self>, title: &str, now: &str, stem: usize, words: &str, then: impl Fn(&Rc<Ui>, &str) + 'static) {
        let e = gtk::Entry::builder().text(now).activates_default(true).build();
        e.update_property(&[gtk::accessible::Property::Label("Name")]);
        let field = e.clone();
        let d = self.sure(title, "", words, false, Some(e.upcast_ref()), move |ui| then(ui, field.text().trim()));
        let (was, dialog) = (now.to_string(), d.downgrade());
        let check = move |e: &gtk::Entry| if let Some(d) = dialog.upgrade() { let t = e.text(); d.set_response_enabled("yes", !t.trim().is_empty() && t.trim() != was) };
        check(&e);
        e.connect_changed(check);
        // After the window has given it the keyboard, which selects everything.
        let end = now[..stem].chars().count() as i32;
        glib::timeout_add_local_once(Duration::from_millis(60), move || { e.grab_focus(); e.select_region(0, end); });
    }

    pub(super) fn ask_new_folder(self: &Rc<Self>) {
        let inside = self.files.place.borrow().folder.clone();
        self.ask_name("New folder", "", 0, "Create", move |ui, name| {
            ui.change("Making a folder", json!({ "call": "newFolder", "folder": inside, "name": name }), Self::said(format!("“{name}” made")));
        });
    }

    pub(super) fn ask_rename(self: &Rc<Self>, all: Vec<Shared>) {
        match &all[..] {
            [d] if d.is_folder => self.ask_rename_folder(d),
            [f] => {
                let (id, stem) = (f.id.clone(), f.name.rfind('.').filter(|i| *i > 0).unwrap_or(f.name.len()));
                self.ask_name("Rename", &f.name, stem, "Rename", move |ui, name| {
                    let request = json!({ "call": "rename", "key": id, "name": name });
                    ui.guard("Rename file", move |ui| ui.change("Renaming", request, |_, _| None));
                });
            }
            _ if all.iter().all(|e| !e.is_folder) => self.ask_rename_many(all),
            _ => {}
        }
    }
    pub(super) fn ask_rename_folder(self: &Rc<Self>, d: &Shared) {
        let path = d.id.clone();
        self.ask_name("Rename folder", &d.name, d.name.len(), "Rename", move |ui, name| {
            let (from, request) = (path.clone(), json!({ "call": "renameFolder", "path": path, "name": name }));
            ui.guard("Rename folder", move |ui| ui.change("Renaming", request, move |ui, a| {
                let to = text(a, "path");
                ui.moved(&from, Some(&to));
                None
            }));
        });
    }
    pub(super) fn ask_delete_folder(self: &Rc<Self>, d: &Shared) {
        let (path, name) = (d.id.clone(), d.name.clone());
        self.sure(&format!("Delete “{}”?", d.name), "Everything in it goes to the trash.", "Delete", true, None, move |ui| {
            let (from, words) = (path.clone(), format!("“{name}” moved to the trash"));
            ui.guard("Delete folder", move |ui| ui.change("Moving to the trash", json!({ "call": "deleteFolder", "path": from }), move |ui, a| {
                ui.moved(&from, None);
                Some(Done { words, undo: Some(json!({ "call": "restore", "keys": a["keys"], "folders": a["folders"] })) })
            }));
        });
    }
    /// A folder has another name, or is gone: so do the places that were in it.
    fn moved(self: &Rc<Self>, from: &str, to: Option<&str>) {
        let inside = |p: &Place| p.folder == from || p.folder.strip_prefix(from).is_some_and(|r| r.starts_with('/'));
        let f = &self.files;
        match to {
            Some(to) => {
                for p in f.before.borrow_mut().iter_mut().chain([&mut *f.place.borrow_mut()]) {
                    if inside(p) {
                        p.folder = format!("{to}{}", &p.folder[from.len()..]);
                    }
                }
            }
            None => {
                f.before.borrow_mut().retain(|p| !inside(p));
                if inside(&f.place.borrow().clone()) {
                    let up = from.rsplit_once('/').map_or("", |x| x.0);
                    *f.place.borrow_mut() = if up.is_empty() { Place::view("home") } else { Place::folder(up) };
                }
            }
        }
        self.title();
    }

    pub(super) fn ask_delete_forever(self: &Rc<Self>, files: Option<Vec<Shared>>) {
        if files.as_ref().is_some_and(|f| f.is_empty()) || !self.files.in_trash() {
            return;
        }
        let title = files.as_ref().map_or("Empty the trash?".into(), |f| format!("Delete {} for good?", of(f)));
        self.sure(&title, "This deletes from Telegram and can't be undone.", if files.is_none() { "Empty trash" } else { "Delete for good" }, true, None, move |ui| {
            let request = json!({ "call": "deleteForever", "keys": files.as_ref().map(|f| keys(f)) });
            ui.guard(if files.is_none() { "Empty trash" } else { "Delete forever" }, move |ui| ui.change("Deleting", request, Self::said("Deleted for good".into())));
        });
    }

    pub(super) fn ask_tags(self: &Rc<Self>, files: Vec<Shared>) {
        if files.is_empty() {
            return;
        }
        let one = files.len() == 1;
        let group = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).build();
        let tags = gtk::Entry::builder().placeholder_text("college receipts…").activates_default(true).build();
        tags.update_property(&[gtk::accessible::Property::Label("Tags")]);
        let label = |t: &str| gtk::Label::builder().label(t).xalign(0.0).css_classes(["caption-heading"]).margin_top(6).build();
        group.append(&label("Tags, with a space between"));
        group.append(&tags);
        // Ones used before: a click adds them.
        let known = self.files.shown.borrow().0["tags"].as_array().cloned().unwrap_or_default();
        let had: &[String] = if one { &files[0].tags } else { &[] };
        let row = gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).max_children_per_line(4).column_spacing(4).row_spacing(4).build();
        for t in known.iter().filter_map(Value::as_str).filter(|t| !had.iter().any(|h| h == t)).take(12) {
            let b = gtk::Button::builder().label(format!("#{t}")).css_classes(["pill", "small-pill"]).build();
            let (e, t) = (tags.clone(), t.to_string());
            b.connect_clicked(move |b| {
                let now = e.text();
                e.set_text(&format!("{now}{}{t} ", if now.is_empty() || now.ends_with(' ') { "" } else { " " }));
                b.set_sensitive(false);
            });
            row.append(&b);
        }
        if row.first_child().is_some() {
            group.append(&row);
        }
        let note = gtk::TextView::builder().wrap_mode(gtk::WrapMode::WordChar).top_margin(8).bottom_margin(8).left_margin(8).right_margin(8).accepts_tab(false).build();
        if one {
            tags.set_text(&files[0].tags.join(" "));
            note.buffer().set_text(files[0].note.as_deref().unwrap_or(""));
            note.update_property(&[gtk::accessible::Property::Label("Note")]);
            group.append(&label("Note"));
            group.append(&gtk::ScrolledWindow::builder().child(&note).min_content_height(90).css_classes(["card"]).build());
        }
        let title = if one { "Tags and note".to_string() } else { format!("Add tags to {}", count(files.len() as u64)) };
        let field = tags.clone();
        self.sure(&title, "", "Save", false, Some(group.upcast_ref()), move |ui| {
            let list: Vec<String> = field.text().split([' ', ',']).map(|t| t.trim_start_matches('#')).filter(|t| !t.is_empty()).map(Into::into).collect();
            let b = note.buffer();
            let words = one.then(|| b.text(&b.start_iter(), &b.end_iter(), false).to_string());
            ui.change("Saving", json!({ "call": "tag", "keys": keys(&files), "tags": list, "note": words }), |_, _| None);
        });
        glib::timeout_add_local_once(Duration::from_millis(60), move || { tags.grab_focus(); tags.set_position(-1); });
    }

    pub(super) fn ask_place(self: &Rc<Self>, files: Vec<Shared>, copy: bool) {
        if files.is_empty() {
            return;
        }
        let from = files.iter().all(|f| f.folder == files[0].folder).then(|| files[0].folder.clone());
        // From different folders of a shared space: that space's are shown all the same.
        let from = from.map(|f| (f, copy)).or_else(|| files[0].folder.starts_with("/space:").then(|| (files[0].folder.split('/').take(2).collect::<Vec<_>>().join("/"), true)));
        let title = format!("{} {}", if copy { "Copy" } else { "Move" }, of(&files));
        self.pick_folder(&title, if copy { "Copy" } else { "Move" }, from, move |ui, to| {
            let words = format!("{} {} to {}", of(&files), if copy { "copied" } else { "moved" }, if to.starts_with("/space:") { ui.space_title(&Place::folder(to)).0 } else { place_name(to).into() });
            ui.change(if copy { "Copying" } else { "Moving" }, json!({ "call": if copy { "copy" } else { "move" }, "keys": keys(&files), "folder": to }), Self::said(words));
        });
    }
    /// Every folder, each a little further in than the one it's in. `from`: where new folders go at first, and whether that one can be picked too.
    pub(crate) fn pick_folder(self: &Rc<Self>, title: &str, words: &str, from: Option<(String, bool)>, then: impl Fn(&Rc<Ui>, &str) + 'static) {
        let (ui, title, words) = (self.clone(), title.to_string(), words.to_string());
        // In a shared space, that one's.
        let space = from.as_ref().map(|f| f.0.clone()).filter(|p| p.starts_with("/space:"));
        let top = space.as_ref().map_or("My files".into(), |p| self.space_title(&Place::folder(&p.split('/').take(2).collect::<Vec<_>>().join("/"))).0);
        glib::spawn_future_local(async move {
            let all = match ask(json!({ "call": "folders", "space": space })).await {
                Ok(a) => a.as_array().cloned().unwrap_or_default().iter().filter_map(|p| p.as_str().map(String::from)).collect::<Vec<_>>(),
                Err(p) => return ui.trouble(p),
            };
            let list = gtk::ListBox::builder().css_classes(["navigation-sidebar"]).build();
            for p in &all {
                let (root, base) = if space.is_some() { (p.matches('/').count() == 1, 1) } else { (p == "/", 0) };
                let depth = if root { 0 } else { p.matches('/').count() as i32 - base };
                let row = gtk::Box::builder().spacing(10).margin_start(depth * 18).build();
                row.append(&gtk::Image::from_icon_name(if root { "user-home-symbolic" } else { "folder-symbolic" }));
                row.append(&gtk::Label::builder().label(if root { &top } else { place_name(p) }).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).build());
                let here = from.as_ref().is_some_and(|f| !f.1 && f.0 == *p);
                list.append(&gtk::ListBoxRow::builder().child(&row).sensitive(!here).selectable(!here).build());
            }
            let go = gtk::Button::builder().label(words).css_classes(["suggested-action"]).sensitive(false).build();
            let new = gtk::Button::builder().icon_name("folder-new-symbolic").tooltip_text("New folder").build();
            let bar = adw::HeaderBar::builder().show_end_title_buttons(true).build();
            bar.pack_start(&new);
            bar.pack_end(&go);
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&list).build()).build();
            view.add_top_bar(&bar);
            let d = adw::Dialog::builder().title(title).content_width(400).content_height(480).child(&view).build();
            let b = go.clone();
            list.connect_selected_rows_changed(move |l| b.set_sensitive(l.selected_row().is_some()));
            let put = {
                let (ui, d) = (ui.clone(), d.downgrade());
                Rc::new(move |to: &str| {
                    if let Some(d) = d.upgrade() { d.close(); }
                    then(&ui, to);
                })
            };
            let (l, folders, act) = (list.clone(), all.clone(), put.clone());
            go.connect_clicked(move |_| if let Some(p) = l.selected_row().and_then(|r| folders.get(r.index() as usize)) { act(p) });
            let (folders, act) = (all.clone(), put.clone());
            list.set_activate_on_single_click(false);
            list.connect_row_activated(move |_, r| if let Some(p) = folders.get(r.index() as usize) { act(p) });
            let (l, me) = (list.clone(), ui.clone());
            new.connect_clicked(move |_| {
                let inside = l.selected_row().and_then(|r| all.get(r.index() as usize).cloned()).or(from.as_ref().map(|f| f.0.clone())).unwrap_or("/".into());
                let put = put.clone();
                me.ask_name(&format!("New folder in {}", if inside.starts_with("/space:") { me.space_title(&Place::folder(&inside)).0 } else { place_name(&inside).into() }), "", 0, "Create", move |ui, name| {
                    let put = put.clone();
                    ui.change("Making a folder", json!({ "call": "newFolder", "folder": inside, "name": name }), move |_, a| { put(&text(a, "path")); None });
                });
            });
            // So that the arrow keys go through the folders at once.
            d.set_focus((0..).map_while(|i| list.row_at_index(i)).find(|r| r.is_sensitive()).as_ref());
            d.present(Some(&ui.window));
        });
    }

    fn ask_rename_many(self: &Rc<Self>, files: Vec<Shared>) {
        let row = |t: &str| adw::EntryRow::builder().title(t).build();
        let kinds = gtk::StringList::new(&["Name and number", "Replace text", "Add before the name", "Add after the name"]);
        let kind = adw::ComboRow::builder().title("How").model(&kinds).build();
        let (first, with, start) = (row("Name"), row("Replace with"), adw::SpinRow::with_range(0.0, 999_999.0, 1.0));
        start.set_title("Start at");
        start.set_value(1.0);
        let group = adw::PreferencesGroup::new();
        for w in [kind.upcast_ref::<gtk::Widget>(), first.upcast_ref(), with.upcast_ref(), start.upcast_ref()] {
            group.add(w);
        }
        let plan = gtk::Label::builder().xalign(0.0).wrap(true).css_classes(["caption"]).margin_top(12).build();
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).width_request(360).build();
        all.append(&group);
        all.append(&plan);
        let how = {
            let (kind, first, with, start) = (kind.clone(), first.clone(), with.clone(), start.clone());
            move || match kind.selected() {
                0 => json!({ "mode": "number", "text": first.text().as_str(), "start": start.value() as u32 }),
                1 => json!({ "mode": "replace", "find": first.text().as_str(), "with": with.text().as_str() }),
                n => json!({ "mode": "add", "text": first.text().as_str(), "before": n == 2 }),
            }
        };
        let files = Rc::new(files);
        let (them, choice) = (files.clone(), how.clone());
        let d = self.sure(&format!("Rename {}", count(files.len() as u64)), "", "Rename", false, Some(all.upcast_ref()), move |ui| {
            let (request, n) = (json!({ "call": "renameMany", "keys": keys(&them), "how": choice(), "go": true }), them.len() as u64);
            ui.guard("Rename files", move |ui| ui.change("Renaming", request, Self::said(format!("{} renamed", count(n)))));
        });
        let turn = Rc::new(Cell::new(0));
        let update = {
            let (kind, first, with, start, d) = (kind.clone(), first.clone(), with.clone(), start.clone(), d.downgrade());
            Rc::new(move || {
                with.set_visible(kind.selected() == 1);
                start.set_visible(kind.selected() == 0);
                first.set_title(match kind.selected() { 0 => "Name", 1 => "Find", _ => "Text to add" });
                let mine = turn.get() + 1;
                turn.set(mine);
                let (turn, d, plan, request) = (turn.clone(), d.clone(), plan.clone(), json!({ "call": "renameMany", "keys": keys(&files), "how": how() }));
                glib::spawn_future_local(async move {
                    let r = ask(request).await;
                    let (Some(d), Ok(a)) = (d.upgrade(), r) else { return };
                    if turn.get() != mine {
                        return;
                    }
                    let none = vec![];
                    let names = a["names"].as_array().unwrap_or(&none);
                    let mut lines: Vec<String> = names.iter().take(4).map(|n| format!("{}  →  {}", text(n, "from"), text(n, "to"))).collect();
                    if names.len() > 4 {
                        lines.push(format!("and {} more", names.len() - 4));
                    }
                    let problem = a["problem"].as_str();
                    plan.set_label(problem.unwrap_or(&lines.join("\n")));
                    if problem.is_some() { plan.add_css_class("error") } else { plan.remove_css_class("error") }
                    d.set_response_enabled("yes", problem.is_none() && a["changes"].as_u64().unwrap_or(0) > 0);
                });
            })
        };
        update();
        let u = update.clone();
        kind.connect_selected_notify(move |_| u());
        for e in [&first, &with] {
            let u = update.clone();
            e.connect_changed(move |_| u());
        }
        start.connect_value_notify(move |_| update());
        first.grab_focus();
    }
}

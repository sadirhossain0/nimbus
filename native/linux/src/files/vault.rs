//! The private vault: its page while it's shut, making and opening it, and locking it again. The engine does the encrypting.
use super::*;

pub(super) struct Door {
    pub all: gtk::Stack,
    word: adw::PasswordEntryRow,
    wrong: gtk::Label,
    go: gtk::Button,
    key: gtk::Button,
    make: gtk::Button,
}
impl Door {
    pub fn new() -> Door {
        let make = gtk::Button::builder().label("Set up vault").css_classes(["pill", "suggested-action"]).halign(gtk::Align::Center).build();
        let points = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).halign(gtk::Align::Center).margin_bottom(24).build();
        for (icon, words) in [("security-high-symbolic", "Encrypted on this computer before anything is uploaded"), ("system-lock-screen-symbolic", "Not even Telegram can see the names or what's inside"),
            ("dialog-password-symbolic", "Opens with a password only you know"), ("dialog-warning-symbolic", "Without the password or the recovery key, nobody can open it")] {
            let row = gtk::Box::builder().spacing(12).build();
            row.append(&gtk::Image::builder().icon_name(icon).css_classes(["accent"]).build());
            row.append(&gtk::Label::builder().label(words).wrap(true).max_width_chars(48).xalign(0.0).build());
            points.append(&row);
        }
        let first = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
        first.append(&points);
        first.append(&make);

        let word = adw::PasswordEntryRow::builder().title("Vault password").build();
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        form.append(&word);
        let wrong = gtk::Label::builder().wrap(true).css_classes(["error"]).visible(false).build();
        let go = gtk::Button::builder().label("Unlock").css_classes(["pill", "suggested-action"]).halign(gtk::Align::Center).build();
        let key = gtk::Button::builder().label("Forgot password? Use recovery key").css_classes(["flat"]).halign(gtk::Align::Center).build();
        let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).build();
        for w in [form.upcast_ref::<gtk::Widget>(), wrong.upcast_ref(), go.upcast_ref(), key.upcast_ref()] {
            column.append(w);
        }
        let all = gtk::Stack::new();
        let page = |title: &str, about: &str, child: &gtk::Box| adw::StatusPage::builder().icon_name("system-lock-screen-symbolic").title(title).description(about).child(&adw::Clamp::builder().maximum_size(420).child(child).build()).build();
        all.add_named(&page("Your private vault", "A locked space for files only you can open.", &first), Some("none"));
        all.add_named(&page("Vault is locked", "Enter your vault password to see your private files.", &column), Some("locked"));
        Door { all, word, wrong, go, key, make }
    }
    pub fn forget(&self) {
        self.word.set_text("");
        self.wrong.set_visible(false);
    }
    fn say(&self, wrong: &str) {
        self.wrong.set_label(wrong);
        self.wrong.set_visible(!wrong.is_empty());
    }
    fn busy(&self, on: bool) {
        self.word.set_sensitive(!on);
        self.go.set_sensitive(!on);
        self.key.set_sensitive(!on);
        self.go.set_label(if on { "Opening…" } else { "Unlock" });
    }
}

impl Files {
    pub(super) fn in_vault(&self) -> bool {
        self.place.borrow().view == "vault"
    }
    pub fn vault_open(&self) -> bool {
        self.shown.borrow().0["vault"] == "open"
    }
}

fn long_enough(t: &[String]) -> bool {
    t[0].chars().count() >= 8 && t[0] == t[1]
}

impl Ui {
    pub(super) fn connect_vault(self: &Rc<Self>) {
        let d = &self.files.door;
        self.on(&d.make, |ui| ui.make_vault());
        self.on(&d.go, |ui| ui.open_vault());
        self.on(&d.key, |ui| ui.open_with_key());
        self.on(&self.files.lock, |ui| ui.lock_vault());
        let ui = Rc::downgrade(self);
        d.word.connect_entry_activated(move |_| if let Some(ui) = ui.upgrade() { ui.open_vault() });
        // Out of sight for a minute, and it's locked.
        let (ui, turn) = (Rc::downgrade(self), Rc::new(Cell::new(0)));
        let away = Rc::new(move |w: &adw::ApplicationWindow| {
            let mine = turn.get() + 1;
            turn.set(mine);
            if !w.is_suspended() && w.is_visible() {
                return;
            }
            let (ui, turn) = (ui.clone(), turn.clone());
            glib::timeout_add_local_once(Duration::from_secs(60), move || if let Some(ui) = ui.upgrade().filter(|ui| turn.get() == mine && ui.files.vault_open()) { ui.lock_vault() });
        });
        let a = away.clone();
        self.window.connect_suspended_notify(move |w| a(w));
        // Closed, while the app goes on.
        self.window.connect_visible_notify(move |w| away(w));
    }

    /// What's there while the vault isn't open.
    pub(super) fn show_door(&self, state: &str) {
        let f = &self.files;
        f.store.remove_all();
        f.door.all.set_visible_child_name(if state == "none" { "none" } else { "locked" });
        f.content.set_visible_child_name("vault");
        if state == "none" { f.door.make.grab_focus(); } else if f.door.word.is_sensitive() { f.door.word.grab_focus(); }
    }

    fn open_vault(self: &Rc<Self>) {
        let word = self.files.door.word.text().to_string();
        if !word.is_empty() && self.files.door.go.is_sensitive() {
            self.unlock(json!({ "call": "vaultOpen", "password": word }), false);
        }
    }
    fn unlock(self: &Rc<Self>, request: Value, by_key: bool) {
        let ui = self.clone();
        ui.files.door.busy(true);
        ui.files.door.say("");
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            let d = &ui.files.door;
            d.busy(false);
            match r {
                Ok(_) => {
                    d.forget();
                    ui.show(true);
                    ui.look_for_unfinished();
                    if by_key {
                        ui.new_vault_password("Choose a new vault password", "You opened the vault with the recovery key. The recovery key stays the same.");
                    }
                }
                Err(p) if p.code == "VAULT_WRONG" => {
                    d.say(if by_key { "That recovery key doesn't open this vault." } else { "Wrong password" });
                    d.word.grab_focus();
                    d.word.select_region(0, -1);
                }
                Err(p) => ui.trouble(p),
            }
        });
    }
    fn open_with_key(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let Some(t) = ui.ask_secret("Use your recovery key", "The key you saved when you set up the vault.", &["Recovery key"], "Open vault", |t| !t[0].trim().is_empty()).await else { return };
            ui.unlock(json!({ "call": "vaultOpen", "code": t[0].trim() }), true);
        });
    }

    fn make_vault(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let Some(t) = ui.ask_secret("Choose a vault password", "At least 8 characters. Use something you don't use anywhere else.", &["Password", "Password again"], "Set up vault", long_enough).await else { return };
            let job = Job::new(&ui.files, "Setting up your vault");
            ui.files.door.make.set_sensitive(false);
            let r = ask(json!({ "call": "vaultCreate", "password": t[0] })).await;
            ui.files.door.make.set_sensitive(true);
            job.done(&ui.files);
            match r {
                Ok(a) => ui.show_recovery_key(&text(&a, "code")),
                Err(p) => ui.trouble(p),
            }
            ui.show(true);
        });
    }
    /// It's shown this one time, so the window stays until the person says it's saved.
    fn show_recovery_key(self: &Rc<Self>, code: &str) {
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).build();
        all.append(&gtk::Label::builder().label(code).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).justify(gtk::Justification::Center).selectable(true).css_classes(["monospace", "card", "recovery"]).build());
        let copy = gtk::Button::builder().label("Copy").halign(gtk::Align::Center).build();
        let (clipboard, c) = (self.window.clipboard(), code.to_string());
        copy.connect_clicked(move |b| { clipboard.set_text(&c); b.set_label("Copied") });
        all.append(&copy);
        let saved = gtk::CheckButton::builder().label("I saved my recovery key somewhere safe").build();
        all.append(&saved);
        let d = adw::AlertDialog::builder().heading("Save your recovery key").body("If you forget the password, this key is the only other way in. Nimbus can't show it again.").extra_child(&all).close_response("yes").can_close(false).build();
        d.add_responses(&[("yes", "Done")]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        d.set_response_enabled("yes", false);
        let w = d.downgrade();
        saved.connect_toggled(move |c| if let Some(d) = w.upgrade() {
            d.set_response_enabled("yes", c.is_active());
            d.set_can_close(c.is_active());
        });
        d.present(Some(&self.window));
        saved.grab_focus();
    }
    pub fn new_vault_password(self: &Rc<Self>, title: &'static str, about: &'static str) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let Some(t) = ui.ask_secret(title, about, &["New password", "New password again"], "Save", long_enough).await else { return };
            match ask(json!({ "call": "vaultPassword", "password": t[0] })).await {
                Ok(_) => ui.files.toast("Vault password changed"),
                Err(p) => ui.trouble(p),
            }
        });
    }

    /// Nothing from the vault stays on screen, or on this computer's disk.
    pub fn lock_vault(self: &Rc<Self>) {
        let f = &self.files;
        if f.in_vault() {
            while let Some(d) = self.window.visible_dialog() {
                // The recovery key is shown once: saving it somewhere can well take longer than a minute.
                if !d.can_close() { break }
                d.force_close();
            }
            f.search.set_active(false);
        }
        let private = |e: Option<Shared>| e.is_some_and(|e| e.vault);
        if private(f.photo.now()) {
            if f.over.visible_child_name().as_deref() == Some("edit") { f.over.set_visible_child_name("photo") }
            self.close_photo();
            f.photo.forget();
        }
        if private(f.film.now()) {
            self.close_film();
        }
        if private(f.music.now()) {
            f.music.forget();
        }
        items::forget_pictures();
        let ui = self.clone();
        glib::spawn_future_local(async move {
            if let Err(p) = simple("vaultLock").await {
                ui.trouble(p);
            }
            ui.show(true);
        });
    }

    pub(super) fn ask_delete_private(self: &Rc<Self>, files: Vec<Shared>) {
        let what = if let [f] = &files[..] { format!("“{}”", f.name) } else { count(files.len() as u64) };
        self.sure(&format!("Delete {what} for good?"), "The vault has no trash. This deletes from Telegram and can't be undone.", "Delete for good", true, None, move |ui| {
            let keys: Vec<String> = files.iter().map(|f| f.id.clone()).collect();
            ui.guard("Delete forever", move |ui| ui.change("Deleting", json!({ "call": "vaultDelete", "keys": keys }), Self::said("Deleted for good".into())));
        });
    }
}

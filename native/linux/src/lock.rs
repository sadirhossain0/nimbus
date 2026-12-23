//! The PIN: asking for it when Nimbus opens and before things that can't easily be taken back, choosing one, and its settings.
use crate::engine::{ask, now, Problem};
use crate::window::Ui;
use adw::prelude::*;
use gtk::glib;
use serde_json::{json, Value};
use std::rc::Rc;
use std::time::Duration;

pub fn setting(name: &str) -> bool {
    now(json!({ "call": "settings" })).is_ok_and(|s| s[name] == true)
}
fn digits(t: &str) -> bool {
    (4..=8).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit())
}

/// The page in front of the files.
pub struct Gate {
    pub all: adw::ToolbarView,
    pin: adw::PasswordEntryRow,
    wrong: gtk::Label,
    go: gtk::Button,
    out: gtk::Button,
    /// Whether there was a list from last time, for when it opens.
    known: std::cell::Cell<bool>,
}
impl Gate {
    pub fn new() -> Gate {
        let pin = adw::PasswordEntryRow::builder().title("PIN").input_purpose(gtk::InputPurpose::Pin).build();
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        form.append(&pin);
        let wrong = gtk::Label::builder().wrap(true).css_classes(["error"]).visible(false).build();
        let go = gtk::Button::builder().label("Unlock").css_classes(["pill", "suggested-action"]).halign(gtk::Align::Center).build();
        let out = gtk::Button::builder().label("Forgot your PIN? Sign out").css_classes(["flat"]).halign(gtk::Align::Center).build();
        let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).build();
        for w in [form.upcast_ref::<gtk::Widget>(), wrong.upcast_ref(), go.upcast_ref(), out.upcast_ref()] {
            column.append(w);
        }
        let page = adw::StatusPage::builder().icon_name("system-lock-screen-symbolic").title("Nimbus is locked").description("Enter your PIN to open it.").child(&adw::Clamp::builder().maximum_size(320).child(&column).build()).build();
        let all = adw::ToolbarView::builder().content(&page).build();
        all.add_top_bar(&adw::HeaderBar::builder().show_title(false).build());
        Gate { all, pin, wrong, go, out, known: Default::default() }
    }
}

impl Ui {
    pub fn connect_lock(self: &Rc<Self>) {
        self.on(&self.gate.go, |ui| ui.try_pin());
        self.on(&self.gate.out, |ui| ui.sign_out_window());
        let ui = Rc::downgrade(self);
        self.gate.pin.connect_entry_activated(move |_| if let Some(ui) = ui.upgrade() { ui.try_pin() });
    }
    /// Shows the files, or first asks for the PIN.
    pub fn open_or_lock(self: &Rc<Self>, known: bool) {
        if !(setting("pin") && setting("lockOnOpen")) {
            return self.enter(known);
        }
        self.gate.known.set(known);
        self.gate.pin.set_text("");
        self.gate.wrong.set_visible(false);
        self.window.set_title(Some("Nimbus is locked"));
        self.pages.set_visible_child_name("locked");
        self.gate.pin.grab_focus();
    }
    fn try_pin(self: &Rc<Self>) {
        let (ui, pin) = (self.clone(), self.gate.pin.text().to_string());
        if pin.is_empty() || !self.gate.go.is_sensitive() {
            return;
        }
        glib::spawn_future_local(async move {
            ui.gate.go.set_sensitive(false);
            let r = ask(json!({ "call": "pinCheck", "pin": pin })).await;
            ui.gate.go.set_sensitive(true);
            ui.gate.pin.set_text("");
            match r {
                Ok(_) => ui.enter(ui.gate.known.get()),
                Err(p) => {
                    ui.gate.wrong.set_label(&p.text);
                    ui.gate.wrong.set_visible(true);
                    ui.gate.pin.grab_focus();
                }
            }
        });
    }

    /// A window with password fields. `fits` says when the button can be pressed.
    pub async fn ask_secret(self: &Rc<Self>, title: &str, about: &str, fields: &[&str], words: &str, fits: impl Fn(&[String]) -> bool + 'static) -> Option<Vec<String>> {
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).width_request(320).build();
        let rows: Rc<Vec<adw::PasswordEntryRow>> = Rc::new(fields.iter().map(|f| adw::PasswordEntryRow::builder().title(*f).build()).collect());
        let d = adw::AlertDialog::builder().heading(title).body(about).close_response("no").default_response("yes").extra_child(&form).build();
        d.add_responses(&[("no", "Cancel"), ("yes", words)]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        d.set_response_enabled("yes", false);
        let read = |rows: &[adw::PasswordEntryRow]| rows.iter().map(|r| r.text().to_string()).collect::<Vec<_>>();
        let fits = Rc::new(fits);
        for r in rows.iter() {
            form.append(r);
            let (all, d, fits) = (Rc::downgrade(&rows), d.downgrade(), fits.clone());
            r.connect_changed(move |_| if let (Some(all), Some(d)) = (all.upgrade(), d.upgrade()) { d.set_response_enabled("yes", fits(&read(&all))) });
        }
        // Enter goes on to the next field, and from the last one it's the button.
        for two in rows.windows(2) {
            let next = two[1].downgrade();
            two[0].connect_entry_activated(move |_| if let Some(n) = next.upgrade() { n.grab_focus(); });
        }
        rows[rows.len() - 1].set_activates_default(true);
        let first = rows[0].clone();
        glib::timeout_add_local_once(Duration::from_millis(60), move || { first.grab_focus(); });
        (d.choose_future(&self.window).await == "yes").then(|| read(&rows))
    }
    /// Until it's right, or the person gives up.
    async fn ask_pin(self: &Rc<Self>, why: &str) -> bool {
        let mut about = why.to_string();
        loop {
            let Some(t) = self.ask_secret("Enter your PIN", &about, &["PIN"], "OK", |t| !t[0].is_empty()).await else { return false };
            match ask(json!({ "call": "pinCheck", "pin": t[0] })).await {
                Ok(_) => return true,
                Err(p) => about = p.text,
            }
        }
    }
    /// Does it, after the PIN if the person wanted to be asked for that.
    pub fn guard(self: &Rc<Self>, why: &str, then: impl FnOnce(&Rc<Ui>) + 'static) {
        if !(setting("pin") && setting("protect")) {
            return then(self);
        }
        let (ui, why) = (self.clone(), why.to_string());
        glib::spawn_future_local(async move { if ui.ask_pin(&why).await { then(&ui) } });
    }

    // ---- settings ------------------------------------------------------------------------------

    pub fn protection(self: &Rc<Self>, g: &adw::PreferencesGroup, s: &Value) {
        g.set_description(Some("The PIN protects this app on this computer. Your files are still visible in Telegram itself."));
        let button = |words: &str| gtk::Button::builder().label(words).valign(gtk::Align::Center).build();
        let pin = adw::ActionRow::builder().title("PIN").build();
        let (set, gone) = (button("Set a PIN"), button("Remove"));
        pin.add_suffix(&gone);
        pin.add_suffix(&set);
        g.add(&pin);
        let toggle = |id: &'static str, title: &str, about: &str| {
            let r = adw::SwitchRow::builder().title(title).subtitle(about).active(s[id] == true).build();
            let ui = self.clone();
            r.connect_active_notify(move |r| if setting(id) != r.is_active() { ui.set_likes(json!({ id: r.is_active() })) });
            g.add(&r);
            r
        };
        let locks = toggle("lockOnOpen", "Ask for the PIN when Nimbus opens", "");
        let asks = toggle("protect", "Ask for the PIN before changes", "Deleting, renaming and signing out");
        toggle("confirmDelete", "Ask before moving to the trash", "");
        let draw = {
            let (pin, set, gone) = (pin.clone(), set.clone(), gone.clone());
            Rc::new(move || {
                let there = setting("pin");
                pin.set_subtitle(if there { "Set" } else { "None" });
                set.set_label(if there { "Change" } else { "Set a PIN" });
                gone.set_visible(there);
                for (r, id) in [(&locks, "lockOnOpen"), (&asks, "protect")] {
                    r.set_sensitive(there);
                    r.set_active(setting(id));
                }
            })
        };
        draw();
        let (ui, d) = (self.clone(), draw.clone());
        set.connect_clicked(move |_| {
            let (ui, d) = (ui.clone(), d.clone());
            glib::spawn_future_local(async move {
                let had = setting("pin");
                let (title, fields): (_, &[&str]) = if had { ("Change your PIN", &["The PIN now", "New PIN", "New PIN again"]) } else { ("Choose a PIN", &["PIN", "PIN again"]) };
                let n = fields.len();
                let Some(t) = ui.ask_secret(title, "4 to 8 digits", fields, "Save", move |t| digits(&t[n - 1]) && t[n - 1] == t[n - 2]).await else { return };
                ui.tell(ask(json!({ "call": "pinSet", "pin": had.then(|| &t[0]), "new": t[n - 1] })).await, "PIN set");
                d();
            });
        });
        let ui = self.clone();
        gone.connect_clicked(move |_| {
            let (ui, d) = (ui.clone(), draw.clone());
            glib::spawn_future_local(async move {
                let Some(t) = ui.ask_secret("Remove your PIN?", "Nimbus won't ask for it any more, anywhere.", &["The PIN now"], "Remove", |t| !t[0].is_empty()).await else { return };
                ui.tell(ask(json!({ "call": "pinSet", "pin": t[0] })).await, "PIN removed");
                d();
            });
        });

        let vault = adw::ActionRow::builder().title("Private vault").subtitle("Encrypts files on this computer before they're uploaded").build();
        let change = button("Change password");
        change.set_visible(self.files.vault_open());
        let ui = self.clone();
        change.connect_clicked(move |_| ui.new_vault_password("Change vault password", "Files stay as they are; only the password that opens the vault changes."));
        vault.add_suffix(&change);
        g.add(&vault);
        if self.files.vault_open() {
            vault.set_subtitle("Open. It locks a minute after you leave Nimbus.");
        }
    }
    fn tell(self: &Rc<Self>, r: Result<Value, Problem>, words: &str) {
        match r {
            Ok(_) => self.files.toast(words),
            Err(p) => self.trouble(p),
        }
    }
}

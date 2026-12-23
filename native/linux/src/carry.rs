//! More of Settings, Backup: a copy on a second Telegram account, the import from Google Photos, and a backup of the settings.
use crate::backup::{button, when};
use crate::engine::{ask, now, simple, text, Problem};
use crate::window::{qr_code, Ui};
use adw::prelude::*;
use gtk::{gio, glib};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::future::Future;
use std::path::PathBuf;
use std::rc::Rc;

const ABOUT_COPY: &str = "Keeps a second copy of your files on another Telegram account of yours, in case you lose this one. Telegram copies them itself, so nothing is downloaded or uploaded. New files, new versions, renames and moves are followed while Nimbus is open. Files you delete stay in the copy. Vault files are copied encrypted, and open there with the same password.";
const ABOUT_IMPORT: &str = "Brings in your pictures with their dates, places, albums, favorites and descriptions. At <a href=\"https://takeout.google.com\">takeout.google.com</a>, choose only Google Photos and the .zip file type. When Google sends you the download, choose all of its ZIP files here together. No need to unpack them.";

pub struct Carry {
    ui: Rc<Ui>,
    window: glib::WeakRef<adw::PreferencesDialog>,
    second: adw::ActionRow,
    check: gtk::Button,
    pause: gtk::Button,
    stop: gtk::Button,
    set_up: adw::ActionRow,
    open: adw::ActionRow,
    back: adw::ActionRow,
    paused: Cell<bool>,
    import: adw::ActionRow,
    part: gtk::ProgressBar,
    part_row: gtk::ListBoxRow,
    pick: adw::ActionRow,
    start: adw::ActionRow,
    cancel: adw::ActionRow,
    halt: adw::ActionRow,
    look: adw::ActionRow,
    /// The import's ZIPs are being looked through.
    reading: Cell<bool>,
    saved: adw::ActionRow,
    restore: adw::ActionRow,
    seen: RefCell<Value>,
}

fn row(title: &str) -> adw::ActionRow {
    adw::ActionRow::builder().title(title).use_markup(false).build()
}
fn press(title: &str, icon: &str) -> adw::ActionRow {
    let r = row(title);
    r.set_activatable(true);
    r.add_prefix(&gtk::Image::from_icon_name(icon));
    r
}
fn question(title: &str, words: &str, yes: &str, bad: bool) -> adw::AlertDialog {
    let d = adw::AlertDialog::new(Some(title), Some(words));
    d.add_responses(&[("cancel", "Cancel"), ("yes", yes)]);
    d.set_response_appearance("yes", if bad { adw::ResponseAppearance::Destructive } else { adw::ResponseAppearance::Suggested });
    if !bad {
        d.set_default_response(Some("yes"));
    }
    d.set_close_response("cancel");
    d
}

impl Carry {
    pub fn new(ui: &Rc<Ui>, page: &adw::PreferencesPage, d: &adw::PreferencesDialog) -> Rc<Carry> {
        let group = |title: &str, about: &str| {
            let g = adw::PreferencesGroup::builder().title(title).description(about).build();
            page.add(&g);
            g
        };
        let second = row("");
        let (check, pause, stop) = (button("view-refresh-symbolic", "Check everything now"), button("media-playback-pause-symbolic", "Pause"), button("user-trash-symbolic", "Stop copying…"));
        for b in [&check, &pause, &stop] { second.add_suffix(b); }
        let part = gtk::ProgressBar::builder().margin_top(14).margin_bottom(14).margin_start(12).margin_end(12).build();
        let part_row = gtk::ListBoxRow::builder().child(&part).activatable(false).selectable(false).build();
        let (saved, restore) = (row("Back up settings to Telegram"), row("Restore settings from Telegram"));
        let c = Rc::new(Carry {
            ui: ui.clone(), window: d.downgrade(), second, check, pause, stop, set_up: press("Set up a copy…", "list-add-symbolic"), open: press("Open a copy on this account…", "folder-open-symbolic"),
            back: press("Go back to this account's own library", "go-previous-symbolic"), paused: Cell::new(false), import: row(""), part, part_row,
            pick: press("Choose ZIP files…", "folder-open-symbolic"), start: press("", "folder-download-symbolic"), cancel: press("Cancel", "window-close-symbolic"), halt: press("Stop", "media-playback-stop-symbolic"),
            look: press("Open the folder", "folder-symbolic"), reading: Cell::new(false), saved, restore, seen: RefCell::default(),
        });
        let g = group("Copy on a second Telegram account", ABOUT_COPY);
        g.add(&c.second);
        for r in [&c.set_up, &c.open, &c.back] { g.add(r); }
        let g = group("Import from Google Photos", ABOUT_IMPORT);
        g.add(&c.import);
        g.add(&c.part_row);
        for r in [&c.pick, &c.start, &c.cancel, &c.halt, &c.look] { g.add(r); }
        let g = group("These settings", "");
        let (to_file, from_file) = (row("Save settings to a file"), row("Restore settings from a file"));
        for r in [&c.saved, &c.restore, &to_file, &from_file] {
            r.set_activatable(true);
            r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
            g.add(r);
        }

        let me = Rc::downgrade(&c);
        let on = move |f: fn(&Rc<Carry>)| { let me = me.clone(); move || if let Some(me) = me.upgrade() { f(&me) } };
        let f = on(|me| me.send(json!({ "call": "secondNow" }))); c.check.connect_clicked(move |_| f());
        let f = on(|me| me.send(json!({ "call": "secondPause", "on": !me.paused.get() }))); c.pause.connect_clicked(move |_| f());
        let f = on(|me| me.sure("Stop keeping this copy?", "What's already on the other account stays there.", "Stop copying", true, |me| me.send(json!({ "call": "secondStop" })))); c.stop.connect_clicked(move |_| f());
        let f = on(|me| me.do_it(Self::set_up)); c.set_up.connect_activated(move |_| f());
        let f = on(|me| me.do_it(Self::find_copies)); c.open.connect_activated(move |_| f());
        let f = on(|me| me.sure("Go back to this account's own library?", "You're using a copy of another library. It stays as it is.", "Go back", false, |me| me.switch(None))); c.back.connect_activated(move |_| f());
        let f = on(|me| me.do_it(Self::read)); c.pick.connect_activated(move |_| f());
        let f = on(|me| me.send(json!({ "call": "takeoutStart" }))); c.start.connect_activated(move |_| f());
        let f = on(|me| me.send(json!({ "call": "takeoutCancel" }))); c.cancel.connect_activated(move |_| f());
        let f = on(|me| me.send(json!({ "call": "takeoutStop" }))); c.halt.connect_activated(move |_| f());
        let f = on(|me| { me.close(); me.ui.open_folder("/Google Photos") }); c.look.connect_activated(move |_| f());
        let f = on(|me| me.do_it(Self::back_up)); c.saved.connect_activated(move |_| f());
        let f = on(|me| me.choose_backup()); c.restore.connect_activated(move |_| f());
        let f = on(|me| me.do_it(Self::to_file)); to_file.connect_activated(move |_| f());
        let f = on(|me| me.do_it(Self::from_file)); from_file.connect_activated(move |_| f());
        c.backups_text();
        c.draw();
        c
    }

    fn close(&self) {
        if let Some(w) = self.window.upgrade() { w.close(); }
    }
    fn toast(&self, words: &str) {
        if let Some(w) = self.window.upgrade() { w.add_toast(adw::Toast::new(words)); }
    }
    fn send(self: &Rc<Self>, request: Value) {
        let me = self.clone();
        glib::spawn_future_local(async move {
            if let Err(p) = ask(request).await { me.ui.trouble(p) }
            me.draw();
        });
    }
    fn do_it<F: Future<Output = Result<(), Problem>> + 'static>(self: &Rc<Self>, f: fn(Rc<Self>) -> F) {
        let me = self.clone();
        glib::spawn_future_local(async move {
            if let Err(p) = f(me.clone()).await { me.ui.trouble(p) }
            me.draw();
        });
    }
    fn sure(self: &Rc<Self>, title: &str, words: &str, yes: &str, bad: bool, f: impl Fn(&Rc<Self>) + 'static) {
        let d = question(title, words, yes, bad);
        let me = self.clone();
        d.connect_response(Some("yes"), move |_, _| f(&me));
        d.present(Some(&self.ui.window));
    }

    pub fn draw(self: &Rc<Self>) {
        let (s, t) = (now(json!({ "call": "secondCopy" })).unwrap_or_default(), now(json!({ "call": "takeout" })).unwrap_or_default());
        let all = json!([s, t, self.reading.get()]);
        if self.seen.replace(all.clone()) == all {
            return;
        }
        let (away, c) = (s["open"] == true, &s["copy"]);
        self.second.set_visible(c.is_object() && !away);
        self.set_up.set_visible(c.is_null() && !away);
        self.open.set_visible(c.is_null() && !away);
        self.back.set_visible(away);
        if c.is_object() {
            let paused = c["paused"] == true;
            self.paused.set(paused);
            self.second.set_title(&text(c, "name"));
            self.second.set_subtitle(&text(c, "title"));
            self.check.set_sensitive(!paused && !matches!(c["state"].as_str(), Some("checking" | "copying")));
            let words = if paused { "Resume" } else { "Pause" };
            self.pause.set_icon_name(if paused { "media-playback-start-symbolic" } else { "media-playback-pause-symbolic" });
            self.pause.set_tooltip_text(Some(words));
            self.pause.update_property(&[gtk::accessible::Property::Label(words)]);
        }
        let (reading, state) = (self.reading.get(), text(&t, "state"));
        let words: Vec<String> = t["lines"].as_array().into_iter().flatten().chain([&t["problem"]]).filter_map(|l| l.as_str().map(Into::into)).collect();
        self.import.set_visible(reading || state != "idle");
        self.import.set_title(if reading { "Looking through the ZIP files…" } else { t["title"].as_str().unwrap_or_default() });
        self.import.set_subtitle(&if reading { String::new() } else { words.join("\n") });
        self.part_row.set_visible(reading || t["part"].is_number());
        if let Some(p) = t["part"].as_f64().filter(|_| !reading) { self.part.set_fraction(p) }
        let found = !reading && state == "found";
        self.start.set_visible(found);
        self.start.set_sensitive(t["start"].is_string());
        self.start.set_title(t["start"].as_str().unwrap_or("Nothing new to import"));
        self.cancel.set_visible(found);
        self.pick.set_visible(!reading && !found && state != "running");
        self.halt.set_visible(!reading && state == "running");
        self.look.set_visible(!reading && state == "done" && t["files"].as_u64() > Some(0));
        if reading { self.part.pulse() }
    }

    // ---- a second account ----------------------------------------------------------------------

    async fn set_up(self: Rc<Self>) -> Result<(), Problem> {
        self.set_up.set_sensitive(false);
        let found = simple("secondFind").await;
        self.set_up.set_sensitive(true);
        let there = found?["posting"].get(0).cloned().unwrap_or_default();
        if there.is_null() {
            self.sign_in();
            return Ok(());
        }
        let d = adw::AlertDialog::new(Some("Carry on with a copy?"), Some("There's already a copy that this account can add to. Nimbus can carry on with it and add what's missing."));
        d.add_responses(&[("cancel", "Cancel"), ("other", "Use another account"), ("yes", &format!("Carry on with “{}”", text(&there, "name")))]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        d.set_close_response("cancel");
        match d.choose_future(&self.ui.window).await.as_str() {
            "yes" => ask(json!({ "call": "secondUse", "id": there["id"] })).await.map(drop),
            "other" => { self.sign_in(); Ok(()) }
            _ => Ok(()),
        }
    }

    /// The other account signs in here once: by phone number, or by scanning a code.
    fn sign_in(self: &Rc<Self>) {
        let col = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).margin_start(24).margin_end(24).margin_top(6).margin_bottom(24).build();
        let words = gtk::Label::builder().wrap(true).xalign(0.0).build();
        words.set_label("You sign in with the other account once. Nimbus then:\n\n•  makes a private channel on it for the copy\n•  lets this account add files there\n•  signs the other account out again\n\nUse an account of your own, with its own phone number: whoever has it can see the copy. Nimbus never deletes anything from it.");
        let (code, dots) = qr_code();
        let (plain, secret) = (adw::EntryRow::new(), adw::PasswordEntryRow::builder().title("Password").build());
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        form.append(&plain);
        form.append(&secret);
        let next = gtk::Button::builder().halign(gtk::Align::Center).css_classes(["suggested-action", "pill"]).build();
        let other = gtk::Button::builder().halign(gtk::Align::Center).css_classes(["flat"]).build();
        for w in [words.upcast_ref::<gtk::Widget>(), code.upcast_ref(), form.upcast_ref(), next.upcast_ref(), other.upcast_ref()] {
            col.append(w);
        }
        let toasts = adw::ToastOverlay::new();
        toasts.set_child(Some(&col));
        let view = adw::ToolbarView::builder().content(&toasts).build();
        view.add_top_bar(&adw::HeaderBar::new());
        let d = adw::Dialog::builder().title("Copy on another account").content_width(440).child(&view).build();

        // intro, phone, qr, code or password. Each change is a new turn, so an old answer changes nothing.
        let (step, turn) = (Rc::new(Cell::new("intro")), Rc::new(Cell::new(0u32)));
        let show: Rc<dyn Fn(&'static str, Option<&str>)> = {
            let (d, words, code, form, plain, secret, next, other) = (d.downgrade(), words.clone(), code.clone(), form.clone(), plain.clone(), secret.clone(), next.clone(), other.clone());
            let (step, turn) = (step.clone(), turn.clone());
            Rc::new(move |s, hint| {
                step.set(s);
                turn.set(turn.get() + 1);
                let Some(d) = d.upgrade() else { return };
                if s != "intro" { d.set_title("Sign in with your other account") }
                match s {
                    "phone" => words.set_label("The phone number of the other Telegram account. Telegram sends the code to that account."),
                    "qr" => words.set_label("In Telegram on the other account's phone, open Settings, Devices, Link Desktop Device, and point it at this code."),
                    "code" => words.set_label("Telegram sent a code to the other account's Telegram app."),
                    "password" => words.set_label(&format!("The other account has two-step verification.{}", hint.map(|h| format!(" Hint: {h}")).unwrap_or_default())),
                    _ => {}
                }
                code.set_visible(s == "qr");
                form.set_visible(matches!(s, "phone" | "code" | "password"));
                plain.set_visible(s != "password");
                secret.set_visible(s == "password");
                plain.set_title(if s == "code" { "Code" } else { "Phone number, like +1 555 0100" });
                plain.set_text("");
                secret.set_text("");
                next.set_visible(s != "qr");
                next.set_sensitive(true);
                form.set_sensitive(true);
                next.set_label(match s { "intro" => "Continue", "phone" => "Next", _ => "Sign in" });
                other.set_visible(s != "intro");
                other.set_label(match s { "phone" => "Use a QR code", "qr" => "Use a phone number", _ => "Use another number" });
                match s { "intro" => next.grab_focus(), "qr" => other.grab_focus(), "password" => secret.grab_focus(), _ => plain.grab_focus() };
            })
        };
        show("intro", None);
        // What Telegram answered: the next step, or finished.
        let after: Rc<dyn Fn(Result<Value, Problem>)> = {
            let (me, w, toasts, show, step, next, form) = (self.clone(), d.downgrade(), toasts.downgrade(), show.clone(), step.clone(), next.clone(), form.clone());
            Rc::new(move |r| match r {
                Ok(a) => match a["step"].as_str() {
                    Some("code") => show("code", None),
                    Some("password") => show("password", a["hint"].as_str()),
                    _ => {
                        step.set("done");
                        if let Some(w) = w.upgrade() { w.close(); }
                        me.toast("The copy has started. The other account is signed out again.");
                        me.draw();
                    }
                },
                Err(p) => {
                    if step.get() == "qr" { show("phone", None) }
                    next.set_sensitive(true);
                    form.set_sensitive(true);
                    if let Some(t) = toasts.upgrade() { t.add_toast(adw::Toast::builder().title(glib::markup_escape_text(&p.text)).timeout(8).build()) }
                }
            })
        };
        let go: Rc<dyn Fn()> = {
            let (step, turn, plain, secret, next, form, show, after) = (step.clone(), turn.clone(), plain.clone(), secret.clone(), next.clone(), form.clone(), show.clone(), after.clone());
            Rc::new(move || {
                let s = step.get();
                if s == "intro" { return show("phone", None) }
                let value = if s == "password" { secret.text() } else { plain.text() };
                if value.trim().is_empty() || !next.is_sensitive() || !matches!(s, "phone" | "code" | "password") { return }
                next.set_sensitive(false);
                next.set_label("One moment…");
                form.set_sensitive(false);
                let (after, turn, was) = (after.clone(), turn.clone(), turn.get());
                glib::spawn_future_local(async move {
                    let r = ask(json!({ "call": "secondSignIn", s: value.as_str() })).await;
                    if turn.get() == was { after(r) }
                });
            })
        };
        let g = go.clone();
        next.connect_clicked(move |_| g());
        let g = go.clone();
        plain.connect_entry_activated(move |_| g());
        secret.connect_entry_activated(move |_| go());
        let (s, t, sh) = (step.clone(), turn.clone(), show.clone());
        other.connect_clicked(move |_| {
            if s.get() != "phone" { return sh("phone", None) }
            sh("qr", None);
            let (was, t, after, dots, code) = (t.get(), t.clone(), after.clone(), dots.clone(), code.clone());
            glib::spawn_future_local(async move {
                loop {
                    let r = simple("secondSignIn").await;
                    if t.get() != was { return }
                    match r {
                        Ok(a) if a["step"] == "qr" => {
                            *dots.borrow_mut() = a["dots"].as_array().into_iter().flatten().filter_map(|d| d.as_str().map(Into::into)).collect();
                            code.queue_draw();
                        }
                        r => return after(r),
                    }
                    glib::timeout_future_seconds(3).await;
                    if t.get() != was { return }
                }
            });
        });
        let (s, t) = (step, turn);
        d.connect_closed(move |_| {
            t.set(t.get() + 1);
            if !matches!(s.get(), "intro" | "done") { glib::spawn_future_local(simple("secondCancel")); }
        });
        d.present(Some(&self.ui.window));
    }

    async fn find_copies(self: Rc<Self>) -> Result<(), Problem> {
        self.open.set_sensitive(false);
        let found = simple("secondFind").await;
        self.open.set_sensitive(true);
        let own = found?["own"].as_array().cloned().unwrap_or_default();
        if own.is_empty() {
            self.toast("This account doesn't hold a copy of another library.");
            return Ok(());
        }
        let d = adw::AlertDialog::new(Some("Open a copy?"), Some("This account's library is shown from the copy from then on, and new files go there. Files you delete there are gone from the copy. Offline files, backups and the drive on this computer have to be set up again. You can go back at any time, here."));
        d.add_response("cancel", "Cancel");
        for c in &own {
            d.add_response(&text(c, "id"), &format!("Open “{}”", text(c, "name")));
        }
        d.set_close_response("cancel");
        let to = d.choose_future(&self.ui.window).await;
        if to != "cancel" { self.switch(Some(to.to_string())) }
        Ok(())
    }
    /// Another library, or back to the account's own: like signing in again.
    fn switch(self: &Rc<Self>, id: Option<String>) {
        self.close();
        let ui = self.ui.clone();
        glib::spawn_future_local(async move {
            match ask(json!({ "call": "openCopy", "id": id })).await {
                Ok(a) => {
                    ui.save(text(&a, "saved"));
                    crate::items::forget_pictures();
                    ui.files.reset();
                    ui.open_library(false);
                }
                Err(p) => ui.trouble(p),
            }
        });
    }

    // ---- Google Photos ---------------------------------------------------------------------------

    async fn read(self: Rc<Self>) -> Result<(), Problem> {
        // The walk through the app can't use the system's window: the demo has an export of its own.
        let files: Vec<PathBuf> = if self.ui.demo { vec![] } else {
            let only = gtk::FileFilter::new();
            only.set_name(Some("ZIP files"));
            only.add_mime_type("application/zip");
            only.add_suffix("zip");
            let Ok(l) = gtk::FileDialog::builder().title("Choose all the ZIP files from Google").default_filter(&only).build().open_multiple_future(Some(&self.ui.window)).await else { return Ok(()) };
            l.iter::<gio::File>().flatten().filter_map(|f| f.path()).collect()
        };
        if files.is_empty() && !self.ui.demo { return Ok(()) }
        self.reading.set(true);
        self.draw();
        let me = Rc::downgrade(&self);
        glib::timeout_add_local(std::time::Duration::from_millis(120), move || match me.upgrade().filter(|me| me.reading.get()) {
            Some(me) => { me.part.pulse(); glib::ControlFlow::Continue }
            None => glib::ControlFlow::Break,
        });
        let r = ask(json!({ "call": "takeoutRead", "files": files.iter().map(|p| json!({ "path": p })).collect::<Vec<_>>() })).await;
        self.reading.set(false);
        r.map(drop)
    }

    // ---- the settings ------------------------------------------------------------------------------

    fn backups_text(&self) {
        let l = now(json!({ "call": "prefs" })).unwrap_or_default();
        let n = l.as_array().map_or(0, Vec::len);
        self.saved.set_subtitle(&if n > 0 { format!("Last backup {}", when(&l[0]["at"])) } else { "Theme, upload and playback settings, kept in your Telegram".into() });
        self.restore.set_visible(n > 0);
        self.restore.set_subtitle(&if n == 1 { "1 backup".to_string() } else { format!("{n} backups") });
    }
    async fn back_up(self: Rc<Self>) -> Result<(), Problem> {
        self.saved.set_sensitive(false);
        let r = simple("prefsSave").await;
        self.saved.set_sensitive(true);
        r?;
        self.backups_text();
        self.toast("Settings backed up");
        Ok(())
    }
    fn choose_backup(self: &Rc<Self>) {
        let list = now(json!({ "call": "prefs" })).unwrap_or_default();
        let g = adw::PreferencesGroup::builder().margin_start(24).margin_end(24).margin_top(6).margin_bottom(24).build();
        let scroll = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&g).build();
        let view = adw::ToolbarView::builder().content(&scroll).build();
        view.add_top_bar(&adw::HeaderBar::new());
        let d = adw::Dialog::builder().title("Restore settings").content_width(420).child(&view).build();
        for b in list.as_array().into_iter().flatten() {
            let r = row(&when(&b["at"]));
            r.set_subtitle(&format!("{}, Nimbus {}", text(b, "device"), text(b, "version")));
            r.set_activatable(true);
            r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
            let (me, w, id) = (self.clone(), d.downgrade(), text(b, "id"));
            r.connect_activated(move |_| {
                if let Some(w) = w.upgrade() { w.close(); }
                let (me, id) = (me.clone(), id.clone());
                glib::spawn_future_local(async move { if let Err(p) = me.restore(json!({ "call": "prefsRestore", "id": id })).await { me.ui.trouble(p) } });
            });
            g.add(&r);
        }
        d.present(Some(&self.ui.window));
    }
    async fn restore(self: &Rc<Self>, mut what: Value) -> Result<(), Problem> {
        let a = ask(what.clone()).await?;
        let from = format!("Backup from {} ({}, Nimbus {}).", when(&a["at"]), text(&a, "device"), text(&a, "version"));
        let n = a["changes"].as_u64().unwrap_or(0);
        if n == 0 {
            let d = adw::AlertDialog::new(Some("Nothing to restore"), Some(&format!("{from} Your settings already match it.")));
            d.add_response("ok", "OK");
            d.present(Some(&self.ui.window));
            return Ok(());
        }
        let d = question("Restore settings?", &format!("{from} {} will change. Your files and sign-in stay as they are.", if n == 1 { "1 setting".to_string() } else { format!("{n} settings") }), "Restore", false);
        if d.choose_future(&self.ui.window).await != "yes" { return Ok(()) }
        what["go"] = json!(true);
        ask(what).await?;
        // The window with the old values goes, and everything is as it was then.
        self.close();
        self.ui.set_likes(json!({}));
        self.ui.files.toast("Settings restored");
        Ok(())
    }
    async fn to_file(self: Rc<Self>) -> Result<(), Problem> {
        let f = simple("prefsFile").await?;
        let name = text(&f, "name");
        let to = match std::env::var("NIMBUS_PICK").ok().filter(|_| self.ui.demo) {
            Some(p) => p.split(':').nth(1).map(|d| gio::File::for_path(PathBuf::from(d).join(&name))),
            None => gtk::FileDialog::builder().title("Save settings").initial_name(&name).build().save_future(Some(&self.ui.window)).await.ok(),
        };
        let Some(to) = to else { return Ok(()) };
        to.replace_contents_future(text(&f, "text").into_bytes(), None, false, gio::FileCreateFlags::NONE).await.map_err(|e| Problem::new(&format!("The file couldn't be saved: {}", e.1.message()), "DISK"))?;
        self.toast("Settings saved");
        Ok(())
    }
    async fn from_file(self: Rc<Self>) -> Result<(), Problem> {
        let from = match std::env::var("NIMBUS_PICK").ok().filter(|_| self.ui.demo) {
            Some(p) => p.split(':').nth(1).and_then(|d| std::fs::read_dir(d).ok()?.flatten().map(|f| f.path()).find(|p| p.extension().is_some_and(|e| e == "json"))).map(gio::File::for_path),
            None => gtk::FileDialog::builder().title("Choose a settings backup").build().open_future(Some(&self.ui.window)).await.ok(),
        };
        let Some(from) = from else { return Ok(()) };
        let odd = || Problem::new("This isn't a settings backup.", "ERROR");
        let size = from.query_info_future("standard::size", gio::FileQueryInfoFlags::NONE, glib::Priority::DEFAULT).await.map(|i| i.size()).unwrap_or(0);
        if size > 100_000 { return Err(odd()) }
        let bytes = from.load_contents_future().await.map_err(|e| Problem::new(&format!("The file couldn't be read: {}", e.message()), "DISK"))?.0;
        let words = String::from_utf8(bytes.to_vec()).map_err(|_| odd())?;
        self.restore(json!({ "call": "prefsRestore", "text": words })).await
    }
}

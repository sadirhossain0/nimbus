//! The window: starting, signing in and out, and problems. The files themselves are in files.rs.
use crate::logo;
use crate::engine::{ask, cache, keep, simple, text, Problem};
use crate::files::Files;
use crate::items;
use adw::prelude::*;
use gtk::{gio, glib};
use serde_json::json;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Phone,
    Qr,
    Code,
    Password,
}

pub struct Ui {
    pub window: adw::ApplicationWindow,
    pub pages: gtk::Stack,
    pub gate: crate::lock::Gate,
    form: gtk::ListBox,
    form_page: adw::StatusPage,
    plain: adw::EntryRow,
    secret: adw::PasswordEntryRow,
    next: gtk::Button,
    other: gtk::Button,
    step: Cell<Step>,
    pub files: Files,
    pub demo: bool,
    /// A newer version, as the engine described it.
    pub newer: RefCell<serde_json::Value>,
    /// That version, once it takes the place of this one.
    pub fetched: RefCell<Option<String>>,
    /// The code to scan: rows of dots.
    code: gtk::DrawingArea,
    dots: Rc<RefCell<Vec<String>>>,
    /// Asking whether the code was scanned stops when this goes up.
    scan: Cell<u32>,
    told_keyring: Cell<bool>,
    /// The problem that's on screen.
    telling: Rc<RefCell<String>>,
    pub desk: crate::desk::Desk,
}

pub fn spinner() -> gtk::Spinner {
    gtk::Spinner::builder().spinning(true).width_request(32).height_request(32).halign(gtk::Align::Center).valign(gtk::Align::Center).build()
}

/// The code to scan, and its rows of dots.
pub fn qr_code() -> (gtk::DrawingArea, Rc<RefCell<Vec<String>>>) {
    let code = gtk::DrawingArea::builder().content_width(232).content_height(232).halign(gtk::Align::Center).css_classes(["code"]).build();
    code.update_property(&[gtk::accessible::Property::Label("QR code")]);
    let dots: Rc<RefCell<Vec<String>>> = Rc::default();
    let d = dots.clone();
    code.set_draw_func(move |_, cr, w, _| {
        let d = d.borrow();
        // Whole points, so there are no thin lines between the dots.
        let one = (f64::from(w) / (d.len() as f64 + 6.0)).floor();
        let edge = ((f64::from(w) - one * d.len() as f64) / 2.0).floor();
        cr.set_source_rgb(0.0, 0.0, 0.0);
        for (y, row) in d.iter().enumerate() {
            for (x, _) in row.bytes().enumerate().filter(|b| b.1 == b'1') {
                cr.rectangle(edge + x as f64 * one, edge + y as f64 * one, one, one);
            }
        }
        let _ = cr.fill();
    });
    (code, dots)
}

impl Ui {
    pub fn new(app: &adw::Application, demo: bool) -> Rc<Ui> {
        let plain = adw::EntryRow::new();
        let secret = adw::PasswordEntryRow::builder().title("Telegram password").build();
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        form.append(&plain);
        form.append(&secret);
        let next = gtk::Button::builder().css_classes(["suggested-action", "pill"]).halign(gtk::Align::Center).build();
        let other = gtk::Button::builder().css_classes(["flat"]).halign(gtk::Align::Center).build();
        let column = gtk::Box::new(gtk::Orientation::Vertical, 18);
        let (code, dots) = qr_code();
        for w in [code.upcast_ref::<gtk::Widget>(), form.upcast_ref(), next.upcast_ref(), other.upcast_ref()] {
            column.append(w);
        }
        let form_page = adw::StatusPage::builder().child(&adw::Clamp::builder().maximum_size(420).child(&column).build()).build();
        // The app's own icon, from the program itself: this version isn't installed anywhere the system would find it.
        form_page.set_paintable(logo::picture(logo::dark()).as_ref());
        let sign_in = adw::ToolbarView::builder().content(&form_page).build();
        sign_in.add_top_bar(&adw::HeaderBar::builder().show_title(false).build());

        let files = Files::new();
        let pages = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).build();
        pages.add_named(&spinner(), Some("loading"));
        pages.add_named(&sign_in, Some("sign-in"));
        let gate = crate::lock::Gate::new();
        pages.add_named(&gate.all, Some("locked"));
        pages.add_named(&files.all, Some("files"));
        let window = adw::ApplicationWindow::builder().application(app).title(crate::engine::NAME).default_width(1080).default_height(720).width_request(360).height_request(300).content(&pages).build();
        files.fold_when_narrow(&window);

        let ui = Rc::new(Ui { window, pages, gate, form, form_page, plain, secret, next, other, step: Cell::new(Step::Phone), files, demo, newer: RefCell::default(), fetched: RefCell::default(), code, dots, scan: Cell::new(0), told_keyring: Cell::new(false), telling: Rc::default(), desk: Default::default() });
        ui.on(&ui.next, |ui| ui.submit());
        ui.on(&ui.other, |ui| ui.show_step(if ui.step.get() == Step::Phone { Step::Qr } else { Step::Phone }, None));
        let weak = Rc::downgrade(&ui);
        ui.plain.connect_entry_activated(move |_| if let Some(ui) = weak.upgrade() { ui.submit() });
        let weak = Rc::downgrade(&ui);
        ui.secret.connect_entry_activated(move |_| if let Some(ui) = weak.upgrade() { ui.submit() });
        ui.action("sign-out", |ui| ui.confirm_sign_out());
        ui.connect_files();
        ui.connect_about();
        ui.connect_lock();
        ui.follow_backups();
        ui.connect_running();
        logo::wear(&ui.window, logo::dark());
        let me = Rc::downgrade(&ui);
        adw::StyleManager::default().connect_dark_notify(move |_| if let Some(ui) = me.upgrade() {
            logo::wear(&ui.window, logo::dark());
            ui.form_page.set_paintable(logo::picture(logo::dark()).as_ref());
            ui.relogo();
        });
        ui
    }

    pub fn on(self: &Rc<Self>, b: &gtk::Button, f: fn(&Rc<Ui>)) {
        let ui = Rc::downgrade(self);
        b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { f(&ui) });
    }
    pub fn action(self: &Rc<Self>, name: &str, f: impl Fn(&Rc<Ui>) + 'static) {
        let a = gio::SimpleAction::new(name, None);
        let ui = Rc::downgrade(self);
        a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() { f(&ui) });
        self.window.add_action(&a);
    }
    pub fn showing_files(&self) -> bool {
        self.pages.visible_child_name().as_deref() == Some("files") && !self.files.viewing() && self.window.visible_dialog().is_none()
    }

    /// Shows a problem, with its code for whoever is asked about it.
    pub fn trouble(self: &Rc<Self>, p: Problem) {
        if p.signed_out {
            self.signed_out();
        }
        if p.code == "CANCELLED" {
            return;
        }
        self.files.after_long(&p.text);
        // Several things that fail for the same reason say so once.
        if self.telling.replace(p.text.clone()) == p.text {
            return;
        }
        let d = adw::AlertDialog::new(None, Some(&p.text));
        let (telling, text) = (self.telling.clone(), p.text.clone());
        d.connect_closed(move |_| if *telling.borrow() == text { telling.take(); });
        d.add_responses(&[("copy", "Copy details"), ("ok", "OK")]);
        d.set_default_response(Some("ok"));
        d.set_close_response("ok");
        let clipboard = self.window.clipboard();
        d.connect_response(Some("copy"), move |_, _| clipboard.set_text(&format!("{}\n{} (Linux): {}", p.text, crate::engine::NAME, p.code)));
        d.present(Some(&self.window));
    }

    pub fn start(self: &Rc<Self>) {
        self.pages.set_visible_child_name("loading");
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let saved = if ui.demo { None } else { gio::spawn_blocking(keep::read).await.ok().flatten() };
            let saved = match saved {
                None if !ui.demo => ui.take_over().await.unwrap_or_else(|p| {
                    ui.show_step(Step::Phone, None);
                    ui.trouble(p);
                    None
                }),
                s => s,
            };
            let had = saved.is_some();
            let mut r = ui.begin(saved).await;
            if r.is_err() && had {
                // An unreadable saved sign-in shouldn't stop a new one.
                r = ui.begin(None).await;
            }
            match r {
                Ok((true, known)) => ui.open_or_lock(known),
                Ok(_) => ui.show_step(Step::Phone, None),
                Err(p) => {
                    ui.show_step(Step::Phone, None);
                    ui.trouble(p);
                }
            }
        });
    }

    /// The sign-in, settings and the rest of the app this one replaces.
    async fn take_over(&self) -> Result<Option<String>, Problem> {
        if ask(json!({ "call": "carryOver", "app": "nimbus" })).await? != true {
            return Ok(None);
        }
        let earlier = gio::spawn_blocking(|| crate::earlier::find("Nimbus")).await.unwrap_or_default();
        if earlier.is_null() {
            return Ok(None);
        }
        let s = ask(json!({ "call": "carryOver", "app": "nimbus", "earlier": earlier, "cache": cache() })).await?;
        crate::about::wear_again();
        Ok(s.as_str().map(Into::into))
    }

    /// Whether someone is signed in, and whether there's a file list from last time.
    async fn begin(&self, saved: Option<String>) -> Result<(bool, bool), Problem> {
        let name = glib::os_info("PRETTY_NAME").unwrap_or_else(|| "Linux".into());
        let a = ask(json!({ "call": "start", "app": "nimbus", "device": format!("Nimbus on {name}"), "saved": saved, "cache": cache(), "demo": self.demo })).await?;
        Ok((a["signedIn"] == true, a["known"] == true))
    }

    pub fn enter(self: &Rc<Self>, known: bool) {
        self.pages.set_visible_child_name("files");
        self.open_library(known);
        self.opened();
    }

    pub fn save(self: &Rc<Self>, saved: String) {
        if self.demo {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let kept = gio::spawn_blocking(move || keep::write(&saved)).await.unwrap_or(false);
            if !kept && !ui.told_keyring.replace(true) {
                ui.trouble(Problem::new("This computer has no keyring to keep your sign-in safe, so you'll need to sign in again next time.", "NO_KEYRING"));
            }
        });
    }

    fn signed_out(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            if !ui.demo {
                let _ = gio::spawn_blocking(keep::clear).await;
            }
            items::forget_pictures();
            ui.files.reset();
            let _ = ui.begin(None).await;
            ui.show_step(Step::Phone, None);
        });
    }

    fn show_step(self: &Rc<Self>, step: Step, hint: Option<&str>) {
        self.step.set(step);
        let (title, about, field) = match step {
            Step::Phone => ("Sign in to Nimbus", "Use the phone number of your Telegram account.".to_string(), "Phone number, like +1 555 0100"),
            Step::Qr => ("Sign in with your phone", "In Telegram on your phone, open Settings, Devices, Link Desktop Device, and point it at this code.".into(), ""),
            Step::Code => ("Enter the code", "Telegram sent a code to your Telegram app.".into(), "Code"),
            Step::Password => ("Enter your password", format!("Your account has two-step verification.{}", hint.map(|h| format!(" Hint: {h}")).unwrap_or_default()), ""),
        };
        self.form_page.set_title(title);
        self.form_page.set_description(Some(&glib::markup_escape_text(&about)));
        self.next.set_label(if step == Step::Phone { "Next" } else { "Sign in" });
        self.other.set_label(match step { Step::Phone => "Use a QR code", Step::Qr => "Use a phone number", _ => "Use another number" });
        self.form.set_visible(step != Step::Qr);
        self.next.set_visible(step != Step::Qr);
        self.code.set_visible(step == Step::Qr);
        self.scan.set(self.scan.get() + 1);
        if step == Step::Qr {
            self.dots.borrow_mut().clear();
            self.code.queue_draw();
            self.wait_for_scan();
        }
        self.plain.set_visible(step != Step::Password);
        self.secret.set_visible(step == Step::Password);
        if step != Step::Password {
            self.plain.set_title(field);
        }
        self.plain.set_text("");
        self.secret.set_text("");
        self.pages.set_visible_child_name("sign-in");
        match step { Step::Password => self.secret.grab_focus(), Step::Qr => self.other.grab_focus(), _ => self.plain.grab_focus() };
    }

    /// Shows the code, and asks every few seconds whether it was scanned. Each code works for half a minute.
    fn wait_for_scan(self: &Rc<Self>) {
        let (ui, turn) = (self.clone(), self.scan.get());
        glib::spawn_future_local(async move {
            loop {
                let r = simple("qr").await;
                if ui.scan.get() != turn {
                    return;
                }
                match r {
                    Ok(a) if a["step"] == "qr" => {
                        *ui.dots.borrow_mut() = a["dots"].as_array().into_iter().flatten().filter_map(|d| d.as_str().map(Into::into)).collect();
                        ui.code.queue_draw();
                    }
                    Ok(a) => return ui.next_step(&a),
                    Err(p) => {
                        ui.show_step(Step::Phone, None);
                        return ui.trouble(p);
                    }
                }
                glib::timeout_future_seconds(3).await;
                if ui.scan.get() != turn {
                    return;
                }
            }
        });
    }

    fn next_step(self: &Rc<Self>, a: &serde_json::Value) {
        match a["step"].as_str() {
            Some("code") => self.show_step(Step::Code, None),
            Some("password") => self.show_step(Step::Password, a["hint"].as_str()),
            _ => {
                self.save(text(a, "saved"));
                self.open_or_lock(false);
            }
        }
    }

    fn submit(self: &Rc<Self>) {
        let step = self.step.get();
        let value = if step == Step::Password { self.secret.text() } else { self.plain.text() };
        if step == Step::Qr || value.trim().is_empty() || !self.next.is_sensitive() {
            return;
        }
        let request = match step {
            Step::Qr => return,
            Step::Phone => json!({ "call": "sendCode", "phone": value.as_str() }),
            Step::Code => json!({ "call": "code", "code": value.as_str() }),
            Step::Password => json!({ "call": "password", "password": value.as_str() }),
        };
        self.busy(true);
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            ui.busy(false);
            match r {
                Ok(a) => ui.next_step(&a),
                Err(p) => ui.trouble(p),
            }
        });
    }

    fn busy(&self, on: bool) {
        self.next.set_sensitive(!on);
        self.other.set_sensitive(!on);
        self.form.set_sensitive(!on);
        if on {
            self.next.set_label("One moment…");
        } else {
            self.next.set_label(if self.step.get() == Step::Phone { "Next" } else { "Sign in" });
        }
    }

    pub fn confirm_sign_out(self: &Rc<Self>) {
        self.guard("Sign out", |ui| ui.sign_out_window());
    }
    pub fn sign_out_window(self: &Rc<Self>) {
        let d = adw::AlertDialog::new(Some("Sign out of this computer?"), Some("Your files stay in Telegram."));
        d.add_responses(&[("cancel", "Cancel"), ("out", "Sign out")]);
        d.set_response_appearance("out", adw::ResponseAppearance::Destructive);
        d.set_close_response("cancel");
        let ui = self.clone();
        d.connect_response(Some("out"), move |_, _| {
            let ui = ui.clone();
            ui.pages.set_visible_child_name("loading");
            glib::spawn_future_local(async move {
                let _ = simple("signOut").await;
                ui.signed_out();
            });
        });
        d.present(Some(&self.window));
    }
}

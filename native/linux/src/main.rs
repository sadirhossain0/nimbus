//! Nimbus for Linux: sign in, browse, open and upload. Everything that isn't a screen is in ../core.
use adw::prelude::*;
use gtk::{gio, glib};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

/// Not the current app's: this one runs beside it.
const ID: &str = "app.nimbus.cloud.Preview";
const OP: &str = "move";

struct Problem {
    text: String,
    code: String,
    signed_out: bool,
}

/// Asks the engine, away from the thread that draws.
async fn ask(request: Value) -> Result<Value, Problem> {
    let broken = || Problem { text: "Something went wrong inside Nimbus.".into(), code: "ENGINE".into(), signed_out: false };
    let answer = gio::spawn_blocking(move || nimbus_core::ffi::call(&request.to_string())).await.map_err(|_| broken())?;
    let mut a: Value = serde_json::from_str(&answer).map_err(|_| broken())?;
    match a["error"].as_str() {
        Some(e) => Err(Problem { text: e.into(), code: text(&a, "code"), signed_out: a["signedOut"] == true }),
        None => Ok(a["ok"].take()),
    }
}
fn text(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().into()
}

/// The sign-in, in the system's keyring (GNOME Keyring, KWallet). Never in a plain file.
mod keep {
    fn entry() -> keyring::Result<keyring::Entry> {
        keyring::Entry::new(super::ID, "sign-in")
    }
    pub fn read() -> Option<String> {
        entry().and_then(|e| e.get_password()).ok()
    }
    pub fn write(v: &str) -> bool {
        entry().and_then(|e| e.set_password(v)).is_ok()
    }
    pub fn clear() {
        let _ = entry().and_then(|e| e.delete_credential());
    }
}

struct Ui {
    window: adw::ApplicationWindow,
    pages: gtk::Stack,
    // Sign-in
    form: gtk::ListBox,
    form_page: adw::StatusPage,
    plain: adw::EntryRow,
    secret: adw::PasswordEntryRow,
    next: gtk::Button,
    other: gtk::Button,
    step: Cell<Step>,
    // Files
    title: adw::WindowTitle,
    back: gtk::Button,
    refresh: gtk::Button,
    upload: gtk::Button,
    content: gtk::Stack,
    list: gtk::ListBox,
    folder: RefCell<String>,
    parent: RefCell<Option<String>>,
    // Uploads and downloads
    bar: gtk::Revealer,
    bar_title: gtk::Label,
    bar_progress: gtk::ProgressBar,
    moving: Cell<bool>,
    demo: bool,
    told_keyring: Cell<bool>,
}

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Phone,
    Code,
    Password,
}

impl Ui {
    fn new(app: &adw::Application, demo: bool) -> Rc<Ui> {
        let button = |icon: &str, tip: &str| gtk::Button::builder().icon_name(icon).tooltip_text(tip).build();

        // Sign-in
        let plain = adw::EntryRow::new();
        let secret = adw::PasswordEntryRow::builder().title("Telegram password").build();
        let form = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        form.append(&plain);
        form.append(&secret);
        let next = gtk::Button::builder().css_classes(["suggested-action", "pill"]).halign(gtk::Align::Center).build();
        let other = gtk::Button::builder().label("Use another number").css_classes(["flat"]).halign(gtk::Align::Center).build();
        let column = gtk::Box::new(gtk::Orientation::Vertical, 18);
        column.append(&form);
        column.append(&next);
        column.append(&other);
        let form_page = adw::StatusPage::builder().child(&adw::Clamp::builder().maximum_size(420).child(&column).build()).build();
        let sign_in = adw::ToolbarView::builder().content(&form_page).build();
        sign_in.add_top_bar(&adw::HeaderBar::builder().title_widget(&adw::WindowTitle::new("Nimbus", "")).build());

        // Files
        let title = adw::WindowTitle::new("My files", "");
        let back = button("go-previous-symbolic", "Back");
        let refresh = button("view-refresh-symbolic", "Refresh");
        let upload = gtk::Button::builder().label("Upload").tooltip_text("Upload files to this folder").build();
        let menu = gio::Menu::new();
        menu.append(Some("Sign out"), Some("win.sign-out"));
        let more = gtk::MenuButton::builder().icon_name("open-menu-symbolic").tooltip_text("Menu").menu_model(&menu).primary(true).build();
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        bar.pack_start(&back);
        bar.pack_start(&upload);
        bar.pack_end(&more);
        bar.pack_end(&refresh);

        let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).valign(gtk::Align::Start).build();
        let clamp = adw::Clamp::builder().maximum_size(900).child(&list).margin_top(18).margin_bottom(18).margin_start(12).margin_end(12).build();
        let content = gtk::Stack::new();
        content.add_named(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&clamp).build(), Some("list"));
        content.add_named(&adw::StatusPage::builder().icon_name("folder-symbolic").title("This folder is empty").build(), Some("empty"));
        content.add_named(&spinner(), Some("loading"));
        let again = gtk::Button::builder().label("Try again").css_classes(["pill"]).halign(gtk::Align::Center).build();
        content.add_named(&adw::StatusPage::builder().title("Your files couldn't be loaded").child(&again).build(), Some("failed"));

        let bar_title = gtk::Label::builder().ellipsize(gtk::pango::EllipsizeMode::Middle).xalign(0.0).build();
        let bar_progress = gtk::ProgressBar::new();
        let texts = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).hexpand(true).valign(gtk::Align::Center).build();
        texts.append(&bar_title);
        texts.append(&bar_progress);
        let cancel = gtk::Button::builder().label("Cancel").valign(gtk::Align::Center).build();
        let row = gtk::Box::builder().spacing(12).css_classes(["toolbar"]).margin_start(6).margin_end(6).build();
        row.append(&texts);
        row.append(&cancel);
        let revealer = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideUp).child(&row).build();

        let files = adw::ToolbarView::builder().content(&content).build();
        files.add_top_bar(&bar);
        files.add_bottom_bar(&revealer);

        let pages = gtk::Stack::new();
        pages.add_named(&spinner(), Some("loading"));
        pages.add_named(&sign_in, Some("sign-in"));
        pages.add_named(&files, Some("files"));
        let window = adw::ApplicationWindow::builder().application(app).title("Nimbus Preview").default_width(820).default_height(620).width_request(360).height_request(300).content(&pages).build();

        let ui = Rc::new(Ui {
            window, pages, form, form_page, plain, secret, next, other, step: Cell::new(Step::Phone), title, back, refresh, upload, content, list, folder: RefCell::new("/".into()), parent: RefCell::default(),
            bar: revealer, bar_title, bar_progress, moving: Cell::new(false), demo, told_keyring: Cell::new(false),
        });

        let on = |b: &gtk::Button, f: fn(Rc<Ui>)| {
            let ui = Rc::downgrade(&ui);
            b.connect_clicked(move |_| {
                if let Some(ui) = ui.upgrade() { f(ui) }
            });
        };
        on(&ui.next, |ui| ui.submit());
        on(&ui.other, |ui| ui.show_step(Step::Phone, None));
        on(&ui.back, |ui| {
            let parent = ui.parent.borrow().clone();
            if let Some(p) = parent { ui.go(p) }
        });
        on(&ui.refresh, |ui| ui.load());
        on(&again, |ui| ui.load());
        on(&ui.upload, |ui| ui.pick());
        on(&cancel, |_| drop(glib::spawn_future_local(ask(json!({ "call": "cancel", "op": OP })))));
        let weak = Rc::downgrade(&ui);
        ui.plain.connect_entry_activated(move |_| if let Some(ui) = weak.upgrade() { ui.submit() });
        let weak = Rc::downgrade(&ui);
        ui.secret.connect_entry_activated(move |_| if let Some(ui) = weak.upgrade() { ui.submit() });

        let sign_out = gio::SimpleAction::new("sign-out", None);
        let weak = Rc::downgrade(&ui);
        sign_out.connect_activate(move |_, _| if let Some(ui) = weak.upgrade() { ui.confirm_sign_out() });
        ui.window.add_action(&sign_out);

        // Files dropped on the window are uploaded to the folder that's open.
        let drop = gtk::DropTarget::new(gtk::gdk::FileList::static_type(), gtk::gdk::DragAction::COPY);
        let weak = Rc::downgrade(&ui);
        drop.connect_drop(move |_, value, _, _| match (weak.upgrade(), value.get::<gtk::gdk::FileList>()) {
            (Some(ui), Ok(files)) if ui.upload.is_sensitive() => {
                ui.send(files.files());
                true
            }
            _ => false,
        });
        files.add_controller(drop);
        ui
    }

    /// Shows a problem, with its code for whoever is asked about it.
    fn trouble(self: &Rc<Self>, p: Problem) {
        if p.signed_out {
            self.signed_out();
        }
        if p.code == "CANCELLED" {
            return;
        }
        let d = adw::AlertDialog::new(None, Some(&p.text));
        d.add_responses(&[("copy", "Copy details"), ("ok", "OK")]);
        d.set_default_response(Some("ok"));
        d.set_close_response("ok");
        let clipboard = self.window.clipboard();
        d.connect_response(Some("copy"), move |_, _| clipboard.set_text(&format!("{}\nNimbus Preview (Linux): {}", p.text, p.code)));
        d.present(Some(&self.window));
    }

    fn start(self: Rc<Self>) {
        self.pages.set_visible_child_name("loading");
        glib::spawn_future_local(async move {
            let saved = if self.demo { None } else { gio::spawn_blocking(keep::read).await.ok().flatten() };
            let had = saved.is_some();
            let mut r = self.begin(saved).await;
            if r.is_err() && had {
                // An unreadable saved sign-in shouldn't stop a new one.
                r = self.begin(None).await;
            }
            match r {
                Ok(true) => self.enter(),
                Ok(false) => self.show_step(Step::Phone, None),
                Err(p) => {
                    self.show_step(Step::Phone, None);
                    self.trouble(p);
                }
            }
        });
    }

    async fn begin(&self, saved: Option<String>) -> Result<bool, Problem> {
        let name = glib::os_info("PRETTY_NAME").unwrap_or_else(|| "Linux".into());
        let a = ask(json!({ "call": "start", "app": "nimbus", "device": format!("Nimbus on {name}"), "saved": saved, "demo": self.demo })).await?;
        Ok(a["signedIn"] == true)
    }

    fn save(self: &Rc<Self>, saved: String) {
        if self.demo {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let kept = gio::spawn_blocking(move || keep::write(&saved)).await.unwrap_or(false);
            if !kept && !ui.told_keyring.replace(true) {
                ui.trouble(Problem { text: "This computer has no keyring to keep your sign-in safe, so you'll need to sign in again next time.".into(), code: "NO_KEYRING".into(), signed_out: false });
            }
        });
    }

    fn signed_out(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            if !ui.demo {
                let _ = gio::spawn_blocking(keep::clear).await;
            }
            *ui.folder.borrow_mut() = "/".into();
            let _ = ui.begin(None).await;
            ui.show_step(Step::Phone, None);
        });
    }

    // ---- sign-in -----------------------------------------------------------------------------

    fn show_step(&self, step: Step, hint: Option<&str>) {
        self.step.set(step);
        let (title, about, field) = match step {
            Step::Phone => ("Sign in to Nimbus", "Use the phone number of your Telegram account.".to_string(), "Phone number, like +1 555 0100"),
            Step::Code => ("Enter the code", "Telegram sent a code to your Telegram app.".into(), "Code"),
            Step::Password => ("Enter your password", format!("Your account has two-step verification.{}", hint.map(|h| format!(" Hint: {h}")).unwrap_or_default()), ""),
        };
        self.form_page.set_title(title);
        self.form_page.set_description(Some(&glib::markup_escape_text(&about)));
        self.next.set_label(if step == Step::Phone { "Next" } else { "Sign in" });
        self.other.set_visible(step != Step::Phone);
        self.plain.set_visible(step != Step::Password);
        self.secret.set_visible(step == Step::Password);
        if step != Step::Password {
            self.plain.set_title(field);
        }
        self.plain.set_text("");
        self.secret.set_text("");
        self.pages.set_visible_child_name("sign-in");
        if step == Step::Password { self.secret.grab_focus() } else { self.plain.grab_focus() };
    }

    fn submit(self: Rc<Self>) {
        let step = self.step.get();
        let value = if step == Step::Password { self.secret.text() } else { self.plain.text() };
        if value.trim().is_empty() || !self.next.is_sensitive() {
            return;
        }
        let request = match step {
            Step::Phone => json!({ "call": "sendCode", "phone": value.as_str() }),
            Step::Code => json!({ "call": "code", "code": value.as_str() }),
            Step::Password => json!({ "call": "password", "password": value.as_str() }),
        };
        self.busy(true);
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            self.busy(false);
            match r {
                Ok(a) => match a["step"].as_str() {
                    Some("code") => self.show_step(Step::Code, None),
                    Some("password") => self.show_step(Step::Password, a["hint"].as_str()),
                    _ => {
                        self.save(text(&a, "saved"));
                        self.enter();
                    }
                },
                Err(p) => self.trouble(p),
            }
        });
    }

    fn busy(&self, on: bool) {
        self.next.set_sensitive(!on);
        self.other.set_sensitive(!on);
        self.form.set_sensitive(!on);
    }

    fn confirm_sign_out(self: Rc<Self>) {
        let d = adw::AlertDialog::new(Some("Sign out of this computer?"), Some("Your files stay in Telegram."));
        d.add_responses(&[("cancel", "Cancel"), ("out", "Sign out")]);
        d.set_response_appearance("out", adw::ResponseAppearance::Destructive);
        d.set_close_response("cancel");
        let ui = self.clone();
        d.connect_response(Some("out"), move |_, _| {
            let ui = ui.clone();
            ui.pages.set_visible_child_name("loading");
            glib::spawn_future_local(async move {
                let _ = ask(json!({ "call": "signOut" })).await;
                let _ = gio::spawn_blocking(|| std::fs::remove_dir_all(cache())).await;
                ui.signed_out();
            });
        });
        d.present(Some(&self.window));
    }

    // ---- files --------------------------------------------------------------------------------

    fn enter(self: &Rc<Self>) {
        self.title.set_title("My files");
        self.back.set_visible(false);
        self.pages.set_visible_child_name("files");
        self.content.set_visible_child_name("loading");
        self.clone().load();
    }

    fn load(self: Rc<Self>) {
        self.refresh.set_sensitive(false);
        self.upload.set_sensitive(false);
        if self.content.visible_child_name().as_deref() != Some("list") {
            self.content.set_visible_child_name("loading");
        }
        glib::spawn_future_local(async move {
            let r = async {
                let a = ask(json!({ "call": "ready" })).await?;
                self.save(text(&a, "saved"));
                ask(json!({ "call": "refresh" })).await?;
                self.show().await
            };
            let r = r.await;
            self.refresh.set_sensitive(true);
            let loaded = r.is_ok() || self.content.visible_child_name().as_deref() == Some("list");
            self.upload.set_sensitive(loaded && !self.moving.get());
            if let Err(p) = r {
                if !loaded {
                    self.content.set_visible_child_name("failed");
                }
                self.trouble(p);
            }
        });
    }

    fn go(self: Rc<Self>, folder: String) {
        *self.folder.borrow_mut() = folder;
        glib::spawn_future_local(async move {
            if let Err(p) = self.show().await { self.trouble(p) }
        });
    }

    async fn show(self: &Rc<Self>) -> Result<(), Problem> {
        let folder = self.folder.borrow().clone();
        let a = ask(json!({ "call": "browse", "folder": folder })).await?;
        let parent = a["parent"].as_str().map(String::from);
        self.title.set_title(if parent.is_none() { "My files" } else { folder.rsplit('/').next().unwrap_or(&folder) });
        self.back.set_visible(parent.is_some());
        *self.parent.borrow_mut() = parent;
        while let Some(r) = self.list.first_child() {
            self.list.remove(&r);
        }
        let none = vec![];
        let (folders, files) = (a["folders"].as_array().unwrap_or(&none), a["files"].as_array().unwrap_or(&none));
        for f in folders {
            let n = f["files"].as_u64().unwrap_or(0);
            let row = row(&text(f, "name"), &format!("{n} file{}", if n == 1 { "" } else { "s" }), "folder-symbolic");
            row.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
            let (ui, path) = (Rc::downgrade(self), text(f, "path"));
            row.connect_activated(move |_| if let Some(ui) = ui.upgrade() { ui.go(path.clone()) });
            self.list.append(&row);
        }
        for f in files {
            let size = glib::format_size(f["size"].as_u64().unwrap_or(0));
            let date = glib::DateTime::from_unix_local(f["date"].as_i64().unwrap_or(0) / 1000).and_then(|d| d.format("%x")).unwrap_or_default();
            let about = if f["complete"] == true { format!("{size} · {date}") } else { "Parts of this file are missing".into() };
            let icon = match f["category"].as_str() {
                Some("image") => "image-x-generic-symbolic",
                Some("video") => "video-x-generic-symbolic",
                Some("audio") => "audio-x-generic-symbolic",
                _ => "text-x-generic-symbolic",
            };
            let row = row(&text(f, "name"), &about, icon);
            let (ui, key, name) = (Rc::downgrade(self), text(f, "key"), text(f, "name"));
            row.connect_activated(move |_| if let Some(ui) = ui.upgrade() { ui.open(key.clone(), &name) });
            self.list.append(&row);
        }
        self.content.set_visible_child_name(if folders.is_empty() && files.is_empty() { "empty" } else { "list" });
        Ok(())
    }

    /// Follows one upload or download in the bar at the bottom. False: another one is still going.
    fn follow(self: &Rc<Self>, title: &str) -> bool {
        self.bar_title.set_label(title);
        self.bar_progress.set_fraction(0.0);
        if self.moving.replace(true) {
            return false;
        }
        self.upload.set_sensitive(false);
        self.bar.set_reveal_child(true);
        let ui = self.clone();
        glib::spawn_future_local(async move {
            while ui.moving.get() {
                if let Ok(p) = ask(json!({ "call": "progress", "op": OP })).await {
                    match (p["done"].as_f64(), p["total"].as_f64()) {
                        (Some(d), Some(t)) if t > 0.0 => ui.bar_progress.set_fraction(d / t),
                        _ => {}
                    }
                }
                glib::timeout_future(Duration::from_millis(250)).await;
            }
        });
        true
    }
    fn followed(&self) {
        self.moving.set(false);
        self.upload.set_sensitive(true);
        self.bar.set_reveal_child(false);
    }

    fn open(self: Rc<Self>, key: String, name: &str) {
        if self.moving.get() || !self.follow(&format!("Opening {name}")) {
            return;
        }
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "open", "key": key, "cache": cache(), "op": OP })).await;
            self.followed();
            match r {
                Ok(a) => {
                    let file = gio::File::for_path(text(&a, "path"));
                    if gtk::FileLauncher::new(Some(&file)).launch_future(Some(&self.window)).await.is_err() {
                        self.trouble(Problem { text: "No app on this computer opened this file.".into(), code: "NO_APP".into(), signed_out: false });
                    }
                }
                Err(p) => self.trouble(p),
            }
        });
    }

    fn pick(self: Rc<Self>) {
        glib::spawn_future_local(async move {
            // An error here means the person closed the window without choosing.
            if let Ok(files) = gtk::FileDialog::builder().title("Upload files").build().open_multiple_future(Some(&self.window)).await {
                self.send(files.iter::<gio::File>().flatten().collect());
            }
        });
    }

    fn send(self: Rc<Self>, files: Vec<gio::File>) {
        let files: Vec<_> = files.iter().filter_map(|f| f.path()).collect();
        if files.is_empty() || self.moving.get() || !self.follow("Uploading") {
            return;
        }
        let folder = self.folder.borrow().clone();
        glib::spawn_future_local(async move {
            let many = files.len();
            for (i, path) in files.into_iter().enumerate() {
                let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                self.bar_title.set_label(&if many > 1 { format!("Uploading {name} ({} of {many})", i + 1) } else { format!("Uploading {name}") });
                self.bar_progress.set_fraction(0.0);
                if let Err(p) = ask(json!({ "call": "upload", "path": path, "name": name, "folder": folder, "op": OP })).await {
                    self.trouble(p);
                    break;
                }
                let _ = self.show().await;
            }
            self.followed();
        });
    }
}

fn row(title: &str, about: &str, icon: &str) -> adw::ActionRow {
    let r = adw::ActionRow::builder().title(title).subtitle(about).use_markup(false).title_lines(1).activatable(true).build();
    r.add_prefix(&gtk::Image::from_icon_name(icon));
    r
}
fn spinner() -> gtk::Spinner {
    gtk::Spinner::builder().spinning(true).width_request(32).height_request(32).halign(gtk::Align::Center).valign(gtk::Align::Center).build()
}
/// Downloaded files that were opened.
fn cache() -> std::path::PathBuf {
    glib::user_cache_dir().join(ID).join("open")
}

fn main() -> glib::ExitCode {
    let demo = std::env::args().any(|a| a == "--demo");
    let app = adw::Application::builder().application_id(ID).build();
    app.connect_activate(move |app| {
        if let Some(w) = app.active_window() {
            return w.present();
        }
        let ui = Ui::new(app, demo);
        ui.window.present();
        // The window lives as long as the app; its screens go with it.
        let keep = ui.clone();
        ui.window.connect_destroy(move |_| { let _ = &keep; });
        ui.start();
    });
    app.run_with_args::<&str>(&[])
}

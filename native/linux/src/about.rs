//! Settings, what's new, newer versions and "Report a problem".
use crate::engine::{ask, now, simple, text, Problem, ID};
use crate::files::Job;
use crate::window::Ui;
use adw::prelude::*;
use gtk::{gio, glib};
use serde_json::{json, Value};
use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

const SPLITS: [(u64, &str); 6] = [(100, "100 MB"), (500, "500 MB"), (1024, "1 GB"), (1536, "1.5 GB"), (1990, "1.9 GB"), (3990, "3.9 GB (Telegram Premium)")];
/// The first page's looks: the engine's name, ours, and what it's like.
const LOOKS: [(&str, &str, &str); 4] = [
    ("drive", "Drive", "Folders, and the files you're likely to open next"), ("dashboard", "Dashboard", "Storage, backups and quick actions at a glance"),
    ("types", "Browse by type", "Documents, photos, videos, PDFs and more, with counts"), ("search", "Search first", "A big search box, and where you left off"),
];
const THEMES: [(&str, &str); 3] = [("system", "Like the system"), ("light", "Light"), ("dark", "Dark")];

/// "Restart" was pressed.
static AGAIN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Once this one is gone: only one Nimbus runs at a time.
pub fn start_again() {
    if !AGAIN.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let Some(app) = std::env::var_os("APPIMAGE").or_else(|| Some(std::env::current_exe().ok()?.into())) else { return };
    // (With its window, also when this one was started hidden at login.)
    let _ = std::process::Command::new(app).args(std::env::args().skip(1).filter(|a| a != crate::desk::HIDDEN)).spawn();
}

/// Reads the settings and looks like them, before there's anything on screen.
pub fn begin() {
    let at = glib::user_config_dir().join(ID).join("settings.json");
    if let Ok(s) = now(json!({ "call": "settings", "at": at })) {
        wear(&s);
    }
}

/// They changed some other way.
pub fn wear_again() {
    if let Ok(s) = now(json!({ "call": "settings" })) {
        wear(&s);
    }
}

thread_local!(static COLOUR: gtk::CssProvider = {
    let p = gtk::CssProvider::new();
    gtk::style_context_add_provider_for_display(&gtk::gdk::Display::default().expect("no screen"), &p, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
    p
});
/// The theme and colour someone chose.
fn wear(s: &Value) {
    let style = adw::StyleManager::default();
    style.set_color_scheme(match s["theme"].as_str() { Some("light") => adw::ColorScheme::ForceLight, Some("dark") => adw::ColorScheme::ForceDark, _ => adw::ColorScheme::Default });
    let mine = s["accents"].as_array().and_then(|a| a.iter().find(|a| a["id"] == s["accent"]));
    COLOUR.with(|p| p.load_from_string(&mine.map_or(String::new(), |a| {
        let words = text(a, if style.is_dark() { "dark" } else { "light" });
        format!("@define-color accent_bg_color {}; @define-color accent_fg_color white; @define-color accent_color {words};", text(a, "fill"))
    })));
}

/// The notes' bits of Markdown, as labels.
fn notes(blocks: &Value) -> gtk::Box {
    let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).build();
    for b in blocks.as_array().into_iter().flatten() {
        let words: String = b["parts"].as_array().into_iter().flatten().map(|p| {
            let t = glib::markup_escape_text(&text(p, "text")).to_string();
            match p {
                _ if p["bold"] == true => format!("<b>{t}</b>"),
                _ if p["slanted"] == true => format!("<i>{t}</i>"),
                _ if p["code"] == true => format!("<tt>{t}</tt>"),
                _ if p["link"].is_string() => format!("<a href=\"{}\">{t}</a>", glib::markup_escape_text(&text(p, "link"))),
                _ => t,
            }
        }).collect();
        let line = gtk::Box::builder().spacing(10).build();
        if b["item"] == true {
            line.append(&gtk::Label::builder().label("•").valign(gtk::Align::Start).css_classes(["dim-label"]).build());
        }
        line.append(&gtk::Label::builder().label(words).use_markup(true).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).xalign(0.0).hexpand(true).build());
        all.append(&line);
    }
    all
}

fn window(title: &str, child: &impl IsA<gtk::Widget>, below: Option<&gtk::Box>) -> adw::Dialog {
    let scroll = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(child).build();
    let view = adw::ToolbarView::builder().content(&scroll).build();
    view.add_top_bar(&adw::HeaderBar::new());
    if let Some(b) = below {
        view.add_bottom_bar(b);
    }
    adw::Dialog::builder().title(title).content_width(520).child(&view).build()
}
fn room(w: &impl IsA<gtk::Widget>) {
    w.set_margin_start(24);
    w.set_margin_end(24);
    w.set_margin_top(6);
    w.set_margin_bottom(24);
}

/// With the certificates this computer trusts, and its proxy.
pub fn web() -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
    ureq::Agent::config_builder().tls_config(tls).timeout_global(Some(Duration::from_secs(20))).build().new_agent()
}

/// GitHub's answer. The demo account has one of its own.
async fn fetch(url: String, demo: bool) -> Result<String, Problem> {
    if demo {
        return Ok("demo".into());
    }
    gio::spawn_blocking(move || {
        let r = web().get(&url).header("User-Agent", "Nimbus").header("Accept", "application/vnd.github+json").call();
        r.and_then(|mut r| r.body_mut().read_to_string()).map_err(|e| Problem::new("Couldn't check for a new version. Try again later.", &format!("UPDATE {e}")))
    }).await.unwrap_or_else(|_| Err(Problem::new("Couldn't check for a new version. Try again later.", "UPDATE")))
}

impl Ui {
    pub fn connect_about(self: &Rc<Self>) {
        self.action("settings", |ui| if ui.showing_files() { ui.settings() });
        self.action("report", |ui| ui.report());
        let ui = Rc::downgrade(self);
        self.files.newer.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { if ui.fetched.borrow().is_some() { ui.restart() } else { ui.show_newer() } });
    }

    /// Once the files are on screen: the notes after an update, and a look for a newer version twice a day.
    pub fn opened(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let Ok(a) = ask(json!({ "call": "about", "opened": true })).await else { return };
            if a["updated"] == true {
                ui.whats_new(&a);
            }
            if a["due"] == true {
                // Nobody asked for this one, so a problem with it isn't shown.
                if matches!(ui.look_for_newer(false).await, Ok(true)) && ui.newer.borrow()["quietly"] == true && ui.files.newer.is_revealed() {
                    ui.update(true);
                }
            }
        });
    }

    fn whats_new(self: &Rc<Self>, about: &Value) {
        let all = notes(&about["notes"]);
        room(&all);
        window(&format!("What's new in Nimbus {}", text(about, "version")), &all, None).present(Some(&self.window));
    }

    /// Whether there's a newer version.
    async fn look_for_newer(self: &Rc<Self>, asked: bool) -> Result<bool, Problem> {
        let about = simple("about").await?;
        let r = ask(json!({ "call": "releases", "answer": fetch(text(&about, "ask"), self.demo).await? })).await?;
        let newer = r["newer"] == true;
        if newer && self.fetched.borrow().as_deref() != r["version"].as_str() {
            self.fetched.take();
            self.files.newer.set_button_label(Some("What's new"));
            self.files.newer.set_title(&format!("Nimbus {} is available", text(&r, "version")));
        }
        self.files.newer.set_revealed(newer && (asked || r["skipped"] != true));
        self.newer.replace(r);
        Ok(newer)
    }

    /// Gets the new version ready. The next start uses it, and "Restart" does that at once.
    fn update(self: &Rc<Self>, quiet: bool) {
        let ui = self.clone();
        let job = (!quiet).then(|| Job::new(&self.files, "Getting the new version"));
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "update", "op": job.as_ref().map(|j| j.op.clone()) })).await;
            if let Some(j) = job { j.done(&ui.files); }
            match r {
                Ok(a) => {
                    let v = text(&a, "version").to_string();
                    ui.files.newer.set_title(&format!("Nimbus {v} is ready"));
                    ui.files.newer.set_button_label(Some("Restart"));
                    ui.files.newer.set_revealed(true);
                    ui.fetched.replace(Some(v));
                }
                Err(p) => if !quiet { ui.trouble(p) },
            }
        });
    }
    fn restart(&self) {
        AGAIN.store(true, std::sync::atomic::Ordering::Relaxed);
        self.quit();
    }

    fn show_newer(self: &Rc<Self>) {
        let r = self.newer.borrow().clone();
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).build();
        room(&all);
        for c in r["changes"].as_array().into_iter().flatten() {
            let day = c["date"].as_i64().and_then(|d| glib::DateTime::from_unix_local(d / 1000).ok()).and_then(|d| d.format("%e %B %Y").ok()).unwrap_or_default();
            all.append(&gtk::Label::builder().label(format!("Nimbus {}", text(c, "version"))).xalign(0.0).css_classes(["heading"]).margin_top(6).build());
            all.append(&gtk::Label::builder().label(day.trim()).xalign(0.0).css_classes(["dim-label", "caption"]).build());
            all.append(&notes(&c["notes"]));
        }
        let installs = r["installs"] == true;
        let get = gtk::Button::builder().label(if installs { "Update" } else { "Download" }).css_classes(["suggested-action", "pill"]).build();
        let skip = gtk::Button::builder().label("Skip this version").css_classes(["pill"]).build();
        let below = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).margin_top(12).margin_bottom(18).build();
        below.append(&skip);
        below.append(&get);
        let d = window(&format!("Nimbus {} is available", text(&r, "version")), &all, Some(&below));
        d.set_focus(Some(&get));
        let (ui, w, to) = (self.clone(), d.downgrade(), r["download"].as_str().or(r["page"].as_str()).unwrap_or_default().to_string());
        get.connect_clicked(move |_| {
            if installs { ui.update(false) } else { ui.browse(&to) }
            if let Some(w) = w.upgrade() { w.close(); }
        });
        let (ui, w) = (self.clone(), d.downgrade());
        skip.connect_clicked(move |_| {
            ui.set_likes(json!({ "skipped": text(&r, "version") }));
            ui.files.newer.set_revealed(false);
            if let Some(w) = w.upgrade() { w.close(); }
        });
        d.present(Some(&self.window));
    }

    fn browse(self: &Rc<Self>, url: &str) {
        let ui = self.clone();
        gtk::UriLauncher::new(url).launch(Some(&self.window), gio::Cancellable::NONE, move |r| if r.is_err() {
            ui.trouble(Problem::new("No web browser could be opened.", "NO_BROWSER"));
        });
    }

    pub fn set_likes(self: &Rc<Self>, set: Value) {
        match now(json!({ "call": "settings", "set": set })) {
            Ok(s) => wear(&s),
            Err(p) => self.trouble(p),
        }
    }

    // ---- settings ------------------------------------------------------------------------------

    fn settings(self: &Rc<Self>) {
        self.settings_at("");
    }
    /// Files go somewhere else in Telegram from now on.
    fn ask_keep_in(self: &Rc<Self>, saved: bool, settings: glib::WeakRef<adw::PreferencesDialog>) {
        let about = if saved { "New files will be stored in Saved Messages, and your library shows those instead of the private channel. What's in the channel stays there: switch back to see it." } else { "New files will be stored in a private channel made for Nimbus. Your library shows the channel, and what Nimbus put in Saved Messages." };
        let d = adw::AlertDialog::new(Some("Switch storage?"), Some(&format!("{about} Offline files and backups set up on this computer are forgotten.")));
        d.add_responses(&[("cancel", "Cancel"), ("switch", "Switch")]);
        d.set_response_appearance("switch", adw::ResponseAppearance::Suggested);
        d.set_close_response("cancel");
        let ui = self.clone();
        glib::spawn_future_local(async move {
            if d.choose_future(&ui.window).await != "switch" { return }
            if let Some(w) = settings.upgrade() { w.close(); }
            ui.other_library(json!({ "call": "keepIn", "saved": saved })).await;
        });
    }
    /// After this call another library is shown, like after signing in again.
    pub async fn other_library(self: &Rc<Self>, call: Value) {
        match ask(call).await {
            Ok(a) => {
                self.save(text(&a, "saved"));
                crate::items::forget_pictures();
                self.files.reset();
                self.open_library(false);
            }
            Err(p) => self.trouble(p),
        }
    }
    /// The settings, with one of the pages on top.
    pub fn settings_at(self: &Rc<Self>, at: &str) {
        let s = match now(json!({ "call": "settings" })) {
            Ok(s) => s,
            Err(p) => return self.trouble(p),
        };
        let page = adw::PreferencesPage::builder().title("General").icon_name("emblem-system-symbolic").build();
        let group = |title: &str| {
            let g = adw::PreferencesGroup::builder().title(title).build();
            page.add(&g);
            g
        };
        let d = adw::PreferencesDialog::builder().title("Settings").content_height(640).build();
        // A row that does something when it's pressed.
        let press = |title: &str, about: &str, act: Box<dyn Fn(&Rc<Ui>, &adw::ActionRow)>| {
            let r = adw::ActionRow::builder().title(title).subtitle(about).activatable(true).build();
            r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
            let ui = self.clone();
            r.connect_activated(move |r| act(&ui, r));
            r
        };

        let g = group("Account");
        let who = adw::ActionRow::builder().use_markup(false).title(self.files.whose()).subtitle("Your files are kept in your own Telegram account.").build();
        let out = gtk::Button::builder().label("Sign out").valign(gtk::Align::Center).css_classes(["destructive-action"]).build();
        let (ui, w) = (self.clone(), d.downgrade());
        out.connect_clicked(move |_| {
            if let Some(w) = w.upgrade() { w.close(); }
            ui.confirm_sign_out();
        });
        who.add_suffix(&out);
        g.add(&who);

        let g = group("Appearance");
        let theme = adw::ComboRow::builder().title("Theme").model(&gtk::StringList::new(&THEMES.map(|t| t.1))).selected(THEMES.iter().position(|t| s["theme"] == t.0).unwrap_or(0) as u32).build();
        let ui = self.clone();
        theme.connect_selected_notify(move |r| ui.set_likes(json!({ "theme": THEMES[r.selected() as usize].0 })));
        g.add(&theme);
        let colour = adw::ActionRow::builder().title("Colour").build();
        let dots = gtk::Box::builder().spacing(8).valign(gtk::Align::Center).build();
        let mut first: Option<gtk::CheckButton> = None;
        let own = json!({ "id": "system", "name": "Like the system" });
        for a in std::iter::once(&own).chain(s["accents"].as_array().into_iter().flatten()) {
            let id = text(a, "id");
            let b = gtk::CheckButton::builder().tooltip_text(text(a, "name")).css_classes(["colour".to_string(), format!("colour-{id}")]).active(s["accent"] == id.as_str()).build();
            b.update_property(&[gtk::accessible::Property::Label(&text(a, "name"))]);
            b.set_group(first.as_ref());
            first.get_or_insert(b.clone());
            let ui = self.clone();
            b.connect_toggled(move |b| if b.is_active() { ui.set_likes(json!({ "accent": id })) });
            dots.append(&b);
        }
        colour.add_suffix(&dots);
        g.add(&colour);
        let look = adw::ComboRow::builder().title("Home screen").model(&gtk::StringList::new(&LOOKS.map(|t| t.1))).selected(LOOKS.iter().position(|t| s["layout"] == t.0).unwrap_or(0) as u32).build();
        look.set_subtitle(LOOKS[look.selected() as usize].2);
        let ui = self.clone();
        look.connect_selected_notify(move |r| {
            let l = LOOKS[r.selected() as usize];
            r.set_subtitle(l.2);
            ui.set_likes(json!({ "layout": l.0 }));
            ui.show(false);
        });
        g.add(&look);

        self.protection(&group("Protection"), &s);

        let g = group("Uploads");
        let saved = now(json!({ "call": "keptIn" })).is_ok_and(|k| k["saved"] == true);
        let kept = adw::ActionRow::builder().title("Files are kept in").subtitle(if saved { "Saved Messages, mixed with your other saved messages" } else { "A private channel only you can see" }).build();
        let switch = gtk::Button::builder().label("Switch…").valign(gtk::Align::Center).build();
        let (ui, w) = (self.clone(), d.downgrade());
        switch.connect_clicked(move |_| ui.ask_keep_in(!saved, w.clone()));
        kept.add_suffix(&switch);
        // A copy of another library is where it is.
        if now(json!({ "call": "secondCopy" })).is_ok_and(|c| c["open"] != true) { g.add(&kept) }
        let at_once = adw::ComboRow::builder().title("Upload at once").subtitle("More can be faster on a good connection").model(&gtk::StringList::new(&["1 file", "2 files", "3 files", "4 files"])).selected(s["uploads"].as_u64().unwrap_or(2).clamp(1, 4) as u32 - 1).build();
        let ui = self.clone();
        at_once.connect_selected_notify(move |r| ui.set_likes(json!({ "uploads": r.selected() + 1 })));
        g.add(&at_once);
        let split = adw::ComboRow::builder().title("Split files larger than").subtitle("Bigger files are stored in parts and joined when you open them").model(&gtk::StringList::new(&SPLITS.map(|t| t.1)))
            .selected(SPLITS.iter().position(|t| s["splitMB"] == t.0).unwrap_or(4) as u32).build();
        let ui = self.clone();
        split.connect_selected_notify(move |r| ui.set_likes(json!({ "splitMB": SPLITS[r.selected() as usize].0 })));
        g.add(&split);
        for (id, title, about) in [("thumbnails", "Make small pictures", "For photos"), ("checksums", "Keep a checksum", "Shows later whether a file is still the same")] {
            let r = adw::SwitchRow::builder().title(title).subtitle(about).active(s[id] == true).build();
            let ui = self.clone();
            r.connect_active_notify(move |r| ui.set_likes(json!({ id: r.is_active() })));
            g.add(&r);
        }

        let g = group("Playing");
        for (id, title, about) in [("rememberPosition", "Go on where I stopped", "For videos"), ("autoplayNext", "Play the next video", "When one ends, the one after it in the list starts")] {
            let r = adw::SwitchRow::builder().title(title).subtitle(about).active(s[id] == true).build();
            let ui = self.clone();
            r.connect_active_notify(move |r| ui.set_likes(json!({ id: r.is_active() })));
            g.add(&r);
        }

        self.smart_group(&page, &d);

        self.running_group(&group("Running in the background"));

        let g = group("This computer");
        let kept = adw::ActionRow::builder().title("Pictures and opened files").subtitle("Kept here so they show at once").build();
        let clear = gtk::Button::builder().label("Clear").valign(gtk::Align::Center).build();
        kept.add_suffix(&clear);
        g.add(&kept);
        let count = {
            let kept = kept.clone();
            move |clear: bool| {
                let kept = kept.clone();
                glib::spawn_future_local(async move {
                    if let Ok(a) = ask(json!({ "call": "kept", "clear": clear })).await {
                        kept.set_subtitle(&format!("{}, kept here so they show at once", glib::format_size(a["bytes"].as_u64().unwrap_or(0))));
                    }
                });
            }
        };
        count(false);
        clear.connect_clicked(move |_| count(true));
        let here = now(json!({ "call": "overview" })).map(|o| o["offline"].clone()).unwrap_or_default();
        let n = here["files"].as_u64().unwrap_or(0);
        let offline = adw::ActionRow::builder().title("Offline files").subtitle(if n == 0 { "None yet. Right-click a file and choose “Keep offline”.".to_string() } else { format!("{}, {}", crate::items::count(n), crate::items::size(&here["bytes"])) }).build();
        if n > 0 {
            let b = gtk::Button::builder().label("Remove all").valign(gtk::Align::Center).build();
            offline.add_suffix(&b);
            let (ui, row) = (self.clone(), offline.clone());
            b.connect_clicked(move |b| {
                let (ui, row, b) = (ui.clone(), row.clone(), b.clone());
                glib::spawn_future_local(async move {
                    match ask(json!({ "call": "dropOffline" })).await {
                        Ok(_) => { b.set_visible(false); row.set_subtitle("Removed from this computer. The files are still in Telegram."); ui.show(false); }
                        Err(p) => ui.trouble(p),
                    }
                });
            });
        }
        g.add(&offline);

        let g = group("About");
        let about = now(json!({ "call": "about" })).unwrap_or_default();
        let v = text(&about, "version");
        let auto = adw::SwitchRow::builder().title("Look for new versions").subtitle("When Nimbus starts").active(s["autoUpdate"] == true).build();
        let ui = self.clone();
        auto.connect_active_notify(move |r| ui.set_likes(json!({ "autoUpdate": r.is_active() })));
        let w = d.downgrade();
        let checking = Rc::new(Cell::new(false));
        g.add(&press("Check for a new version", &format!("This is Nimbus {v}"), Box::new(move |ui, row| {
            if checking.replace(true) { return; }
            row.set_subtitle("Checking…");
            let (ui, row, w, v, checking) = (ui.clone(), row.clone(), w.clone(), v.clone(), checking.clone());
            glib::spawn_future_local(async move {
                let r = ui.look_for_newer(true).await;
                checking.set(false);
                row.set_subtitle(&if let Ok(false) = r { format!("Nimbus {v} is the newest version") } else { format!("This is Nimbus {v}") });
                match r {
                    Ok(true) => {
                        if let Some(w) = w.upgrade() { w.close(); }
                        ui.show_newer();
                    }
                    Ok(false) => {}
                    Err(p) => ui.trouble(p),
                }
            });
        })));
        g.add(&auto);
        g.add(&press("What's new", "In the version you're using", Box::new(move |ui, _| ui.whats_new(&about))));
        g.add(&press("Keyboard shortcuts", "", Box::new(|ui, _| ui.keys())));
        g.add(&press("Report a problem", "You see everything before it's sent", Box::new(|ui, _| ui.report())));
        d.add(&page);
        self.backup_page(&d);
        self.sharing_page(&d);
        self.drive_page(&d);
        if !at.is_empty() {
            d.set_visible_page_name(at);
        }
        d.present(Some(&self.window));
    }

    // ---- report a problem ----------------------------------------------------------------------

    fn report(self: &Rc<Self>) {
        let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).build();
        room(&all);
        let words = |t: &str| gtk::Label::builder().label(t).wrap(true).xalign(0.0).build();
        all.append(&words("This opens a report on GitHub with the details filled in. You can read and change it there, and nothing is sent until you press Submit."));
        all.append(&gtk::Label::builder().label("What were you doing?").xalign(0.0).css_classes(["heading"]).build());
        let note = gtk::TextView::builder().wrap_mode(gtk::WrapMode::WordChar).top_margin(10).bottom_margin(10).left_margin(10).right_margin(10).height_request(90).accepts_tab(false).build();
        note.update_property(&[gtk::accessible::Property::Label("What were you doing?")]);
        all.append(&gtk::Frame::builder().child(&note).build());
        let inside = gtk::Label::builder().wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).xalign(0.0).selectable(true).css_classes(["monospace", "caption"]).margin_top(8).build();
        all.append(&gtk::Expander::builder().label("What's in the report").child(&inside).build());
        let copy = gtk::Button::builder().label("Copy").css_classes(["pill"]).build();
        let open = gtk::Button::builder().label("Open on GitHub").css_classes(["suggested-action", "pill"]).build();
        let below = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).margin_top(12).margin_bottom(18).build();
        below.append(&copy);
        below.append(&open);

        let system = glib::os_info("PRETTY_NAME").unwrap_or_else(|| "Linux".into());
        let language = glib::language_names().first().map(|l| l.to_string()).unwrap_or_default();
        let made = move |b: &gtk::TextBuffer| now(json!({ "call": "report", "note": b.text(&b.start_iter(), &b.end_iter(), false).as_str(), "system": system.as_str(), "language": language })).unwrap_or_default();
        let made = Rc::new(made);
        let show = { let (made, inside) = (made.clone(), inside.clone()); move |b: &gtk::TextBuffer| inside.set_label(&text(&made(b), "text")) };
        show(&note.buffer());
        note.buffer().connect_changed(show);
        let d = window("Report a problem", &all, Some(&below));
        d.set_focus(Some(&note));
        let (ui, m, b) = (self.clone(), made.clone(), note.buffer());
        copy.connect_clicked(move |c| {
            ui.window.clipboard().set_text(&text(&m(&b), "text"));
            c.set_label("Copied");
        });
        let (ui, w, b) = (self.clone(), d.downgrade(), note.buffer());
        open.connect_clicked(move |_| {
            let r = made(&b);
            if r["trimmed"] == true {
                ui.window.clipboard().set_text(&text(&r, "text"));
                ui.files.toast("The report is copied. Paste it on GitHub: it didn't fit in the link.");
            }
            ui.browse(&text(&r, "url"));
            if let Some(w) = w.upgrade() { w.close(); }
        });
        d.present(Some(&self.window));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// cargo test -- --ignored
    #[test]
    #[ignore = "asks GitHub"]
    fn github_answers() {
        let about = now(json!({ "call": "about" })).ok().unwrap();
        let answer = glib::MainContext::new().block_on(fetch(text(&about, "ask"), false)).map_err(|p| p.code).unwrap();
        assert!(now(json!({ "call": "releases", "answer": answer })).is_ok_and(|r| r["newer"].is_boolean()));
    }
}

//! What Nimbus does on the desktop besides its window: it can keep running with the window closed, start when someone
//! logs in, and show the files as a drive in the file manager.
use crate::engine::{ask, now, text, ID, NAME};
use crate::backup::when;
use crate::window::Ui;
use adw::prelude::*;
use gtk::{gio, glib};
use ksni::blocking::TrayMethods;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;

pub const HIDDEN: &str = "--hidden";

enum Press {
    Open,
    Quit,
}
/// The icon by the clock. It lives on a thread of its own.
struct Icon {
    line: String,
    dark: bool,
    press: async_channel::Sender<Press>,
}
impl ksni::Tray for Icon {
    fn id(&self) -> String {
        ID.into()
    }
    fn title(&self) -> String {
        NAME.into()
    }
    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let Ok(p) = gtk::gdk_pixbuf::Pixbuf::from_read(crate::logo::bytes(self.dark)) else { return vec![] };
        [24, 48].iter().filter_map(|n| {
            let p = p.scale_simple(*n, *n, gtk::gdk_pixbuf::InterpType::Hyper)?.add_alpha(false, 0, 0, 0).ok()?;
            let (line, data) = (p.rowstride() as usize, p.read_pixel_bytes());
            let data = (0..*n as usize).flat_map(|y| data[y * line..y * line + *n as usize * 4].chunks(4).flat_map(|c| [c[3], c[0], c[1], c[2]]).collect::<Vec<_>>()).collect();
            Some(ksni::Icon { width: *n, height: *n, data })
        }).collect()
    }
    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip { title: "Nimbus".into(), description: self.line.clone(), ..Default::default() }
    }
    fn activate(&mut self, _x: i32, _y: i32) {
        let _ = self.press.try_send(Press::Open);
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        use ksni::menu::StandardItem;
        let mut all = vec![];
        if !self.line.is_empty() {
            all.push(StandardItem { label: self.line.replace('_', "__"), enabled: false, ..Default::default() }.into());
            all.push(ksni::MenuItem::Separator);
        }
        all.push(StandardItem { label: "Open Nimbus".into(), activate: Box::new(|i: &mut Icon| drop(i.press.try_send(Press::Open))), ..Default::default() }.into());
        all.push(ksni::MenuItem::Separator);
        all.push(StandardItem { label: "Quit Nimbus".into(), activate: Box::new(|i: &mut Icon| drop(i.press.try_send(Press::Quit))), ..Default::default() }.into());
        all
    }
}
#[derive(Default)]
pub struct Desk {
    icon: RefCell<Option<ksni::blocking::Handle<Icon>>>,
    keeps: Cell<bool>,
    /// The person wants the app gone, not only its window.
    quits: Cell<bool>,
}

/// The file that starts the app at login.
fn at_login() -> PathBuf {
    glib::user_config_dir().join("autostart").join(format!("{ID}.desktop"))
}
fn start_at_login(on: bool) -> std::io::Result<()> {
    let to = at_login();
    if !on {
        return if to.exists() { std::fs::remove_file(to) } else { Ok(()) };
    }
    let me = std::env::var_os("APPIMAGE").map(PathBuf::from).map_or_else(std::env::current_exe, Ok)?;
    // In quotes, with what the rules for these files want written differently.
    let me: String = me.to_string_lossy().chars().flat_map(|c| match c {
        '\\' => vec!['\\'; 4],
        '"' | '`' | '$' => vec!['\\', '\\', c],
        '%' => vec!['%', '%'],
        c => vec![c],
    }).collect();
    std::fs::create_dir_all(to.parent().unwrap())?;
    std::fs::write(to, format!("[Desktop Entry]\nType=Application\nName={NAME}\nExec=\"{me}\" {HIDDEN}\nX-GNOME-Autostart-enabled=true\n"))
}

/// The app before this one has its own file for that, and where it points can be gone: it becomes this one's.
fn from_earlier() {
    let old = glib::user_config_dir().join("autostart/nimbus.desktop");
    let Ok(said) = std::fs::read_to_string(&old) else { return };
    // Turned off in the system's own list, it stays off.
    if said.contains("X-GNOME-Autostart-enabled=false") || said.contains("Hidden=true") || start_at_login(true).is_ok() {
        let _ = std::fs::remove_file(old);
    }
}

/// One line about the backups, for the icon.
fn line() -> String {
    let v = now(json!({ "call": "line" })).unwrap_or_default();
    match v["at"].as_i64() {
        Some(_) => format!("{} {}", text(&v, "words"), when(&v["at"])),
        None => text(&v, "words"),
    }
}

impl Ui {
    pub fn keeps_running(&self) -> bool {
        self.desk.keeps.get()
    }
    pub fn connect_running(self: &Rc<Self>) {
        if crate::engine::IN_PLACE {
            from_earlier();
        }
        self.keep_running(crate::lock::setting("keepRunning"));
        let ui = Rc::downgrade(self);
        self.window.connect_close_request(move |w| {
            let Some(ui) = ui.upgrade().filter(|ui| ui.desk.keeps.get() && !ui.desk.quits.get()) else { return glib::Propagation::Proceed };
            ui.hush();
            w.set_visible(false);
            glib::Propagation::Stop
        });
        self.action("quit", |ui| ui.quit());
        let ui = Rc::downgrade(self);
        glib::timeout_add_seconds_local(5, move || {
            let Some(ui) = ui.upgrade() else { return glib::ControlFlow::Break };
            if let Some(i) = &*ui.desk.icon.borrow() {
                let line = line();
                i.update(|i| if i.line != line { i.line = line });
            }
            glib::ControlFlow::Continue
        });
    }
    pub(crate) fn quit(&self) {
        self.desk.quits.set(true);
        if let Some(i) = self.desk.icon.take() {
            i.shutdown();
        }
        // A window that was never shown can't be closed.
        if self.window.is_realized() { self.window.close() } else { self.window.destroy() }
    }
    /// The logo is the other one now.
    pub fn relogo(&self) {
        if let Some(i) = &*self.desk.icon.borrow() { i.update(|i| i.dark = crate::logo::dark()); }
    }
    /// Places or takes away the icon. Some desktops have no place for one, or only get it later.
    fn keep_running(self: &Rc<Self>, on: bool) {
        self.desk.keeps.set(on);
        if !on {
            if let Some(i) = self.desk.icon.take() { i.shutdown(); }
            return;
        }
        if self.desk.icon.borrow().is_some() {
            return;
        }
        let (press, pressed) = async_channel::unbounded();
        let Ok(i) = (Icon { line: line(), dark: crate::logo::dark(), press }).assume_sni_available(true).spawn() else { return };
        self.desk.icon.replace(Some(i));
        let ui = Rc::downgrade(self);
        glib::spawn_future_local(async move {
            while let Ok(p) = pressed.recv().await {
                let Some(ui) = ui.upgrade() else { return };
                match p {
                    Press::Open => ui.window.present(),
                    Press::Quit => ui.quit(),
                }
            }
        });
    }

    /// Whether this desktop shows such icons at all.
    async fn has_tray(&self) -> bool {
        let Ok(bus) = gio::bus_get_future(gio::BusType::Session).await else { return false };
        bus.call_future(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", Some(&("org.kde.StatusNotifierWatcher",).to_variant()), None, gio::DBusCallFlags::NONE, 2000).await
            .ok().and_then(|v| v.child_value(0).get::<bool>()).unwrap_or(false)
    }

    pub fn running_group(self: &Rc<Self>, g: &adw::PreferencesGroup) {
        let keep = adw::SwitchRow::builder().title("Keep running when the window is closed").subtitle("Folder backup, uploads and the drive carry on. Open or quit Nimbus from its icon in the tray.").active(self.desk.keeps.get()).build();
        let login = adw::SwitchRow::builder().title("Start when I log in").active(at_login().exists()).build();
        let words = |on: bool| if on { "Starts without a window" } else { "Turn on “Keep running” first" };
        login.set_subtitle(words(keep.is_active()));
        login.set_sensitive(keep.is_active());
        g.add(&keep);
        g.add(&login);
        let (ui, row) = (self.clone(), keep.clone());
        glib::spawn_future_local(async move {
            if !ui.has_tray().await {
                row.set_subtitle("Folder backup, uploads and the drive carry on. This desktop has no tray: open Nimbus again to get its window back, and quit it with Ctrl+Q.");
            }
        });
        let (ui, l) = (self.clone(), login.clone());
        keep.connect_active_notify(move |r| {
            let on = r.is_active();
            ui.set_likes(json!({ "keepRunning": on }));
            ui.keep_running(on);
            l.set_sensitive(on);
            l.set_subtitle(words(on));
            if !on { l.set_active(false) }
        });
        let ui = self.clone();
        login.connect_active_notify(move |r| {
            if let Err(e) = start_at_login(r.is_active()) {
                ui.files.toast(&format!("Couldn't change that: {e}"));
                if r.is_active() { r.set_active(false) }
            }
        });
    }

    /// Settings, Drive.
    pub fn drive_page(self: &Rc<Self>, d: &adw::PreferencesDialog) {
        let page = adw::PreferencesPage::builder().title("Drive").name("drive").icon_name("drive-harddisk-symbolic").build();
        let g = adw::PreferencesGroup::new();
        page.add(&g);
        let v = now(json!({ "call": "drive" })).unwrap_or_default();
        let on = adw::SwitchRow::builder().title("Open Nimbus as a drive").subtitle("Your folders show up in your file manager, and other apps can open files straight from Nimbus.").active(v["on"] == true).build();
        g.add(&on);
        let how = adw::PreferencesGroup::builder()
            .description("If your file manager doesn't open it: in Files, choose Other Locations (or Network) and paste the address under Connect to Server. In Dolphin, type it in the address bar with webdav:// in place of dav://.\n\nIt's only for reading: open and copy files from it, and add or change files in Nimbus. It works while Nimbus is running, only on this computer. Trash, earlier versions and your vault aren't in it, and it's closed while Nimbus is locked.").build();
        let at = adw::ActionRow::builder().title("Address").use_markup(false).subtitle_selectable(true).css_classes(["property"]).build();
        let copy = gtk::Button::builder().icon_name("edit-copy-symbolic").tooltip_text("Copy the address").valign(gtk::Align::Center).css_classes(["flat"]).build();
        copy.update_property(&[gtk::accessible::Property::Label("Copy the address")]);
        let open = gtk::Button::builder().label("Open").valign(gtk::Align::Center).build();
        at.add_suffix(&copy);
        at.add_suffix(&open);
        let new = adw::ActionRow::builder().title("New address…").subtitle("The one there is now stops working").activatable(true).build();
        new.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
        how.add(&at);
        how.add(&new);
        page.add(&how);
        let show = {
            let (at, how, on) = (at.clone(), how.clone(), on.clone());
            move |v: &Value| {
                let url = text(v, "url").replacen("http:", "dav:", 1);
                how.set_visible(!url.is_empty());
                at.set_subtitle(&url);
                if let Some(e) = v["error"].as_str() { on.set_subtitle(e) }
            }
        };
        show(&v);
        let set = {
            let (ui, w) = (self.clone(), d.downgrade());
            move |request: Value, then: Option<&'static str>| {
                let (ui, show, w) = (ui.clone(), show.clone(), w.clone());
                glib::spawn_future_local(async move {
                    match ask(request).await {
                        Ok(v) => { show(&v); if let (Some(t), Some(w)) = (then, w.upgrade()) { w.add_toast(adw::Toast::new(t)) } }
                        Err(p) => ui.trouble(p),
                    }
                });
            }
        };
        let s = set.clone();
        on.connect_active_notify(move |r| s(json!({ "call": "driveSet", "on": r.is_active() }), None));
        let (ui, a, w) = (self.clone(), at.clone(), d.downgrade());
        copy.connect_clicked(move |_| {
            ui.window.clipboard().set_text(&a.subtitle().unwrap_or_default());
            if let Some(w) = w.upgrade() { w.add_toast(adw::Toast::new("Address copied")) }
        });
        let (ui, a, w) = (self.clone(), at, d.downgrade());
        open.connect_clicked(move |_| {
            let w = w.clone();
            gtk::UriLauncher::new(&a.subtitle().unwrap_or_default()).launch(Some(&ui.window), gio::Cancellable::NONE, move |r| if let (Err(_), Some(w)) = (r, w.upgrade()) {
                w.add_toast(adw::Toast::new("This computer has no app that opens it by itself. See below how to add it."));
            });
        });
        let ui = self.clone();
        new.connect_activated(move |_| {
            let q = adw::AlertDialog::new(Some("New drive address?"), Some("The current address stops working. Drives you added with it need the new one."));
            q.add_responses(&[("cancel", "Cancel"), ("yes", "New address")]);
            q.set_response_appearance("yes", adw::ResponseAppearance::Destructive);
            q.set_close_response("cancel");
            let set = set.clone();
            q.connect_response(Some("yes"), move |_, _| set(json!({ "call": "driveSet", "on": true, "renew": true }), Some("The drive has a new address")));
            q.present(Some(&ui.window));
        });
        d.add(&page);
    }
}

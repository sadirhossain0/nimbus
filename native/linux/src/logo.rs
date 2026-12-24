//! The logo, light or dark like the app: on the window, by the clock, on the first page, and where the system keeps it.
use crate::engine::{cache, ID};
use adw::prelude::*;
use gtk::{gdk, gio, glib};

pub fn dark() -> bool {
    adw::StyleManager::default().is_dark()
}
pub fn bytes(dark: bool) -> &'static [u8] {
    if dark { include_bytes!("../../../public/icon-dark.png") } else { include_bytes!("../../../public/icon-light.png") }
}
pub fn picture(dark: bool) -> Option<gdk::Texture> {
    gdk::Texture::from_bytes(&glib::Bytes::from_static(bytes(dark))).ok()
}
fn name(dark: bool) -> String {
    format!("{ID}-{}", if dark { "dark" } else { "light" })
}
/// Icon themes only read files.
pub fn begin() {
    let Some(display) = gdk::Display::default() else { return };
    let at = cache().join("logo");
    let into = at.join("hicolor/512x512/apps");
    if std::fs::create_dir_all(&into).is_ok() {
        for d in [false, true] {
            let _ = std::fs::write(into.join(name(d) + ".png"), bytes(d));
        }
        gtk::IconTheme::for_display(&display).add_search_path(&at);
    }
}
pub fn wear(window: &adw::ApplicationWindow, dark: bool) {
    window.set_icon_name(Some(&name(dark)));
    // Installed: the menu and the dock take it from the person's own icons before the system's.
    if gio::DesktopAppInfo::new(&format!("{ID}.desktop")).is_none() {
        return;
    }
    let theme = glib::user_data_dir().join("icons/hicolor");
    let into = theme.join("512x512/apps");
    gio::spawn_blocking(move || {
        let to = into.join(format!("{ID}.png"));
        if std::fs::read(&to).is_ok_and(|b| b == bytes(dark)) || std::fs::create_dir_all(&into).is_err() {
            return;
        }
        let part = into.join(format!(".{ID}.part"));
        // They look again when the folder itself has changed.
        if std::fs::write(&part, bytes(dark)).and_then(|()| std::fs::rename(&part, &to)).is_ok() {
            let mark = theme.join(format!(".{ID}"));
            let _ = std::fs::write(&mark, "").and_then(|()| std::fs::remove_file(&mark));
        }
    });
}

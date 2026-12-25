//! Nimbus for Linux. Everything that isn't a screen is in ../core.
mod about;
mod backup;
mod carry;
mod deck;
mod desk;
mod earlier;
mod engine;
mod flight;
mod files;
mod items;
mod moves;
mod lock;
mod logo;
mod welcome;
mod window;

use adw::prelude::*;
use gtk::glib;

fn main() -> glib::ExitCode {
    let demo = std::env::args().any(|a| a == "--demo");
    let hidden = std::env::args().any(|a| a == desk::HIDDEN);
    let app = adw::Application::builder().application_id(engine::ID).build();
    app.connect_startup(|app| {
        items::style();
        about::begin();
        logo::begin();
        for (action, keys) in [
            ("win.search", &["<Ctrl>f"][..]), ("win.upload", &["<Ctrl>o"]), ("win.upload-folder", &["<Ctrl><Shift>o"]), ("win.filters", &["<Ctrl><Shift>f"]), ("win.details", &["<Alt>Return"]), ("win.new-folder", &["<Ctrl><Shift>n"]), ("win.refresh", &["<Ctrl>r"]), ("win.f5", &["F5"]), ("win.back", &["<Alt>Left"]), ("win.up", &["<Alt>Up"]), ("win.grid(true)", &["<Ctrl>1"]),
            ("win.grid(false)", &["<Ctrl>2"]), ("win.keys", &["<Ctrl>question"]), ("win.settings", &["<Ctrl>comma"]), ("window.close", &["<Ctrl>w"]), ("win.quit", &["<Ctrl>q"]),
        ] {
            app.set_accels_for_action(action, keys);
        }
    });
    app.connect_activate(move |app| {
        if let Some(w) = app.windows().first() {
            return w.present();
        }
        let ui = window::Ui::new(app, demo);
        // Started at login: only the icon by the clock.
        if !(hidden && ui.keeps_running()) {
            ui.window.present();
        }
        // The window lives as long as the app; its screens go with it.
        let keep = ui.clone();
        ui.window.connect_destroy(move |_| { let _ = &keep; });
        ui.start();
    });
    let code = app.run_with_args::<&str>(&[]);
    about::start_again();
    code
}

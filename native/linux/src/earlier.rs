use gtk::{gio, glib, prelude::*};
use serde_json::{json, Value};

/// What the app this one replaces kept on this computer, for the engine to open. Null when there's nothing.
pub fn find(name: &str) -> Value {
    let folder = glib::user_config_dir().join(name);
    if !folder.join("secure.json").exists() {
        return Value::Null;
    }
    // It asked the wallet on KDE, and the keyring everywhere else. The desktop may be another one by now.
    let kde = std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.to_uppercase().contains("KDE"));
    let secret = if kde { wallet(name).or_else(|| keyring(name)) } else { keyring(name).or_else(|| wallet(name)) };
    json!({ "folder": folder, "secret": secret })
}

fn keyring(name: &str) -> Option<String> {
    let all = dbus_secret_service::SecretService::connect(dbus_secret_service::EncryptionType::Dh).ok()?;
    let found = all.search_items([("xdg:schema", "chrome_libsecret_os_crypt_password_v2"), ("application", name)].into()).ok()?;
    if found.unlocked.is_empty() {
        all.unlock_all(&found.locked.iter().collect::<Vec<_>>()).ok()?;
    }
    String::from_utf8(found.unlocked.first().or(found.locked.first())?.get_secret().ok()?).ok()
}

/// KWallet, of Plasma 6 or 5. It's asked by the earlier app's name, which may read this already.
fn wallet(name: &str) -> Option<String> {
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
    ["6", "5"].iter().find_map(|v| {
        let ask = |what: &str, with: Option<glib::Variant>, wait: i32| {
            let (to, at) = (format!("org.kde.kwalletd{v}"), format!("/modules/kwalletd{v}"));
            bus.call_sync(Some(&to), &at, "org.kde.KWallet", what, with.as_ref(), None, gio::DBusCallFlags::NONE, wait, gio::Cancellable::NONE).ok()
        };
        let (folder, key) = ("Chromium Keys", "Chromium Safe Storage");
        let (wallet,) = ask("networkWallet", None, 5000)?.get::<(String,)>()?;
        // Before it's opened, which may ask for a password.
        if ask("keyDoesNotExist", Some((&wallet, folder, key).to_variant()), 5000)?.get::<(bool,)>()?.0 {
            return None;
        }
        // As long as the person takes to answer.
        let (open,) = ask("open", Some((&wallet, 0i64, name).to_variant()), i32::MAX)?.get::<(i32,)>()?;
        let (secret,) = ask("readPassword", Some((open, folder, key, name).to_variant()), 5000)?.get::<(String,)>()?;
        ask("close", Some((open, false, name).to_variant()), 5000);
        Some(secret).filter(|s| !s.is_empty())
    })
}

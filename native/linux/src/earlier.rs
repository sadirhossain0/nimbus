use gtk::glib;
use serde_json::{json, Value};

/// What the app this one replaces kept on this computer, for the engine to open. Null when there's nothing.
pub fn find(name: &str) -> Value {
    let folder = glib::user_config_dir().join(name);
    if !folder.join("secure.json").exists() {
        return Value::Null;
    }
    let secret = || -> Option<String> {
        let all = dbus_secret_service::SecretService::connect(dbus_secret_service::EncryptionType::Dh).ok()?;
        let found = all.search_items([("xdg:schema", "chrome_libsecret_os_crypt_password_v2"), ("application", name)].into()).ok()?;
        if found.unlocked.is_empty() {
            all.unlock_all(&found.locked.iter().collect::<Vec<_>>()).ok()?;
        }
        String::from_utf8(found.unlocked.first().or(found.locked.first())?.get_secret().ok()?).ok()
    };
    json!({ "folder": folder, "secret": secret() })
}

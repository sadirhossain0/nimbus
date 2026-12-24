//! The shared engine, asked away from the thread that draws, and what's kept on this computer.
use gtk::{gio, glib};
use serde_json::{json, Value};
use std::path::PathBuf;

/// Not the current app's: this one runs beside it.
pub const ID: &str = "app.nimbus.cloud.Preview";

pub struct Problem {
    pub text: String,
    pub code: String,
    pub signed_out: bool,
}
impl Problem {
    pub fn new(text: &str, code: &str) -> Problem {
        Problem { text: text.into(), code: code.into(), signed_out: false }
    }
}

fn broken() -> Problem {
    Problem::new("Something went wrong inside Nimbus.", "ENGINE")
}
pub async fn ask(request: Value) -> Result<Value, Problem> {
    read(&gio::spawn_blocking(move || nimbus_core::ffi::call(&request.to_string())).await.map_err(|_| broken())?)
}
/// Only for the calls that don't wait for anything: settings and what's known about the app.
pub fn now(request: Value) -> Result<Value, Problem> {
    read(&nimbus_core::ffi::call(&request.to_string()))
}
fn read(answer: &str) -> Result<Value, Problem> {
    let mut a: Value = serde_json::from_str(answer).map_err(|_| broken())?;
    match a["error"].as_str() {
        Some(e) => Err(Problem { text: e.into(), code: text(&a, "code"), signed_out: a["signedOut"] == true }),
        None => Ok(a["ok"].take()),
    }
}
pub async fn simple(call: &str) -> Result<Value, Problem> {
    ask(json!({ "call": call })).await
}
pub fn text(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().into()
}

/// The file list, small pictures and opened files. The engine empties it on sign-out.
pub fn cache() -> PathBuf {
    glib::user_cache_dir().join(ID)
}

/// The sign-in, in the system's keyring (GNOME Keyring, KWallet). Never in a plain file.
pub mod keep {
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

/// What the app this one replaces kept on this computer, for the engine to open. Null when there's nothing.
pub fn earlier(name: &str) -> Value {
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

/// How the person likes the window. Nothing private.
pub struct Likes(glib::KeyFile, PathBuf);
impl Likes {
    pub fn read() -> Likes {
        let (k, at) = (glib::KeyFile::new(), glib::user_config_dir().join(ID).join("window.ini"));
        let _ = k.load_from_file(&at, glib::KeyFileFlags::NONE);
        Likes(k, at)
    }
    pub fn get(&self, name: &str) -> Option<String> {
        self.0.string("window", name).ok().map(Into::into)
    }
    pub fn set(&self, name: &str, value: &str) {
        self.0.set_string("window", name, value);
        let _ = std::fs::create_dir_all(self.1.parent().unwrap()).and_then(|()| std::fs::write(&self.1, self.0.to_data().as_str()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the real Electron kept (native/smoke/earlier), read by the app's own code. Run where the apps are built.
    #[test]
    #[ignore]
    fn takes_over() {
        let at = std::env::temp_dir().join(format!("nimbus-smoke-{}", std::process::id()));
        now(json!({ "call": "settings", "at": at.join("settings.json") })).ok().expect("settings");
        let saved = now(json!({ "call": "carryOver", "app": "nimbus", "earlier": earlier("Nimbus"), "cache": at.join("cache") })).ok().expect("an answer");
        assert!(saved.as_str().is_some_and(|s| s.contains("Nimbus Cloud")), "the earlier app's sign-in couldn't be opened");
        assert_eq!(now(json!({ "call": "settings" })).ok().expect("settings")["theme"], "light");
    }
}

//! Backup of the app's settings (src/core/prefsBackup.ts): as a small text message in the person's own Telegram storage, which the
//! file list doesn't show, or as a file they keep. Both can be read by the current app, and the other way around.
//! Not in it: the PIN, the login, where files are stored, and things tied to one device.
use super::*;
use crate::js;
use crate::about;

/// Older ones are removed when a new one is made.
const KEEP: usize = 10;
/// Telegram text messages hold up to 4096 characters.
const MAX_TEXT: usize = 3900;
const FILE_MARK: &str = "nimbusSettingsBackup";

/// What a backup calls this device.
pub fn device() -> &'static str {
    match std::env::consts::OS {
        "android" => "Android app",
        "macos" => "Mac app",
        "windows" => "Windows app",
        _ => "Linux app",
    }
}
/// Settings by the names the current app gives them, and here.
const SAME: [(&str, &str); 8] = [
    ("theme", "theme"), ("splitMB", "splitMB"), ("verifyHash", "checksums"), ("makeThumbs", "thumbnails"), ("autoUpdate", "autoUpdate"),
    ("rememberPosition", "rememberPosition"), ("autoplayNext", "autoplayNext"), ("confirmDelete", "confirmDelete"),
];

fn flavor(app: App) -> &'static str {
    match app {
        App::Nimbus => "nimbus",
        App::Tv => "tv",
    }
}
fn collect(app: App) -> Res<Value> {
    let now = about::set(None, Meta::new()).map_err(Error::Other)?;
    let mut s: Meta = SAME.iter().map(|(theirs, ours)| (theirs.to_string(), now[*ours].clone())).collect();
    // The current app keeps a colour's own code, and doesn't know "the system's".
    let named = now["accents"].as_array().and_then(|a| a.iter().find(|a| a["id"] == now["accent"]));
    if let Some(a) = named {
        s.insert("accent".into(), a["dark"].clone());
    }
    s.insert("accentName".into(), now["accent"].clone());
    Ok(json!({ "app": flavor(app), "ver": about::version(), "at": edit::now(), "dev": device(), "s": s, "l": { "rate": now["speed"].to_string() } }))
}
pub(super) fn check(app: App, pf: &Value) -> Res<()> {
    if !pf["s"].is_object() {
        return Err(other("This isn't a settings backup."));
    }
    if pf["app"] != flavor(app) {
        let from = match pf["app"].as_str() { Some("tv") => "Nimbus TV", Some("nimbus") => "Nimbus", _ => "another app" };
        return Err(Error::Other(format!("This backup is from {from}. Restore it in {from}.")));
    }
    Ok(())
}
/// What a backup would change: known settings with accepted values. One from a newer version can hold others, which are left out.
pub(super) fn changes(pf: &Value) -> Res<Meta> {
    let now = about::set(None, Meta::new()).map_err(Error::Other)?;
    let mut out = Meta::new();
    for (theirs, ours) in SAME {
        let v = &pf["s"][theirs];
        let good = match ours {
            "theme" => matches!(v.as_str(), Some("system" | "light" | "dark")),
            "splitMB" => v.as_u64().is_some_and(|m| (50..=4000).contains(&m)),
            _ => v.is_boolean(),
        };
        if good {
            out.insert(ours.into(), v.clone());
        }
    }
    let accents = now["accents"].as_array().cloned().unwrap_or_default();
    let name = &pf["s"]["accentName"];
    let accent = if *name == "system" { Some(name.clone()) } else {
        let code = pf["s"]["accent"].as_str().unwrap_or_default();
        accents.iter().find(|a| !name.is_null() && a["id"] == *name).or_else(|| accents.iter().find(|a| a["dark"].as_str().is_some_and(|d| d.eq_ignore_ascii_case(code)))).map(|a| a["id"].clone())
    };
    out.extend(accent.map(|a| ("accent".to_string(), a)));
    if let Some(r) = pf["l"]["rate"].as_str().and_then(|r| r.parse::<f64>().ok()).filter(|r| (0.25..=4.0).contains(r)) {
        out.insert("speed".into(), json!(r));
    }
    out.retain(|k, v| now[k.as_str()] != *v && !(v.is_number() && now[k.as_str()].as_f64() == v.as_f64()));
    Ok(out)
}
fn words(pf: &Value) -> Value {
    json!({ "at": pf["at"], "device": pf["dev"], "version": pf["ver"] })
}

impl Client {
    fn prefs_items(&self) -> Vec<(RawItem, Value)> {
        let mut all: Vec<(RawItem, Value)> = lock(&self.items).iter().filter(|i| i.folder_marker).filter_map(|i| {
            let m = i.meta.as_ref()?;
            (m.get("k")? == "prefs" && m.get("pf")?["app"] == flavor(self.app)).then(|| (i.clone(), m["pf"].clone()))
        }).collect();
        all.sort_by_key(|x| std::cmp::Reverse(x.1["at"].as_i64()));
        all
    }
    /// Those in Telegram with what they hold, newest first: an `id` each.
    pub fn prefs_kept(&self) -> Vec<(String, Value)> {
        self.prefs_items().into_iter().map(|(i, pf)| (format!("{}:{}", i.src, i.id), pf)).collect()
    }
    /// Those in Telegram, newest first: `id`, `at`, `device`, `version`.
    pub fn prefs(&self) -> Value {
        json!(self.prefs_items().iter().map(|(i, pf)| {
            let mut w = words(pf);
            w["id"] = json!(format!("{}:{}", i.src, i.id));
            w
        }).collect::<Vec<_>>())
    }
    pub async fn prefs_save(&self) -> Res<Value> {
        self.prefs_keep(|_| collect(self.app)).await?;
        Ok(self.prefs())
    }
    /// Keeps what `pf` makes. It's told how much room there is, with everything around it counted already.
    pub async fn prefs_keep(&self, pf: impl FnOnce(usize) -> Res<Value>) -> Res<()> {
        let mut m: Meta = [("v", json!(1)), ("k", json!("prefs")), ("p", json!("/")), ("pf", Value::Null)].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        let around = js::len(&json!(m).to_string()) - "null".len();
        m.insert("pf".into(), pf(MAX_TEXT - around)?);
        if js::len(&json!(m).to_string()) > MAX_TEXT {
            return Err(other("These settings are too long to back up to Telegram. Save them to a file instead."));
        }
        let made = self.tg.add_marker(&m).await?;
        self.put(vec![made], vec![]);
        let old: Vec<_> = self.prefs_items().into_iter().skip(KEEP).map(|x| edit::key_of(&x.0)).collect();
        // Not being able to is harmless: they stay.
        if !old.is_empty() && self.erase(&old, &Op::default()).await.is_ok() {
            self.put(vec![], old);
        }
        Ok(())
    }
    /// A file to keep anywhere: its `name` and `text`.
    pub fn prefs_file(&self) -> Res<Value> {
        let mut all: Meta = [(FILE_MARK.to_string(), json!(1))].into_iter().collect();
        all.extend(collect(self.app)?.as_object().cloned().unwrap_or_default());
        let text = serde_json::to_string_pretty(&all).map_err(|_| other("The settings couldn't be written."))?;
        Ok(json!({ "name": format!("{}-settings-{}.json", self.app.name().replace(' ', "-"), chrono::Local::now().format("%Y-%m-%d")), "text": text }))
    }
    /// One of those in Telegram (`id`), or the `text` of such a file: what it is, and how many settings it would change (`changes`).
    /// Only `go` changes them.
    pub fn prefs_restore(&self, id: Option<&str>, text: Option<&str>, go: bool) -> Res<Value> {
        let odd = || other("This isn't a settings backup.");
        let pf = match (id, text) {
            (Some(id), _) => self.prefs_items().into_iter().find(|(i, _)| format!("{}:{}", i.src, i.id) == id).ok_or_else(|| other("That backup isn't there any more."))?.1,
            (_, Some(t)) if t.len() <= 100_000 => serde_json::from_str::<Value>(t).ok().filter(|v| js::truthy(v.get(FILE_MARK))).ok_or_else(odd)?,
            _ => return Err(odd()),
        };
        check(self.app, &pf)?;
        let new = changes(&pf)?;
        let n = new.len();
        if go {
            about::set(None, new).map_err(Error::Other)?;
        }
        let mut w = words(&pf);
        w["changes"] = json!(n);
        Ok(w)
    }
}

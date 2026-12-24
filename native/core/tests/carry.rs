//! The Google Photos import and the settings backup, on the demo account. Run with --features demo. One test: the settings are everyone's.
#![cfg(feature = "demo")]
use nimbus_core::client::{Export, Op};
use nimbus_core::config::App;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread")]
async fn brought_in_and_kept() {
    let dir = std::env::temp_dir().join(format!("nimbus-carry-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &dir.join("cache")));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    let file = |c: &nimbus_core::client::Client, name: &str| -> Value {
        let l = c.list(serde_json::from_value(json!("all")).unwrap(), "/", "", Default::default(), Default::default());
        l["files"].as_array().unwrap().iter().find(|f| f["name"] == name).cloned().unwrap_or(Value::Null)
    };

    // ---- Google Photos
    let op = Arc::new(Op::default());
    assert_eq!(c.takeout()["state"], "idle");
    let bad = dir.join("x.zip");
    std::fs::write(&bad, "nope").unwrap();
    let e = c.takeout_read(vec![Export { path: bad, fd: None, name: String::new() }], &op).await.unwrap_err().to_string();
    assert!(e.starts_with("x.zip can't be opened: it isn't a complete ZIP"), "{e}");
    let t = c.takeout_read(vec![nimbus_core::demo::export()], &op).await.unwrap();
    assert_eq!(t["title"], "6 photos and videos found");
    assert_eq!(t["lines"], json!(["6 with a date, 2 with a place", "1 album: Algarve", "1 file already in Nimbus, left as it is", "1 file in Google's trash, left out"]));
    assert!(t["start"].as_str().unwrap().starts_with("Import 5 ("));
    // A second one is ready beforehand: making it can take longer than the import.
    let other = dir.join("other.zip");
    std::fs::copy(nimbus_core::demo::export().path, &other).unwrap();
    assert_eq!(c.takeout_start(|_| {}).unwrap()["state"], "running");
    assert!(c.takeout_read(vec![Export { path: other, fd: None, name: String::new() }], &op).await.is_err());
    for _ in 0..200 {
        if c.takeout()["state"] != "running" { break }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!((&c.takeout()["title"], &c.takeout()["problem"]), (&json!("5 files imported into /Google Photos"), &Value::Null));
    let f = file(&c, "Ferry.jpg");
    assert_eq!((&f["folder"], &f["favorite"], &f["date"]), (&json!("/Google Photos/Algarve"), &json!(true), &json!(1_625_000_000_000i64)), "{f}");
    assert_eq!(file(&c, "Beach.jpg")["folder"], "/Google Photos/2022");
    assert_eq!(c.unfinished(), json!([]));
    let again = c.takeout_read(vec![nimbus_core::demo::export()], &op).await.unwrap();
    assert_eq!(again["start"], Value::Null);
    c.takeout_cancel();

    // ---- settings
    use nimbus_core::about;
    let set = |v: Value| about::set(None, v.as_object().unwrap().clone()).unwrap();
    about::set(Some(dir.join("settings.json")), Default::default()).unwrap();
    set(json!({ "theme": "dark", "accent": "green", "checksums": false, "speed": 1.5 }));
    let l = c.prefs_save().await.unwrap();
    let text = c.prefs_file().unwrap();
    assert!(text["name"].as_str().unwrap().starts_with("Nimbus-settings-20"));
    let id = l[0]["id"].as_str().unwrap();
    assert_eq!(c.prefs_restore(Some(id), None, false).unwrap()["changes"], 0);
    set(json!({ "theme": "light", "accent": "system", "checksums": true, "speed": 1.0, "splitMB": 500 }));
    assert_eq!(c.prefs_restore(Some(id), None, false).unwrap()["changes"], 5);
    assert_eq!(set(json!({}))["theme"], "light");
    c.prefs_restore(None, text["text"].as_str(), true).unwrap();
    let s = set(json!({}));
    assert_eq!((&s["theme"], &s["accent"], &s["checksums"], &s["speed"], &s["splitMB"]), (&json!("dark"), &json!("green"), &json!(false), &json!(1.5), &json!(1990)));
    // One from the current app, with a value no version knows.
    let web = json!({ "nimbusSettingsBackup": 1, "app": "nimbus", "ver": "1.12.0", "at": 1, "dev": "Browser", "s": { "theme": "neon", "accent": "#FFB0C8", "makeThumbs": false, "layout": "drive" }, "l": { "rate": "2" } });
    assert_eq!(c.prefs_restore(None, Some(&web.to_string()), true).unwrap(), json!({ "at": 1, "device": "Browser", "version": "1.12.0", "changes": 3 }));
    let s = set(json!({}));
    assert_eq!((&s["theme"], &s["accent"], &s["thumbnails"], &s["speed"]), (&json!("dark"), &json!("pink"), &json!(false), &json!(2.0)));
    for (bad, why) in [("{}", "This isn't a settings backup."), (r#"{"nimbusSettingsBackup":1,"app":"tv","s":{}}"#, "This backup is from Nimbus TV. Restore it in Nimbus TV.")] {
        assert_eq!(c.prefs_restore(None, Some(bad), true).unwrap_err().to_string(), why);
    }
    for _ in 0..10 {
        c.prefs_save().await.unwrap();
    }
    assert_eq!(c.prefs().as_array().unwrap().len(), 10);
    let _ = std::fs::remove_dir_all(&dir);
}

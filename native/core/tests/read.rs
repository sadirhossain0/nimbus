//! Text, archives, making a ZIP and checking a file, on the demo account. Run with --features demo.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ask(v: &Value) -> Value {
    serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap()
}
fn ok(v: Value) -> Value {
    let a = ask(&v);
    a.get("ok").cloned().unwrap_or_else(|| panic!("{v} said {a}"))
}
fn code(v: Value) -> String {
    ask(&v)["code"].as_str().unwrap_or_default().into()
}

#[test]
fn files_are_read_without_other_apps() {
    let cache = std::env::temp_dir().join(format!("nimbus-read-{}", std::process::id()));
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "cache": cache, "demo": true }));
    ok(json!({ "call": "refresh" }));
    let find = |name: &str| ok(json!({ "call": "list", "view": "all" }))["files"].as_array().unwrap().iter().find(|f| f["name"] == name).cloned().unwrap_or_else(|| panic!("no {name}"));
    let key = |name: &str| find(name)["key"].clone();
    for (name, how) in [("Welcome.txt", json!("text")), ("Garden plan.pdf", json!("pdf")), ("Project files.zip", json!("archive")), ("IMG_2041.jpg", json!("photo")), ("Recording.wav", json!("audio")), ("Presentation.pptx", Value::Null)] {
        assert_eq!(find(name)["opens"], how, "{name}");
    }
    assert_eq!(ok(json!({ "call": "text", "key": key("Welcome.txt") }))["text"], "This is a demo account. Nothing here is in Telegram.\n");

    // A ZIP, folder by folder, also read from where it's stored.
    let zip = key("Project files.zip");
    let top = ok(json!({ "call": "archive", "key": zip }));
    assert_eq!((top["count"].as_i64(), top["locked"].as_bool()), (Some(5), Some(false)));
    assert_eq!(top["folders"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Drawings", "Photos"]);
    assert_eq!(top["files"][0]["name"], "Read me.txt");
    let inner = ok(json!({ "call": "archive", "key": zip, "folder": "Drawings" }));
    assert_eq!((inner["files"][0]["path"].as_str(), inner["files"][0]["opens"].as_str()), (Some("Drawings/Plan.pdf"), Some("pdf")));
    let one = ok(json!({ "call": "unpack", "key": zip, "paths": ["Drawings/Plan.pdf"] }));
    let plan = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/demo/plan.pdf")).unwrap();
    assert!(std::fs::read(one["paths"][0].as_str().unwrap()).unwrap() == plan);
    // A whole folder onto this device, where one of the names is taken.
    let out = cache.join("out");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("Before.jpg"), "mine").unwrap();
    let saved = ok(json!({ "call": "unpack", "key": zip, "paths": ["Photos"], "to": out }));
    assert_eq!(saved["paths"].as_array().unwrap().len(), 2);
    assert_eq!(std::fs::read(out.join("Before.jpg")).unwrap(), b"mine");
    assert!(out.join("Before (2).jpg").exists() && out.join("After.jpg").exists());
    // All of it into Nimbus, with its folders.
    assert_eq!(ok(json!({ "call": "unpack", "key": zip, "folder": "/Trips" })), 5);
    assert_eq!(find("Sizes.csv")["folder"], "/Trips/Project files/Drawings");

    // A ZIP made here, with a password. Nothing opens without it.
    let made = ok(json!({ "call": "pack", "keys": [key("Welcome.txt"), key("Garden plan.pdf")], "name": "Mine", "password": "blue", "folder": "/Work" }));
    let _ = made;
    let mine = key("Mine.zip");
    let l = ok(json!({ "call": "archive", "key": mine }));
    assert_eq!((l["count"].as_i64(), l["locked"].as_bool(), l["files"][1]["locked"].as_bool()), (Some(2), Some(true), Some(true)));
    let get = |pw: Value| json!({ "call": "unpack", "key": mine, "password": pw, "paths": ["Welcome.txt"] });
    assert_eq!(code(get(Value::Null)), "ARCHIVE_PASSWORD");
    assert_eq!(code(get(json!("red"))), "ARCHIVE_PASSWORD_WRONG");
    let p = ok(get(json!("blue")));
    assert_eq!(std::fs::read_to_string(p["paths"][0].as_str().unwrap()).unwrap(), "This is a demo account. Nothing here is in Telegram.\n");
    // Saved on this device instead.
    let to = cache.join("Saved.zip");
    ok(json!({ "call": "pack", "keys": [key("Welcome.txt")], "name": "Saved", "to": to }));
    assert!(std::fs::read(&to).unwrap().starts_with(b"PK"));

    // RAR archives, one of them locked.
    for name in ["plain", "locked"] {
        ok(json!({ "call": "upload", "path": format!("{}/tests/data/{name}.rar", env!("CARGO_MANIFEST_DIR")), "name": format!("{name}.rar"), "folder": "/Work" }));
    }
    let plain = key("plain.rar");
    let l = ok(json!({ "call": "archive", "key": plain }));
    assert!(l["count"].as_i64().unwrap() > 0, "{l}");
    ok(json!({ "call": "unpack", "key": plain, "to": out }));
    let locked = key("locked.rar");
    let l = ok(json!({ "call": "archive", "key": locked }));
    assert_eq!(l["locked"], true);
    let get = |pw: Value| json!({ "call": "unpack", "key": locked, "password": pw, "paths": [l["files"][0]["path"]] });
    assert_eq!(code(get(Value::Null)), "ARCHIVE_PASSWORD");
    assert_eq!(code(get(json!("red"))), "ARCHIVE_PASSWORD_WRONG");
    let p = ok(get(json!("unrar")));
    assert_eq!(std::fs::metadata(p["paths"][0].as_str().unwrap()).unwrap().len(), l["files"][0]["size"].as_u64().unwrap());
    // Not an archive at all, whatever it's called.
    std::fs::write(cache.join("x"), "nothing").unwrap();
    ok(json!({ "call": "upload", "path": cache.join("x"), "name": "Broken.zip", "folder": "/" }));
    assert!(ask(&json!({ "call": "archive", "key": key("Broken.zip") }))["error"].as_str().unwrap().contains("damaged"));

    // Still what was stored?
    assert_eq!(ok(json!({ "call": "check", "key": mine }))["same"], true);
    assert_eq!(ok(json!({ "call": "check", "key": key("Welcome.txt") }))["same"], Value::Null);
    let _ = std::fs::remove_dir_all(cache);
}

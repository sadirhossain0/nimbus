//! The first page in its four looks, several uploads as one, and files kept in Saved Messages. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::ffi::call;
use serde_json::{json, Value};

fn ask(v: Value) -> Value {
    serde_json::from_str(&call(&v.to_string())).unwrap()
}
fn ok(v: Value) -> Value {
    let a = ask(v.clone());
    assert!(a.get("ok").is_some(), "{v} answered {a}");
    a["ok"].clone()
}
fn page(look: &str) -> (Value, Vec<String>) {
    ok(json!({ "call": "settings", "set": { "layout": look } }));
    let h = ok(json!({ "call": "home" }));
    assert_eq!(h["layout"], look);
    let parts = h["parts"].as_array().unwrap().iter().map(|p| p["is"].as_str().unwrap().to_string()).collect();
    (h, parts)
}
fn part<'a>(h: &'a Value, is: &str) -> &'a Value {
    h["parts"].as_array().unwrap().iter().find(|p| p["is"] == is).unwrap()
}

#[test]
fn first_page_and_where_files_are_kept() {
    let dir = std::env::temp_dir().join(format!("nimbus-home-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "cache": dir.join("cache"), "demo": true }));
    let s = ok(json!({ "call": "settings", "at": dir.join("settings.json") }));
    assert_eq!((s["layout"].as_str(), s["uploads"].as_u64()), (Some("drive"), Some(2)));
    ok(json!({ "call": "sendCode", "phone": "15550100" }));
    ok(json!({ "call": "code", "code": "12345" }));
    ok(json!({ "call": "ready" }));
    ok(json!({ "call": "refresh" }));
    let list = |view: &str| ok(json!({ "call": "list", "view": view, "folder": "/", "query": "", "sort": "name" }))["files"].as_array().unwrap().clone();
    let all = list("all");

    // Suggested: what was opened comes first, and says so.
    let key = all.iter().find(|f| f["name"] == "Welcome.txt").unwrap()["key"].clone();
    ok(json!({ "call": "opened", "key": key }));
    let (h, parts) = page("drive");
    assert_eq!(parts, ["folders", "memories", "files"]);
    let first = &part(&h, "files")["files"][0];
    assert_eq!((&first["key"], first["why"].as_str()), (&key, Some("Opened recently")));

    let (h, parts) = page("dashboard");
    assert_eq!(parts, ["actions", "storage", "files", "folders"]);
    assert_eq!(h["status"], "Your files are safe in Telegram.");
    assert!(h["title"].as_str().unwrap().starts_with("Good ") && part(&h, "files")["files"][0]["why"].is_null());

    // The number on a type is what its search finds.
    let (h, parts) = page("types");
    assert_eq!(parts, ["search", "types", "files"]);
    for t in part(&h, "types")["types"].as_array().unwrap() {
        let found = ok(json!({ "call": "list", "view": "all", "folder": "/", "query": t["query"], "sort": "name" }))["files"].as_array().unwrap().len();
        assert_eq!(t["files"].as_u64().unwrap() as usize, found, "{t}");
    }

    let (h, parts) = page("search");
    assert_eq!(parts, ["search", "chips", "files"]);
    let chips = part(&h, "chips")["chips"].as_array().unwrap().clone();
    assert!(!chips.is_empty());
    for c in chips {
        assert!(!ok(json!({ "call": "list", "view": "all", "folder": "/", "query": c["query"], "sort": "name" }))["files"].as_array().unwrap().is_empty(), "{c}");
    }
    assert_eq!(page("something new").1.len(), 3);

    // Saved Messages without the channel, and then the channel again, which also shows what the app put in Saved Messages.
    assert_eq!(ok(json!({ "call": "keptIn" })), json!({ "saved": false }));
    let ready = ok(json!({ "call": "keepIn", "saved": true }));
    assert!(ready["saved"].as_str().unwrap().contains("Saved Messages"));
    ok(json!({ "call": "refresh" }));
    assert_eq!(ok(json!({ "call": "keptIn" })), json!({ "saved": true }));
    assert!(!list("all").iter().any(|f| f["name"] == "Welcome.txt"));
    let at = dir.join("Kept here.txt");
    std::fs::write(&at, "hello").unwrap();
    ok(json!({ "call": "upload", "path": at, "name": "Kept here.txt", "folder": "/", "op": "a" }));
    assert!(list("all").iter().any(|f| f["name"] == "Kept here.txt"));

    // After a restart it's still there.
    let saved = ok(json!({ "call": "ready" }))["saved"].clone();
    assert!(saved.as_str().unwrap().contains("Saved Messages"));

    ok(json!({ "call": "keepIn", "saved": false }));
    ok(json!({ "call": "refresh" }));
    let back: Vec<Value> = list("all").into_iter().filter(|f| f["name"] != "Kept here.txt").collect();
    let names = |l: &[Value]| { let mut n: Vec<String> = l.iter().map(|f| f["name"].to_string()).collect(); n.sort(); n };
    assert_eq!(names(&back), names(&all));
    assert_eq!(list("all").len(), all.len() + 1);
    let _ = std::fs::remove_dir_all(&dir);
}

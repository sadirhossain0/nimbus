//! What takes the room, and what could go, on the made-up account.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ok(v: Value) -> Value {
    let a: Value = serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    assert!(a["error"].is_null(), "{v}: {a}");
    a["ok"].clone()
}
fn ids(s: &Value) -> Vec<&str> {
    s["tips"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap()).collect()
}

#[test]
fn says_what_takes_the_room() {
    let cache = std::env::temp_dir().join(format!("nimbus-storage-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&cache);
    ok(json!({ "call": "start", "app": "nimbus", "device": "test", "saved": "yes", "cache": cache, "demo": true }));
    ok(json!({ "call": "ready" }));
    ok(json!({ "call": "refresh" }));
    let s = ok(json!({ "call": "storage" }));
    assert_eq!((s["files"].as_i64(), s["kinds"].as_array().unwrap().iter().map(|k| k["files"].as_i64().unwrap()).sum::<i64>()), (Some(23), 23));
    assert_eq!(s["months"].as_array().unwrap().iter().map(|m| m["bytes"].as_i64().unwrap()).sum::<i64>(), s["bytes"].as_i64().unwrap());
    assert_eq!((s["largest"].as_array().unwrap().len(), ids(&s).len(), &s["health"][0]["tone"]), (10, 0, &json!("ok")));

    // A copy in another folder, and something in the trash.
    let find = |name: &str| ok(json!({ "call": "list", "view": "all", "query": name }))["files"][0]["key"].clone();
    ok(json!({ "call": "copy", "keys": [find("Tickets")], "folder": "/Work" }));
    ok(json!({ "call": "trash", "keys": [find("Budget")] }));
    let s = ok(json!({ "call": "storage" }));
    assert_eq!(ids(&s), ["duplicates", "trash"]);
    let d = ok(json!({ "call": "list", "view": "duplicates" }));
    let files: Vec<(&str, bool)> = d["files"].as_array().unwrap().iter().map(|f| (f["folder"].as_str().unwrap(), f["copy"] == true)).collect();
    assert_eq!((d["copies"].as_i64(), &d["freed"]), (Some(1), &s["tips"][0]["bytes"]));
    assert_eq!(files, [("/Trips/Lisbon", false), ("/Work", true)]);
    assert!(ok(json!({ "call": "list", "view": "duplicates", "query": "harbour" }))["files"].as_array().unwrap().is_empty());
    assert_eq!(ok(json!({ "call": "deleteVersions" }))["files"], 0);
    assert!(ok(json!({ "call": "list", "view": "missing" }))["files"].as_array().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&cache);
}

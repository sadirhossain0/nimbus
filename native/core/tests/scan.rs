//! Scanning a page into a PDF, on the made-up account.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ask(v: Value) -> Value {
    serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap()
}
fn ok(v: Value) -> Value {
    let a = ask(v.clone());
    assert!(a["error"].is_null(), "{v}: {a}");
    a["ok"].clone()
}

#[test]
fn pages_become_one_file() {
    let cache = std::env::temp_dir().join(format!("nimbus-scan-{}", std::process::id()));
    ok(json!({ "call": "start", "app": "nimbus", "device": "test", "cache": cache, "demo": true }));
    ok(json!({ "call": "sendCode", "phone": "+15550100" }));
    ok(json!({ "call": "code", "code": "12345" }));
    ok(json!({ "call": "refresh" }));
    let a = ok(json!({ "call": "scanAdd" }));
    assert_eq!((a["found"].as_bool(), a["look"].as_str()), (Some(true), Some("color")), "{a}");
    let first = ok(json!({ "call": "scanPage", "id": a["id"], "corners": a["corners"], "look": "bw" }));
    // Turned four times it's the same page again, and the next one starts with the look of the last.
    let mut b = ok(json!({ "call": "scanAdd" }));
    assert_eq!(b["look"], "bw");
    for _ in 0..4 {
        b = ok(json!({ "call": "scanTurn", "id": b["id"], "corners": b["corners"] }));
    }
    assert_eq!((&b["width"], &b["height"]), (&json!(900), &json!(1200)));
    let corners = ok(json!({ "call": "scanCorner", "corners": b["corners"], "at": 0, "to": [0.0, 0.0] }));
    assert_eq!(corners[0], json!([0.0, 0.0]));
    let second = ok(json!({ "call": "scanPage", "id": b["id"], "corners": corners, "look": "photo" }));
    assert!(ask(json!({ "call": "scanPage", "id": b["id"], "corners": [[0, 0], [1, 1], [1, 0], [0, 1]], "look": "photo" }))["error"].is_string());

    // Not a picture, and pages from somewhere else.
    let text = cache.join("no.jpg");
    std::fs::write(&text, "hello").unwrap();
    assert_eq!(ask(json!({ "call": "scanAdd", "path": text }))["code"], "SCAN_PICTURE");
    assert!(ask(json!({ "call": "scanSave", "pages": [{ "path": text, "width": 1, "height": 1 }], "name": "", "folder": "/" }))["error"].is_string());

    let r = ok(json!({ "call": "scanSave", "pages": [first, second], "name": "Rent / June.PDF", "folder": "/Documents" }));
    ok(json!({ "call": "refresh" }));
    let f = ok(json!({ "call": "look", "keys": [r["key"]] }));
    assert_eq!((&f[0]["name"], &f[0]["folder"], &f[0]["opens"]), (&json!("Rent - June.pdf"), &json!("/Documents"), &json!("pdf")), "{r} {f}");
    assert!(std::fs::read_dir(cache.join("scan")).is_err(), "the photos stay behind");
    let _ = std::fs::remove_dir_all(cache);
}

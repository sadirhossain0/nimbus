//! Photos by what they show and who's in them, and files by what's written in them, on the made-up account.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ok(v: Value) -> Value {
    let a: Value = serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    assert!(a["error"].is_null(), "{v}: {a}");
    a["ok"].clone()
}
fn until(what: &str) -> Value {
    for _ in 0..400 {
        let s = ok(json!({ "call": "smart" }));
        if s[what]["state"] == "ready" {
            return s[what].clone();
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    panic!("{what} never got ready: {}", ok(json!({ "call": "smart" })));
}
fn found(q: &str) -> (Vec<String>, Vec<String>) {
    let f = ok(json!({ "call": "smartFound", "query": q }));
    let names = |v: &Value, of: fn(&Value) -> &Value| v.as_array().unwrap().iter().map(|x| of(x)["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    (names(&f["photos"], |x| x), names(&f["written"], |x| &x["file"]))
}
fn people() -> Vec<(String, String, i64)> {
    ok(json!({ "call": "people" })).as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap().into(), p["name"].as_str().unwrap().into(), p["count"].as_i64().unwrap())).collect()
}

#[test]
fn finds_by_what_is_in_them() {
    let cache = std::env::temp_dir().join(format!("nimbus-find-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&cache);
    let start = || ok(json!({ "call": "start", "app": "nimbus", "device": "test", "saved": "yes", "cache": cache, "demo": true }));
    start();
    ok(json!({ "call": "ready" }));
    ok(json!({ "call": "refresh" }));
    let s = ok(json!({ "call": "smart" }));
    assert_eq!((s["photos"]["on"].as_bool(), s["photos"]["state"].as_str(), s["photos"]["mb"].as_i64(), s["people"]["mb"].as_i64(), s["text"]["mb"].as_i64()), (Some(false), Some("off"), Some(156), Some(39), Some(6)));
    assert_eq!(found("snow"), (vec![], vec![]));

    // What they show.
    ok(json!({ "call": "smartSet", "what": "photos", "on": true }));
    assert_eq!(until("photos")["title"], "Ready · 9 photos");
    assert_eq!(found("snow").0, ["IMG_2042.jpg"]);
    assert_eq!(found("photos of stars").0.len(), 1);
    assert!(found("invoice").0.is_empty());
    // Only here, and only with these filters.
    assert_eq!(found("mountains").0.len(), 4);
    assert_eq!(ok(json!({ "call": "smartFound", "view": "folder", "folder": "/Camera", "query": "mountains" }))["photos"].as_array().unwrap().len(), 3);
    assert_eq!(found("starred mountains").0, ["Harbour.jpg"]);

    // What's written in them.
    ok(json!({ "call": "smartSet", "what": "text", "on": true }));
    until("text");
    let f = ok(json!({ "call": "smartFound", "query": "compost beds" }));
    let w = f["written"].as_array().unwrap();
    assert_eq!(w.len(), 3, "{w:?}");
    assert_eq!((w[0]["before"].as_str(), w[0]["word"].as_str(), w[0]["after"].as_str()), (Some("March Dig over the beds and add "), Some("compost"), Some("")));
    assert_eq!(found("harbour cafe").1, ["Harbour.jpg"]);

    // Who's in them.
    ok(json!({ "call": "smartSet", "what": "people", "on": true }));
    until("people");
    let mut p = vec![];
    for _ in 0..100 {
        p = people();
        if p.len() == 3 { break }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(p.iter().map(|p| (p.1.as_str(), p.2)).collect::<Vec<_>>(), [("", 4), ("", 3), ("", 2)]);
    let one = |id: &str| ok(json!({ "call": "list", "view": "person", "folder": id }));
    let first = one(&p[0].0);
    let face = ok(json!({ "call": "thumb", "key": first["person"]["face"] }));
    assert_eq!(image::load_from_memory(&std::fs::read(face.as_str().unwrap()).unwrap()).unwrap().width(), 224);
    ok(json!({ "call": "personName", "id": p[2].0, "name": "  Maya  " }));
    assert_eq!(people()[0].1, "Maya");
    // The same name again: one person.
    let joined = ok(json!({ "call": "personName", "id": p[1].0, "name": "maya" }));
    assert_eq!(joined["id"].as_str(), Some(p[2].0.as_str()));
    assert_eq!(people().iter().map(|p| (p.1.clone(), p.2)).collect::<Vec<_>>(), [("Maya".to_string(), 4), (String::new(), 4)]);
    let maya = one(&p[2].0);
    let keys: Vec<Value> = maya["files"].as_array().unwrap().iter().filter(|f| f["name"] == "Old town.jpg").map(|f| f["key"].clone()).collect();
    assert_eq!(ok(json!({ "call": "people", "key": keys[0] })).as_array().unwrap().len(), 1);
    assert_eq!(ok(json!({ "call": "details", "key": keys[0] }))["who"], "Maya");
    ok(json!({ "call": "personNot", "id": p[2].0, "keys": keys }));
    assert_eq!(people().iter().find(|p| p.1 == "Maya").unwrap().2, 3);
    ok(json!({ "call": "personHide", "id": p[0].0, "hidden": true }));
    assert_eq!(one(&p[0].0)["person"]["hidden"], true);

    // Everything's still there the next time, before anything is looked at again.
    let names = people();
    start();
    ok(json!({ "call": "ready" }));
    until("people");
    for _ in 0..100 {
        if people() == names { break }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(people(), names);
    until("photos");
    assert_eq!(found("snow").0.len(), 1);

    // Taken off again, and nothing's left after signing out.
    assert_eq!(ok(json!({ "call": "smartRemove", "what": "people" }))["people"]["kept"], false);
    assert!(people().is_empty());
    ok(json!({ "call": "signOut" }));
    let left: Vec<_> = std::fs::read_dir(cache.join("smart")).unwrap().flatten().map(|f| f.file_name().into_string().unwrap()).collect();
    assert_eq!(left, ["on.json"]);
    let _ = std::fs::remove_dir_all(cache);
}

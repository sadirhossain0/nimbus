//! The photos on the map, on the made-up account.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ask(v: &Value) -> Value {
    serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap()
}
fn ok(v: Value) -> Value {
    let a: Value = ask(&v);
    assert!(a["error"].is_null(), "{v}: {a}");
    a["ok"].clone()
}

#[test]
fn photos_are_found_on_the_map() {
    let cache = std::env::temp_dir().join(format!("nimbus-places-{}", std::process::id()));
    ok(json!({ "call": "start", "app": "nimbus", "device": "test", "cache": cache, "demo": true }));
    ok(json!({ "call": "sendCode", "phone": "+15550100" }));
    ok(json!({ "call": "code", "code": "12345" }));
    ok(json!({ "call": "refresh" }));
    let far = ok(json!({ "call": "places", "zoom": 3 }));
    assert_eq!((far["count"].as_i64(), far["waiting"].as_i64()), (Some(4), Some(5)), "{far}");
    let lisbon = far["pins"].as_array().unwrap().iter().find(|p| p["lon"].as_f64().unwrap() < 0.0).unwrap();
    // Two streets apart: closer first, then the photos themselves.
    assert_eq!((lisbon["count"].as_i64(), lisbon["bounds"].as_array().map(Vec::len), lisbon["keys"].as_array().map(Vec::len)), (Some(2), Some(4), Some(0)));
    assert_eq!(lisbon["cover"]["name"], "Harbour.jpg");
    let near = ok(json!({ "call": "places", "zoom": 16 }));
    assert_eq!(near["pins"].as_array().unwrap().len(), 4);
    assert!(near["pins"].as_array().unwrap().iter().all(|p| p["bounds"].is_null() && p["keys"].as_array().unwrap().len() == 1));

    // The others say it themselves, or nothing. Neither is read twice.
    ok(json!({ "call": "findPlaces" }));
    let all = ok(json!({ "call": "places", "zoom": 3 }));
    assert_eq!((all["count"].as_i64(), all["waiting"].as_i64()), (Some(6), Some(0)));
    let b: Vec<f64> = all["bounds"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
    assert_eq!(b, [38.7069, -9.1449, 60.397, 7.7491]);
    let _ = std::fs::remove_dir_all(cache);
}

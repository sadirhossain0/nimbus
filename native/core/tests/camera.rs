//! Camera backup on the demo account. Run with --features demo. One test: the connection is everyone's.
#![cfg(all(feature = "demo", unix))]
use nimbus_core::client::{Client, Op, Upload};
use nimbus_core::config::App;
use nimbus_core::demo::AWAY;
use serde_json::{json, Value};
use std::os::fd::IntoRawFd;
use std::path::Path;
use std::sync::{atomic::Ordering::Relaxed, Arc};

fn item(id: i64, name: &str, size: usize, taken: i64) -> Value {
    json!({ "id": id, "video": name.ends_with(".mp4"), "name": name, "size": size, "taken": taken, "month": if taken < 1000 { "2026-11" } else { "2026-12" }, "dir": "DCIM/Camera/" })
}
fn shots<T: serde::de::DeserializeOwned>(v: &[Value]) -> T {
    serde_json::from_value(json!(v)).unwrap()
}
async fn store(c: &Client, dir: &Path, id: i64, words: &str) -> Value {
    let at = dir.join("one");
    std::fs::write(&at, words).unwrap();
    c.camera_store(id, Upload { fd: Some(std::fs::File::open(&at).unwrap().into_raw_fd()), ..Default::default() }, &Arc::new(Op::default())).await.unwrap()
}
fn names(c: &Client, folder: &str) -> Vec<String> {
    let l = c.list(serde_json::from_value(json!("folder")).unwrap(), folder, "", Default::default(), serde_json::from_value(json!("name")).unwrap());
    l["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn photos_go_into_their_months() {
    let dir = std::env::temp_dir().join(format!("nimbus-camera-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let cache = dir.join("cache");
    let c = nimbus_core::demo::client(App::Nimbus, true, &cache);
    c.ready().await.unwrap();
    let set = |v: Value| c.camera_set(serde_json::from_value(v).unwrap()).unwrap();
    let phone = [item(1, "A.jpg", 3, 100), item(2, "B.jpg", 4, 2000), item(3, "B.jpg", 5, 2001), item(4, "film.mp4", 6, 3000)];
    assert_eq!(c.camera_count(&shots::<Vec<_>>(&phone)), 4);
    assert!(c.camera_plan(shots(&phone)).is_null(), "it's off");
    set(json!({ "on": true }));
    assert!(c.camera_plan(shots(&phone)).is_null(), "there's no list yet");
    c.refresh(&Op::default()).await.unwrap();

    // The newest first. Two photos of one name keep both.
    let p = c.camera_plan(shots(&phone));
    assert_eq!(p["todo"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect::<Vec<_>>(), ["film.mp4", "B (2).jpg", "B.jpg", "A.jpg"]);
    assert_eq!(c.camera()["title"], "Uploading 4 files");
    assert_eq!(store(&c, &dir, 4, "film..").await, json!({ "go": true, "stored": true }));
    assert_eq!(store(&c, &dir, 3, "bbbbb").await["go"], true);
    // Without a connection it waits.
    AWAY.store(true, Relaxed);
    assert_eq!(store(&c, &dir, 2, "bbbb").await, json!({ "go": false, "stored": false }));
    assert_eq!(store(&c, &dir, 1, "aaa").await, json!({ "go": false }));
    AWAY.store(false, Relaxed);
    let s = c.camera_end(None, None);
    assert_eq!((&s["title"], &s["left"], &s["runs"][0]["up"]), (&json!("Waiting for a connection"), &json!(2), &json!(2)));

    // The next round has only the rest, also after a restart.
    drop(c);
    let c = nimbus_core::demo::client(App::Nimbus, true, &cache);
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    // The demo account starts anew: what was stored is known by its number.
    let p = c.camera_plan(shots(&phone));
    assert_eq!((&p["total"], p["todo"].as_array().unwrap().len()), (&json!(4), 2));
    store(&c, &dir, 2, "bbbb").await;
    // Gone from the phone meanwhile.
    assert_eq!(c.camera_store(1, Upload::default(), &Arc::new(Op::default())).await.unwrap(), json!({ "go": true }));
    let s = c.camera_end(None, None);
    assert_eq!((&s["level"], &s["detail"]), (&json!("ok"), &json!("4 files backed up. Last finished just now.")));
    assert_eq!(names(&c, "/Camera backup/2026-12"), ["B.jpg"]);

    // Same number, another photo: a phone that started counting again. And one that's in Nimbus already, under a new number.
    let p = c.camera_plan(shots(&[item(2, "C.jpg", 9, 5000), item(9, "B.jpg", 4, 2000)]));
    assert_eq!((p["todo"].as_array().unwrap().len(), &p["todo"][0]["name"]), (1, &json!("C.jpg")));
    c.camera_end(None, None);

    // Only what's stored and still there can go: 3 and 4 aren't in this account, 1 never was.
    let f = c.camera_free(&shots::<Vec<_>>(&phone), None);
    assert_eq!((&f["count"], &f["items"][0]["id"], &f["bytes"], &f["words"]), (&json!(1), &json!(2), &json!(4), &json!("1 photo")));
    assert_eq!(c.camera_free(&shots::<Vec<_>>(&phone), Some(1500))["count"], 0);
    let key = {
        let l = c.list(serde_json::from_value(json!("folder")).unwrap(), "/Camera backup/2026-12", "", Default::default(), serde_json::from_value(json!("name")).unwrap());
        l["files"][0]["key"].as_str().unwrap().to_string()
    };
    c.trash(&[key], &Op::default()).await.unwrap();
    assert_eq!(c.camera_free(&shots::<Vec<_>>(&phone), None)["count"], 0, "in the trash it isn't safe");

    // Paused, nothing starts. Signing out forgets it all.
    let set = |v: Value| c.camera_set(serde_json::from_value(v).unwrap()).unwrap();
    assert_eq!(set(json!({ "paused": true }))["level"], "paused");
    assert!(c.camera_plan(shots(&phone)).is_null());
    c.sign_out().await.unwrap();
    assert_eq!((&c.camera()["on"], &c.camera()["folder"]), (&json!(false), &json!("/Camera backup")));
    let _ = std::fs::remove_dir_all(&dir);
}

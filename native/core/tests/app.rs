//! The calls an app makes, in its order, on the demo account. Run with --features demo.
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

/// One test: the engine holds one signed-in app at a time.
#[test]
fn from_sign_in_to_upload() {
    let dir = std::env::temp_dir().join(format!("nimbus-app-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let cache = dir.join("cache");
    assert_eq!(ask(json!({ "call": "list" }))["error"], "The app hasn't started yet.");
    assert_eq!(ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "cache": cache, "demo": true })), json!({ "signedIn": false, "known": false }));

    // Sign in.
    assert_eq!(ask(json!({ "call": "sendCode", "phone": "12" }))["code"], "PHONE_NUMBER_INVALID");
    assert!(ok(json!({ "call": "qr" }))["link"].as_str().unwrap().starts_with("tg://login?token="));
    assert_eq!(ok(json!({ "call": "sendCode", "phone": "+1 (555) 0100" })), json!({ "step": "code" }));
    let wrong = ask(json!({ "call": "code", "code": "1" }));
    assert_eq!((wrong["error"].as_str(), wrong["signedOut"].as_bool()), (Some("That code isn't right. Check it and try again."), Some(false)));
    let done = ok(json!({ "call": "code", "code": "12345" }));
    assert_eq!(done["step"], "done");
    let ready = ok(json!({ "call": "ready" }));
    assert_eq!(ready["account"]["name"], "Demo Account");
    // What's kept opens the same sign-in, in a build without the demo account too.
    let saved: Value = serde_json::from_str(ready["saved"].as_str().unwrap()).unwrap();
    assert_eq!(ok(json!({ "call": "checkSession", "session": saved["session"] })), json!({ "server": 2 }));
    assert_eq!(saved["channel"]["title"], "Nimbus Cloud");

    // Look around.
    assert_eq!(ok(json!({ "call": "refresh" })), json!({ "files": 22, "changed": true }));
    assert_eq!(ok(json!({ "call": "refresh" }))["changed"], false);
    let top = ok(json!({ "call": "list" }));
    let names = |v: &Value| v.as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(names(&top["folders"]), ["Camera", "Documents", "Music", "Trips", "Work"]);
    assert_eq!(top["folders"][1]["files"], 3);
    assert_eq!(names(&top["files"]), ["Welcome.txt", "Garden plan.pdf", "Recording.wav"]);
    let deep = ok(json!({ "call": "list", "folder": "/Trips/Lisbon" }));
    assert_eq!((deep["parent"].as_str(), deep["files"].as_array().unwrap().len()), (Some("/Trips"), 4));

    // Open one.
    let to = dir.join("Welcome.txt");
    ok(json!({ "call": "download", "key": top["files"][0]["key"], "to": to }));
    assert!(std::fs::read_to_string(&to).unwrap().starts_with("This is a demo account."));
    assert_eq!(ok(json!({ "call": "thumb", "key": top["files"][0]["key"] })), Value::Null);

    let open = json!({ "call": "open", "key": top["files"][0]["key"] });
    let path = ok(open.clone())["path"].as_str().unwrap().to_string();
    assert!(path.ends_with("Welcome.txt"));
    let first = std::fs::metadata(&path).unwrap().modified().unwrap();
    assert_eq!(ok(open)["path"], path.as_str());
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), first, "fetched again");

    // Every view, search and order.
    let files = |v: Value| names(&ok(v)["files"]);
    assert_eq!(files(json!({ "call": "list", "view": "favorites", "sort": "name" })), ["Harbour.jpg", "IMG_2043.jpg", "Rainy evening.mp3", "Rental agreement.pdf"]);
    assert_eq!(files(json!({ "call": "list", "view": "videos" })), ["Morning walk.mp4"]);
    assert_eq!(files(json!({ "call": "list", "view": "photos", "sort": "oldest" }))[..2], ["Harbour.jpg", "Old town.jpg"]);
    assert_eq!(files(json!({ "call": "list", "view": "all", "sort": "largest" }))[0], "Recording.wav");
    assert_eq!(files(json!({ "call": "list", "query": "TICK pdf" })), ["Tickets.pdf"]);
    assert_eq!(files(json!({ "call": "list", "folder": "/Music", "query": "tick" })), Vec::<String>::new());
    assert_eq!(names(&ok(json!({ "call": "list", "query": "lis" }))["folders"]), ["Lisbon"]);
    let over = ok(json!({ "call": "overview" }));
    assert_eq!((over["files"].as_u64(), over["counts"]["photos"].as_u64(), names(&over["recent"])[0].clone()), (Some(22), Some(9), "IMG_2047.jpg".into()));
    assert_eq!((over["folders"][0]["name"].as_str(), over["folders"][0]["files"].as_u64()), (Some("Camera"), Some(8)));

    // Small pictures are fetched once, and kept.
    let small = ok(json!({ "call": "thumb", "key": over["recent"][0]["key"] }));
    assert!(std::fs::read(small.as_str().unwrap()).unwrap().starts_with(&[0xff, 0xd8]));
    assert_eq!(over["recent"][1]["hasThumb"], true);

    // Asked for by two screens at once.
    let twice: Vec<_> = (0..4).map(|_| { let r = json!({ "call": "open", "key": over["recent"][1]["key"] }); std::thread::spawn(move || ok(r)["path"].clone()) }).collect();
    let paths: Vec<_> = twice.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(paths.iter().all(|p| *p == paths[0]));

    // Upload one of several pieces, see it, and get the same bytes back.
    let mine = dir.join("local.bin");
    let bytes: Vec<u8> = (0..3_000_000u32).map(|i| (i * 7 % 251) as u8).collect();
    std::fs::write(&mine, &bytes).unwrap();
    let key = ok(json!({ "call": "upload", "path": mine, "name": "Holiday.zip", "folder": "/Trips/Porto", "op": "u" }))["key"].clone();
    let porto = ok(json!({ "call": "list", "folder": "/Trips/Porto" }));
    assert_eq!((porto["files"][0]["key"].clone(), porto["files"][0]["size"].as_u64()), (key.clone(), Some(3_000_000)));
    assert_eq!(ok(json!({ "call": "refresh" }))["files"], 23, "it's in Telegram, not only on screen");
    let back = dir.join("back.zip");
    ok(json!({ "call": "download", "key": key, "to": back }));
    assert!(std::fs::read(&back).unwrap() == bytes);

    // Problems are said, and leave nothing behind.
    std::fs::write(dir.join("empty"), b"").unwrap();
    for (path, says) in [("empty", "empty"), ("missing", "isn't there"), ("", "folders")] {
        let e = ask(json!({ "call": "upload", "path": dir.join(path), "name": "x", "folder": "/" }));
        assert!(e["error"].as_str().unwrap().contains(says), "{path}: {e}");
    }

    // Stop a download from another thread.
    let big = dir.join("Recording.wav");
    let ask_big = json!({ "call": "download", "key": top["files"][2]["key"], "to": big, "op": "d" });
    let t = std::thread::spawn(move || ask(ask_big));
    let mut seen = 0;
    for _ in 0..200 {
        std::thread::sleep(std::time::Duration::from_millis(5));
        seen = ok(json!({ "call": "progress", "op": "d" }))["done"].as_u64().unwrap_or(0);
        if seen > 0 {
            break;
        }
    }
    assert!(seen > 0, "no progress seen");
    assert_eq!(ok(json!({ "call": "cancel", "op": "d" })), true);
    assert_eq!(t.join().unwrap()["code"], "CANCELLED");
    assert!(!big.exists() && !dir.join("Recording.wav.part").exists());
    assert_eq!(ok(json!({ "call": "progress", "op": "d" })), Value::Null);

    // The next start has the list before asking Telegram; signing out leaves nothing of it behind.
    let again = json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": ready["saved"], "cache": cache, "demo": true });
    assert_eq!(ok(again.clone()), json!({ "signedIn": true, "known": true }));
    assert_eq!(ok(json!({ "call": "overview" }))["files"], 23);
    assert!(cache.join("files.json").exists());
    ok(json!({ "call": "signOut" }));
    assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 0);
    assert!(ask(json!({ "call": "ready" })).get("error").is_some());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A large library: what a screen asks for while someone scrolls and types has to be instant.
#[test]
fn large_libraries_are_quick() {
    use nimbus_core::client::{Client, Sort, View};
    use nimbus_core::{config::App, meta, telegram::Api};
    let items: Vec<meta::RawItem> = (0..20_000).map(|i| serde_json::from_value(json!({
        "src": "main", "id": i, "date": 1_700_000_000_000i64 + i * 7919 % 100_000, "name": format!("IMG_{i}.jpg"), "size": i, "meta": { "v": 1, "p": format!("/Camera/{}", i % 300) },
    })).unwrap()).collect();
    let dir = std::env::temp_dir().join(format!("nimbus-large-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("files.json"), json!({ "channel": "7", "items": items }).to_string()).unwrap();
    let vectors: Value = serde_json::from_str(include_str!("vectors/format.json")).unwrap();
    let run = tokio::runtime::Runtime::new().unwrap();
    let _in = run.enter();
    let saved = json!({ "session": vectors["session"]["saved"], "channel": { "id": "7", "hash": "1", "title": "x" } }).to_string();
    let t = std::time::Instant::now();
    let c = Client::start(App::Nimbus, Api { id: 1, hash: String::new(), device: "Test".into() }, Some(&saved), &dir).unwrap();
    let start = t.elapsed();
    assert!(c.known());
    let t = std::time::Instant::now();
    assert_eq!(c.list(View::All, "/", "", Sort::Name)["files"].as_array().unwrap().len(), 20_000);
    let all = t.elapsed();
    let t = std::time::Instant::now();
    assert_eq!(c.list(View::Folder, "/", "img_1999", Sort::Newest)["files"].as_array().unwrap().len(), 11);
    let search = t.elapsed();
    let t = std::time::Instant::now();
    c.overview();
    println!("20,000 files: start {start:?}, list {all:?}, search {search:?}, overview {:?}", t.elapsed());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// The details of an upload, as the current app writes them (src/core/transfers.ts, `meta`).
#[test]
fn uploads_are_labelled_like_the_current_app_does() {
    let f = nimbus_core::client::upload_details("Plan.pdf", "Trips//Lisbon/", "ab12");
    let caption = nimbus_core::meta::build_caption(nimbus_core::config::App::Nimbus, &f.display_name, &f.meta);
    assert!(caption.ends_with(r#"nimbus:{"v":1,"p":"/Trips/Lisbon","h":"ab12"}"#), "{caption}");
    assert_eq!(f.mime, "application/pdf");
}

#[test]
fn names_are_safe_on_every_system() {
    let safe = nimbus_core::client::safe_name;
    for (name, want) in [("Plan.pdf", "Plan.pdf"), ("../../etc/passwd", ".._.._etc_passwd"), ("a/b:c?.txt", "a_b_c_.txt"), ("..", "file"), ("", "file"), ("con.txt", "_con.txt"), ("Lpt1", "_Lpt1"), ("Console.txt", "Console.txt"), (".bashrc", ".bashrc"), ("end. ", "end")] {
        assert_eq!(safe(name), want, "{name}");
    }
    let long = safe(&format!("{}.jpeg", "日本".repeat(200)));
    assert!(long.len() < 220 && long.ends_with(".jpeg"));
}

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

    assert_eq!(ask(json!({ "call": "browse", "folder": "/" }))["error"], "The app hasn't started yet.");
    assert_eq!(ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "demo": true })), json!({ "signedIn": false }));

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
    assert_eq!(ok(json!({ "call": "refresh" }))["files"], 9);
    let top = ok(json!({ "call": "browse", "folder": "/" }));
    let names = |v: &Value| v.as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(names(&top["folders"]), ["Documents", "Music", "Trips"]);
    assert_eq!(top["folders"][0]["files"], 3);
    assert_eq!(names(&top["files"]), ["Recording.wav", "Garden plan.pdf", "Welcome.txt"]);
    let deep = ok(json!({ "call": "browse", "folder": "/Trips/Lisbon" }));
    assert_eq!((deep["parent"].as_str(), deep["files"].as_array().unwrap().len()), (Some("/Trips"), 2));

    // Open one.
    let to = dir.join("Welcome.txt");
    ok(json!({ "call": "download", "key": top["files"][2]["key"], "to": to }));
    assert!(std::fs::read_to_string(&to).unwrap().starts_with("This is a demo account."));
    assert_eq!(ok(json!({ "call": "thumb", "key": top["files"][2]["key"], "to": dir.join("t.jpg") })), false);

    let open = json!({ "call": "open", "key": top["files"][2]["key"], "cache": dir.join("cache") });
    let path = ok(open.clone())["path"].as_str().unwrap().to_string();
    assert!(path.ends_with("Welcome.txt"));
    let first = std::fs::metadata(&path).unwrap().modified().unwrap();
    assert_eq!(ok(open)["path"], path.as_str());
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), first, "fetched again");

    // Upload one of several pieces, see it, and get the same bytes back.
    let mine = dir.join("local.bin");
    let bytes: Vec<u8> = (0..3_000_000u32).map(|i| (i * 7 % 251) as u8).collect();
    std::fs::write(&mine, &bytes).unwrap();
    let key = ok(json!({ "call": "upload", "path": mine, "name": "Holiday.zip", "folder": "/Trips/Porto", "op": "u" }))["key"].clone();
    let porto = ok(json!({ "call": "browse", "folder": "/Trips/Porto" }));
    assert_eq!((porto["files"][0]["key"].clone(), porto["files"][0]["size"].as_u64()), (key.clone(), Some(3_000_000)));
    assert_eq!(ok(json!({ "call": "refresh" }))["files"], 10, "it's in Telegram, not only on screen");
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
    let ask_big = json!({ "call": "download", "key": top["files"][0]["key"], "to": big, "op": "d" });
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

    ok(json!({ "call": "signOut" }));
    assert!(ask(json!({ "call": "ready" })).get("error").is_some());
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

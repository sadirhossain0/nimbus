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

    // How the person likes it: kept in a file, and back after a restart.
    let at = dir.join("likes/settings.json");
    assert_eq!(ask(json!({ "call": "settings", "set": { "theme": "dark" } }))["code"], "APP");
    assert_eq!(ok(json!({ "call": "settings", "at": at }))["theme"], "system");
    assert_eq!(ok(json!({ "call": "settings", "set": { "theme": "dark", "splitMB": 100 } }))["splitMB"], 100);
    assert!(ask(json!({ "call": "settings", "set": { "splitMB": "x" } })).get("error").is_some());
    assert_eq!(ok(json!({ "call": "settings", "at": at }))["theme"], "dark");
    // What's new shows after an update, once, and not the first time.
    assert_eq!(ok(json!({ "call": "about", "opened": true }))["updated"], false);
    ok(json!({ "call": "settings", "set": { "seen": "0.9.0" } }));
    let about = ok(json!({ "call": "about", "opened": true }));
    assert!(about["updated"] == true && about["due"] == true && !about["notes"].as_array().unwrap().is_empty());
    assert_eq!(ok(json!({ "call": "about", "opened": true }))["updated"], false);
    assert_eq!(ok(json!({ "call": "releases", "answer": "[]" })), json!({ "newer": false }));
    assert_eq!(ok(json!({ "call": "about" }))["due"], false);
    assert!(ok(json!({ "call": "report", "note": "It's slow", "system": "Test 1", "language": "en" }))["text"].as_str().unwrap().contains("It's slow"));

    // Sign in.
    assert_eq!(ask(json!({ "call": "sendCode", "phone": "12" }))["code"], "PHONE_NUMBER_INVALID");
    let qr = ok(json!({ "call": "qr" }));
    assert!(qr["link"].as_str().unwrap().starts_with("tg://login?token=") && qr["dots"][0].as_str().unwrap().starts_with("11111110"));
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

    // A mistake in an app is told without what was in the request.
    let told = |v: Value| serde_json::from_str::<Value>(&call(&v.to_string())).unwrap()["error"].clone();
    assert_eq!(told(json!({ "call": "plan", "files": "my secret", "folder": "/" })), "Unknown or malformed call (expected a sequence).");
    assert_eq!(told(json!({ "call": "thumb", "x": "my secret" })), "Unknown or malformed call (missing field `key`).");

    // Look around.
    assert_eq!(ok(json!({ "call": "refresh" })), json!({ "files": 23, "changed": true }));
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
    assert!(ok(json!({ "call": "kept" }))["bytes"].as_u64().unwrap() > 0);
    let first = std::fs::metadata(&path).unwrap().modified().unwrap();
    assert_eq!(ok(open)["path"], path.as_str());
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), first, "fetched again");

    // Every view, search and order.
    let files = |v: Value| names(&ok(v)["files"]);
    assert_eq!(files(json!({ "call": "list", "view": "favorites", "sort": "name" })), ["Harbour.jpg", "IMG_2043.jpg", "Rainy evening.mp3", "Rental agreement.pdf"]);
    assert_eq!(files(json!({ "call": "list", "view": "videos" })), ["Morning walk.mp4"]);
    assert_eq!(files(json!({ "call": "list", "view": "photos", "sort": "oldest" }))[..2], ["Old town.jpg", "Harbour.jpg"]);
    assert_eq!(files(json!({ "call": "list", "view": "all", "sort": "largest" }))[0], "Recording.wav");
    assert_eq!(files(json!({ "call": "list", "query": "TICK pdf" })), ["Tickets.pdf"]);
    assert_eq!(files(json!({ "call": "list", "folder": "/Music", "query": "tick" })), Vec::<String>::new());
    assert_eq!(names(&ok(json!({ "call": "list", "query": "lis" }))["folders"]), ["Lisbon"]);
    let over = ok(json!({ "call": "overview" }));
    assert_eq!((over["files"].as_u64(), over["counts"]["photos"].as_u64(), names(&over["recent"])[0].clone()), (Some(23), Some(9), "IMG_2047.jpg".into()));
    assert_eq!((over["folders"][0]["name"].as_str(), over["folders"][0]["files"].as_u64()), (Some("Camera"), Some(9)));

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
    assert_eq!(ok(json!({ "call": "refresh" }))["files"], 24, "it's in Telegram, not only on screen");
    let back = dir.join("back.zip");
    ok(json!({ "call": "download", "key": key, "to": back }));
    assert!(std::fs::read(&back).unwrap() == bytes);

    // ---- Changes. Each is looked at again after asking Telegram, so it's there and not only on screen.
    let key = |folder: &str, name: &str| -> Value { ok(json!({ "call": "list", "folder": folder, "query": name }))["files"][0]["key"].clone() };
    let in_folder = |p: &str| { let l = ok(json!({ "call": "list", "folder": p, "sort": "name" })); (names(&l["folders"]), names(&l["files"])) };
    let same_in_telegram = || assert_eq!(ok(json!({ "call": "refresh" }))["changed"], false);
    let error = |v: Value| ask(v)["error"].as_str().expect("should have been refused").to_string();
    let none = Vec::<String>::new;

    // Folders: an empty one, inside a renamed one, deleted with its files, and all of it back.
    assert_eq!(ok(json!({ "call": "newFolder", "folder": "/Trips", "name": " A/B " })), json!({ "path": "/Trips/A-B" }));
    assert!(error(json!({ "call": "newFolder", "folder": "/Trips", "name": "Lisbon" })).contains("already"));
    assert!(error(json!({ "call": "newFolder", "folder": "/", "name": " " })).contains("name"));
    assert_eq!(ok(json!({ "call": "renameFolder", "path": "/Trips", "name": "Travel" })), json!({ "path": "/Travel" }));
    assert_eq!(in_folder("/Travel").0, ["A-B", "Lisbon", "Porto"]);
    assert_eq!(in_folder("/Trips"), (none(), none()));
    same_in_telegram();
    let undo = ok(json!({ "call": "deleteFolder", "path": "/Travel" }));
    assert_eq!((undo["keys"].as_array().unwrap().len(), undo["folders"].as_array().unwrap().len()), (5, 2));
    assert!(!in_folder("/").0.contains(&"Travel".to_string()));
    assert_eq!(ok(json!({ "call": "overview" }))["counts"]["trash"], 5);
    assert_eq!(files(json!({ "call": "list", "view": "trash" })).len(), 5);
    ok(json!({ "call": "restore", "keys": undo["keys"], "folders": undo["folders"] }));
    assert_eq!(in_folder("/Travel").0, ["A-B", "Lisbon", "Porto"]);
    same_in_telegram();

    // One file: name, place, favorite, tags and note.
    let k = key("/", "Garden");
    ok(json!({ "call": "rename", "key": k, "name": "  Garden 2027.pdf " }));
    ok(json!({ "call": "favorite", "keys": [k], "on": true }));
    ok(json!({ "call": "tag", "keys": [k], "tags": ["#Home Work,x", "home-work-x", "Plants"], "note": " Ask about the roses " }));
    ok(json!({ "call": "tag", "keys": [k], "tags": ["2027"] }));
    ok(json!({ "call": "move", "keys": [k], "folder": "/Documents" }));
    let f = ok(json!({ "call": "list", "folder": "/Documents", "query": "garden" }))["files"][0].clone();
    assert_eq!((f["name"].as_str(), f["favorite"].as_bool(), f["note"].as_str(), &f["tags"]), (Some("Garden 2027.pdf"), Some(true), Some("Ask about the roses"), &json!(["home-work-x", "plants", "2027"])));
    assert_eq!(ok(json!({ "call": "overview" }))["tags"], json!(["2027", "home-work-x", "plants"]));
    assert!(ok(json!({ "call": "open", "key": k }))["path"].as_str().unwrap().ends_with("Garden 2027.pdf"));
    assert!(error(json!({ "call": "rename", "key": k, "name": "x".repeat(1000) })).starts_with("Too much text"));
    ok(json!({ "call": "tag", "keys": [k], "tags": [], "note": "" }));
    ok(json!({ "call": "favorite", "keys": [k], "on": false }));
    let f = ok(json!({ "call": "list", "folder": "/Documents", "query": "garden" }))["files"][0].clone();
    assert_eq!((f["favorite"].as_bool(), &f["note"], &f["tags"]), (Some(false), &Value::Null, &json!([])));
    same_in_telegram();

    // Copy: the other stays as it is, and the copy has the same bytes.
    ok(json!({ "call": "copy", "keys": [key("/", "Welcome")], "folder": "/Work" }));
    assert_eq!(in_folder("/Work").1, ["Presentation.pptx", "Project files.zip", "Welcome.txt"]);
    assert!(in_folder("/").1.contains(&"Welcome.txt".to_string()));
    let copy = ok(json!({ "call": "open", "key": key("/Work", "Welcome") }));
    assert!(std::fs::read_to_string(copy["path"].as_str().unwrap()).unwrap().starts_with("This is a demo account."));
    same_in_telegram();

    assert_eq!(ok(json!({ "call": "folders" })), json!(["/", "/Camera", "/Documents", "/Documents/School", "/Music", "/Travel", "/Travel/A-B", "/Travel/Lisbon", "/Travel/Porto", "/Work"]));

    // Many names at once: shown first, given when asked.
    let two = json!([key("/Music", "rainy"), key("/Music", "long way")]);
    let how = json!({ "mode": "number", "text": "Song", "start": 9 });
    let plan = ok(json!({ "call": "renameMany", "keys": two, "how": how }));
    assert_eq!(plan["names"], json!([{ "from": "Rainy evening.mp3", "to": "Song 09.mp3" }, { "from": "Long way home.mp3", "to": "Song 10.mp3" }]));
    assert_eq!(in_folder("/Music").1, ["Long way home.mp3", "Rainy evening.mp3"]);
    ok(json!({ "call": "renameMany", "keys": two, "how": how, "go": true }));
    assert_eq!(in_folder("/Music").1, ["Song 09.mp3", "Song 10.mp3"]);
    let plan = |how: Value| ok(json!({ "call": "renameMany", "keys": two, "how": how }));
    assert_eq!(plan(json!({ "mode": "replace", "find": "SONG", "with": "Tune" }))["names"][0]["to"], "Tune 09.mp3");
    assert_eq!(plan(json!({ "mode": "add", "text": "My ", "before": true }))["names"][1]["to"], "My Song 10.mp3");
    assert_eq!(plan(json!({ "mode": "add", "text": "/" }))["problem"], "That isn't a valid name.");
    assert!(error(json!({ "call": "renameMany", "keys": two, "how": { "mode": "add", "text": "/" }, "go": true })).contains("valid"));

    // Trash, back, and gone for good; what isn't in the trash can't be.
    assert!(error(json!({ "call": "deleteForever", "keys": two })).contains("trash"));
    ok(json!({ "call": "trash", "keys": two }));
    assert_eq!(in_folder("/Music").1, none());
    ok(json!({ "call": "restore", "keys": [two[0]] }));
    assert_eq!(in_folder("/Music").1, ["Song 09.mp3"]);
    ok(json!({ "call": "deleteForever" }));
    assert_eq!(files(json!({ "call": "list", "view": "trash" })), none());
    assert_eq!(ok(json!({ "call": "refresh" })), json!({ "files": 24, "changed": false }));
    assert!(error(json!({ "call": "trash", "keys": [two[1]] })).contains("no longer exists"));

    // Problems are said, and leave nothing behind.
    std::fs::write(dir.join("empty"), b"").unwrap();
    for (path, says) in [("empty", "empty"), ("missing", "isn't there"), ("", "folders")] {
        let e = ask(json!({ "call": "upload", "path": dir.join(path), "name": "x", "folder": "/" }));
        assert!(e["error"].as_str().unwrap().contains(says), "{path}: {e}");
    }

    // A photo gets a small picture and its size; a video gets what the app says about it.
    let shot = dir.join("shot.png");
    std::fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/demo/lake.jpg"), dir.join("shot.jpg")).unwrap();
    std::fs::rename(dir.join("shot.jpg"), &shot).unwrap();
    let up = |v: Value| { let mut a = json!({ "call": "upload", "folder": "/Sent" }); a.as_object_mut().unwrap().extend(v.as_object().unwrap().clone()); ok(a)["key"].clone() };
    let pic = up(json!({ "path": shot, "name": "Lake.jpg" }));
    let small = ok(json!({ "call": "thumb", "key": pic }));
    assert!(std::fs::read(small.as_str().unwrap()).unwrap().starts_with(&[0xff, 0xd8]));
    let film = up(json!({ "path": mine, "name": "Clip.mp4", "thumb": small, "video": [640, 480, 12.5] }));
    let d = ok(json!({ "call": "details", "key": film }));
    assert_eq!((d["width"].as_i64(), d["height"].as_i64(), d["parts"].as_i64(), d["versions"].clone()), (Some(640), Some(480), Some(1), json!([])));

    // Photos: turned everywhere it's shown, and edited into a new version.
    let find = |name: &str| ok(json!({ "call": "list", "view": "all", "query": name }))["files"][0].clone();
    let size = |path: &Value| image::ImageReader::open(path.as_str().unwrap()).unwrap().with_guessed_format().unwrap().into_dimensions().unwrap();
    let harbour = find("Harbour.jpg");
    let (key, before) = (harbour["key"].clone(), ok(json!({ "call": "thumb", "key": harbour["key"] })));
    let (w, h) = size(&before);
    ok(json!({ "call": "turn", "keys": [key], "by": 90 }));
    assert_eq!(find("Harbour.jpg")["turn"], 90);
    let after = ok(json!({ "call": "thumb", "key": key }));
    assert!(after != before && size(&after) == (h, w));
    ok(json!({ "call": "turn", "keys": [key], "by": -90 }));
    assert_eq!((find("Harbour.jpg")["turn"].clone(), ok(json!({ "call": "thumb", "key": key }))), (json!(0), before));
    // Pressed quickly: every turn counts.
    let turns: Vec<_> = (0..5).map(|_| json!({ "call": "turn", "keys": [key], "by": 90 })).map(|v| std::thread::spawn(move || ok(v))).collect();
    turns.into_iter().for_each(|t| drop(t.join().unwrap()));
    assert_eq!(find("Harbour.jpg")["turn"], 90);
    same_in_telegram();

    let (w, h) = size(&ok(json!({ "call": "open", "key": key }))["path"]);
    let edit = json!({ "turn": 90, "light": 20, "crop": { "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.5 } });
    let seen = ok(json!({ "call": "preview", "key": key, "edit": edit }));
    let (sw, sh) = size(&seen["path"]);
    assert!((seen["width"].as_u64(), seen["height"].as_u64()) == (Some(sw.into()), Some(sh.into())) && (sw > sh) == (h > w), "the whole of it, turned");
    let crop = ok(json!({ "call": "crop", "shape": 2.0, "ratio": 1.0 }));
    assert_eq!(crop, json!({ "x": 0.25, "y": 0.0, "w": 0.5, "h": 1.0 }));
    let again = ok(json!({ "call": "saveEdit", "key": key, "edit": edit }))["key"].clone();
    let new = find("Harbour.jpg");
    assert_eq!((&new["key"], &new["turn"], &new["favorite"], &new["date"]), (&again, &json!(0), &json!(true), &harbour["date"]), "turned once, and still from the same day");
    assert_eq!(size(&ok(json!({ "call": "open", "key": again }))["path"]), (h, (f64::from(w) * 0.5).round() as u32));
    assert_eq!(ok(json!({ "call": "details", "key": again }))["versions"][0]["key"], key);
    assert_eq!(ok(json!({ "call": "unfinished" })), json!([]));
    assert!(ask(json!({ "call": "preview", "key": find("Welcome.txt")["key"] }))["error"].as_str().unwrap().contains("format"));
    same_in_telegram();

    assert_eq!(names(&ok(json!({ "call": "look", "keys": [key, again, "m:main:0"] }))), ["Harbour.jpg"], "not the version before");

    let old = ok(json!({ "call": "memories" }));
    let years: Vec<_> = old["years"].as_array().unwrap().iter().map(|y| (y["title"].as_str().unwrap(), y["files"][0]["name"].as_str().unwrap())).collect();
    assert_eq!((old["title"].as_str(), years), (Some("On this day"), vec![("1 year ago", "Harbour.jpg"), ("3 years ago", "Old town.jpg")]));

    // Parts: one file to the person, the same bytes back.
    let parts = up(json!({ "path": mine, "name": "Big.bin", "partMB": 1 }));
    assert!(parts.as_str().unwrap().starts_with("g:main:"));
    let d = ok(json!({ "call": "details", "key": parts }));
    assert_eq!((d["parts"].as_i64(), d["missing"].as_i64(), d["size"].as_i64()), (Some(3), Some(0), Some(3_000_000)));
    ok(json!({ "call": "download", "key": parts, "to": back }));
    assert!(std::fs::read(&back).unwrap() == bytes);
    assert_eq!(ok(json!({ "call": "unfinished" })), json!([]));
    same_in_telegram();

    // Stopped half-way, it's listed, and goes on without sending everything again.
    let long: Vec<u8> = (0..20_000_000u32).map(|i| (i * 13 % 247) as u8).collect();
    let from = dir.join("long.bin");
    std::fs::write(&from, &long).unwrap();
    let ask_long = json!({ "call": "upload", "path": from, "name": "Long.bin", "folder": "/Sent", "partMB": 6, "op": "l" });
    let stop = || {
        let first = ask_long.clone();
        let t = std::thread::spawn(move || ask(first));
        for _ in 0..1000 {
            std::thread::sleep(std::time::Duration::from_millis(5));
            if ok(json!({ "call": "progress", "op": "l" }))["done"].as_u64().unwrap_or(0) > 9_000_000 {
                break;
            }
        }
        ok(json!({ "call": "cancel", "op": "l" }));
        assert_eq!(t.join().unwrap()["code"], "CANCELLED");
    };
    stop();
    assert_eq!(ok(json!({ "call": "unfinished" })).as_array().unwrap().len(), 1);
    assert_eq!(files(json!({ "call": "list", "view": "all", "query": "long.bin" })), none(), "half a file isn't shown");
    let whole = ok(ask_long.clone())["key"].clone();
    ok(json!({ "call": "download", "key": whole, "to": back }));
    assert!(std::fs::read(&back).unwrap() == long);
    let d = ok(json!({ "call": "details", "key": whole }));
    let sum = { use sha2::Digest; sha2::Sha256::digest(&long).iter().map(|b| format!("{b:02x}")).collect::<String>() };
    assert_eq!((d["parts"].as_i64(), d["hash"].as_str()), (Some(4), Some(sum.as_str())));
    assert_eq!(ok(json!({ "call": "unfinished" })), json!([]));
    stop();
    let left = ok(json!({ "call": "unfinished" }));
    assert_eq!((left.as_array().unwrap().len(), left[0]["there"].as_bool(), left[0]["name"].as_str()), (1, Some(true), Some("Long.bin")));
    assert!(left[0]["done"].as_u64().unwrap() > 8_000_000, "{left}");
    // Kept over a restart.
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": ready["saved"], "cache": cache, "demo": true }));
    assert_eq!(ok(json!({ "call": "unfinished" })), left);
    ok(json!({ "call": "dropUnfinished", "name": "Long.bin", "folder": "/Sent", "changed": left[0]["changed"] }));
    assert_eq!(ok(json!({ "call": "unfinished" })), json!([]));

    // What was picked, with what's inside folders, and what's there already.
    std::fs::create_dir_all(dir.join("Pack/In")).unwrap();
    for (n, b) in [("Pack/a.txt", "a"), ("Pack/In/b.txt", "b"), ("Pack/empty.txt", ""), ("Pack/.DS_Store", "x")] {
        std::fs::write(dir.join(n), b).unwrap();
    }
    ok(json!({ "call": "refresh" }));
    let plan = ok(json!({ "call": "plan", "paths": [dir.join("Pack"), &mine], "folder": "/Up" }));
    let got: Vec<_> = plan.as_array().unwrap().iter().map(|p| (p["folder"].as_str().unwrap(), p["name"].as_str().unwrap())).collect();
    assert_eq!(got, [("/Up/Pack/In", "b.txt"), ("/Up/Pack", "a.txt"), ("/Up", "local.bin")]);

    // Replacing keeps the older one as a version, and back again.
    let text = |s: &str| { let p = dir.join("v.txt"); std::fs::write(&p, s).unwrap(); p };
    let read = |k: &Value| std::fs::read_to_string(ok(json!({ "call": "open", "key": k }))["path"].as_str().unwrap()).unwrap();
    let v1 = up(json!({ "path": text("one"), "name": "V.txt" }));
    ok(json!({ "call": "favorite", "keys": [v1], "on": true }));
    assert_eq!(ok(json!({ "call": "plan", "paths": [dir.join("v.txt")], "folder": "/Sent" }))[0]["existing"], v1);
    // Files an app found itself, as on Android.
    let found = json!([{ "path": "content://a/1", "name": "V.txt", "size": 3 }, { "path": "content://a/2", "name": "new.txt", "folder": "In/Here", "size": null }, { "path": "content://a/3", "name": "empty", "folder": "In", "size": 0 }]);
    let plan = ok(json!({ "call": "plan", "files": found, "folder": "/Sent" }));
    assert_eq!((plan.as_array().unwrap().len(), &plan[0]["existing"], &plan[0]["path"], &plan[1]["folder"]), (2, &v1, &json!("content://a/1"), &json!("/Sent/In/Here")));
    assert_eq!(up(json!({ "path": text("one"), "name": "V.txt", "replace": v1 })), v1, "the same file isn't stored again");
    let v2 = up(json!({ "path": text("two!"), "name": "V.txt", "replace": v1 }));
    let l = ok(json!({ "call": "list", "folder": "/Sent", "query": "v.txt" }));
    assert_eq!((names(&l["files"]).len(), &l["files"][0]["key"], &l["files"][0]["favorite"]), (1, &v2, &json!(true)));
    assert_eq!(ok(json!({ "call": "details", "key": v2 }))["versions"][0]["key"], v1);
    assert_eq!((read(&v1), read(&v2)), ("one".into(), "two!".into()));
    same_in_telegram();
    ok(json!({ "call": "restoreVersion", "key": v1 }));
    let d = ok(json!({ "call": "details", "key": v1 }));
    assert_eq!((d["versions"].as_array().unwrap().len(), &d["versions"][0]["key"]), (1, &v2));
    ok(json!({ "call": "deleteVersion", "key": v2 }));
    assert_eq!(ok(json!({ "call": "details", "key": v1 }))["versions"], json!([]));
    same_in_telegram();

    // Filters, typed and picked.
    let l = ok(json!({ "call": "list", "view": "all", "query": "starred documents" }));
    assert_eq!((names(&l["files"]).contains(&"V.txt".to_string()), &l["understood"][0]["label"]), (true, &json!("Favorites")));
    assert_eq!(files(json!({ "call": "list", "view": "all", "filters": { "exts": ["zip"], "minSize": 10_000 } })), ["Project files.zip"]);
    assert_eq!(files(json!({ "call": "list", "filters": { "since": "2026-12-23", "exts": ["txt"] } })), ["V.txt"]);
    assert_eq!(files(json!({ "call": "list", "view": "all", "filters": { "until": "2001-01-01" } })), none());
    assert_eq!(ok(json!({ "call": "overview" }))["exts"][0], "jpg");

    // Stop a download from another thread.
    let big = dir.join("Recording.wav");
    let ask_big = json!({ "call": "download", "key": top["files"][2]["key"], "to": big, "op": "d" });
    let t = std::thread::spawn(move || ask(ask_big));
    let mut seen = 0;
    for _ in 0..200 {
        std::thread::sleep(std::time::Duration::from_millis(5));
        let p = ok(json!({ "call": "progress", "op": "d" }));
        seen = p["done"].as_u64().unwrap_or(0);
        if seen > 0 {
            assert!(p["words"].as_str().unwrap().contains('%'));
            // As the second file of two: how far all of it is.
            let whole = p["total"].as_u64().unwrap() * 2;
            let both = ok(json!({ "call": "progress", "op": "d", "before": whole / 2, "whole": whole }));
            assert!(both["done"].as_u64().unwrap() >= whole / 2 + seen && both["total"] == whole);
        }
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
    assert_eq!(ok(json!({ "call": "overview" }))["files"], 24);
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
    assert_eq!(c.list(View::All, "/", "", Default::default(), Sort::Name)["files"].as_array().unwrap().len(), 20_000);
    let all = t.elapsed();
    let t = std::time::Instant::now();
    assert_eq!(c.list(View::Folder, "/", "img_1999", Default::default(), Sort::Newest)["files"].as_array().unwrap().len(), 11);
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

/// Details another app wrote, and this one doesn't know, are still there after a change, in their order.
#[test]
fn a_change_keeps_everything_else() {
    use nimbus_core::meta::{assemble, RawItem};
    let item = |name: &str, meta: Value| -> RawItem { serde_json::from_value(json!({ "src": "main", "id": 5, "name": name, "size": 9, "meta": meta })).unwrap() };
    let after = |i: &RawItem, patch: &[(&str, Option<Value>)]| {
        let f = assemble(std::slice::from_ref(i)).files.remove(0);
        let m = nimbus_core::client::patched(&f, i, patch).map_err(|e| e.to_string())?;
        Ok::<_, String>(json!(m).to_string())
    };
    let i = item("a.jpg", json!({ "v": 1, "f": 1, "zz": { "new": [1, 2] }, "p": "/Old", "h": "ab", "wp": [1, 2, 3] }));
    assert_eq!(after(&i, &[("p", Some(json!("New//In/")))]).unwrap(), r#"{"v":1,"f":1,"zz":{"new":[1,2]},"p":"/New/In","h":"ab","wp":[1,2,3]}"#);
    assert_eq!(after(&i, &[("f", None)]).unwrap(), r#"{"v":1,"zz":{"new":[1,2]},"p":"/Old","h":"ab","wp":[1,2,3]}"#);
    assert_eq!(after(&i, &[("nt", Some(json!("ü".repeat(900))))]).unwrap().chars().filter(|c| *c == 'ü').count(), 900);
    assert!(after(&i, &[("nt", Some(json!("ü".repeat(950))))]).is_err());
    // A file without details of ours gets them.
    let plain: RawItem = serde_json::from_value(json!({ "src": "main", "id": 5, "name": "b.jpg", "size": 9 })).unwrap();
    assert_eq!(after(&plain, &[("x", Some(json!(7)))]).unwrap(), r#"{"v":1,"p":"/","x":7}"#);
    let tag = nimbus_core::client::norm_tag;
    assert_eq!([tag(" ##Trip to  Rome, 2027"), tag("a,"), tag("  ")], ["trip-to-rome-2027", "a-", ""]);
}

/// Another device changes the same files; files in parts; folders with links; and a change while the list is read.
#[test]
fn changes_dont_undo_what_others_did() {
    use nimbus_core::client::{upload_details, Op, Sort, View};
    use nimbus_core::{config::App, meta::Meta, telegram::{Stored, Telegram}};
    let dir = std::env::temp_dir().join(format!("nimbus-others-{}", std::process::id()));
    let run = tokio::runtime::Runtime::new().unwrap();
    run.block_on(async {
        let c = nimbus_core::demo::client(App::Nimbus, true, &dir);
        let op = Op::default();
        let meta = |v: Value| -> Meta { v.as_object().unwrap().clone() };
        let show = |folder: &str| c.list(View::Folder, folder, "", Default::default(), Sort::Name)["files"].as_array().unwrap().clone();
        c.refresh(&op).await.unwrap();
        let f = show("/Work")[0].clone();
        let key = f["key"].as_str().unwrap().to_string();
        let id: i64 = key.rsplit(':').next().unwrap().parse().unwrap();

        // The other device moved it and tagged it; this one doesn't know, and makes it a favorite.
        c.telegram().update_meta("main", id, "Presentation.pptx", &meta(json!({ "v": 1, "p": "/Talks", "tg": ["march"] }))).await.unwrap();
        c.favorite(&[key.clone()], true, &op).await.unwrap();
        let f = &show("/Talks")[0];
        assert_eq!((f["favorite"].as_bool(), &f["tags"]), (Some(true), &json!(["march"])));

        // In the trash here, taken out there: emptying the trash leaves it alone.
        c.trash(&[key.clone()], &op).await.unwrap();
        c.telegram().update_meta("main", id, "Presentation.pptx", &meta(json!({ "v": 1, "p": "/Talks" }))).await.unwrap();
        c.delete_forever(None, &op).await.unwrap();
        c.refresh(&op).await.unwrap();
        assert_eq!(show("/Talks").len(), 1);

        // A file in three parts.
        for i in 0..3u8 {
            let up = Telegram::begin_upload(10);
            c.telegram().upload_part(&up, 0, &[i; 10]).await.unwrap();
            let m = meta(json!({ "v": 1, "p": "/Big", "g": "abc", "i": i, "c": 3, "t": 30, "vl": "line", "ul": { "g": 1, "m": 2 } }));
            c.telegram().finish_upload(&up, &Stored { name: format!("film.mkv.00{}", i + 1), display_name: "film.mkv".into(), meta: m, ..upload_details("film.mkv", "/", "") }).await.unwrap();
        }
        c.refresh(&op).await.unwrap();
        let big = show("/Big")[0]["key"].as_str().unwrap().to_string();
        c.rename(&big, "movie.mkv").await.unwrap();
        c.copy_files(&[big.clone()], "/Big", &op).await.unwrap();
        c.refresh(&op).await.unwrap();
        let both = show("/Big");
        assert_eq!(both.len(), 2);
        for f in &both {
            assert_eq!((f["name"].as_str(), f["size"].as_u64(), f["complete"].as_bool()), (Some("movie.mkv"), Some(30), Some(true)));
        }
        let copy = both.iter().find(|f| f["key"] != big.as_str()).unwrap()["key"].as_str().unwrap();
        let to = dir.join("copy.mkv");
        c.download(copy, &to, &op).await.unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), [[0u8; 10], [1; 10], [2; 10]].concat());

        // An upload link made on another device goes along with its folder, and goes when the folder does.
        c.telegram().add_marker(&meta(json!({ "v": 1, "k": "links", "p": "/", "at": 5, "lk": [{ "c": "x", "p": "/Trips/Lisbon", "t": 1 }] }))).await.unwrap();
        c.refresh(&op).await.unwrap();
        c.rename_folder("/Trips", "Travel", &op).await.unwrap();
        assert_eq!(c.upload_links().await.unwrap()["links"][0]["folder"], "/Travel/Lisbon");
        c.delete_folder("/Travel/Lisbon", &op).await.unwrap();
        assert_eq!(c.upload_links().await.unwrap()["links"], json!([]));
        c.rename_folder("/Music", "Songs", &op).await.unwrap();

        // A change made while the list is being read isn't lost when that list arrives.
        let (_, _) = tokio::join!(c.refresh(&op), async {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            c.trash(&[big.clone()], &op).await.unwrap();
        });
        assert_eq!(show("/Big").len(), 1);
        assert_eq!(c.refresh(&op).await.unwrap()["changed"], false);

        // Stopped half-way: what was done stays done, and shows.
        let all: Vec<String> = show("/Camera").iter().map(|f| f["key"].as_str().unwrap().into()).collect();
        let stop = Op::default();
        let (r, _) = tokio::join!(c.move_files(&all, "/Moved", &stop), async {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            stop.cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        assert_eq!(r.unwrap_err().code(), "CANCELLED");
        let (moved, left) = (show("/Moved").len(), show("/Camera").len());
        assert!(moved > 0 && left > 0 && moved + left == all.len(), "{moved} moved, {left} left");
        assert_eq!(c.refresh(&op).await.unwrap()["changed"], false);
    });
    std::fs::remove_dir_all(&dir).unwrap();
}

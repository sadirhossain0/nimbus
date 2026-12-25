//! Taking over from the app before: what it kept, its PIN and settings, and what it was busy with. Run with --features demo.
//! One test: the settings are everyone's.
#![cfg(feature = "demo")]
use nimbus_core::client::{carried, take, tidy, wanted, Earlier};
use nimbus_core::{about, config::App};
use serde_json::{json, Map, Value};
use std::path::Path;

fn earlier(v: Value) -> Earlier {
    serde_json::from_value(v).unwrap()
}
fn at(p: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

/// A program with the earlier app's name. For a moment after it starts, the system doesn't know yet what it was started with.
#[cfg(unix)]
fn stand_in() -> std::process::Child {
    let p = std::process::Command::new("/bin/sh").args(["-c", "sleep 60; : nimbus"]).spawn().unwrap();
    for _ in 0..200 {
        let said = std::process::Command::new("/bin/ps").args(["-p", &p.id().to_string(), "-o", "args="]).output().unwrap().stdout;
        if String::from_utf8_lossy(&said).contains("nimbus") {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    p
}

#[test]
fn takes_over() {
    let dir = std::env::temp_dir().join(format!("nimbus-earlier-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (home, cache) = (dir.join("app"), dir.join("cache"));
    about::set(Some(home.join("settings.json")), Map::new()).unwrap();
    assert!(wanted());
    let session = nimbus_core::session::export(2, &[7; 256]).unwrap();
    let sign_in = json!({ "apiId": 12345, "apiHash": "made-up", "session": session }).to_string();
    // The PIN is 2468, kept by the current app's own code.
    let note = json!({
        "v": 1, "app": "nimbus", "account": "77", "dest": "channel", "channel": { "id": "42", "hash": "-7", "title": "Nimbus Cloud" },
        "prefs": { "app": "nimbus", "ver": "1.13.0", "at": 5, "dev": "Linux app", "l": { "rate": "1.5" },
            "s": { "theme": "light", "accent": "#7fd8be", "layout": "types", "parallelUploads": 4, "verifyHash": false, "splitMB": 500, "newer": 1 } },
        "pin": { "salt": "AAECAwQFBgcICQoLDA0ODw==", "hash": "PINHASH", "lockOnOpen": true, "protect": true, "biometric": false },
        "recent": ["main:5", "main:3"], "positions": { "main:9": { "t": 61.5, "d": 300, "at": 1700000000000i64 }, "main:8": "odd" },
        "drive": { "on": true, "token": "abcdefghijklmnopqrstuvwx", "port": 4918 },
        "smart": { "photos": true, "people": false, "text": false },
        "camera": { "on": true, "cloud": "/Phone", "videos": false, "screenshots": true, "wifiOnly": false, "from": 9, "added": 8, "done": [1, 2] },
    });
    let hash = {
        use base64::Engine;
        let salt: Vec<u8> = (0..16).collect();
        base64::engine::general_purpose::STANDARD.encode(pbkdf2::pbkdf2_hmac_array::<sha2::Sha256, 32>(b"2468", &salt, 150_000))
    };
    let note = note.to_string().replace("PINHASH", &hash);

    // Nothing there, or nothing that can be read: the person signs in.
    for odd in [json!({}), json!({ "signIn": "no" }), json!({ "signIn": "{\"apiId\":1,\"apiHash\":\"x\",\"session\":\"1AAAA\"}", "note": note })] {
        assert_eq!(take(App::Nimbus, earlier(odd), &cache, None).unwrap(), Value::Null);
    }
    // Without a note, only the sign-in. Its place in Telegram is looked for, as after signing in.
    let alone: Value = serde_json::from_str(take(App::Nimbus, earlier(json!({ "signIn": sign_in, "note": "{" })), &cache, Some(12345)).unwrap().as_str().unwrap()).unwrap();
    assert_eq!(alone, json!({ "session": session }));
    std::fs::remove_file(home.join("carried.json")).unwrap();

    let all = take(App::Nimbus, earlier(json!({ "signIn": sign_in, "note": note })), &cache, Some(1)).unwrap();
    let saved: Value = serde_json::from_str(all.as_str().unwrap()).unwrap();
    assert_eq!(saved["session"], session);
    assert_eq!(saved["channel"], json!({ "id": "42", "hash": "-7", "title": "Nimbus Cloud" }));
    assert_eq!(saved["api"], json!({ "id": 12345, "hash": "made-up" }), "made with a key of the person's own");
    let s = about::set(None, Map::new()).unwrap();
    for (k, v) in [("theme", json!("light")), ("accent", json!("green")), ("layout", json!("types")), ("uploads", json!(4)), ("checksums", json!(false)), ("splitMB", json!(500)), ("speed", json!(1.5)), ("pin", json!(true)), ("lockOnOpen", json!(true)), ("protect", json!(true)), ("biometric", json!(false))] {
        assert_eq!(s[k], v, "{k}");
    }
    assert!(about::locked(), "someone who had a PIN still has it");
    assert!(about::pin_check("1111").is_err());
    about::pin_check("2468").unwrap();
    about::pin_set(Some("2468"), Some("1357")).unwrap();
    about::pin_check("1357").unwrap();
    assert_eq!(at(&cache.join("opened-last.json")), json!(["main:5", "main:3"]));
    assert_eq!(at(&cache.join("stopped.json")), json!({ "main:9": { "at": 61.5, "of": 300, "when": 1700000000000i64 } }));
    assert_eq!(at(&home.join("drive.json"))["token"], "abcdefghijklmnopqrstuvwx");
    assert_eq!(at(&home.join("smart/on.json")), json!({ "photos": true }));
    let c = at(&home.join("backup/camera.json"));
    assert_eq!((&c["on"], &c["videos"], &c["wifiOnly"], &c["from"], &c["kept"]["folder"]), (&json!(true), &json!(false), &json!(false), &json!(9), &json!("/Phone")));

    // Asked again because the sign-in couldn't be kept: what the person changed meanwhile stays.
    about::set(None, json!({ "theme": "dark" }).as_object().unwrap().clone()).unwrap();
    assert!(take(App::Nimbus, earlier(json!({ "signIn": sign_in, "note": note })), &cache, None).unwrap().is_string());
    assert_eq!(about::settings().theme, "dark");
    carried().unwrap();
    assert!(!wanted());
    assert_eq!(take(App::Nimbus, earlier(json!({ "signIn": sign_in, "note": note })), &cache, None).unwrap(), Value::Null);

    // What the current app really writes (tests/carryOver.test.ts), into an app that has nothing yet.
    about::set(Some(dir.join("own/settings.json")), Map::new()).unwrap();
    let own = include_str!("vectors/carry.json");
    let saved = take(App::Nimbus, earlier(json!({ "signIn": sign_in, "note": own })), &dir.join("cache3"), None).unwrap();
    assert!(saved.as_str().unwrap().contains("Nimbus Cloud"));
    let s = about::set(None, Map::new()).unwrap();
    assert_eq!((&s["theme"], &s["pin"], &s["lockOnOpen"], &s["protect"]), (&json!("light"), &json!(true), &json!(true), &json!(true)));
    assert!(about::pin_check("1111").is_err());
    about::pin_check("2468").unwrap();
    assert_eq!(at(&dir.join("cache3/stopped.json"))["main:9"]["of"], 300);
    assert!(at(&dir.join("own/backup/camera.json"))["on"] == true && at(&dir.join("own/smart/on.json"))["photos"] == true);

    #[cfg(not(windows))]
    on_a_computer(&dir, &sign_in, &note);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Locked as Electron does it. That the real one does it like this is checked where the apps are built.
#[cfg(not(windows))]
fn on_a_computer(dir: &Path, sign_in: &str, note: &str) {
    use aes::cipher::{BlockEncrypt, KeyInit};
    use base64::Engine;
    let (kind, rounds) = if cfg!(target_os = "macos") { ("v10", 1003) } else { ("v11", 1) };
    let shut = |t: &str| {
        let key = aes::Aes128::new(&pbkdf2::pbkdf2_hmac_array::<sha1::Sha1, 16>(b"word", b"saltysalt", rounds).into());
        let pad = 16 - t.len() % 16;
        let text = [t.as_bytes(), &vec![pad as u8; pad]].concat();
        let (mut before, mut out) = ([b' '; 16], kind.as_bytes().to_vec());
        for c in text.chunks(16) {
            let mut b: [u8; 16] = std::array::from_fn(|i| c[i] ^ before[i]);
            key.encrypt_block((&mut b).into());
            before = b;
            out.extend(b);
        }
        base64::engine::general_purpose::STANDARD.encode(out)
    };
    let (old, home, cache) = (dir.join("old"), dir.join("computer"), dir.join("cache2"));
    std::fs::create_dir_all(&old).unwrap();
    let put = |n: &str, v: Value| std::fs::write(old.join(n), v.to_string()).unwrap();
    put("secure.json", json!({ "nimbus-telegram": shut(sign_in), "nimbus-carry-telegram": shut(note) }));
    put("backups.json", json!({ "list": [{ "id": "abc123", "dir": "/tmp/Papers", "name": "Papers", "cloud": "/Backups/Papers", "added": 4 }, { "id": "never", "dir": "/tmp/Other", "cloud": "/O", "added": 5 }] }));
    put("backup-index-abc123-77.json", json!({ "a/b.txt": { "size": 3, "mtime": 1700000000123i64, "at": 9 } }));
    put("backup-index-never-88.json", json!({ "x": { "size": 3, "mtime": 1, "at": 9 } }));
    put("library-copy.json", json!({ "dir": "/tmp/Copy", "id": "k" }));
    put("tray.json", json!({ "keep": true }));
    about::set(Some(home.join("settings.json")), Map::new()).unwrap();
    let from = |secret: &str| earlier(json!({ "folder": old, "secret": secret }));
    assert_eq!(take(App::Nimbus, from("other"), &cache, None).unwrap(), Value::Null);
    assert_eq!(take(App::Tv, from("word"), &cache, None).unwrap(), Value::Null);
    let link = old.join("SingletonLock");
    let mut open = stand_in();
    std::os::unix::fs::symlink(format!("here-{}", open.id()), &link).unwrap();
    let e = take(App::Nimbus, from("word"), &cache, None).unwrap_err().to_string();
    assert!(e.contains("still open"), "{e}");
    let _ = (open.kill(), open.wait());
    std::fs::remove_file(&link).unwrap();
    // Left behind, with a number that something else has now.
    let mut other = std::process::Command::new("/bin/sleep").arg("60").spawn().unwrap();
    std::os::unix::fs::symlink(format!("here-{}", other.id()), &link).unwrap();
    assert!(take(App::Nimbus, from("word"), &cache, None).unwrap().is_string());
    let _ = (other.kill(), other.wait());
    let list = at(&home.join("backup/files.json"));
    assert_eq!((&list[0]["dir"], &list[0]["folder"], &list[0]["paused"], &list[0]["added"]), (&json!("/tmp/Papers"), &json!("/Backups/Papers"), &json!(false), &json!(4)));
    assert_eq!(list[1]["paused"], true, "what was stored isn't known, so it waits");
    assert_eq!(at(&home.join("backup/abc123-done.json")), json!({ "a/b.txt": [3, 1700000000123i64] }));
    assert_eq!(at(&home.join("library-copy.json"))["dir"], "/tmp/Copy");
    assert!(about::settings().keep_running);

    // Two weeks later its downloads go, and nothing that's needed to go back to it.
    let day = 24 * 60 * 60 * 1000;
    let film = old.join("File System/000/film.mkv");
    std::fs::create_dir_all(film.parent().unwrap()).unwrap();
    std::fs::create_dir_all(old.join("IndexedDB")).unwrap();
    std::fs::write(&film, "film").unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    tidy(now + 15 * day);
    assert!(film.exists(), "not before this app keeps the sign-in itself");
    carried().unwrap();
    tidy(now + 13 * day);
    assert!(film.exists(), "not yet");
    let mut open = stand_in();
    std::fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(format!("here-{}", open.id()), &link).unwrap();
    tidy(now + 15 * day);
    assert!(film.exists(), "not while someone uses it");
    let _ = (open.kill(), open.wait());
    // Opened again a while after moving over: the two weeks begin then.
    let state = std::fs::File::create(old.join("Local State")).unwrap();
    let later = std::time::UNIX_EPOCH + std::time::Duration::from_millis((now + 10 * day) as u64);
    state.set_modified(later).unwrap();
    tidy(now + 15 * day);
    assert!(film.exists(), "not when someone went back to it");
    tidy(now + 23 * day);
    assert!(film.exists(), "nor two weeks after moving over");
    tidy(now + 25 * day);
    assert!(!old.join("File System").exists() && !old.join("IndexedDB").exists());
    assert!(["secure.json", "backups.json", "library-copy.json", "tray.json"].iter().all(|n| old.join(n).exists()), "its own lists stay");
    // Once: what it downloads after someone went back to it is theirs.
    std::fs::create_dir_all(old.join("IndexedDB")).unwrap();
    tidy(now + 90 * day);
    assert!(old.join("IndexedDB").exists());
}

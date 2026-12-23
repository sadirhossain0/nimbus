//! The private vault on the demo account. Run with --features demo.
#![cfg(feature = "demo")]
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use nimbus_core::client::{Client, Op, Upload};
use nimbus_core::config::{App, CHUNK};
use nimbus_core::meta::RawItem;
use nimbus_core::telegram::{Error, Stored, Telegram};
use nimbus_core::vault::{Vault, PIECE_OVERHEAD, PIECE_PLAIN};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

async fn fresh(name: &str) -> (Arc<Client>, PathBuf) {
    let dir = std::env::temp_dir().join(format!("nimbus-vault-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let c = nimbus_core::demo::client(App::Nimbus, true, &dir.join("cache"));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    (Arc::new(c), dir)
}
async fn stored(c: &Client) -> Vec<RawItem> {
    c.telegram().list(&|_| {}).await.unwrap()
}
fn inside(c: &Client) -> Vec<Value> {
    c.list(serde_json::from_value(json!("vault")).unwrap(), "/", "", Default::default(), Default::default())["files"].as_array().unwrap().clone()
}
fn code_of<T>(r: Result<T, Error>) -> String {
    r.err().expect("it should have been refused").code()
}
/// Every byte this app has written.
fn on_disk(at: &Path) -> Vec<u8> {
    std::fs::read_dir(at).into_iter().flatten().flatten().flat_map(|e| if e.path().is_dir() { on_disk(&e.path()) } else { std::fs::read(e.path()).unwrap() }).collect()
}
fn has(all: &[u8], what: &str) -> bool {
    all.windows(what.len()).any(|w| w == what.as_bytes())
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_about_a_vault_file_is_readable_outside() {
    let (c, dir) = fresh("out").await;
    assert_eq!(c.vault()["state"], "none");
    assert!(c.vault_create("short", &Op::default()).await.is_err());
    let code = c.vault_create("pässword 1", &Op::default()).await.unwrap()["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 39);
    assert_eq!(code_of(c.vault_create("another one", &Op::default()).await), "VAULT_EXISTS");

    // Three parts, with an end that isn't a whole piece.
    let bytes: Vec<u8> = (0..2 * 1024 * 1024 + 77u32).map(|i| (i * 31 % 253) as u8).collect();
    let mine = dir.join("Secret plans.txt");
    std::fs::write(&mine, &bytes).unwrap();
    let up = Upload { path: mine.clone(), name: "Secret plans.txt".into(), folder: "/Documents".into(), vault: true, part_mb: Some(1), ..Default::default() };
    let key = c.upload(up.clone(), &Op::default()).await.unwrap()["key"].as_str().unwrap().to_string();

    // In Telegram: as the current app writes it, and with nothing of the file's in it.
    let all = stored(&c).await;
    let marker = all.iter().find(|i| i.folder_marker && i.meta.as_ref().is_some_and(|m| m["k"] == "vault")).unwrap().clone();
    let mut parts: Vec<&RawItem> = all.iter().filter(|i| i.meta.as_ref().is_some_and(|m| m.contains_key("vk"))).collect();
    parts.sort_by_key(|p| p.meta.as_ref().unwrap()["i"].as_i64());
    assert_eq!(parts.len(), 3);
    let vault = Vault::open_with_code(marker.meta.as_ref().unwrap(), &code).unwrap();
    let mut back = vec![];
    for (n, p) in parts.iter().enumerate() {
        let m = p.meta.as_ref().unwrap();
        assert_eq!(m.keys().map(String::as_str).collect::<std::collections::BTreeSet<_>>(), ["c", "e", "g", "i", "p", "t", "v", "vk"].into());
        assert_eq!((m["p"].as_str(), m["t"].as_u64(), p.mime.as_str(), p.has_thumb), (Some("/"), Some(bytes.len() as u64), "application/octet-stream", false));
        assert!(p.name.ends_with(&format!(".00{}.bin", n + 1)) && !p.name.contains("Secret"), "{}", p.name);
        assert_eq!(vault.open_details(m["e"].as_str().unwrap()).unwrap()["n"], "Secret plans.txt");
        // Opened by hand: numbered through the whole file, two pieces in each part of 1 MB.
        let k = vault.file_key(m["vk"].as_str().unwrap()).unwrap();
        for i in 0..(p.size as usize).div_ceil(CHUNK) {
            let piece = c.telegram().read_chunk(&p.src, p.id, i as u64).await.unwrap();
            back.extend(k.open_piece((n * 2 + i) as u64, bytes.len() as u64, &piece).unwrap());
        }
    }
    assert!(back == bytes);
    assert_eq!(parts.iter().map(|p| p.size as usize).sum::<usize>(), bytes.len() + bytes.len().div_ceil(PIECE_PLAIN) * PIECE_OVERHEAD);

    // It's in the vault, and in nothing else.
    let list = inside(&c);
    assert_eq!((list.len(), list[0]["name"].as_str(), list[0]["size"].as_u64(), list[0]["vault"].as_bool()), (1, Some("Secret plans.txt"), Some(bytes.len() as u64), Some(true)));
    let everywhere = c.list(serde_json::from_value(json!("all")).unwrap(), "/", "secret", Default::default(), Default::default());
    assert_eq!(everywhere["files"], json!([]));
    assert_eq!(c.overview()["files"], 23);
    std::fs::remove_file(&mine).unwrap();
    assert!(!has(&on_disk(&dir), "Secret plans"), "its name is on the device");

    // The same bytes come back, whole and from the middle, and the check knows it.
    let to = dir.join("back");
    c.download(&key, &to, &Op::default()).await.unwrap();
    assert!(std::fs::read(&to).unwrap() == bytes);
    std::fs::remove_file(&to).unwrap();
    assert_eq!(c.check(&key, &Op::default()).await.unwrap()["same"], true);
    let url = c.stream(&key).await.unwrap()["url"].as_str().unwrap().to_string();
    let from = 2 * PIECE_PLAIN - 5;
    assert!(get(&url, from, from + 10).await.1 == bytes[from..=from + 10]);

    // Changes are sealed again, and leave what they aren't about.
    let keys = [key.clone()];
    c.rename(&key, "Garden.txt").await.unwrap();
    c.tag(&keys, vec!["Hideout".into()], Some("For spring"), &Op::default()).await.unwrap();
    c.favorite(&keys, true, &Op::default()).await.unwrap();
    let f = c.details(&key).unwrap();
    assert_eq!((f["name"].as_str(), f["note"].as_str(), f["tags"][0].as_str(), f["favorite"].as_bool(), f["size"].as_u64()), (Some("Garden.txt"), Some("For spring"), Some("hideout"), Some(true), Some(bytes.len() as u64)));
    assert_eq!(c.check(&key, &Op::default()).await.unwrap()["same"], true);
    let captions = serde_json::to_string(&stored(&c).await).unwrap();
    assert!(!captions.contains("Garden.txt") && !captions.contains("For spring") && !captions.contains("hideout"));
    assert_eq!(code_of(c.tag(&keys, (0..10).map(|i| format!("a-long-enough-tag-{i}")).collect(), Some(&"x".repeat(300)), &Op::default()).await), "APP");
    // Out of the vault, unencrypted: never.
    for refused in [c.move_files(&keys, "/Work", &Op::default()).await, c.copy_files(&keys, "/Work", &Op::default()).await, c.trash(&keys, &Op::default()).await,
        c.pack(&keys, "a.zip", None, None, Some("/"), |_| {}, &Op::default()).await, c.upload(Upload { replace: Some(key.clone()), vault: false, ..up.clone() }, &Op::default()).await] {
        assert!(refused.is_err());
    }

    // Locked: nothing opens, and what was opened is gone.
    let opened = PathBuf::from(c.open(&key, &Op::default()).await.unwrap()["path"].as_str().unwrap());
    assert!(std::fs::read(&opened).unwrap() == bytes);
    c.vault_lock();
    assert!(!opened.exists() && !has(&on_disk(&dir), "Garden.txt"));
    assert_eq!((c.vault()["state"].as_str(), inside(&c).len()), (Some("locked"), 0));
    assert!(c.open(&key, &Op::default()).await.is_err() && c.details(&key).is_err());
    assert_eq!(get(&url, 0, 9).await.0, 404);
    std::fs::write(&mine, &bytes).unwrap();
    assert_eq!(code_of(c.upload(up.clone(), &Op::default()).await), "VAULT_LOCKED");

    // Opened again, with the password and with the code; then with a new one.
    assert_eq!(code_of(c.vault_open(Some("pässword 2"), None).await), "VAULT_WRONG");
    assert_eq!(c.vault_open(Some("pässword 1"), None).await.unwrap()["files"], 1);
    c.vault_lock();
    c.vault_open(None, Some(&code.to_lowercase().replace('-', " "))).await.unwrap();
    c.vault_password("a new password").await.unwrap();
    c.vault_lock();
    assert_eq!(code_of(c.vault_open(Some("pässword 1"), None).await), "VAULT_WRONG");
    c.vault_open(Some("a new password"), None).await.unwrap();
    assert_eq!(inside(&c)[0]["name"], "Garden.txt");

    c.vault_delete(&keys, &Op::default()).await.unwrap();
    assert!(inside(&c).is_empty() && !stored(&c).await.iter().any(|i| i.meta.as_ref().is_some_and(|m| m.contains_key("vk"))));
    let _ = std::fs::remove_dir_all(dir);
}

async fn get(url: &str, from: usize, to: usize) -> (u16, Vec<u8>) {
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let (host, path) = (host.to_string(), path.to_string());
    tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(host).unwrap();
        s.set_read_timeout(Some(std::time::Duration::from_secs(20))).unwrap();
        write!(s, "GET /{path} HTTP/1.1\r\nHost: x\r\nRange: bytes={from}-{to}\r\n\r\n").unwrap();
        let mut head = vec![];
        while !head.ends_with(b"\r\n\r\n") {
            let mut b = [0];
            s.read_exact(&mut b).unwrap();
            head.push(b[0]);
        }
        let head = String::from_utf8(head).unwrap();
        let status = head[9..12].parse().unwrap();
        let mut body = vec![0; if status == 206 { to - from + 1 } else { 0 }];
        s.read_exact(&mut body).unwrap();
        (status, body)
    }).await.unwrap()
}

/// Stopped after a part: what's kept on the device doesn't say what it is, and the same file goes on from there.
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_upload_goes_on() {
    let (c, dir) = fresh("on").await;
    c.vault_create("pässword 1", &Op::default()).await.unwrap();
    let bytes: Vec<u8> = (0..5 * 1024 * 1024u32).map(|i| (i / 7 % 251) as u8).collect();
    let mine = dir.join("Diary.txt");
    std::fs::write(&mine, &bytes).unwrap();
    let up = Upload { path: mine, name: "Diary.txt".into(), vault: true, part_mb: Some(1), ..Default::default() };
    let op = Arc::new(Op::default());
    let going = tokio::spawn({ let (c, up, op) = (c.clone(), up.clone(), op.clone()); async move { c.upload(up, &op).await } });
    while op.done.load(std::sync::atomic::Ordering::Relaxed) < 2_500_000 {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    op.cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(code_of(going.await.unwrap()), "CANCELLED");
    assert_eq!(c.vault()["unfinished"].as_array().unwrap().len(), 1);
    assert_eq!((c.unfinished(), inside(&c).len()), (json!([]), 0));
    assert!(!has(&on_disk(&dir.join("cache")), "Diary"));
    let there = stored(&c).await.iter().filter(|i| i.meta.as_ref().is_some_and(|m| m.contains_key("vk"))).count();
    assert!(there > 0);

    let key = c.upload(up.clone(), &Op::default()).await.unwrap()["key"].as_str().unwrap().to_string();
    c.download(&key, &dir.join("back"), &Op::default()).await.unwrap();
    assert!(std::fs::read(dir.join("back")).unwrap() == bytes);
    assert_eq!((c.vault()["unfinished"].as_array().unwrap().len(), inside(&c).len()), (0, 1));
    let _ = std::fs::remove_dir_all(dir);
}

/// A file the current app stored long ago: encrypted another way.
#[tokio::test(flavor = "multi_thread")]
async fn files_of_the_first_version_open() {
    let (c, dir) = fresh("v1").await;
    let v: Value = serde_json::from_str(&std::fs::read_to_string("../../tests/fixtures/vault-v1.json").unwrap()).unwrap();
    let get_text = |k: &str| v[k].as_str().unwrap();
    let (cipher, plain) = (B64.decode(get_text("cipher")).unwrap(), B64.decode(get_text("plain")).unwrap());
    c.telegram().add_marker(v["marker"].as_object().unwrap()).await.unwrap();
    let u = Telegram::begin_upload(cipher.len() as u64);
    for (i, p) in cipher.chunks(CHUNK).enumerate() {
        c.telegram().upload_part(&u, i as i32, p).await.unwrap();
    }
    let meta = json!({ "v": 1, "p": "/", "vk": v["vk"], "e": v["e"] }).as_object().unwrap().clone();
    c.telegram().finish_upload(&u, &Stored { name: "x.bin".into(), mime: "application/octet-stream".into(), meta, ..Default::default() }).await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    assert_eq!(c.vault_open(Some(get_text("password")), None).await.unwrap()["files"], 1);
    let f = &inside(&c)[0];
    assert_eq!((f["name"].as_str(), f["size"].as_u64()), (Some("holiday.jpg"), Some(plain.len() as u64)));
    let at = c.open(f["key"].as_str().unwrap(), &Op::default()).await.unwrap();
    assert!(std::fs::read(at["path"].as_str().unwrap()).unwrap() == plain);
    let _ = std::fs::remove_dir_all(dir);
}

/// The calls an app makes, for the vault and for the PIN.
#[test]
fn as_an_app_asks() {
    let ask = |v: Value| serde_json::from_str::<Value>(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    let ok = |v: Value| { let a = ask(v.clone()); a.get("ok").cloned().unwrap_or_else(|| panic!("{v} said {a}")) };
    let dir = std::env::temp_dir().join(format!("nimbus-vault-app-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let likes = dir.join("settings.json");
    ok(json!({ "call": "settings", "at": likes }));
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": "x", "cache": dir.join("cache"), "demo": true }));
    ok(json!({ "call": "refresh" }));
    assert_eq!(ok(json!({ "call": "overview" }))["vault"], "none");
    let code = ok(json!({ "call": "vaultCreate", "password": "pässword 1" }))["code"].clone();
    let there = ok(json!({ "call": "list", "view": "vault", "sort": "name" }));
    let names: Vec<_> = there["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Bank letter.pdf", "Door codes.txt", "Passport.jpg", "Surprise.jpg", "The ring.jpg"]);
    assert_eq!(ok(json!({ "call": "list", "view": "vault", "query": "ring" }))["files"].as_array().unwrap().len(), 1);
    let small = ok(json!({ "call": "thumb", "key": there["files"][2]["key"] }));
    assert!(std::fs::metadata(small.as_str().unwrap()).unwrap().len() < 60_000);
    let plan = ok(json!({ "call": "plan", "paths": [small], "folder": "/Work", "vault": true }));
    assert_eq!((plan[0]["folder"].as_str(), plan[0]["vault"].as_bool()), (Some("/"), Some(true)));
    assert!(ask(json!({ "call": "preview", "key": there["files"][2]["key"] })).get("error").is_some());
    ok(json!({ "call": "vaultLock" }));
    assert!(!Path::new(small.as_str().unwrap()).exists());
    assert_eq!(ask(json!({ "call": "vaultOpen", "password": "x" }))["error"], "That doesn't open this vault.");
    assert_eq!(ok(json!({ "call": "vaultOpen", "code": code }))["files"], 5);

    // The PIN: only the right one changes it, it isn't told, and guessing gets slow.
    let error = |v: Value| ask(v)["error"].as_str().unwrap_or_default().to_string();
    assert_eq!(ok(json!({ "call": "settings" }))["pin"], false);
    assert!(error(json!({ "call": "pinSet", "new": "12a4" })).contains("4 to 8 digits"));
    ok(json!({ "call": "pinSet", "new": "25803691" }));
    assert_eq!(ok(json!({ "call": "settings", "set": { "lockOnOpen": true, "pin": null } }))["pin"], true);
    assert!(!std::fs::read_to_string(&likes).unwrap().contains("25803691"));
    assert_eq!(error(json!({ "call": "pinSet", "new": "1111" })), "That PIN isn't right.");
    ok(json!({ "call": "pinCheck", "pin": "25803691" }));
    for _ in 0..5 {
        assert_eq!(error(json!({ "call": "pinCheck", "pin": "0000" })), "That PIN isn't right.");
    }
    assert!(error(json!({ "call": "pinCheck", "pin": "25803691" })).starts_with("Too many wrong tries. Try again in"));
    // Also after a restart.
    ok(json!({ "call": "settings", "at": likes }));
    assert!(error(json!({ "call": "pinCheck", "pin": "25803691" })).starts_with("Too many"));
    ok(json!({ "call": "signOut" }));
    let s = ok(json!({ "call": "settings" }));
    assert_eq!((s["pin"].as_bool(), s["lockOnOpen"].as_bool()), (Some(false), Some(false)));
    let _ = std::fs::remove_dir_all(dir);
}

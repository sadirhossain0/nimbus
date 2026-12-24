//! Files kept on this device, on the demo account. Run with --features demo. One test: the connection is everyone's.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op, Upload};
use nimbus_core::config::App;
use nimbus_core::demo::AWAY;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;

fn listed(c: &Client, view: &str, filters: Value) -> Vec<Value> {
    let picked: nimbus_core::search::Picked = serde_json::from_value(filters).unwrap();
    c.list(serde_json::from_value(json!(view)).unwrap(), "/", "", picked.filters(), Default::default())["files"].as_array().unwrap().clone()
}
fn key(c: &Client, view: &str, name: &str) -> String {
    listed(c, view, json!({})).iter().find(|f| f["name"] == name).unwrap()["key"].as_str().unwrap().into()
}
fn bytes(at: &Path) -> Vec<u8> {
    std::fs::read_dir(at).into_iter().flatten().flatten().flat_map(|e| std::fs::read(e.path()).unwrap()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn copies_open_without_a_connection() {
    let dir = std::env::temp_dir().join(format!("nimbus-offline-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (cache, here) = (dir.join("cache"), dir.join("cache/offline"));
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &cache));
    let op = Op::default();
    c.ready().await.unwrap();
    c.refresh(&op).await.unwrap();

    // Two parts, one of them ending in the middle of a piece; a private one; and one that's stopped.
    let mine = dir.join("Long.txt");
    let text: Vec<u8> = (0..1024 * 1024 + 700_001u32).map(|i| b'a' + (i % 23) as u8).collect();
    std::fs::write(&mine, &text).unwrap();
    c.upload(Upload { path: mine.clone(), name: "Long.txt".into(), folder: "/".into(), part_mb: Some(1), ..Default::default() }, &op).await.unwrap();
    c.vault_create("garden gate", &op).await.unwrap();
    c.upload(Upload { path: mine.clone(), name: "Hidden.txt".into(), vault: true, ..Default::default() }, &op).await.unwrap();
    let (long, hidden, film, letter) = (key(&c, "all", "Long.txt"), key(&c, "vault", "Hidden.txt"), key(&c, "all", "Morning walk.mp4"), key(&c, "all", "Welcome.txt"));
    let keep = Op::default();
    c.keep_offline(&[long.clone(), film.clone()], &keep).await.unwrap();
    assert_eq!(keep.done.load(Relaxed), keep.total.load(Relaxed));
    c.keep_offline(std::slice::from_ref(&hidden), &op).await.unwrap();
    let stopped = Op::default();
    stopped.cancelled.store(true, Relaxed);
    assert_eq!(c.keep_offline(std::slice::from_ref(&letter), &stopped).await.unwrap_err().code(), "CANCELLED");
    assert!(!bytes(&here).windows(6).any(|w| w == b"Hidden"), "the private file's name is on the device");

    let names = |all: Vec<Value>| { let mut n: Vec<String> = all.iter().map(|f| f["name"].as_str().unwrap().into()).collect(); n.sort(); n };
    assert_eq!(names(listed(&c, "offline", json!({}))), ["Long.txt", "Morning walk.mp4"]);
    assert_eq!(names(listed(&c, "videos", json!({ "offline": true }))), ["Morning walk.mp4"]);
    assert_eq!(names(listed(&c, "vault", json!({ "offline": true }))), ["Hidden.txt"]);
    assert!(listed(&c, "all", json!({})).iter().all(|f| (f["offline"] == true) == (f["key"] == long.as_str() || f["key"] == film.as_str())));
    let o = c.overview();
    assert_eq!((&o["counts"]["offline"], &o["offline"]["files"]), (&json!(2), &json!(3)));

    // One that goes on later: a stop, and even a piece that was cut, cost nothing but that piece. It isn't here until it's whole.
    let later = |c: &Client| std::fs::read_dir(&here).unwrap().flatten().find(|e| e.file_name().to_string_lossy().ends_with(".later")).map(|e| (e.path(), c.half_here(&long)));
    c.drop_offline(Some(std::slice::from_ref(&long))).unwrap();
    c.keep_on(&long, &op).await.unwrap();
    let whole = std::fs::read_dir(&here).unwrap().flatten().find(|e| e.metadata().unwrap().len() == 1024 * 1024).unwrap();
    let half = here.join(format!("{}.later", whole.file_name().to_string_lossy()));
    std::fs::copy(whole.path(), &half).unwrap();
    c.drop_offline(Some(std::slice::from_ref(&long))).unwrap();
    std::fs::OpenOptions::new().write(true).open(&half).unwrap().set_len(600_000).unwrap();
    drop(nimbus_core::demo::client(App::Nimbus, true, &cache));
    assert_eq!(later(&c), Some((half.clone(), 600_000)), "a start throws it away");
    c.drop_halves(std::slice::from_ref(&long));
    assert!(half.exists() && !c.here(&long));
    AWAY.store(true, Relaxed);
    let far = Op::default();
    assert_eq!(c.keep_on(&long, &far).await.unwrap_err().code(), "OFFLINE");
    assert_eq!((later(&c).unwrap().1, far.done.load(Relaxed)), (524_288, 524_288), "not on from the last whole piece");
    AWAY.store(false, Relaxed);
    c.keep_on(&long, &op).await.unwrap();
    assert!(c.here(&long) && later(&c).is_none());
    // One that was changed on the way isn't used, nor gone on from.
    c.drop_offline(Some(std::slice::from_ref(&long))).unwrap();
    std::fs::write(&half, vec![b'?'; 524_288]).unwrap();
    assert!(c.keep_on(&long, &op).await.unwrap_err().to_string().contains("doesn't match"));
    assert!(later(&c).is_none());
    c.keep_on(&long, &op).await.unwrap();
    std::fs::write(&half, b"x").unwrap();
    c.drop_halves(&[]);
    assert!(!half.exists() && c.free_room().unwrap() > 0);

    // Without a connection, also nothing in the cache: a film plays, a file opens, and the vault does too.
    AWAY.store(true, Relaxed);
    c.kept(true);
    let open = |key: String| { let c = c.clone(); async move { c.open(&key, &Op::default()).await.map(|a| std::fs::read(a["path"].as_str().unwrap()).unwrap()) } };
    assert!(open(long.clone()).await.unwrap() == text);
    assert!(open(hidden.clone()).await.unwrap() == text);
    let e = open(letter.clone()).await.unwrap_err();
    assert!(e.code() == "OFFLINE" && e.to_string().contains("isn't kept on this device"), "{e}");
    let url = c.stream(&film).await.unwrap()["url"].as_str().unwrap().to_string();
    let (host, path) = url["http://".len()..].split_once('/').unwrap();
    let mut s = std::net::TcpStream::connect(host).unwrap();
    use std::io::{Read, Write};
    write!(s, "GET /{path} HTTP/1.1\r\nHost: {host}\r\nRange: bytes=0-99\r\nConnection: close\r\n\r\n").unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(10))).unwrap();
    let mut got = vec![];
    while !got.ends_with(&include_bytes!("../demo/walk.mp4")[..100]) {
        let mut some = [0; 4096];
        let n = s.read(&mut some).unwrap();
        got.extend(&some[..n]);
    }
    assert!(got.starts_with(b"HTTP/1.1 206"));
    c.vault_lock();
    assert!(open(hidden.clone()).await.is_err());

    // The next start finds them again, and throws away what's left of a stop.
    std::fs::write(here.join("half.part"), b"x").unwrap();
    let next = nimbus_core::demo::client(App::Nimbus, true, &cache);
    assert_eq!(next.overview()["offline"]["files"], 3);
    assert!(!here.join("half.part").exists());
    AWAY.store(false, Relaxed);

    // Gone from Telegram, replaced, taken away here, signed out: nothing stays.
    c.drop_offline(Some(std::slice::from_ref(&film))).unwrap();
    std::fs::write(&mine, b"new").unwrap();
    c.upload(Upload { path: mine.clone(), name: "Long.txt".into(), folder: "/".into(), replace: Some(long.clone()), ..Default::default() }, &op).await.unwrap();
    c.refresh(&op).await.unwrap();
    assert_eq!(c.overview()["offline"]["files"], 1);
    c.keep_offline(std::slice::from_ref(&letter), &op).await.unwrap();
    c.trash(std::slice::from_ref(&letter), &op).await.unwrap();
    c.delete_forever(None, &op).await.unwrap();
    c.refresh(&op).await.unwrap();
    assert_eq!(c.overview()["offline"]["files"], 1);
    assert_eq!(std::fs::read_dir(&here).unwrap().count(), 2);
    c.sign_out().await.unwrap();
    assert!(!here.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

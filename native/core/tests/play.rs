//! Playing from the address on this device, on the demo account. Run with --features demo.
#![cfg(feature = "demo")]
use serde_json::{json, Value};

fn ok(v: Value) -> Value {
    let a: Value = serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    a.get("ok").cloned().unwrap_or_else(|| panic!("{v} said {a}"))
}

/// What a player does: ask for the start, jump, and play to the end.
#[test]
fn films_and_music_play_without_downloading() {
    use std::io::{Read, Write};
    let cache = std::env::temp_dir().join(format!("nimbus-play-{}", std::process::id()));
    let settings = cache.join("settings.json");
    ok(json!({ "call": "settings", "at": settings }));
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "cache": cache, "demo": true }));
    ok(json!({ "call": "refresh" }));
    let find = |view: &str, name: &str| ok(json!({ "call": "list", "view": view }))["files"].as_array().unwrap().iter().find(|f| f["name"] == name).cloned().unwrap();
    let film = find("videos", "Morning walk.mp4");
    let real = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/demo/walk.mp4")).unwrap();
    let size = real.len();

    let s = ok(json!({ "call": "stream", "key": film["key"] }));
    assert_eq!(s["from"], Value::Null);
    assert_eq!((s["subtitles"][0]["name"].as_str(), s["subtitles"][0]["fits"].as_bool()), (Some("Morning walk.srt"), Some(true)));
    let lines = ok(json!({ "call": "subtitles", "key": s["subtitles"][0]["key"] }));
    assert_eq!(lines[1], json!({ "from": 15.0, "to": 40.0, "text": "Birds in the distance" }));
    let url = s["url"].as_str().unwrap();
    assert!(url.ends_with(".mp4"));
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut c = std::net::TcpStream::connect(host).unwrap();
    c.set_read_timeout(Some(std::time::Duration::from_secs(20))).unwrap();
    let mut get = |path: &str, range: &str| {
        write!(c, "GET /{path} HTTP/1.1\r\nHost: x\r\n{range}\r\n").unwrap();
        let mut head = vec![];
        while !head.ends_with(b"\r\n\r\n") {
            let mut b = [0];
            c.read_exact(&mut b).unwrap();
            head.push(b[0]);
        }
        let head = String::from_utf8(head).unwrap();
        let long = head.lines().find_map(|l| l.strip_prefix("Content-Length: ")).unwrap().parse().unwrap();
        let mut body = vec![0; long];
        c.read_exact(&mut body).unwrap();
        (head, body)
    };
    // All on one connection.
    let (head, body) = get(path, "");
    assert!(head.starts_with("HTTP/1.1 200") && head.contains("Content-Type: video/mp4\r\n"));
    assert!(body == real);
    let (head, body) = get(path, "Range: bytes=524280-524300\r\n");
    assert!(head.starts_with("HTTP/1.1 206") && head.contains(&format!("Content-Range: bytes 524280-524300/{size}\r\n")));
    assert_eq!(body, real[524_280..=524_300]);
    assert_eq!(get(path, "range: bytes=-10\r\n").1, real[size - 10..]);
    assert!(get(path, &format!("Range: bytes={size}-\r\n")).0.starts_with("HTTP/1.1 416"));
    assert!(get("00000000000000000000000000000000/file.mp4", "").0.starts_with("HTTP/1.1 404"));

    // A player that jumps opens another connection while the first one is still there, and takes nothing from that any more.
    let big: Vec<u8> = (0..40u32 << 20).map(|n| (n >> 12) as u8).collect();
    std::fs::write(cache.join("big.mpg"), &big).unwrap();
    let key = ok(json!({ "call": "upload", "path": cache.join("big.mpg"), "name": "Big.mpg", "folder": "/Films" }))["key"].clone();
    let other = ok(json!({ "call": "stream", "key": key }))["url"].as_str().unwrap().rsplit_once(&format!("{host}/")).unwrap().1.to_string();
    let mut first = std::net::TcpStream::connect(host).unwrap();
    write!(first, "GET /{other} HTTP/1.1\r\nHost: x\r\nRange: bytes=0-\r\n\r\n").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1500));
    for at in (0..big.len()).step_by(1 << 20) {
        assert_eq!(get(&other, &format!("Range: bytes={at}-{at}\r\n")).1, big[at..=at]);
    }
    drop(first);

    // Where it was stopped. Close to the end counts as seen; a place in a song isn't kept.
    let stop = |f: &Value, at: f64, of: f64| ok(json!({ "call": "stopped", "key": f["key"], "at": at, "of": of }));
    let from = |f: &Value| ok(json!({ "call": "stream", "key": f["key"] }))["from"].clone();
    stop(&film, 21.5, 45.0);
    assert_eq!(from(&film), 21.5);
    stop(&film, 40.0, 45.0);
    assert_eq!(from(&film), Value::Null);
    let song = find("music", "Rainy evening.mp3");
    stop(&song, 30.0, 75.0);
    assert_eq!(from(&song), Value::Null);
    ok(json!({ "call": "settings", "set": { "rememberPosition": false } }));
    stop(&film, 21.5, 45.0);
    assert_eq!(from(&film), Value::Null);
    assert_eq!(ok(json!({ "call": "queue", "count": 3, "index": 2, "step": "next" })), 0);
    let left = |of, n: usize| ok(json!({ "call": "notSent", "of": of, "all": vec![json!({ "name": "a.txt", "text": "Locked." }); n] }));
    assert_eq!(left(1, 1), "Locked.");
    assert_eq!(left(9, 1), "1 of 9 files couldn't be uploaded.\n\na.txt: Locked.");
    assert!(left(9, 7).as_str().unwrap().ends_with("a.txt: Locked.\nand 2 more"));

    // After signing out the address is dead.
    ok(json!({ "call": "signOut" }));
    std::thread::sleep(std::time::Duration::from_millis(200));
    let left = std::net::TcpStream::connect(host).ok().and_then(|mut c| {
        write!(c, "GET /{path} HTTP/1.1\r\n\r\n").ok()?;
        let mut b = String::new();
        c.read_to_string(&mut b).ok().map(|_| b)
    });
    assert!(left.is_none_or(|b| b.is_empty() || b.contains(" 404 ")), "still there");
    let _ = std::fs::remove_dir_all(cache);
}

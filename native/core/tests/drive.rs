//! Nimbus as a drive, on the demo account: what a file manager asks. Run with --features demo.
#![cfg(feature = "demo")]
use serde_json::{json, Value};
use std::io::{Read, Write};

fn ok(v: Value) -> Value {
    let a: Value = serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    a.get("ok").cloned().unwrap_or_else(|| panic!("{v} said {a}"))
}
/// The answer's first line and the rest of its head, and its body.
fn ask(at: &str, what: &str, more: &str) -> (String, String, Vec<u8>) {
    let (host, _) = at.split_once('/').unwrap();
    let mut c = std::net::TcpStream::connect(host).unwrap();
    c.set_read_timeout(Some(std::time::Duration::from_secs(20))).unwrap();
    write!(c, "{what} HTTP/1.1\r\n{more}\r\n").unwrap();
    let mut head = vec![];
    while !head.ends_with(b"\r\n\r\n") {
        let mut b = [0];
        c.read_exact(&mut b).unwrap();
        head.push(b[0]);
    }
    let head = String::from_utf8(head).unwrap();
    let length: usize = head.lines().find_map(|l| l.strip_prefix("Content-Length: ")).unwrap().parse().unwrap();
    let mut body = vec![0; if what.starts_with("HEAD") { 0 } else { length }];
    c.read_exact(&mut body).unwrap();
    let (first, rest) = head.split_once("\r\n").unwrap();
    (first.trim_start_matches("HTTP/1.1 ").into(), rest.into(), body)
}

#[test]
fn a_file_manager_looks_around() {
    let cache = std::env::temp_dir().join(format!("nimbus-drive-{}", std::process::id()));
    let start = || {
        ok(json!({ "call": "settings", "at": cache.join("settings.json") }));
        ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": "yes", "cache": cache, "demo": true }));
        ok(json!({ "call": "ready" }));
        ok(json!({ "call": "refresh" }));
    };
    start();
    assert_eq!(ok(json!({ "call": "drive" })), json!({ "on": false, "url": null, "error": null }));
    let url = ok(json!({ "call": "driveSet", "on": true }))["url"].as_str().unwrap().to_string();
    let at = url.strip_prefix("http://").unwrap();
    let root = at.split_once('/').unwrap().1.trim_end_matches('/').to_string();
    let get = |method: &str, path: &str, more: &str| ask(at, &format!("{method} /{root}{path}"), &format!("Host: 127.0.0.1:4918\r\n{more}"));
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();

    let (say, _, body) = get("PROPFIND", "/", "Depth: 1\r\nContent-Length: 5\r\n\r\nhello");
    assert_eq!(say, "207 Multi-Status");
    let body = text(&body);
    assert!(body.contains(&format!("<d:href>/{root}/Camera/</d:href>")) && body.contains("<d:collection/>") && body.contains(&format!("/{root}/Welcome.txt</d:href>")), "{body}");
    assert_eq!(get("PROPFIND", "", "Depth: 0\r\n").2.windows(12).filter(|w| w == b"<d:response>").count(), 1);
    assert!(text(&get("PROPFIND", "/Camera", "").2).contains("Morning%20walk.mp4"));
    let (say, head, body) = get("GET", "/Camera/Morning%20walk.mp4", "Range: bytes=4-7\r\n");
    assert_eq!((say.as_str(), &body[..]), ("206 Partial Content", &b"ftyp"[..]));
    assert!(head.contains("ETag: ") && head.contains("Last-Modified: "), "{head}");
    let real = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/demo/walk.mp4")).unwrap();
    assert_eq!(get("GET", "/Camera/Morning%20walk.mp4", "").2, real);
    assert_eq!(get("HEAD", "/Welcome.txt", "").0, "200 OK");

    // Only for reading, only this computer, and only with the secret.
    for m in ["PUT", "DELETE", "MKCOL", "MOVE"] {
        assert_eq!(get(m, "/Welcome.txt", "").0, "403 Forbidden", "{m}");
    }
    assert_eq!(get("GET", "/Nothing.txt", "").0, "404 Not Found");
    assert_eq!(get("GET", "/Camera/%2e%2e/Welcome.txt", "").0, "400 Bad Request");
    assert_eq!(ask(at, "GET /", "Host: localhost\r\n").0, "404 Not Found");
    assert_eq!(ask(at, &format!("GET /{root}/Welcome.txt"), "Host: evil.example\r\n").0, "403 Forbidden");

    // A deleted file is gone from it, and nothing opens while the app waits for its PIN.
    let key = ok(json!({ "call": "list", "view": "folder" }))["files"].as_array().unwrap().iter().find(|f| f["name"] == "Welcome.txt").unwrap()["key"].clone();
    ok(json!({ "call": "trash", "keys": [key] }));
    assert_eq!(get("GET", "/Welcome.txt", "").0, "404 Not Found");

    assert!(ok(json!({ "call": "line" }))["words"].as_str().unwrap().ends_with("files on Telegram"));

    // Another address: the old one is closed. It comes back by itself the next time.
    let new = ok(json!({ "call": "driveSet", "on": true, "renew": true }))["url"].as_str().unwrap().to_string();
    assert_ne!(new, url);
    assert_eq!(get("GET", "/", "").0, "404 Not Found");
    start();
    assert_eq!(ok(json!({ "call": "drive" }))["url"], new.as_str());
    ok(json!({ "call": "driveSet", "on": false }));
    assert!(std::net::TcpStream::connect(at.split_once('/').unwrap().0).is_err());
    let _ = std::fs::remove_dir_all(&cache);
}

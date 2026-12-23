//! The copy of the library, on the demo account. Run with --features demo. One test: the connection is everyone's.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op};
use nimbus_core::config::App;
use nimbus_core::demo::AWAY;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{atomic::Ordering::Relaxed, Arc};
use std::time::Duration;

fn has(c: &Client, folder: &str, name: &str) -> String {
    let l = c.list(serde_json::from_value(json!("folder")).unwrap(), folder, "", Default::default(), Default::default());
    l["files"].as_array().unwrap().iter().find(|f| f["name"] == name).unwrap_or_else(|| panic!("no {name} in {folder}"))["key"].as_str().unwrap().into()
}
async fn until(c: &Client, what: &str, fits: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..400 {
        let b = c.library_copy();
        if fits(&b) {
            return b;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never {what}: {}", c.library_copy());
}
fn fine(b: &Value) -> bool {
    b["title"].as_str().unwrap().starts_with("Up to date.")
}
fn count(dir: &Path) -> usize {
    std::fs::read_dir(dir).unwrap().flatten().filter(|e| e.file_name() != ".nimbus-copy").map(|e| if e.path().is_dir() { count(&e.path()) } else { 1 }).sum()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_copy_follows_the_library() {
    let dir = std::env::temp_dir().join(format!("nimbus-copy-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (cache, drive) = (dir.join("cache"), dir.join("drive"));
    std::fs::create_dir_all(&drive).unwrap();
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &cache));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    c.keep_library_copy();
    assert_eq!(c.library_copy(), Value::Null);

    // Asking changes nothing on the drive.
    let to = c.library_copy_to(&drive, false).unwrap();
    assert_eq!((&to["again"], count(&drive)), (&json!(false), 0));
    let files = to["files"].as_u64().unwrap() as usize;
    let root = std::fs::canonicalize(&drive).unwrap().join("Nimbus library");
    // Windows writes the same path in a longer way there.
    assert_eq!(to["dir"].as_str().unwrap(), root.to_str().unwrap().trim_start_matches(r"\\?\"));
    c.library_copy_to(&drive, true).unwrap();
    let b = until(&c, "finished", fine).await;
    assert_eq!((b["files"].as_u64().unwrap() as usize, count(&root)), (files, files));
    assert_eq!(std::fs::read(root.join("Welcome.txt")).unwrap(), b"This is a demo account. Nothing here is in Telegram.\n");
    // A backup of the copy would go round in circles.
    assert!(c.backup_add(&root.join("Music"), None).is_err());

    // Renamed in Nimbus, deleted in Nimbus, and changed on the drive.
    std::fs::write(root.join("Music/Long way home.mp3"), "mine now").unwrap();
    c.rename(&has(&c, "/", "Welcome.txt"), "Hello.txt").await.unwrap();
    c.trash(&[has(&c, "/Music", "Rainy evening.mp3")], &Op::default()).await.unwrap();
    c.library_copy_now();
    for _ in 0..200 {
        if root.join("Hello.txt").exists() && root.join("Music/Long way home (2).mp3").exists() { break }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(root.join("Hello.txt").exists() && !root.join("Welcome.txt").exists());
    assert_eq!(std::fs::read(root.join("Music/Long way home.mp3")).unwrap(), b"mine now");
    assert!(root.join("Music/Long way home (2).mp3").exists() && root.join("Music/Rainy evening.mp3").exists());
    until(&c, "finished again", fine).await;

    // Paused, nothing is written. Unplugged, it's looked for, and it goes on once it's back.
    c.library_copy_pause(true).unwrap();
    assert_eq!(c.library_copy()["title"], "Paused");
    std::fs::remove_file(root.join("Hello.txt")).unwrap();
    c.library_copy_now();
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(!root.join("Hello.txt").exists());
    std::fs::rename(&drive, dir.join("unplugged")).unwrap();
    c.library_copy_pause(false).unwrap();
    until(&c, "missed the drive", |b| b["state"] == "away").await;
    assert!(!drive.exists());
    std::fs::rename(dir.join("unplugged"), &drive).unwrap();
    // Without a connection it says so.
    AWAY.store(true, Relaxed);
    c.library_copy_now();
    until(&c, "waited for a connection", |b| b["title"] == "Waiting for a connection.").await;
    AWAY.store(false, Relaxed);
    c.library_copy_now();
    until(&c, "came back", fine).await;
    assert!(root.join("Hello.txt").exists());

    // Stopped, the files stay, and the next time it goes on with them.
    c.library_copy_stop();
    assert_eq!((c.library_copy(), root.join("Hello.txt").exists()), (Value::Null, true));
    assert_eq!(c.library_copy_to(&drive, false).unwrap()["again"], true);
    let _ = std::fs::remove_dir_all(&dir);
}

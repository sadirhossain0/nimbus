//! Folder backup on the demo account. Run with --features demo. One test: the connection is everyone's.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op};
use nimbus_core::config::App;
use nimbus_core::demo::AWAY;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{atomic::Ordering::Relaxed, Arc};
use std::time::{Duration, SystemTime};

fn there(c: &Client, folder: &str) -> Vec<String> {
    let l = c.list(serde_json::from_value(json!("folder")).unwrap(), folder, "", Default::default(), serde_json::from_value(json!("name")).unwrap());
    let names = |k: &str| l[k].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    [names("folders"), names("files")].concat()
}
/// A file that was there for a while.
fn file(at: &Path, words: &str) {
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    std::fs::write(at, words).unwrap();
    std::fs::File::options().write(true).open(at).unwrap().set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
}
async fn until(c: &Client, what: &str, fits: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..200 {
        let b = c.backups();
        if fits(&b["list"][0]) {
            return b["list"][0].clone();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never {what}: {}", c.backups());
}
fn fine(b: &Value) -> bool {
    b["level"] == "ok"
}

#[tokio::test(flavor = "multi_thread")]
async fn a_folder_is_kept_up_to_date() {
    let dir = std::env::temp_dir().join(format!("nimbus-backup-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (cache, mine) = (dir.join("cache"), dir.join("My things"));
    file(&mine.join("Letter.txt"), "Dear Sam");
    file(&mine.join("Recipes/Soup.txt"), "Water");
    file(&mine.join("Recipes/half.part"), "x");
    file(&mine.join("empty.txt"), "");
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &cache));
    c.ready().await.unwrap();
    c.keep_backing_up(|_| {});

    // Nothing goes before the list is here: without it a new version would look like a new file.
    let id = c.backup_add(&mine, None).unwrap()["id"].as_str().unwrap().to_string();
    assert_eq!(c.backup_add(&mine, None).unwrap()["id"], id.as_str());
    assert!(c.backup_add(&dir.join("nowhere"), None).is_err());
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(c.backups()["list"][0]["level"], "waiting");
    c.refresh(&Op::default()).await.unwrap();
    let b = until(&c, "finished", fine).await;
    assert_eq!((&b["total"], &b["left"], &b["runs"][0]["up"], &b["folder"]), (&json!(2), &json!(0), &json!(2), &json!("/Backups/My things")));
    assert_eq!(there(&c, "/Backups/My things"), ["Recipes", "Letter.txt"]);
    assert_eq!(there(&c, "/Backups/My things/Recipes"), ["Soup.txt"]);

    // Changed, and one more: seen by itself. The older one is an earlier version; gone here, it stays there.
    file(&mine.join("Letter.txt"), "Dear Sam, hello");
    file(&mine.join("Recipes/Cake.txt"), "Flour");
    std::fs::remove_file(mine.join("Recipes/Soup.txt")).unwrap();
    let b = until(&c, "seen the changes", |b| b["runs"][0]["up"] == 2 && b["runs"].as_array().unwrap().len() == 2 && fine(b)).await;
    assert_eq!(b["total"], 2);
    assert_eq!(there(&c, "/Backups/My things"), ["Recipes", "Letter.txt"]);
    assert_eq!(there(&c, "/Backups/My things/Recipes"), ["Cake.txt", "Soup.txt"]);
    let letter = c.list(serde_json::from_value(json!("all")).unwrap(), "/", "letter.txt", Default::default(), Default::default())["files"][0]["key"].as_str().unwrap().to_string();
    assert_eq!(c.details(&letter).unwrap()["versions"].as_array().unwrap().len(), 1);

    // Without a connection it waits, and with one it goes on.
    AWAY.store(true, Relaxed);
    file(&mine.join("Later.txt"), "Later");
    c.backup_now(None);
    until(&c, "waiting", |b| b["title"] == "Waiting for a connection").await;
    AWAY.store(false, Relaxed);
    c.backup_now(Some(&id));
    until(&c, "gone on", |b| fine(b) && b["total"] == 3).await;

    // Paused, nothing goes; resumed, only what's new.
    c.backup_set(&id, Some("Elsewhere"), Some(true)).unwrap();
    file(&mine.join("New.txt"), "New");
    c.backup_now(None);
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(c.backups()["list"][0]["level"], "paused");
    assert!(there(&c, "/Elsewhere").is_empty());
    c.backup_set(&id, None, Some(false)).unwrap();
    until(&c, "resumed", |b| fine(b) && b["total"] == 4).await;
    assert_eq!(there(&c, "/Elsewhere"), ["New.txt"]);

    // The next start knows what's stored.
    let next = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &cache));
    next.ready().await.unwrap();
    next.refresh(&Op::default()).await.unwrap();
    next.keep_backing_up(|_| {});
    let b = until(&next, "looked again", |b| b["busy"] == false && b["total"] == 4).await;
    assert!(fine(&b) && b["runs"].as_array().unwrap().len() == 4, "{b}");
    drop(next);

    // Away with its drive: a problem, and nothing is taken for deleted.
    std::fs::rename(&mine, dir.join("Away")).unwrap();
    c.backup_now(None);
    until(&c, "missed the folder", |b| b["level"] == "problem").await;
    assert_eq!(c.backups()["attention"], true);
    c.backup_remove(&id).unwrap();
    assert_eq!(c.backups()["list"], json!([]));
    assert_eq!(there(&c, "/Backups/My things"), ["Recipes", "Later.txt", "Letter.txt"]);
    assert_eq!(std::fs::read_dir(cache.join("backup")).unwrap().count(), 1);
    c.sign_out().await.unwrap();
    assert!(!cache.join("backup").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

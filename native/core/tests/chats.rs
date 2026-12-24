//! Telegram chats, on the demo account. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op, Turn};
use nimbus_core::config::App;
use nimbus_core::telegram::Kind;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn files(c: &Client, view: &str, folder: &str) -> Vec<Value> {
    let l = c.list(serde_json::from_value(json!(view)).unwrap(), folder, "", Default::default(), Default::default());
    l["files"].as_array().unwrap().clone()
}
fn names(v: &[Value]) -> Vec<&str> {
    v.iter().map(|f| f["name"].as_str().unwrap()).collect()
}
fn keys(v: &[Value]) -> Vec<String> {
    v.iter().map(|f| f["key"].as_str().unwrap().to_string()).collect()
}
async fn started(dir: &std::path::Path) -> Arc<Client> {
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, dir));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    c
}
async fn chat(c: &Client, name: &str) -> String {
    let all = c.chats().await.unwrap();
    all.as_array().unwrap().iter().find(|t| t["title"] == name).unwrap_or_else(|| panic!("no {name} in {all}"))["id"].as_str().unwrap().into()
}
async fn until(c: &Client, what: &str, fits: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..400 {
        let b = c.chat_copies();
        if b["list"].as_array().unwrap().first().is_some_and(&fits) {
            return b["list"][0].clone();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never {what}: {}", c.chat_copies());
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_are_looked_through_and_files_go_both_ways() {
    let dir = std::env::temp_dir().join(format!("nimbus-chats-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let c = started(&dir).await;
    let all = c.chats().await.unwrap();
    let kinds: Vec<_> = all.as_array().unwrap().iter().map(|t| (t["title"].as_str().unwrap(), t["kind"].as_str().unwrap(), t["post"].as_bool().unwrap())).collect();
    assert_eq!(kinds, [
        ("Saved Messages", "saved", true), ("Night photos", "channel", false), ("Film club", "group", true), ("Street recordings", "group", true), ("Alex Morgan", "user", true),
        ("Members only", "channel", false), ("Work notes", "channel", true), ("Print helper", "bot", true),
    ]);

    // A group: only what has a file, newest first, with the words that came with it.
    let club = chat(&c, "Film club").await;
    let l = c.chat_files(&club, Kind::All, "", None, false).await.unwrap();
    let got = l["files"].as_array().unwrap();
    assert_eq!(names(got), ["Trailer.mp4", "Movie night poster.jpg", "Club rules.txt", "Watch list.txt"]);
    assert_eq!((&got[1]["text"], &got[1]["chat"], &l["title"], &l["into"], &l["more"]), (&json!("Friday 8 pm"), &json!(true), &json!("Film club"), &json!("/Film club"), &json!(false)));
    assert_eq!(names(c.chat_files(&club, Kind::Photo, "", None, false).await.unwrap()["files"].as_array().unwrap()), ["Movie night poster.jpg"]);
    let found = c.chat_files(&club, Kind::All, "PICKS", None, false).await.unwrap();
    assert_eq!(names(found["files"].as_array().unwrap()), ["Watch list.txt"]);

    // Opened where it is, without storing it.
    let list = keys(found["files"].as_array().unwrap());
    let at = c.open(&list[0], &Op::default()).await.unwrap();
    assert!(std::fs::read_to_string(at["path"].as_str().unwrap()).unwrap().contains("Glass Harbor"));
    let before = files(&c, "all", "/").len();

    // Copied: with a name and a folder, and without the words from the chat.
    let r = c.chat_take(&keys(got)[1..3], "/Club", &Op::default()).await.unwrap();
    assert_eq!(r, json!({ "copied": 2, "words": "2 files copied to Club" }));
    let club_files = files(&c, "folder", "/Club");
    let mut n = names(&club_files);
    n.sort();
    assert_eq!((n, files(&c, "all", "/").len()), (vec!["Club rules.txt", "Movie night poster.jpg"], before + 2));
    assert!(club_files.iter().all(|f| f["chat"] == false));
    assert_eq!(c.chat_take(&list, "/", &Op::default()).await.unwrap()["words"], "“Watch list.txt” copied to My files");

    // Several, saved on this device under names that are free.
    let to = dir.join("Saved");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::write(to.join("Club rules.txt"), "mine").unwrap();
    assert_eq!(c.download_all(&keys(got)[1..3], &to, &Op::default()).await.unwrap(), json!({ "saved": 2 }));
    let mut there: Vec<_> = std::fs::read_dir(&to).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    there.sort();
    assert_eq!((there, std::fs::read_to_string(to.join("Club rules.txt")).unwrap()), (vec!["Club rules (2).txt".into(), "Club rules.txt".into(), "Movie night poster.jpg".into()], "mine".to_string()));

    // One that doesn't let anything out says so.
    let closed = chat(&c, "Members only").await;
    let l = c.chat_files(&closed, Kind::All, "", None, false).await.unwrap();
    let e = c.chat_take(&keys(l["files"].as_array().unwrap()), "/", &Op::default()).await.unwrap_err();
    assert!(e.to_string().contains("doesn't allow forwarding"), "{e}");

    // Sending: first the question, then the files, without Nimbus's details.
    let two = keys(&club_files);
    let q = c.chat_send(&two, None, &Op::default()).await.unwrap();
    assert_eq!((&q["what"], &q["note"]), (&json!("2 files"), &json!("")));
    let alex = chat(&c, "Alex Morgan").await;
    assert_eq!(c.chat_send(&two, Some(&alex), &Op::default()).await.unwrap()["words"], "Sent 2 files to Alex Morgan");
    let l = c.chat_files(&alex, Kind::All, "", None, false).await.unwrap();
    assert_eq!(l["files"].as_array().unwrap().iter().map(|f| f["text"].as_str().unwrap()).collect::<Vec<_>>(), ["", ""]);
    assert_eq!(files(&c, "all", "/").len(), before + 3, "sending changes nothing here");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_group_is_copied_by_topic() {
    let dir = std::env::temp_dir().join(format!("nimbus-chats-all-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let c = started(&dir).await;
    c.keep_chat_copies();
    let street = chat(&c, "Street recordings").await;
    let l = c.chat_files(&street, Kind::Music, "", None, false).await.unwrap();
    assert_eq!((&l["count"], &l["what"], &l["more"], l["files"].as_array().unwrap().len()), (&json!("130 items"), &json!("130 songs"), &json!(true), 60));
    assert_eq!(l["topics"], json!([{ "id": 1, "title": "General" }, { "id": 10, "title": "Rain" }, { "id": 20, "title": "Trains" }]));
    assert_eq!(c.chat_files(&street, Kind::Music, "", None, true).await.unwrap()["files"].as_array().unwrap().len(), 120);
    let l = c.chat_files(&street, Kind::Music, "", None, true).await.unwrap();
    assert_eq!((l["files"].as_array().unwrap().len(), &l["more"]), (130, &json!(false)));
    // One topic, and what isn't in any.
    let l = c.chat_files(&street, Kind::All, "", Some(20), false).await.unwrap();
    assert_eq!((l["files"].as_array().unwrap().len(), &l["into"]), (35, &json!("/Street recordings - Trains")));
    let l = c.chat_files(&street, Kind::All, "", Some(1), false).await.unwrap();
    assert!(names(l["files"].as_array().unwrap()).iter().all(|n| n.starts_with("Street")));

    let id = c.chat_take_all(&street, Kind::All, "", None, "/Street", true, serde_json::Value::Null).await.unwrap()["id"].as_str().unwrap().to_string();
    until(&c, "started", |j| j["about"] != "0 copied").await;
    let held = c.chat_copy_set(&id, Turn::Pause);
    assert_eq!(held["list"][0]["state"], "paused");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let there = files(&c, "folder", "/Street/Rain").len();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files(&c, "folder", "/Street/Rain").len(), there, "paused is paused");
    c.chat_copy_set(&id, Turn::Go);
    let done = until(&c, "done", |j| j["state"] == "done").await;
    assert_eq!((&done["about"], &done["title"]), (&json!("Done · 130 copied"), &json!("Street recordings → Street (a folder per topic)")));
    let n = |f: &str| files(&c, "folder", f).len();
    assert_eq!((n("/Street/Rain"), n("/Street/Trains"), n("/Street/General")), (40, 35, 55));
    assert_eq!(c.chat_copies()["stored"], 130);
    assert_eq!(c.backups()["news"], json!({ "n": 1, "words": "Everything from Street recordings is copied" }));
    assert_eq!(c.chat_copy_set(&id, Turn::Stop)["list"], json!([]));

    // One that can't be copied from ends with the reason.
    let closed = chat(&c, "Members only").await;
    c.chat_take_all(&closed, Kind::Photo, "", None, "/Members", false, serde_json::Value::Null).await.unwrap();
    let e = until(&c, "refused", |j| j["state"] == "error").await;
    assert!(e["about"].as_str().unwrap().contains("doesn't allow forwarding"));
    assert!(c.backups()["news"]["words"].as_str().unwrap().starts_with("Copying from Members only stopped: "));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The app went away while Telegram was copying: what it copied is found again and only gets its folder.
#[tokio::test(flavor = "multi_thread")]
async fn a_batch_that_was_cut_short_is_not_copied_twice() {
    let dir = std::env::temp_dir().join(format!("nimbus-chats-cut-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let c = started(&dir).await;
    let club = chat(&c, "Film club").await;
    c.chat_take_all(&club, Kind::File, "", None, "/Found again", false, serde_json::Value::Null).await.unwrap();
    let mut at = vec![dir.clone()];
    let mut kept = None;
    while let Some(d) = at.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            if e.path().is_dir() { at.push(e.path()) } else if e.file_name() == "chat-copies.json" { kept = Some(e.path()) }
        }
    }
    let kept = kept.expect("the job is kept");
    let mut job: Value = serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
    drop(c);

    // A stored file with this number is what Telegram had copied.
    let (doc, name) = (3, "From the chat.txt");
    job[0]["started"] = json!(true);
    job[0]["batch"] = json!({ "takes": [{ "id": 2, "name": name, "doc": doc }], "next": null, "mark": 0 });
    std::fs::write(&kept, job.to_string()).unwrap();
    let c = started(&dir).await;
    let before = files(&c, "all", "/").len();
    c.keep_chat_copies();
    until(&c, "done", |j| j["about"] == "Done · 1 copied").await;
    assert_eq!(names(&files(&c, "folder", "/Found again")), [name]);
    assert_eq!(files(&c, "all", "/").len(), before, "nothing was copied again");
    let _ = std::fs::remove_dir_all(&dir);
}

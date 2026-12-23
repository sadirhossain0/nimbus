//! Upload links, album links and bots, on the demo account. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op};
use nimbus_core::config::App;
use nimbus_core::demo;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

const KEY: &str = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8";

fn files(c: &Client, view: &str, folder: &str) -> Vec<Value> {
    c.list(serde_json::from_value(json!(view)).unwrap(), folder, "", Default::default(), Default::default())["files"].as_array().unwrap().clone()
}
fn room(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("nimbus-links-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
async fn started(dir: &std::path::Path) -> Arc<Client> {
    let c = Arc::new(demo::client(App::Nimbus, true, dir));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    c.keep_links();
    c
}
async fn until(what: &str, fits: impl Fn() -> bool) {
    for _ in 0..400 {
        if fits() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never {what}");
}
fn said(what: &str) -> bool {
    demo::SAID.lock().unwrap().iter().any(|s| s.contains(what))
}

#[tokio::test(flavor = "multi_thread")]
async fn people_send_files_through_a_link() {
    let dir = room("upload");
    let c = started(&dir).await;
    let none = c.upload_links().await.unwrap();
    assert_eq!(none, json!({ "bot": null, "links": [] }));
    assert!(c.upload_link_make("/Camera", "", 0).await.unwrap_err().to_string().contains("Connect"));

    // The bot: a key that isn't one, one Telegram doesn't take, and a good one with what BotFather's message has around it.
    assert!(c.bot_connect("hello").await.unwrap_err().to_string().contains("doesn't look like"));
    assert!(c.bot_connect(&KEY.replace("1234", "1111")).await.unwrap_err().to_string().contains("didn't accept"));
    let on = c.bot_connect(&format!(" bot{KEY}\n")).await.unwrap();
    assert_eq!(on["bot"]["username"], "my_uploads_bot");
    assert!(!on.to_string().contains("AAHdq"), "the key is shown: {on}");

    let l = c.upload_link_make("/Trips/Lisbon", "  Lisbon   photos ", 7).await.unwrap();
    assert!(l["url"].as_str().unwrap().starts_with("https://t.me/my_uploads_bot?start=n7_"), "{l}");
    assert_eq!((l["label"].as_str(), l["words"].as_str()), (Some("Lisbon photos"), Some("/Trips/Lisbon · Ends in 7 days")));
    let n = files(&c, "folder", "/Trips/Lisbon").len();
    // Sam opens it and sends a photo with words, a file, words and a round video.
    until("welcomed", || said("Send files for “Lisbon photos”")).await;
    until("arrived", || c.backups()["news"]["n"].as_u64() > Some(0)).await;
    assert_eq!(c.backups()["news"]["words"], "2 files from Sam Lee arrived in Lisbon photos");
    let now = files(&c, "folder", "/Trips/Lisbon");
    assert_eq!(now.len(), n + 2);
    assert!(now.iter().any(|f| f["name"] == "Group photo.jpg") && now.iter().any(|f| f["name"].as_str().unwrap().starts_with("photo_2026-")), "{now:?}");
    until("told", || said("Text messages aren't saved") && said("Round video messages")).await;
    assert!(c.upload_links().await.unwrap()["bot"]["words"].as_str().unwrap().contains("2 files saved by this device"));
    let check = c.bot_check().await.unwrap();
    assert!(check.as_array().unwrap().len() == 4 && check.as_array().unwrap().iter().all(|s| s["ok"] == true), "{check}");

    // Off: what's sent then isn't taken. Then on, and following its folder.
    let code = l["code"].as_str().unwrap();
    let off = c.upload_link_set(code, Some(false)).await.unwrap();
    assert_eq!((&off["links"][0]["on"], off["links"][0]["ends"].as_str()), (&json!(false), Some("Off")));
    until("refused", || said("has been turned off")).await;
    assert_eq!(files(&c, "folder", "/Trips/Lisbon").len(), n + 2);
    c.upload_link_set(code, Some(true)).await.unwrap();
    c.rename_folder("/Trips", "Journeys", &Op::default()).await.unwrap();
    assert_eq!(c.upload_links().await.unwrap()["links"][0]["folder"], "/Journeys/Lisbon");
    // The library read again knows the same list, and nothing of it is a file or a folder.
    c.refresh(&Op::default()).await.unwrap();
    assert_eq!(c.upload_links().await.unwrap()["links"].as_array().unwrap().len(), 1);
    c.delete_folder("/Journeys", &Op::default()).await.unwrap();
    assert_eq!(c.upload_links().await.unwrap()["links"], json!([]));

    // Another start finds the bot by itself; disconnected, it's gone everywhere.
    let gone = c.bot_disconnect().await.unwrap();
    assert_eq!(gone["bot"], Value::Null);
    assert_eq!(c.telegram().note("#nimbusuploadbot").await.unwrap(), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_album_shows_a_folder() {
    let dir = room("album");
    let c = started(&dir).await;
    let op = Op::default();
    let of = c.album_of("/Camera").await.unwrap();
    let n = of["count"].as_u64().unwrap();
    assert!(of["album"].is_null() && n >= 7 && of["name"] == "Camera", "{of}");
    assert!(c.album_make("/Documents", "", false, &op).await.unwrap_err().to_string().contains("no photos or videos"));
    let made = c.album_make("/Camera", " Summer ", true, &op).await.unwrap();
    let a = &made["album"];
    assert!(made["problem"].is_null() && a["title"] == "Summer" && a["public"] == true && a["new"] == 0, "{made}");
    let page = a["page"].as_str().unwrap();
    assert!(page.starts_with("https://t.me/s/nimbus_") && page.len() == 36, "{page}");
    assert_eq!(a["words"], format!("Public: opens in any browser · {n} items"));
    assert!(c.album_make("/Camera", "", false, &op).await.unwrap_err().to_string().contains("already"));

    // New photos go in when asked for.
    let photo = dir.join("Extra.jpg");
    std::fs::write(&photo, include_bytes!("../demo/snow.jpg")).unwrap();
    c.upload(nimbus_core::client::Upload { path: photo, name: "Extra.jpg".into(), folder: "/Camera".into(), ..Default::default() }, &op).await.unwrap();
    let id = a["id"].as_str().unwrap();
    assert_eq!(c.album_links().await.unwrap()[0]["add"], "Add 1 new one");
    let more = c.album_add(id, &op).await.unwrap();
    assert_eq!((&more["new"], more["words"].as_str().unwrap().ends_with(&format!("{} items", n + 1))), (&json!(0), true), "{more}");
    let private = c.album_public(id, false).await.unwrap();
    assert_eq!((&private["public"], private["link"].as_str()), (&json!(false), Some("https://t.me/+album1")));

    // It follows its folder, and stays when that's deleted. Stopping it leaves the photos alone.
    c.rename_folder("/Camera", "Pictures", &op).await.unwrap();
    assert_eq!(c.album_links().await.unwrap()[0]["folder"], "/Pictures");
    c.album_stop(id).await.unwrap();
    assert_eq!(c.album_links().await.unwrap(), json!([]));
    assert!(c.album_stop(id).await.unwrap_err().to_string().contains("is gone"));
    assert!(files(&c, "folder", "/Pictures").len() as u64 > n);
}

#[tokio::test]
async fn a_downloader_may_post() {
    let dir = room("bot");
    let c = started(&dir).await;
    assert_eq!(c.downloader_bot(None).await.unwrap(), json!({ "env": "LEECH_CHAT_ID=-1007\nNIMBUS_CAPTIONS=true", "added": null }));
    assert_eq!(c.downloader_bot(Some("https://t.me/my_downloader_bot")).await.unwrap()["added"], "Downloads");
    for (name, why) in [("x", "Enter the bot's username"), ("alexmorgan", "isn't a bot"), ("nobody_here", "No Telegram account is called @nobody_here")] {
        let e = c.downloader_bot(Some(name)).await.unwrap_err().to_string();
        assert!(e.contains(why), "{e}");
    }
}

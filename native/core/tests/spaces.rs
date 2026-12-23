//! Shared spaces, on the demo account, whose server keeps Telegram's rules for groups. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op, Upload};
use nimbus_core::config::App;
use nimbus_core::demo;
use serde_json::{json, Value};

const TRIP: &str = "/space:3001";
const FILMS: &str = "/space:3002";

fn list(c: &Client, path: &str, query: &str) -> Value {
    c.list(serde_json::from_value(json!("space")).unwrap(), path, query, Default::default(), Default::default())
}
fn names(v: &Value) -> Vec<String> {
    let mut n: Vec<String> = v["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().into()).collect();
    n.sort();
    n
}
fn key(c: &Client, path: &str, name: &str) -> String {
    list(c, path, "")["files"].as_array().unwrap().iter().find(|f| f["name"] == name).unwrap_or_else(|| panic!("no {name}"))["key"].as_str().unwrap().into()
}
fn mine(c: &Client, folder: &str) -> Vec<String> {
    names(&c.list(serde_json::from_value(json!("folder")).unwrap(), folder, "", Default::default(), Default::default()))
}
fn room(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("nimbus-spaces-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
async fn started(dir: &std::path::Path) -> Client {
    let c = demo::client(App::Nimbus, true, dir);
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    c.spaces().await.unwrap();
    for s in [TRIP, FILMS] {
        c.space_refresh(s).await.unwrap();
    }
    c
}
fn why(r: Result<Value, nimbus_core::telegram::Error>) -> String {
    r.unwrap_err().to_string()
}

#[tokio::test]
async fn whats_in_one() {
    let dir = room("look");
    let c = started(&dir).await;
    let all = c.spaces().await.unwrap();
    assert_eq!(all.as_array().unwrap().iter().map(|s| (s["title"].as_str().unwrap(), s["words"].as_str().unwrap())).collect::<Vec<_>>(), [("Summer trip", "Yours · everyone can add files"), ("Film night", "Shared with you")]);
    // Its groups aren't chats too, and its files aren't the person's.
    assert!(!c.chats().await.unwrap().to_string().contains("Summer trip"));
    let before = c.overview()["files"].clone();
    let top = list(&c, TRIP, "");
    assert_eq!(names(&top), ["Packing list.txt"]);
    assert_eq!(top["parent"], Value::Null);
    assert_eq!(top["folders"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect::<Vec<_>>(), ["/space:3001/Photos", "/space:3001/Plans"]);
    let photos = list(&c, "/space:3001/Photos", "");
    assert_eq!(photos["parent"], TRIP);
    let by = |n: &str| photos["files"].as_array().unwrap().iter().find(|f| f["name"] == n).unwrap()["space"].clone();
    assert_eq!(by("Cabin.jpg"), json!({ "by": "Alex", "mine": false, "remove": true }));
    assert_eq!(by("First morning.jpg"), json!({ "by": "You", "mine": true, "remove": true }));
    assert_eq!(names(&list(&c, TRIP, "lake")), ["Lake.jpg"]);
    // Opened, and its picture shown.
    let text = c.open(&key(&c, "/space:3001/Plans", "Costs.csv"), &Op::default()).await.unwrap();
    assert!(std::fs::read_to_string(text["path"].as_str().unwrap()).unwrap().starts_with("what,who,cost"));
    assert!(!c.thumbnail(&key(&c, "/space:3001/Photos", "Lake.jpg")).await.unwrap().is_null());
    let people = c.space_people("3001").await.unwrap();
    assert_eq!(people.as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap(), p["owner"] == true)).collect::<Vec<_>>(), [("You", true), ("Alex Morgan", false), ("Maya Chen", false)]);
    assert_eq!(c.overview()["files"], before);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn who_may_change_what() {
    let dir = room("change");
    let c = started(&dir).await;
    let op = Op::default();
    // One of the person's own, too old for Telegram to change its words: it's posted once more instead.
    let k = key(&c, "/space:3001/Plans", "Route.pdf");
    c.rename(&k, "The route.pdf").await.unwrap();
    assert_eq!(names(&list(&c, "/space:3001/Plans", "")), ["Costs.csv", "The route.pdf"]);
    c.move_files(&[key(&c, "/space:3001/Plans", "The route.pdf")], "/space:3001/Maps/Old", &op).await.unwrap();
    c.space_refresh(TRIP).await.unwrap();
    assert_eq!(names(&list(&c, "/space:3001/Maps/Old", "")), ["The route.pdf"]);
    assert_eq!(names(&list(&c, "/space:3001/Plans", "")), ["Costs.csv"]);
    // Someone else's: only read, but the owner of the space may delete it.
    let costs = key(&c, "/space:3001/Plans", "Costs.csv");
    assert_eq!(why(c.rename(&costs, "x").await), "You can only change files you added.");
    assert_eq!(why(c.move_files(&[costs.clone()], TRIP, &op).await), "You can only change files you added.");
    c.delete_forever(Some(&[costs]), &op).await.unwrap();
    c.space_refresh(TRIP).await.unwrap();
    assert!(!list(&c, TRIP, "").to_string().contains("/Plans"));
    // In another person's space only one's own.
    assert_eq!(why(c.delete_forever(Some(&[key(&c, "/space:3002/Posters", "Lantern Road.jpg")]), &op).await), "Only the person who added it, or the space's owner, can delete it.");
    c.delete_forever(Some(&[key(&c, FILMS, "Snacks.txt")]), &op).await.unwrap();
    assert_eq!(names(&list(&c, FILMS, "")), ["Watch list.txt"]);
    assert_eq!(why(c.move_files(&[key(&c, FILMS, "Watch list.txt")], "/Trips", &op).await), "Files can't be moved in or out of a space. Copy them instead.");
    assert_eq!(why(c.move_files(&[key(&c, TRIP, "Packing list.txt")], FILMS, &op).await), "Files can't be moved in or out of a space. Copy them instead.");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn adding_and_saving() {
    let dir = room("copy");
    let c = started(&dir).await;
    let op = Op::default();
    // From the space to the person's own files.
    let k = key(&c, "/space:3001/Photos", "Cabin.jpg");
    assert_eq!(c.copy_files(&[k], "/Trips", &op).await.unwrap()["words"], "“Cabin.jpg” copied to Trips");
    assert_eq!(mine(&c, "/Trips"), ["Cabin.jpg"]);
    // And the other way: its tags and notes stay behind.
    let own = c.list(serde_json::from_value(json!("folder")).unwrap(), "/Documents", "", Default::default(), Default::default());
    let own: Vec<String> = own["files"].as_array().unwrap().iter().map(|f| f["key"].as_str().unwrap().into()).collect();
    c.tag(&own[..1], vec!["home".into()], Some("mine alone"), &op).await.unwrap();
    assert_eq!(c.copy_files(&own, "/space:3002/Papers", &op).await.unwrap()["words"], "2 files copied to “Film night”");
    c.space_refresh(FILMS).await.unwrap();
    let there = list(&c, "/space:3002/Papers", "");
    assert_eq!(names(&there), ["Budget 2026.csv", "Rental agreement.pdf"]);
    assert!(there["files"].as_array().unwrap().iter().all(|f| f["space"]["mine"] == true) && !there.to_string().contains("mine alone"));
    assert_eq!(mine(&c, "/Documents").len(), 2);
    // From this device, and into a new folder, in pieces.
    let made = c.new_folder(FILMS, "Tickets").await.unwrap();
    assert_eq!(made["path"], "/space:3002/Tickets");
    assert_eq!(why(c.new_folder(FILMS, "Tickets").await), "There's already a folder with that name here.");
    let from = dir.join("Big.bin");
    std::fs::write(&from, vec![7u8; 5 << 20]).unwrap();
    let before = c.overview()["files"].clone();
    c.upload(Upload { path: from, folder: "/space:3002/Tickets".into(), name: "Big.bin".into(), part_mb: Some(2), ..Default::default() }, &op).await.unwrap();
    c.space_refresh(FILMS).await.unwrap();
    let big = list(&c, "/space:3002/Tickets", "");
    assert_eq!((names(&big), big["files"][0]["size"].clone()), (vec!["Big.bin".to_string()], json!(5 << 20)));
    assert_eq!(c.overview()["files"], before);
    // Pieces go together to the person's own files too.
    c.copy_files(&[key(&c, "/space:3002/Tickets", "Big.bin")], "/Work", &op).await.unwrap();
    assert!(mine(&c, "/Work").contains(&"Big.bin".to_string()));
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn making_joining_and_leaving() {
    let dir = room("join");
    let c = started(&dir).await;
    let s = c.space_make("Allotment").await.unwrap();
    let id = s["id"].as_str().unwrap();
    let link = c.space_link(id, false).await.unwrap();
    assert_eq!(link["link"], format!("https://t.me/+space{id}"));
    assert!(link["words"].as_str().unwrap().starts_with("Anyone with this link can join “Allotment”, see its files and add their own."));
    assert_eq!(c.space_open(id, false).await.unwrap()["words"], "Yours · only you can add files");
    assert_eq!(c.space_open(id, false).await.unwrap()["open"], false);
    assert_eq!(why(c.space_leave(id, false).await), "This space is yours. You can delete it, for everyone in it.");
    c.space_leave(id, true).await.unwrap();
    assert_eq!(c.spaces().await.unwrap().as_array().unwrap().len(), 2);

    assert_eq!(why(c.space_join("hello").await), "That isn't an invite link. It looks like t.me/+AbCdEf…");
    assert_eq!(why(c.space_join("https://t.me/+gone1").await), "This invite link doesn't work any more. Ask for a new one.");
    assert_eq!(why(c.space_join("https://t.me/+filmclub").await), "That link isn't for a Nimbus shared space.");
    let r = c.space_join("t.me/+recipes").await.unwrap();
    assert_eq!((r["title"].as_str(), r["words"].as_str(), r["add"].as_bool()), (Some("Recipes"), Some("Shared with you · view only"), Some(false)));
    c.space_refresh("/space:3003").await.unwrap();
    assert_eq!(names(&list(&c, "/space:3003", "")), ["Kitchen.jpg"]);
    // Again is fine.
    assert_eq!(c.space_join("t.me/+recipes").await.unwrap()["id"], "3003");
    // Looked at, not added to.
    let own = c.list(serde_json::from_value(json!("folder")).unwrap(), "/Work", "", Default::default(), Default::default())["files"][0]["key"].as_str().unwrap().to_string();
    assert_eq!(why(c.copy_files(&[own], "/space:3003", &Op::default()).await), "Only the owner can add files to this space.");
    assert_eq!(why(c.space_leave("3003", true).await), "Only its owner can delete this space.");
    c.space_leave("3003", false).await.unwrap();
    assert_eq!(why(c.space_refresh("/space:3003").await), "This space was deleted, or you're not in it any more.");
    let _ = std::fs::remove_dir_all(dir);
}

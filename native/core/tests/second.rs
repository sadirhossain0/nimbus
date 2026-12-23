//! The copy on a second account, on the demo accounts. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::client::{Client, Op};
use nimbus_core::config::App;
use nimbus_core::telegram::{Channel, Telegram};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn files(c: &Client, view: &str, folder: &str) -> Vec<Value> {
    let l = c.list(serde_json::from_value(json!(view)).unwrap(), folder, "", Default::default(), Default::default());
    l["files"].as_array().unwrap().clone()
}
fn key(c: &Client, name: &str) -> String {
    files(c, "all", "/").iter().find(|f| f["name"] == name).unwrap_or_else(|| panic!("no {name}"))["key"].as_str().unwrap().into()
}
async fn until(c: &Client, what: &str, fits: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..300 {
        let b = c.second_copy();
        if fits(&b["copy"]) {
            return b["copy"].clone();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never {what}: {}", c.second_copy());
}
fn fine(b: &Value) -> bool {
    b["title"].as_str().is_some_and(|t| t.starts_with("Up to date."))
}
/// What the other account has in the copy: how many messages, and all their details.
async fn there(tg: &Telegram) -> (Channel, Vec<Value>) {
    let c = tg.copy_channels().await.unwrap().0.pop().expect("no copy");
    let l = tg.copy_list(&c).await.unwrap().into_iter().map(|t| json!(t.meta)).collect();
    (c, l)
}
async fn again(c: &Client) -> Value {
    let was = c.second_copy()["copy"]["checked"].clone();
    tokio::time::sleep(Duration::from_millis(5)).await;
    c.second_now();
    until(c, "finished", |b| fine(b) && b["checked"] != was).await
}

#[tokio::test(flavor = "multi_thread")]
async fn another_account_keeps_a_copy() {
    let dir = std::env::temp_dir().join(format!("nimbus-second-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &dir.join("one")));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    c.keep_second_copy();
    assert_eq!(c.second_copy(), json!({ "open": false, "copy": null }));
    assert_eq!(c.second_find().await.unwrap(), json!({ "own": [], "posting": [] }));

    // The other account signs in.
    assert_eq!(c.second_sign_in(None, None, None).await.unwrap()["step"], "qr");
    assert_eq!(c.second_sign_in(Some("+1 555 0100"), None, None).await.unwrap()["step"], "code");
    assert!(c.second_sign_in(None, Some("54321"), None).await.is_err());
    assert_eq!(c.second_copy()["copy"], Value::Null);
    assert_eq!(c.second_sign_in(None, Some("12345"), None).await.unwrap()["step"], "done");
    let n = files(&c, "all", "/").len();
    let b = until(&c, "finished", fine).await;
    assert_eq!((b["name"].as_str().unwrap(), b["files"].as_u64().unwrap() as usize), ("Nimbus copy · Demo Account", n));
    let other = c.telegram().another();
    assert_eq!(there(&other).await.1.len(), n);

    // Changes follow, the trash doesn't, and nothing goes twice.
    c.rename(&key(&c, "Welcome.txt"), "Hello.txt").await.unwrap();
    c.new_folder("/", "Empty one").await.unwrap();
    c.trash(&[key(&c, "Recording.wav")], &Op::default()).await.unwrap();
    let b = again(&c).await;
    assert_eq!(b["files"].as_u64().unwrap() as usize, n - 1);
    let (channel, l) = there(&other).await;
    assert_eq!(l.len(), n + 1);
    assert!(l.iter().any(|m| m["n"] == "Hello.txt") && l.iter().any(|m| m["k"] == "folder" && m["p"] == "/Empty one") && l.iter().all(|m| m.get("x").is_none()));
    assert_eq!(again(&c).await["files"].as_u64().unwrap() as usize, n - 1);
    assert_eq!(there(&other).await.1.len(), n + 1);

    // Paused, stopped, and carried on with: everything is found again.
    c.second_pause(true).unwrap();
    assert_eq!(c.second_copy()["copy"]["title"], "Paused");
    c.second_stop();
    assert_eq!(c.second_copy()["copy"], Value::Null);
    let posting = c.second_find().await.unwrap()["posting"].clone();
    assert_eq!(posting, json!([{ "id": channel.id, "name": channel.title }]));
    c.second_use(&channel.id).await.unwrap();
    until(&c, "finished", fine).await;
    assert_eq!(there(&other).await.1.len(), n + 1);

    // On the other account, the copy as its library; and back.
    let own = Channel { id: "7".into(), hash: "1".into(), title: "Nimbus Cloud".into() };
    let two = Client::demo(App::Nimbus, c.telegram().another(), own, true, &dir.join("two"));
    two.ready().await.unwrap();
    assert_eq!(two.second_find().await.unwrap()["own"][0]["id"], json!(channel.id));
    two.open_copy(Some(&channel.id)).await.unwrap();
    assert!(files(&two, "all", "/").is_empty());
    let kept = two.ready().await.unwrap()["saved"].as_str().unwrap().to_string();
    assert!(kept.contains("Nimbus copy") && kept.contains("before"));
    two.refresh(&Op::default()).await.unwrap();
    assert_eq!(two.second_copy()["open"], true);
    assert_eq!(files(&two, "all", "/").len(), n);
    let at = dir.join("hello.txt");
    two.download(&key(&two, "Hello.txt"), &at, &Op::default()).await.unwrap();
    assert!(std::fs::read_to_string(&at).unwrap().starts_with("This is a demo account."));
    two.open_copy(None).await.unwrap();
    assert!(!two.ready().await.unwrap()["saved"].as_str().unwrap().contains("Nimbus copy"));
    assert_eq!(two.second_copy()["open"], false);

    // Its channel is deleted over there.
    use grammers_tl_types::{functions::channels::DeleteChannel, types::InputChannel};
    other.ask(&DeleteChannel { channel: InputChannel { channel_id: 8, access_hash: 1 }.into() }).await.unwrap();
    c.second_now();
    until(&c, "told", |b| b["title"].as_str().unwrap().starts_with("The copy can't be reached")).await;
    let _ = std::fs::remove_dir_all(&dir);
}

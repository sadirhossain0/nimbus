//! The channels behind Nimbus TV's shared libraries, on the demo account's server. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::config::App;
use nimbus_core::demo;
use nimbus_core::meta::Meta;
use nimbus_core::telegram::Copy;
use serde_json::{json, Value};

fn meta(v: Value) -> Meta {
    v.as_object().unwrap().clone()
}

#[tokio::test]
async fn a_library_is_shared_and_stopped() {
    let room = std::env::temp_dir().join(format!("nimbus-shares-{}", std::process::id()));
    let c = demo::client(App::Tv, true, &room);
    c.refresh(&Default::default()).await.unwrap();
    let (me, friend) = (c.telegram(), c.telegram().another());
    let (s, link) = me.make_share("Film night", &meta(json!({ "v": 1, "k": "about", "p": "/", "n": "Film night" }))).await.unwrap();
    assert_eq!(s.title, "Film night · Nimbus TV");
    // Its owner doesn't find it among other people's.
    assert_eq!(me.shares().await.unwrap(), []);

    let one = c.every().into_iter().find(|f| f.src == "main" && f.part_count == 1).unwrap();
    let copy = |id: i64, name: &str| Copy { src: "main".into(), id, name: name.into(), meta: meta(json!({ "v": 1, "p": "/Movies", "so": format!("main:{id}") })) };
    // One that's gone doesn't arrive, and the other does, with only what it's told to say.
    assert_eq!(me.copy_to_share(&s.id, &[copy(one.parts[0].id, "Renamed.mkv"), copy(99_999, "Gone.mkv")]).await.unwrap(), 1);

    assert!(friend.share_items(&s.id).await.is_err());
    // A group's link isn't a share's, nor the other way around.
    assert!(friend.join_share("t.me/+recipes").await.unwrap_err().to_string().contains("shared library"));
    assert!(friend.join_party(&link).await.unwrap_err().to_string().contains("watch party"));
    assert_eq!(friend.join_share(&link).await.unwrap().id, s.id);
    assert_eq!(friend.shares().await.unwrap().iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Film night · Nimbus TV"]);
    let items = friend.share_items(&s.id).await.unwrap();
    assert_eq!(items.len(), 2);
    let film = items.iter().find(|i| !i.folder_marker).unwrap();
    assert_eq!(film.meta, Some(meta(json!({ "v": 1, "p": "/Movies", "so": format!("main:{}", one.parts[0].id) }))));
    // Only its owner changes it, or ends it for everyone.
    let src = format!("share:{}", s.id);
    assert!(friend.remove(&src, &[film.id]).await.is_err() && friend.delete_share(&s.id).await.is_err());
    me.remove(&src, &[film.id]).await.unwrap();
    assert_eq!(friend.share_items(&s.id).await.unwrap().len(), 1);

    friend.leave_share(&s.id).await.unwrap();
    assert_eq!(friend.shares().await.unwrap(), []);
    friend.join_share(&link).await.unwrap();
    me.delete_share(&s.id).await.unwrap();
    assert!(friend.share_items(&s.id).await.unwrap_err().party_over());
    friend.leave_share(&s.id).await.unwrap();
    let _ = std::fs::remove_dir_all(room);
}

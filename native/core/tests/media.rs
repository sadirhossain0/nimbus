//! What Nimbus TV's engine does with stored files.
#![cfg(feature = "demo")]
use nimbus_core::client::Client;
use nimbus_core::config::App;
use nimbus_core::demo::{made, Made};
use nimbus_core::meta::Meta;
use serde_json::{json, Value};

fn meta(v: Value) -> Meta {
    v.as_object().unwrap().clone()
}
fn client(name: &str) -> Client {
    let room = std::env::temp_dir().join(format!("nimbus-media-{}-{name}", std::process::id()));
    let part = |n: u32| Made { name: format!("Film.mkv.00{}", n + 1), bytes: vec![n as u8 + 1; 700_000], meta: meta(json!({ "v": 1, "p": "/Movies", "n": "Film.mkv", "g": "abc", "i": n, "c": 2, "md": { "tm": 5, "new": "kept" }, "zz": 1 })), ..Default::default() };
    made(App::Tv, true, &room, vec![
        part(0), part(1),
        Made { meta: meta(json!({ "v": 1, "k": "profiles", "p": "/", "pr": [{ "id": "main", "n": "Me", "a": 0 }], "at": 1 })), ..Default::default() },
        Made { name: "Clip.mp4".into(), bytes: b"0123456789".to_vec(), video: Some((1920, 800, 61.0)), ..Default::default() },
    ], vec![])
}

#[tokio::test(flavor = "multi_thread")]
async fn details_lists_and_small_files() {
    let c = client("a");
    c.refresh(&Default::default()).await.unwrap();
    let files = c.every();
    let film = files.iter().find(|f| f.name == "Film.mkv").unwrap().clone();
    assert_eq!((film.part_count, film.size), (2, 1_400_000));
    let clip = files.iter().find(|f| f.name == "Clip.mp4").unwrap();
    assert_eq!(serde_json::to_value(clip).unwrap()["media"], json!({ "w": 1920, "h": 800, "dur": 61 }));

    // Only the first part, and nothing that isn't understood is lost.
    let was = c.changes();
    c.rewrite(&[film.key.clone()], &Default::default(), |_, part, m| {
        m.insert("wp".into(), json!([60, 5400, 9]));
        part == 0
    }).await.unwrap();
    assert!(c.changes() > was);
    c.refresh(&Default::default()).await.unwrap();
    let now: Vec<Meta> = c.stored().into_iter().filter(|i| i.name.starts_with("Film")).filter_map(|i| i.meta).collect();
    let first = now.iter().find(|m| m["i"] == 0).unwrap();
    assert_eq!((&first["wp"], &first["md"], &first["zz"]), (&json!([60, 5400, 9]), &json!({ "tm": 5, "new": "kept" }), &json!(1)));
    assert!(!now.iter().find(|m| m["i"] == 1).unwrap().contains_key("wp"));
    // Too much for a caption is refused, and nothing changes.
    assert!(c.rewrite(&[film.key.clone()], &Default::default(), |_, _, m| m.insert("nt".into(), json!("x".repeat(1200))).is_none()).await.is_err());

    // Across the parts.
    let some = c.read(&film.key, 699_998, 700_003).await.unwrap();
    assert_eq!(some, [1, 1, 2, 2, 2]);
    assert_eq!(c.read(&film.key, 1_399_999, 9_999_999).await.unwrap(), [2]);

    let old: Vec<_> = c.stored().into_iter().filter(|i| i.meta.as_ref().is_some_and(|m| m.get("k") == Some(&json!("profiles")))).collect();
    assert_eq!(old.len(), 1);
    c.keep_marker(&meta(json!({ "v": 1, "k": "profiles", "p": "/", "pr": [], "at": 2 })), &old).await.unwrap();
    let small = c.store_small("a.vtt", "text/vtt", b"WEBVTT", meta(json!({ "v": 1, "p": "/.art", "as": { "of": film.key, "k": "sub" } }))).await.unwrap();
    for _ in 0..2 {
        let all = c.stored();
        assert_eq!(all.iter().filter(|i| i.meta.as_ref().is_some_and(|m| m.get("k") == Some(&json!("profiles")))).map(|i| i.meta.as_ref().unwrap()["at"].clone()).collect::<Vec<_>>(), [2]);
        assert!(all.iter().any(|i| i.id == small.id && i.meta.as_ref().unwrap()["as"]["k"] == "sub"));
        c.refresh(&Default::default()).await.unwrap();
    }
}

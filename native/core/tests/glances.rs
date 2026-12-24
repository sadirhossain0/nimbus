//! A film's length and a few small pictures of it, as another app asks for them. Needs an ffmpeg:
//!   NIMBUS_FFMPEG=/usr/bin/ffmpeg cargo test --features demo --test glances -- --ignored
#![cfg(feature = "demo")]
use nimbus_core::{client::Op, config::App};
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs an ffmpeg"]
async fn a_film_is_looked_at() {
    let dir = std::env::temp_dir().join(format!("nimbus-glances-{}", std::process::id()));
    let c = Arc::new(nimbus_core::demo::client(App::Nimbus, true, &dir));
    c.ready().await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    let l = c.list(serde_json::from_value("all".into()).unwrap(), "/", "", Default::default(), Default::default());
    let film = l["files"].as_array().unwrap().iter().find(|f| f["name"] == "Morning walk.mp4").unwrap()["key"].as_str().unwrap().to_string();
    let long = c.film_long(&film).await.unwrap();
    assert!((long - 45.0).abs() < 0.5, "{long}");
    let mut seen = vec![];
    assert!(c.glances(&film, 10.0, 8, (32, 18), |px| { seen.push(px.to_vec()); true }).await);
    assert!(seen.len() == 8 && seen.iter().all(|p| p.len() == 32 * 18 * 3 && p.iter().any(|b| *b > 60)), "{}", seen.len());
    // Up to its end, and no further than it's wanted.
    assert!(c.glances(&film, 40.0, 5, (32, 18), |_| true).await);
    let mut n = 0;
    assert!(!c.glances(&film, 0.0, 30, (32, 18), |_| { n += 1; n < 3 }).await);
    assert_eq!(n, 3);
    let _ = std::fs::remove_dir_all(dir);
}

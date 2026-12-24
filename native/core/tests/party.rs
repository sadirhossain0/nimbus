//! The groups behind watch parties, on the demo account's server. Run with --features demo.
#![cfg(feature = "demo")]
use nimbus_core::config::App;
use nimbus_core::demo;

#[tokio::test]
async fn a_party_goes_from_start_to_end() {
    let room = std::env::temp_dir().join(format!("nimbus-party-{}", std::process::id()));
    let c = demo::client(App::Tv, true, &room);
    let (me, friend) = (c.telegram(), c.telegram().another());
    let (p, link) = me.make_party("Glass Harbor", "first").await.unwrap();
    assert!(p.mine && p.title == "Glass Harbor" && chrono::Utc::now().timestamp_millis() - p.date < 60_000);
    assert_eq!(me.parties().await.unwrap(), std::slice::from_ref(&p));
    // Not one of the chats files are taken from.
    assert!(me.talks().await.unwrap().iter().all(|c| !c.title.contains("Glass Harbor")));

    assert!(friend.party_lines(&p.id, 0).await.is_err());
    assert!(friend.join_party("https://example.com/x").await.unwrap_err().to_string().contains("isn't an invite link"));
    // A shared space's link isn't a party's.
    assert!(friend.join_party("t.me/+recipes").await.unwrap_err().to_string().contains("watch party"));
    let theirs = friend.join_party(&link).await.unwrap();
    assert!(!theirs.mine && theirs.id == p.id);
    let id = friend.party_say(&p.id, "hello").await.unwrap().unwrap();
    let lines = me.party_lines(&p.id, 0).await.unwrap();
    assert_eq!(lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["first", "hello"]);
    assert_eq!(lines[1].id, id);
    assert_eq!(me.party_lines(&p.id, id).await.unwrap(), []);

    // Only who made it can end it; ending it twice is fine.
    assert!(friend.end_party(&p.id).await.is_err());
    me.end_party(&p.id).await.unwrap();
    assert!(friend.party_lines(&p.id, 0).await.unwrap_err().party_over());
    friend.leave_party(&p.id).await.unwrap();
    let _ = std::fs::remove_dir_all(room);
}

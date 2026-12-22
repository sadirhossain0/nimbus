//! The real thing on Telegram's test network: https://core.telegram.org/api/auth#test-accounts
//! Its accounts are throwaway ones anyone can open, so only made-up data goes there.
//! Needs an API key in NIMBUS_API_ID and NIMBUS_API_HASH: cargo test --test testnet -- --ignored
use grammers_session::SessionData;
use grammers_tl_types::{enums, functions};
use nimbus_core::client::{Client, Op};
use nimbus_core::config::App;
use nimbus_core::telegram::{Api, Telegram};

fn number() -> u32 {
    let mut b = [0; 4];
    getrandom::getrandom(&mut b).unwrap();
    u32::from_le_bytes(b) % 10_000
}

fn connect() -> Client {
    let get = |k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| panic!("{k} isn't set"));
    let api = Api { id: get("NIMBUS_API_ID").trim().parse().ok().expect("NIMBUS_API_ID isn't a number"), hash: get("NIMBUS_API_HASH").trim().into(), device: "Nimbus test".into() };
    let mut data = SessionData::default();
    for (dc, addr) in [(1, "149.154.175.10:443"), (2, "149.154.167.40:443"), (3, "149.154.175.117:443")] {
        let d = data.dc_options.get_mut(&dc).unwrap();
        d.ipv4 = addr.parse().unwrap();
        d.ipv6 = std::net::SocketAddrV6::new(d.ipv4.ip().to_ipv6_mapped(), 443, 0, 0);
    }
    Client::over(App::Nimbus, Telegram::new(App::Nimbus, api, data))
}

/// Signs in to one of the test accounts, making it if this number has none.
async fn sign_in(c: &Client) {
    let mut last = String::new();
    for _ in 0..8 {
        let phone = format!("+999662{:04}", number());
        if let Err(e) = c.send_code(&phone).await {
            last = format!("send code: {}", e.code());
            continue;
        }
        match c.code("22222").await {
            Ok(v) if v["step"] == "done" => return,
            Ok(_) => last = "has a password".into(),
            Err(e) if e.to_string().starts_with("There's no Telegram account") => {
                // Making an account isn't something the app does, so the requests are made here.
                let t = c.telegram();
                let hash = match t.send_code(&phone).await {
                    Ok(h) => h,
                    Err(e) => { last = format!("send code again: {}", e.code()); continue }
                };
                let _ = t.sign_in(&phone, &hash, "22222").await;
                let r = functions::auth::SignUp { no_joined_notifications: true, phone_number: phone, phone_code_hash: hash, first_name: "Test".into(), last_name: String::new() };
                match t.ask(&r).await {
                    Ok(enums::auth::Authorization::Authorization(_)) => return,
                    Ok(_) => last = "sign up: not signed in".into(),
                    Err(e) => last = format!("sign up: {}", e.code()),
                }
            }
            Err(e) => last = format!("sign in: {}", e.code()),
        }
        println!("{last}");
    }
    panic!("no test account could be used; the last problem was: {last}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the internet and an API key"]
async fn stores_and_reads_a_file_on_telegram() {
    let c = connect();
    sign_in(&c).await;
    let first = c.ready().await.unwrap();
    println!("signed in, channel ready");
    // Looking again finds the same channel instead of making another.
    let saved: serde_json::Value = serde_json::from_str(first["saved"].as_str().unwrap()).unwrap();
    let again = c.telegram().find_or_make_channel().await.unwrap();
    assert_eq!(saved["channel"]["id"], again.id.as_str());

    let dir = std::env::temp_dir().join(format!("nimbus-testnet-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let bytes: Vec<u8> = (0..1_300_000u32).map(|i| (i * 7 % 251) as u8).collect();
    std::fs::write(dir.join("in"), &bytes).unwrap();
    let key = c.upload(&dir.join("in"), "ünï 😀.bin", "/Trips/日本", &Op::default()).await.unwrap()["key"].as_str().unwrap().to_string();
    println!("uploaded");

    // From Telegram, not from memory.
    c.refresh(&Op::default()).await.unwrap();
    let folder = c.browse("/Trips/日本");
    let file = folder["files"].as_array().unwrap().iter().find(|f| f["key"] == key.as_str()).expect("the upload isn't in the list");
    assert_eq!((file["name"].as_str(), file["size"].as_u64()), (Some("ünï 😀.bin"), Some(1_300_000)));
    c.download(&key, &dir.join("out"), &Op::default()).await.unwrap();
    assert!(std::fs::read(dir.join("out")).unwrap() == bytes, "other bytes came back");
    println!("downloaded, the same bytes");

    // Rename, then tidy up.
    let id: i64 = key.rsplit(':').next().unwrap().parse().unwrap();
    let meta = serde_json::json!({ "v": 1, "p": "/Moved" }).as_object().cloned().unwrap();
    c.telegram().update_meta("main", id, "ünï 😀.bin", &meta).await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    assert!(c.browse("/Moved")["files"].as_array().unwrap().iter().any(|f| f["key"] == key.as_str()));
    c.telegram().remove("main", &[id]).await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    assert!(!c.browse("/Moved")["files"].as_array().unwrap().iter().any(|f| f["key"] == key.as_str()));
    println!("renamed and deleted");
    let _ = c.sign_out().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

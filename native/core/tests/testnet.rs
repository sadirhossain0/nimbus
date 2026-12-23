//! The real thing on Telegram's test network: https://core.telegram.org/api/auth#test-accounts
//! Its accounts are throwaway ones anyone can open, so only made-up data goes there.
//! Needs an API key in NIMBUS_API_ID and NIMBUS_API_HASH: cargo test --test testnet -- --ignored
use grammers_session::SessionData;
use grammers_tl_types::{enums, functions, types};
use nimbus_core::client::{Client, Op, Sort, View};
use nimbus_core::config::App;
use nimbus_core::telegram::{Api, SignIn, Telegram};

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
    Client::over(App::Nimbus, Telegram::new(App::Nimbus, api, data), &std::env::temp_dir().join("nimbus-testnet"))
}

/// Signs in to one of the test accounts, making it if this number has none. The app's own code screen is
/// tested against the stand-in server; here the length of the code has to be read from the answer.
///
/// False: Telegram sent codes, but took the documented one ("22222" for server 2) for none of the numbers.
/// That's how it was in December 2026, so it's a warning instead of a failure.
async fn sign_in(c: &Client) -> bool {
    let (t, get) = (c.telegram(), |k| std::env::var(k).unwrap().trim().to_string());
    let (mut last, mut refused) = (String::new(), 0);
    for i in 0..6 {
        let server = 1 + i % 3;
        let phone = format!("+99966{server}{:04}", number());
        t.use_server(server).await;
        let settings = types::CodeSettings {
            allow_flashcall: false, current_number: false, allow_app_hash: false, allow_missed_call: false, allow_firebase: false, unknown_number: false, logout_tokens: None, token: None, app_sandbox: None,
        };
        let r = functions::auth::SendCode { phone_number: phone.clone(), api_id: get("NIMBUS_API_ID").parse().unwrap(), api_hash: get("NIMBUS_API_HASH"), settings: settings.into() };
        let (hash, length) = match t.ask(&r).await {
            Ok(enums::auth::SentCode::Code(s)) => {
                // Says how the code was sent; nothing in it is secret.
                println!("server {server}: {:?}", s.r#type);
                let length = match s.r#type {
                    enums::auth::SentCodeType::App(x) => x.length,
                    enums::auth::SentCodeType::Sms(x) => x.length,
                    _ => 5,
                };
                (s.phone_code_hash, length)
            }
            Ok(_) => continue,
            Err(e) => {
                last = format!("server {server}, send code: {}", e.code());
                println!("{last}");
                if let nimbus_core::telegram::Error::Telegram { value: Some(s), .. } = e {
                    tokio::time::sleep(std::time::Duration::from_secs(u64::from(s).min(15) + 1)).await;
                }
                continue;
            }
        };
        let code = server.to_string().repeat(length as usize);
        match t.sign_in(&phone, &hash, &code).await {
            Ok(SignIn::Done(_)) => return true,
            Ok(_) => last = "has a password".into(),
            Err(e) if e.to_string().starts_with("There's no Telegram account") => {
                let r = functions::auth::SignUp { no_joined_notifications: true, phone_number: phone, phone_code_hash: hash, first_name: "Test".into(), last_name: String::new() };
                match t.ask(&r).await {
                    Ok(enums::auth::Authorization::Authorization(_)) => return true,
                    Ok(_) => last = "sign up: not signed in".into(),
                    Err(e) => last = format!("sign up: {}", e.code()),
                }
            }
            Err(e) => {
                refused += i32::from(e.code() == "PHONE_CODE_INVALID");
                last = format!("sign in: {}", e.code());
            }
        }
        println!("server {server}, {last}");
    }
    if refused >= 2 {
        return false;
    }
    panic!("no test account could be used; the last problem was: {last}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the internet and an API key"]
async fn stores_and_reads_a_file_on_telegram() {
    let c = connect();
    if !sign_in(&c).await {
        println!("::warning::Telegram's test network sent codes but refused its own documented one. Signing in and storing files on real Telegram were NOT tested.");
        return;
    }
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
    let key = c.upload(nimbus_core::client::Upload { path: dir.join("in"), name: "ünï 😀.bin".into(), folder: "/Trips/日本".into(), ..Default::default() }, &Op::default()).await.unwrap()["key"].as_str().unwrap().to_string();
    println!("uploaded");

    // From Telegram, not from memory.
    c.refresh(&Op::default()).await.unwrap();
    let folder = c.list(View::Folder, "/Trips/日本", "", Default::default(), Sort::Newest);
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
    assert!(c.list(View::Folder, "/Moved", "", Default::default(), Sort::Newest)["files"].as_array().unwrap().iter().any(|f| f["key"] == key.as_str()));
    c.telegram().remove("main", &[id]).await.unwrap();
    c.refresh(&Op::default()).await.unwrap();
    assert!(!c.list(View::Folder, "/Moved", "", Default::default(), Sort::Newest)["files"].as_array().unwrap().iter().any(|f| f["key"] == key.as_str()));
    println!("renamed and deleted");
    let _ = c.sign_out().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

//! The Telegram code against a stand-in server: real requests and answers, made-up account.
use grammers_mtsender::RpcError;
use grammers_tl_types::{enums, functions as f, types, Cursor, Deserializable, Identifiable, Serializable};
use nimbus_core::config::{App, CHUNK};
use nimbus_core::meta::Meta;
use nimbus_core::telegram::{Api, Channel, Error, Later, Qr, SignIn, Stored, Telegram, Wire};
use serde_json::json;
use std::sync::{Arc, Mutex};

type Answer = Result<Vec<u8>, Error>;
type Handler = dyn Fn(i32, u32, &[u8]) -> Answer + Send + Sync;

struct Fake {
    home: Mutex<i32>,
    answer: Box<Handler>,
}
impl Wire for Fake {
    fn send(&self, server: i32, r: Vec<u8>) -> Later<'_, Answer> {
        let id = u32::from_le_bytes(r[..4].try_into().unwrap());
        Box::pin(async move { (self.answer)(server, id, &r[4..]) })
    }
    fn home(&self) -> i32 {
        *self.home.lock().unwrap()
    }
    fn set_home(&self, server: i32) -> Later<'_, ()> {
        Box::pin(async move { *self.home.lock().unwrap() = server })
    }
    fn key(&self) -> Option<[u8; 256]> {
        Some([7; 256])
    }
}

fn app(answer: impl Fn(i32, u32, &[u8]) -> Answer + Send + Sync + 'static) -> Telegram {
    let api = Api { id: 1, hash: "hash".into(), device: "Test".into() };
    Telegram::over(App::Nimbus, api, Arc::new(Fake { home: Mutex::new(2), answer: Box::new(answer) }))
}
/// Telegram's error, read the way the real connection reads it.
fn no(code: i32, text: &str) -> Answer {
    Err(RpcError::from(types::RpcError { error_code: code, error_message: text.into() }).into())
}
fn ask<R: Deserializable>(b: &[u8]) -> R {
    R::deserialize(&mut Cursor::from_slice(b)).unwrap()
}
fn is<R: Identifiable>(id: u32) -> bool {
    id == R::CONSTRUCTOR_ID
}
/// Something with dozens of optional fields, written as the bytes Telegram sends.
fn built<T: Deserializable>(parts: &[&dyn Fn(&mut Vec<u8>)]) -> T {
    let mut b = vec![];
    parts.iter().for_each(|p| p(&mut b));
    T::from_bytes(&b).unwrap()
}
fn put<T: Serializable>(v: T) -> impl Fn(&mut Vec<u8>) {
    move |b| b.extend(v.to_bytes())
}

fn user() -> enums::User {
    built(&[&put(types::User::CONSTRUCTOR_ID), &put(0b11111i32), &put(0i32), &put(42i64), &put(1i64), &put("Sam".to_string()), &put("Lee".to_string()), &put("sam".to_string()), &put("15550100".to_string())])
}
fn channel(id: i64, title: &str, creator: bool) -> enums::Chat {
    let flags = (1 << 13) | (1 << 5) | i32::from(creator);
    built(&[&put(types::Channel::CONSTRUCTOR_ID), &put(flags), &put(0i32), &put(id), &put(id * 10), &put(title.to_string()), &put(enums::ChatPhoto::Empty), &put(0i32)])
}
fn message(id: i32, peer: enums::Peer, text: &str, media: Option<enums::MessageMedia>) -> enums::Message {
    let flags = i32::from(media.is_some()) << 9;
    built(&[&put(types::Message::CONSTRUCTOR_ID), &put(flags), &put(0i32), &put(id), &put(peer), &put(1_766_000_000i32 + id), &put(text.to_string()), &|b| {
        if let Some(m) = &media {
            b.extend(m.to_bytes());
        }
    }])
}
fn document(reference: u8, server: i32) -> enums::MessageMedia {
    let document = types::Document {
        id: 5, access_hash: 6, file_reference: vec![reference], date: 0, mime_type: "video/mp4".into(), size: 700_000, video_thumbs: None, dc_id: server,
        thumbs: Some(vec![types::PhotoSize { r#type: "m".into(), w: 320, h: 180, size: 900 }.into(), types::PhotoSize { r#type: "s".into(), w: 90, h: 50, size: 90 }.into()]),
        attributes: vec![
            types::DocumentAttributeVideo { round_message: false, supports_streaming: true, nosound: false, duration: 61.5, w: 1920, h: 1080, preload_prefix_size: None, video_start_ts: None, video_codec: None }.into(),
            types::DocumentAttributeFilename { file_name: "film.mp4".into() }.into(),
        ],
    };
    types::MessageMediaDocument {
        nopremium: false, spoiler: false, video: true, round: false, voice: false, document: Some(document.into()), alt_documents: None, video_cover: None, video_timestamp: None, ttl_seconds: None,
    }.into()
}
fn slice(messages: Vec<enums::Message>) -> Answer {
    Ok(enums::messages::Messages::Slice(types::messages::MessagesSlice { inexact: false, count: 999, next_rate: None, offset_id_offset: None, search_flood: None, messages, topics: vec![], chats: vec![], users: vec![] }).to_bytes())
}
fn me() -> enums::Peer {
    types::PeerUser { user_id: 42 }.into()
}
fn signed_in() -> enums::auth::Authorization {
    types::auth::Authorization { setup_password_required: false, otherwise_relogin_days: None, tmp_sessions: None, future_auth_token: None, user: user() }.into()
}

#[tokio::test]
async fn signs_in_with_a_code_on_the_accounts_own_server() {
    let t = app(|server, id, b| {
        if is::<f::auth::SendCode>(id) {
            assert_eq!(ask::<f::auth::SendCode>(b).phone_number, "+15550100");
            if server == 2 {
                return no(303, "PHONE_MIGRATE_4");
            }
            return Ok(enums::auth::SentCode::Code(types::auth::SentCode { r#type: types::auth::SentCodeTypeApp { length: 5 }.into(), phone_code_hash: "sent".into(), next_type: None, timeout: None }).to_bytes());
        }
        assert_eq!(server, 4);
        let r: f::auth::SignIn = ask(b);
        assert_eq!(r.phone_code_hash, "sent");
        if r.phone_code.as_deref() == Some("12345") { Ok(signed_in().to_bytes()) } else { no(400, "PHONE_CODE_INVALID") }
    });
    let sent = t.send_code("+15550100").await.unwrap();
    let wrong = t.sign_in("+15550100", &sent, "1").await.unwrap_err();
    assert_eq!(wrong.to_string(), "That code isn't right. Check it and try again.");
    let SignIn::Done(a) = t.sign_in("+15550100", &sent, " 12345 ").await.unwrap() else { panic!() };
    assert_eq!((a.id.as_str(), a.name.as_str(), a.username.as_deref()), ("42", "Sam Lee", Some("sam")));
    // What's saved is what today's app saves, and says which server.
    assert_eq!(nimbus_core::session::import(&t.session().unwrap()).unwrap().home_dc, 4);
}

#[tokio::test]
async fn qr_code_moves_servers_and_asks_for_the_password() {
    let t = app(|server, id, b| {
        if is::<f::auth::ExportLoginToken>(id) {
            return Ok(enums::auth::LoginToken::MigrateTo(types::auth::LoginTokenMigrateTo { dc_id: 5, token: vec![9] }).to_bytes());
        }
        assert_eq!(server, 5);
        if is::<f::auth::ImportLoginToken>(id) {
            assert_eq!(ask::<f::auth::ImportLoginToken>(b).token, [9]);
            return no(401, "SESSION_PASSWORD_NEEDED");
        }
        assert!(is::<f::account::GetPassword>(id));
        Ok(enums::account::Password::Password(types::account::Password {
            has_recovery: false, has_secure_values: false, has_password: true, current_algo: Some(enums::PasswordKdfAlgo::Unknown), srp_b: Some(vec![1]), srp_id: Some(1), hint: Some("pet".into()), email_unconfirmed_pattern: None,
            new_algo: enums::PasswordKdfAlgo::Unknown, new_secure_algo: enums::SecurePasswordKdfAlgo::Unknown, secure_random: vec![], pending_reset_date: None, login_email_pattern: None,
        }).to_bytes())
    });
    assert_eq!(t.qr().await.unwrap(), Qr::Then(SignIn::Password { hint: Some("pet".into()) }));
    // An unknown password method is said, not a crash.
    assert!(t.password("x").await.unwrap_err().to_string().contains("doesn't support"));

    let t = app(|_, _, _| Ok(enums::auth::LoginToken::Token(types::auth::LoginToken { expires: 30, token: vec![251, 255] }).to_bytes()));
    assert_eq!(t.qr().await.unwrap(), Qr::Show { link: "tg://login?token=-_8".into(), expires: 30 });
}

/// The prime Telegram uses (from its published test data).
const PRIME: &str = "\
    c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c37\
    20fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4\
    a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4\
    e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b";

/// Checks the proof as Telegram does, from what it keeps instead of the password: https://core.telegram.org/api/srp
#[tokio::test]
async fn the_password_proof_convinces_the_server() {
    use num_bigint::BigUint;
    use sha2::{Digest, Sha256, Sha512};
    let h = |parts: &[&[u8]]| -> Vec<u8> { Sha256::digest(parts.concat()).to_vec() };
    let n = |b: &[u8]| BigUint::from_bytes_be(b);
    let pad = |x: &BigUint| -> Vec<u8> { let b = x.to_bytes_be(); [vec![0; 256 - b.len()], b].concat() };
    let salted = move |d: &[u8], s: &[u8]| h(&[s, d, s]);

    let (g, salt1, salt2) = (3, b"one".to_vec(), b"two".to_vec());
    let p = BigUint::parse_bytes(PRIME.as_bytes(), 16).unwrap();
    let verifier = |password: &str| {
        let first = salted(&salted(password.as_bytes(), &salt1), &salt2);
        let x = salted(&pbkdf2::pbkdf2_hmac_array::<Sha512, 64>(&first, &salt1, 100_000), &salt2);
        BigUint::from(g as u32).modpow(&n(&x), &p)
    };
    let v = verifier("pässword");
    let g_bytes = pad(&BigUint::from(g as u32));
    let k = n(&h(&[&pad(&p), &g_bytes]));
    let b = n(&[0x5a; 256]);
    let g_b = pad(&((k * &v + BigUint::from(g as u32).modpow(&b, &p)) % &p));

    let (p2, s1, s2, sent) = (p.clone(), salt1.clone(), salt2.clone(), g_b.clone());
    let t = app(move |_, id, body| {
        if is::<f::account::GetPassword>(id) {
            let algo = types::PasswordKdfAlgoSha256Sha256Pbkdf2Hmacsha512iter100000Sha256ModPow { salt1: s1.clone(), salt2: s2.clone(), g, p: pad(&p2) };
            return Ok(enums::account::Password::Password(types::account::Password {
                has_recovery: false, has_secure_values: false, has_password: true, current_algo: Some(algo.into()), srp_b: Some(sent.clone()), srp_id: Some(77), hint: None, email_unconfirmed_pattern: None,
                new_algo: enums::PasswordKdfAlgo::Unknown, new_secure_algo: enums::SecurePasswordKdfAlgo::Unknown, secure_random: vec![1; 256], pending_reset_date: None, login_email_pattern: None,
            }).to_bytes());
        }
        let enums::InputCheckPasswordSrp::Srp(r) = ask::<f::auth::CheckPassword>(body).password else { panic!() };
        assert_eq!(r.srp_id, 77);
        let u = n(&h(&[&r.a, &sent]));
        let key = h(&[&pad(&(n(&r.a) * v.modpow(&u, &p2)).modpow(&b, &p2))]);
        let xor: Vec<u8> = h(&[&pad(&p2)]).iter().zip(h(&[&g_bytes])).map(|(a, b)| a ^ b).collect();
        let want = h(&[&xor, &h(&[&s1]), &h(&[&s2]), &r.a, &sent, &key]);
        if r.m1 == want { Ok(signed_in().to_bytes()) } else { no(400, "PASSWORD_HASH_INVALID") }
    });
    assert_eq!(t.password("wrong").await.unwrap_err().to_string(), "That password isn't right.");
    assert!(matches!(t.password("pässword").await.unwrap(), SignIn::Done(_)));
}

#[tokio::test]
async fn lists_everything_page_by_page() {
    let t = app(|_, id, b| {
        if is::<f::messages::Search>(id) {
            let r: f::messages::Search = ask(b);
            assert_eq!((r.q.as_str(), r.peer), ("nimbus:", enums::InputPeer::PeerSelf));
            return slice(if r.offset_id == 0 { vec![message(3, me(), "nimbus:{\"v\":1,\"p\":\"/Saved\"}", Some(document(1, 2)))] } else { vec![] });
        }
        let r: f::messages::GetHistory = ask(b);
        assert_eq!(r.peer, types::InputPeerChannel { channel_id: 7, access_hash: 70 }.into());
        // 250 messages, newest first.
        let top = if r.offset_id == 0 { 251 } else { r.offset_id };
        slice((1..top).rev().take(100).map(|i| match i {
            1 => message(1, me(), "📁 /Trips\nnimbus:{\"v\":1,\"k\":\"folder\",\"p\":\"/Trips\"}", None),
            2 => message(2, me(), "just a note", None),
            _ => message(i, me(), &format!("nimbus:{{\"v\":1,\"p\":\"/Films\",\"n\":\"{i}.mp4\"}}"), Some(document(1, 2))),
        }).collect())
    });
    t.use_channel(Some(&Channel { id: "7".into(), hash: "70".into(), title: String::new() })).unwrap();
    let seen = Mutex::new(vec![]);
    let items = t.list(&|n| seen.lock().unwrap().push(n)).await.unwrap();
    assert_eq!(items.len(), 248 + 1 + 1);
    assert_eq!(seen.lock().unwrap().last(), Some(&251));
    let film = &items[0];
    assert_eq!((film.id, film.name.as_str(), film.size, film.has_thumb, film.date), (250, "film.mp4", 700_000, true, 1_766_000_250_000));
    assert_eq!(film.media, Some(json!({ "w": 1920, "h": 1080, "dur": 62 })));
    let lib = nimbus_core::meta::assemble(&items);
    assert_eq!(lib.folders, ["/", "/Films", "/Saved", "/Trips"]);
    assert_eq!(lib.files.len(), 249);
}

#[tokio::test]
async fn finds_the_channel_among_many_chats_and_never_makes_a_second_one() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let dialog = |id: i64| -> enums::Dialog {
        let quiet = types::PeerNotifySettings { show_previews: None, silent: None, mute_until: None, ios_sound: None, android_sound: None, other_sound: None, stories_muted: None, stories_hide_sender: None, stories_ios_sound: None, stories_android_sound: None, stories_other_sound: None };
        types::Dialog {
            pinned: false, unread_mark: false, view_forum_as_messages: false, peer: types::PeerChannel { channel_id: id }.into(), top_message: id as i32, read_inbox_max_id: 0, read_outbox_max_id: 0, unread_count: 0,
            unread_mentions_count: 0, unread_reactions_count: 0, unread_poll_votes_count: 0, notify_settings: quiet.into(), pts: None, draft: None, folder_id: None, ttl_period: None,
        }.into()
    };
    // Chats 1 to 250; ours is 240. Somebody else's channel with the same name comes first.
    let make = move |ours: i64, breaks_at: usize, made: Arc<AtomicUsize>| {
        let pages = AtomicUsize::new(0);
        app(move |_, id, b| {
            if is::<f::channels::CreateChannel>(id) {
                made.fetch_add(1, Ordering::Relaxed);
                return Ok(enums::Updates::Updates(types::Updates { updates: vec![], users: vec![], chats: vec![channel(999, "Nimbus Cloud", true)], date: 0, seq: 0 }).to_bytes());
            }
            if pages.fetch_add(1, Ordering::Relaxed) == breaks_at {
                return Err(Error::Offline);
            }
            let r: f::messages::GetDialogs = ask(b);
            let from = i64::from(r.offset_id) + 1;
            let ids: Vec<i64> = (from..=250).take(100).collect();
            let title = |i: i64| if i == ours || i == 5 { "Nimbus Cloud" } else { "Chat" };
            Ok(enums::messages::Dialogs::Slice(types::messages::DialogsSlice {
                count: 250, users: vec![],
                dialogs: ids.iter().map(|i| dialog(*i)).collect(),
                messages: ids.iter().map(|i| message(*i as i32, types::PeerChannel { channel_id: *i }.into(), "", None)).collect(),
                chats: ids.iter().map(|i| channel(*i, title(*i), *i == ours)).collect(),
            }).to_bytes())
        })
    };
    let made = Arc::new(AtomicUsize::new(0));
    let c = make(240, 99, made.clone()).find_or_make_channel().await.unwrap();
    assert_eq!((c.id.as_str(), c.hash.as_str()), ("240", "2400"));
    assert_eq!(make(240, 1, made.clone()).find_or_make_channel().await, Err(Error::Offline));
    assert_eq!(made.load(Ordering::Relaxed), 0, "a channel was made although one may exist");
    assert_eq!(make(-1, 99, made.clone()).find_or_make_channel().await.unwrap().id, "999");
    assert_eq!(made.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn reads_a_file_from_another_server_with_an_expired_link() {
    let state = Arc::new(Mutex::new((0, false))); // times the sign-in was taken along, message asked again
    let s = state.clone();
    let t = app(move |server, id, b| {
        let mut s = s.lock().unwrap();
        if is::<f::messages::GetHistory>(id) {
            return slice(vec![message(1, me(), "", Some(document(1, 4)))]);
        }
        if is::<f::messages::GetMessages>(id) {
            s.1 = true;
            return slice(vec![message(1, me(), "", Some(document(2, 4)))]);
        }
        if is::<f::auth::ExportAuthorization>(id) {
            assert_eq!(server, 2);
            return Ok(enums::auth::ExportedAuthorization::Authorization(types::auth::ExportedAuthorization { id: 42, bytes: vec![1] }).to_bytes());
        }
        assert_eq!(server, 4);
        if is::<f::auth::ImportAuthorization>(id) {
            s.0 += 1;
            return Ok(signed_in().to_bytes());
        }
        let r: f::upload::GetFile = ask(b);
        if s.0 == 0 {
            return no(401, "AUTH_KEY_UNREGISTERED");
        }
        let enums::InputFileLocation::InputDocumentFileLocation(l) = r.location else { panic!() };
        if l.file_reference != [2] {
            return no(400, "FILE_REFERENCE_EXPIRED");
        }
        assert_eq!(r.limit as usize, CHUNK);
        let bytes = if l.thumb_size.is_empty() { vec![(r.offset / CHUNK as i64) as u8; 3] } else { l.thumb_size.into_bytes() };
        Ok(enums::upload::File::File(types::upload::File { r#type: enums::storage::FileType::FileUnknown, mtime: 0, bytes }).to_bytes())
    });
    t.list(&|_| ()).await.unwrap();
    let (a, b) = tokio::join!(t.read_chunk("main", 1, 0), t.read_chunk("main", 1, 1));
    assert_eq!((a.unwrap(), b.unwrap()), (vec![0; 3], vec![1; 3]));
    assert_eq!(t.thumbnail("main", 1).await.unwrap(), b"m", "the larger preview");
    assert_eq!(*state.lock().unwrap(), (1, true));
    assert!(t.read_chunk("elsewhere", 1, 0).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn stores_a_file_and_says_which_part_is_missing() {
    let parts = Arc::new(Mutex::new(vec![]));
    let log = parts.clone();
    let t = app(move |_, id, b| {
        let mut log = log.lock().unwrap();
        if is::<f::upload::SaveBigFilePart>(id) {
            let r: f::upload::SaveBigFilePart = ask(b);
            assert_eq!(r.file_total_parts, 21);
            log.push(r.file_part);
            // The first try of the first part doesn't get through.
            return if log.len() == 1 { Err(Error::Offline) } else { Ok(true.to_bytes()) };
        }
        if is::<f::upload::SaveFilePart>(id) {
            return Ok(true.to_bytes()); // the small picture
        }
        let r: f::messages::SendMedia = ask(b);
        let enums::InputMedia::UploadedDocument(m) = r.media else { panic!() };
        assert!(m.force_file && m.thumb.is_some() && matches!(m.file, enums::InputFile::Big(_)));
        if !log.contains(&3) {
            return no(400, "FILE_PART_3_MISSING");
        }
        let got = types::UpdateNewMessage { message: message(8, me(), &r.message, Some(document(1, 2))), pts: 0, pts_count: 0 };
        Ok(enums::Updates::Updates(types::Updates { updates: vec![got.into()], users: vec![], chats: vec![], date: 0, seq: 0 }).to_bytes())
    });
    let u = Telegram::begin_upload(10 * 1024 * 1024 + 1);
    t.upload_part(&u, 0, &[1; 100]).await.unwrap();
    let meta: Meta = json!({ "v": 1, "p": "/Films", "future": 1 }).as_object().cloned().unwrap();
    let file = Stored { name: "film.mp4".into(), display_name: "film.mp4".into(), mime: "video/mp4".into(), meta: meta.clone(), thumb: Some(vec![1]), picture: None, video: Some((1920, 1080, 61.5)) };
    assert_eq!(t.finish_upload(&u, &file).await, Err(Error::MissingPart(3)));
    t.upload_part(&u, 3, &[1; 100]).await.unwrap();
    let item = t.finish_upload(&u, &file).await.unwrap();
    assert_eq!((item.id, item.meta), (8, Some(meta)));
}

#[tokio::test]
async fn only_a_real_answer_signs_out() {
    for (code, text, out) in [(401, "AUTH_KEY_UNREGISTERED", true), (401, "SESSION_REVOKED", true), (420, "FLOOD_WAIT_61", false), (500, "INTERNAL", false)] {
        let e = app(move |_, _, _| no(code, text)).account().await.unwrap_err();
        assert_eq!(e.signed_out(), out, "{text}");
        if text.starts_with("FLOOD") {
            assert_eq!(e.to_string(), "Telegram asks to wait 2 minutes before trying again.");
        }
    }
    assert!(!Error::Offline.signed_out());
}

/// Real servers, no account: makes an encrypted connection and gets an answer.
/// Run with: cargo test --test telegram -- --ignored
#[tokio::test]
#[ignore = "needs the internet"]
async fn reaches_telegram_itself() {
    nimbus_core::telegram::reach(Default::default()).await.unwrap();
}

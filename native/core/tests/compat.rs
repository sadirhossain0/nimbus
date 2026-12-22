//! What the current apps wrote, and what they expect back. Vectors: tests/nativeVectors.test.ts.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use nimbus_core::vault::{FileKey, Vault, VaultError, PIECE_PLAIN};
use nimbus_core::{config::App, ffi, meta, session};
use serde_json::{json, Value};

fn read(path: &str) -> Value {
    let p = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{p}: {e}"))).unwrap()
}
fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}

#[test]
fn paths_and_names() {
    let v = read("tests/vectors/format.json");
    for p in v["paths"].as_array().unwrap() {
        assert_eq!(meta::norm_path(s(&p[0])), s(&p[1]), "{p}");
        assert_eq!(meta::parent_path(s(&p[0])), s(&p[2]), "{p}");
    }
    for n in v["names"].as_array().unwrap() {
        assert_eq!(meta::ext_of(s(&n[0])), s(&n[2]), "{n}");
        assert_eq!(json!(meta::category_of(s(&n[0]), s(&n[1]))), n[3], "{n}");
        assert_eq!(meta::guess_mime(s(&n[0]), s(&n[1])), s(&n[4]), "{n}");
    }
}

#[test]
fn captions_are_byte_for_byte_the_same() {
    for c in read("tests/vectors/format.json")["captions"].as_array().unwrap() {
        assert_eq!(meta::build_caption(App::Nimbus, s(&c["name"]), c["meta"].as_object().unwrap()), s(&c["nimbus"]));
    }
}

#[test]
fn captions_read_the_same() {
    for t in read("tests/vectors/format.json")["texts"].as_array().unwrap() {
        assert_eq!(json!(meta::parse_caption(s(&t["text"]))), t["meta"], "{}", t["text"]);
    }
}

#[test]
fn messages_become_the_same_files() {
    for (i, l) in read("tests/vectors/format.json")["libraries"].as_array().unwrap().iter().enumerate() {
        let items: Vec<meta::RawItem> = serde_json::from_value(l["items"].clone()).unwrap();
        let mut got = meta::assemble(&items);
        got.folders.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        let got = json!(got);
        for k in ["files", "versions", "folders"] {
            let (a, b) = (got[k].as_array().unwrap(), l["out"][k].as_array().unwrap());
            for (x, y) in a.iter().zip(b) {
                assert_eq!(x, y, "library {i}, {k}");
            }
            assert_eq!(a.len(), b.len(), "library {i}, {k}");
        }
    }
}

#[test]
fn folders_sort_by_number() {
    let mut f = ["b", "Folder 10", "folder 2", "Folder 02", "a", "Folder 2"];
    f.sort_by(|a, b| meta::natural(a, b));
    assert_eq!(f, ["a", "b", "Folder 02", "Folder 2", "folder 2", "Folder 10"]);
}

#[test]
fn a_saved_sign_in_carries_over() {
    let v = &read("tests/vectors/format.json")["session"];
    let data = session::import(s(&v["saved"])).unwrap();
    assert_eq!(json!(data.home_dc), v["server"]);
    let key: String = data.dc_options[&data.home_dc].auth_key.unwrap().iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(key, s(&v["key"]));
    for bad in ["", "1", "2AAAA", "1not base64", &s(&v["saved"])[..100]] {
        assert!(session::import(bad).is_err(), "{bad}");
    }
}

#[test]
fn opens_a_vault_made_by_the_current_app() {
    let v = read("tests/vectors/vault-web.json");
    let marker = v["marker"].as_object().unwrap();
    assert_eq!(Vault::open_with_password(marker, "wrong").err(), Some(VaultError::WrongKey));
    assert_eq!(Vault::open_with_code(marker, "AAAA-AAAA").err(), Some(VaultError::WrongKey));
    for vault in [Vault::open_with_password(marker, s(&v["password"])), Vault::open_with_code(marker, s(&v["code"]))] {
        let vault = vault.unwrap();
        let key = vault.file_key(s(&v["vk"])).unwrap();
        let mut piece = B64.decode(s(&v["piece"])).unwrap();
        let size = v["size"].as_u64().unwrap();
        assert_eq!(B64.encode(key.open_piece(1, size, &piece).unwrap()), s(&v["plain"]));
        assert_eq!(vault.open_details(s(&v["e"])).unwrap()["n"], "résumé.pdf");
        // Changed, moved, cut short, or claimed to be of another file size: refused.
        assert_eq!(key.open_piece(0, size, &piece), Err(VaultError::Damaged));
        assert_eq!(key.open_piece(1, size + 1, &piece), Err(VaultError::Damaged));
        assert_eq!(key.open_piece(u64::MAX, size, &piece), Err(VaultError::Damaged));
        assert_eq!(key.open_piece(1, size, &piece[..50]), Err(VaultError::Damaged));
        piece[20] ^= 1;
        assert_eq!(key.open_piece(1, size, &piece), Err(VaultError::Damaged));
    }
}

#[test]
fn opens_a_version_1_vault() {
    let v = read("../../tests/fixtures/vault-v1.json");
    let vault = Vault::open_with_password(v["marker"].as_object().unwrap(), s(&v["password"])).unwrap();
    Vault::open_with_code(v["marker"].as_object().unwrap(), s(&v["code"])).unwrap();
    let key = vault.file_key(s(&v["vk"])).unwrap();
    assert!(matches!(key, FileKey::V1(..)));
    let (cipher, plain) = (B64.decode(s(&v["cipher"])).unwrap(), B64.decode(s(&v["plain"])).unwrap());
    for offset in [0, 16, 1000] {
        let mut part = cipher[offset..].to_vec();
        key.apply_v1(offset as u64, &mut part).unwrap();
        assert!(part == plain[offset..], "from byte {offset}");
    }
    assert_eq!(vault.open_details(s(&v["e"])).unwrap()["n"], "holiday.jpg");
}

/// The other direction: with UPDATE_VECTORS=1 this writes a vault that the current app's test then opens.
#[test]
fn makes_vaults() {
    let (vault, marker, code) = Vault::create("pässword 2");
    let (vk, size) = (vault.new_file_key(), PIECE_PLAIN as u64 + 100);
    let plain: Vec<u8> = (0..100).collect();
    let piece = vault.file_key(&vk).unwrap().seal_piece(1, size, &plain).unwrap();
    let e = vault.seal_details(json!({ "n": "résumé.pdf", "p": "/Private", "sz": size }).as_object().unwrap());
    let changed = vault.change_password(&marker, "another");
    assert!(Vault::open_with_password(&changed, "pässword 2").is_err());
    let again = Vault::open_with_password(&changed, "another").unwrap();
    assert_eq!(again.file_key(&vk).unwrap().open_piece(1, size, &piece).unwrap(), plain);
    Vault::open_with_code(&changed, &code.to_lowercase()).unwrap();
    if std::env::var_os("UPDATE_VECTORS").is_some() {
        let v = json!({ "password": "pässword 2", "code": code, "marker": marker, "vk": vk, "size": size, "index": 1, "piece": B64.encode(piece), "plain": B64.encode(plain), "e": e });
        std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors/vault-native.json"), format!("{v:#}\n")).unwrap();
    }
}

#[test]
fn calls_answer_in_json() {
    let ask = |v: Value| serde_json::from_str::<Value>(&ffi::call(&v.to_string())).unwrap();
    assert_eq!(ask(json!({ "call": "version" }))["ok"], env!("CARGO_PKG_VERSION"));
    let c = ask(json!({ "call": "buildCaption", "app": "tv", "name": "", "meta": { "v": 1, "k": "links", "p": "/" } }));
    assert!(s(&c["ok"]).starts_with("🔗 Nimbus TV upload links."));
    assert_eq!(ask(json!({ "call": "parseCaption", "caption": "hello" })), json!({ "ok": null }));
    // Errors must not repeat what was sent: it can be a sign-in.
    let e = ask(json!({ "call": "checkSession", "session": "secret" }))["error"].to_string() + &ask(json!({ "call": "secret" }))["error"].to_string();
    assert!(!e.contains("secret"), "{e}");
    unsafe {
        let r = ffi::nimbus_call(std::ptr::null());
        assert!(!r.is_null());
        ffi::nimbus_free(r);
        ffi::nimbus_free(std::ptr::null_mut());
    }
}

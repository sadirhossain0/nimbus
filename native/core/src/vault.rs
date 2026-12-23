//! Private vault: the same encryption as src/core/vaultCrypto.ts, which explains the format.
use crate::config::CHUNK;
use crate::meta::Meta;
use aes::cipher::{KeyIvInit, StreamCipher, StreamCipherSeek};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use sha2::Sha256;
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

pub const ITERATIONS: u32 = 310_000;
/// Added to each sealed piece: nonce (12) and tag (16).
pub const PIECE_OVERHEAD: usize = 28;
/// File bytes in one piece; sealed, it is exactly one Telegram request.
pub const PIECE_PLAIN: usize = CHUNK - PIECE_OVERHEAD;

const MASTER: &str = "nimbus-vault-mk";
const FILE_V1: &str = "nimbus-vault-fk";
const FILE_V2: &str = "nimbus-vault-fk2";
const DETAILS: &str = "nimbus-vault-meta";

#[derive(Debug, PartialEq, Eq)]
pub enum VaultError {
    /// Wrong password or code, or a key from another vault.
    WrongKey,
    /// The stored bytes were changed, swapped or cut short.
    Damaged,
    BadInput(&'static str),
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::WrongKey => "That doesn't open this vault.",
            Self::Damaged => "This vault file was changed or damaged in Telegram, so it can't be opened safely.",
            Self::BadInput(m) => m,
        })
    }
}
impl std::error::Error for VaultError {}

type Key = Zeroizing<[u8; 32]>;

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    getrandom::getrandom(&mut b).expect("the system's random numbers are unavailable");
    b
}

fn unb64(s: &str) -> Result<Vec<u8>, VaultError> {
    B64.decode(s).map_err(|_| VaultError::BadInput("Vault details aren't readable."))
}

fn seal(key: &[u8; 32], data: &[u8], aad: &str) -> Vec<u8> {
    let iv = random::<12>();
    let sealed = Aes256Gcm::new(key.into()).encrypt(Nonce::from_slice(&iv), Payload { msg: data, aad: aad.as_bytes() });
    [&iv[..], &sealed.expect("piece too large to encrypt")].concat()
}

fn unseal(key: &[u8; 32], sealed: &[u8], aad: &str) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    if sealed.len() < PIECE_OVERHEAD {
        return Err(VaultError::WrongKey);
    }
    let (iv, body) = sealed.split_at(12);
    Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(iv), Payload { msg: body, aad: aad.as_bytes() })
        .map(Zeroizing::new)
        .map_err(|_| VaultError::WrongKey)
}

fn key32(b: &[u8]) -> Result<Key, VaultError> {
    Ok(Zeroizing::new(b.try_into().map_err(|_| VaultError::WrongKey)?))
}

fn password_key(password: &str, salt: &[u8], rounds: u32) -> Key {
    let pw: Zeroizing<String> = Zeroizing::new(password.nfc().collect());
    Zeroizing::new(pbkdf2::pbkdf2_hmac_array::<Sha256, 32>(pw.as_bytes(), salt, rounds))
}

fn code_key(code: &[u8]) -> Key {
    let mut k = Zeroizing::new([0; 32]);
    hkdf::Hkdf::<Sha256>::new(Some(b"nimbus-vault"), code).expand(b"recovery", &mut *k).expect("32 bytes is a valid length");
    k
}

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn to_base32(bytes: &[u8]) -> String {
    let (mut bits, mut val, mut out) = (0, 0u32, String::new());
    for b in bytes {
        val = ((val << 8) | u32::from(*b)) & 0xffff;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(B32[(val >> bits & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(B32[(val << (5 - bits) & 31) as usize] as char);
    }
    out
}

fn from_base32(s: &str) -> Vec<u8> {
    let (mut bits, mut val, mut out) = (0, 0u32, vec![]);
    for c in s.to_uppercase().bytes() {
        let Some(n) = B32.iter().position(|x| *x == c) else { continue };
        val = ((val << 5) | n as u32) & 0xffff;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((val >> bits) as u8);
        }
    }
    out
}

fn field<'a>(m: &'a Meta, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

/// An unlocked vault. The key is wiped from memory when this is dropped.
pub struct Vault {
    master: Key,
}

impl Vault {
    /// A new vault: also the details for its key message, and the recovery code to show once.
    pub fn create(password: &str) -> (Vault, Meta, String) {
        let v = Vault { master: Zeroizing::new(random()) };
        let code = random::<20>();
        let mut meta = json!({ "v": 1, "k": "vault", "p": "/" }).as_object().cloned().unwrap_or_default();
        v.wrap(&mut meta, password);
        meta.insert("r".into(), B64.encode(seal(&code_key(&code), &*v.master, MASTER)).into());
        let plain = to_base32(&code);
        let shown: Vec<&str> = (0..plain.len()).step_by(4).map(|i| &plain[i..(i + 4).min(plain.len())]).collect();
        (v, meta, shown.join("-"))
    }

    fn wrap(&self, meta: &mut Meta, password: &str) {
        let salt = random::<16>();
        let w = seal(&password_key(password, &salt, ITERATIONS), &*self.master, MASTER);
        meta.insert("s".into(), B64.encode(salt).into());
        meta.insert("it".into(), ITERATIONS.into());
        meta.insert("w".into(), B64.encode(w).into());
    }

    /// The key message's details with a new password; the recovery code keeps working.
    pub fn change_password(&self, meta: &Meta, password: &str) -> Meta {
        let mut m = meta.clone();
        self.wrap(&mut m, password);
        m
    }

    pub fn open_with_password(meta: &Meta, password: &str) -> Result<Vault, VaultError> {
        let salt = unb64(field(meta, "s").ok_or(VaultError::WrongKey)?)?;
        let rounds = meta.get("it").and_then(Value::as_u64).filter(|n| *n > 0).unwrap_or(ITERATIONS.into());
        // The message can be edited in Telegram: don't let a huge number freeze the app.
        let rounds = u32::try_from(rounds).ok().filter(|n| *n <= 10_000_000).ok_or(VaultError::BadInput("Vault details aren't readable."))?;
        Self::open(meta, "w", &password_key(password, &salt, rounds))
    }

    pub fn open_with_code(meta: &Meta, code: &str) -> Result<Vault, VaultError> {
        Self::open(meta, "r", &code_key(&from_base32(code)))
    }

    fn open(meta: &Meta, which: &str, key: &Key) -> Result<Vault, VaultError> {
        let sealed = unb64(field(meta, which).ok_or(VaultError::WrongKey)?)?;
        Ok(Vault { master: key32(&unseal(key, &sealed, MASTER)?)? })
    }

    /// A new file's key, wrapped for its details ("vk").
    pub fn new_file_key(&self) -> String {
        let fk: Key = Zeroizing::new(random());
        B64.encode(seal(&self.master, &*fk, FILE_V2))
    }

    /// The label a key was sealed with says which format its file has; it can't be changed unnoticed.
    pub fn file_key(&self, vk: &str) -> Result<FileKey, VaultError> {
        let all = unb64(vk)?;
        if let Ok(k) = unseal(&self.master, &all, FILE_V2) {
            return Ok(FileKey::V2(key32(&k)?));
        }
        if all.len() < 8 {
            return Err(VaultError::WrongKey);
        }
        let (nonce, sealed) = all.split_at(8);
        let key = key32(&unseal(&self.master, sealed, FILE_V1)?)?;
        Ok(FileKey::V1(key, nonce.try_into().expect("split at 8")))
    }

    /// A vault file's name, folder and so on ("e").
    pub fn open_details(&self, e: &str) -> Result<Meta, VaultError> {
        serde_json::from_slice(&unseal(&self.master, &unb64(e)?, DETAILS)?).map_err(|_| VaultError::Damaged)
    }

    pub fn seal_details(&self, inner: &Meta) -> String {
        B64.encode(seal(&self.master, Value::Object(inner.clone()).to_string().as_bytes(), DETAILS))
    }
}

pub enum FileKey {
    /// Files from Nimbus before 1.7 or so: encrypted, but changes aren't noticed.
    V1(Key, [u8; 8]),
    V2(Key),
}

fn piece_label(index: u64, size: u64) -> String {
    format!("nimbus-vault-piece|{index}|{size}")
}

impl FileKey {
    /// Seals piece `index` of a file of `size` bytes.
    pub fn seal_piece(&self, index: u64, size: u64, data: &[u8]) -> Result<Vec<u8>, VaultError> {
        match self {
            FileKey::V2(k) => Ok(seal(k, data, &piece_label(index, size))),
            FileKey::V1(..) => Err(VaultError::BadInput("Not a version-2 vault key")),
        }
    }

    /// Opens piece `index` of a file of `size` bytes, or fails if anything about it was changed.
    pub fn open_piece(&self, index: u64, size: u64, sealed: &[u8]) -> Result<Vec<u8>, VaultError> {
        let FileKey::V2(k) = self else { return Err(VaultError::BadInput("Not a version-2 vault key")) };
        let start = index.checked_mul(PIECE_PLAIN as u64).filter(|s| *s < size).ok_or(VaultError::Damaged)?;
        if sealed.len() as u64 != (size - start).min(PIECE_PLAIN as u64) + PIECE_OVERHEAD as u64 {
            return Err(VaultError::Damaged);
        }
        unseal(k, sealed, &piece_label(index, size)).map(|p| p.to_vec()).map_err(|_| VaultError::Damaged)
    }

    /// Encrypts or decrypts bytes at `offset` of a version-1 file, in place.
    pub fn apply_v1(&self, offset: u64, data: &mut [u8]) -> Result<(), VaultError> {
        let FileKey::V1(k, nonce) = self else { return Err(VaultError::BadInput("Not a version-1 vault key")) };
        let mut iv = [0; 16];
        iv[..8].copy_from_slice(nonce);
        let mut c = ctr::Ctr64BE::<aes::Aes256>::new((&**k).into(), &iv.into());
        c.seek(offset);
        c.apply_keystream(data);
        Ok(())
    }
}

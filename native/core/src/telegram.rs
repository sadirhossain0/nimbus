//! Files in the person's own Telegram account (src/core/telegramBackend.ts and session.ts).
//!
//! Requests go through `Wire`, so tests can put a stand-in server behind this code.
use crate::config::{App, CHUNK, META_TAG};
use crate::meta::{self, Meta, RawItem};
use crate::session;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use grammers_mtproto::transport;
use grammers_mtsender::{ConnectionParams, InvocationError, RpcError, SenderPool, SenderPoolFatHandle};
use grammers_session::{storages::MemorySession, Session, SessionData};
use grammers_tl_types::{enums, functions, types, Cursor, Deserializable, RemoteCall, Serializable as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use zeroize::Zeroizing;

mod chats;
mod links;
mod party;
pub use chats::{Chat, Found, Sort as Kind, Wanted};
mod second;
mod shares;
mod spaces;
pub use party::{Line, Party};
pub use shares::{Copy, Share};
pub use spaces::{Shared, Space};
pub(crate) use second::copy_title;
pub use second::There;

/// Above this Telegram wants the other way of sending parts.
/// The id that stands for Saved Messages where a channel's is asked for.
pub const SAVED: &str = "saved";
const BIG_FILE: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// Telegram's answer, by its own name for the problem ("FLOOD_WAIT") and the number in it.
    Telegram { code: i32, name: String, value: Option<u32> },
    Offline,
    /// The same, for a file that would open if it were kept on this device.
    NotHere,
    /// Telegram no longer has this part of an upload: send it again, then finish again.
    MissingPart(u32),
    Other(String),
}

impl Error {
    pub(crate) fn is(&self, what: &str) -> bool {
        matches!(self, Error::Telegram { name, .. } if name == what)
    }

    /// Telegram's own name for the problem, for "Copy details". Never private.
    pub fn code(&self) -> String {
        match self {
            Error::Telegram { name, value: Some(v), .. } => format!("{name}_{v}"),
            Error::Telegram { name, .. } => name.clone(),
            Error::Offline | Error::NotHere => "OFFLINE".into(),
            Error::MissingPart(n) => format!("FILE_PART_{n}_MISSING"),
            Error::Other(_) => "APP".into(),
        }
    }

    /// The sign-in has ended: only this may sign someone out, never a lost connection.
    pub fn signed_out(&self) -> bool {
        ["AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED"].iter().any(|n| self.is(n))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (name, value) = match self {
            Error::Offline => return f.write_str("No connection to Telegram. Check your internet."),
            Error::NotHere => return f.write_str("You're offline, and this file isn't kept on this device. Connect to the internet to open it."),
            Error::MissingPart(_) => return f.write_str("Telegram lost a piece of this upload. Try again."),
            Error::Other(t) => return f.write_str(t),
            Error::Telegram { name, value, .. } => (name.as_str(), value),
        };
        if name.starts_with("FLOOD") {
            let s = value.unwrap_or(1).max(1);
            let (n, unit) = if s < 60 { (s, "second") } else if s < 3600 { (s.div_ceil(60), "minute") } else { (s.div_ceil(3600), "hour") };
            return write!(f, "Telegram asks to wait {n} {unit}{} before trying again.", if n == 1 { "" } else { "s" });
        }
        f.write_str(match name {
            _ if self.signed_out() => "Your Telegram sign-in has ended. Sign in again.",
            "CANCELLED" => "Cancelled.",
            "SCAN_PICTURE" => "This can't be opened as a picture here.",
            "VAULT_WRONG" => "That doesn't open this vault.",
            "VAULT_LOCKED" => "The vault is locked. Unlock it to open this file.",
            "VAULT_EXISTS" => "You already have a vault. Unlock it with its password.",
            "VAULT_DAMAGED" => "This vault file was changed or damaged in Telegram, so it can't be opened safely.",
            "ARCHIVE_PASSWORD" => "This archive needs a password.",
            "ARCHIVE_PASSWORD_WRONG" => "That password isn't right.",
            "PHONE_NUMBER_INVALID" => "That phone number isn't right. Include the country code, like +1.",
            "PHONE_NUMBER_BANNED" => "Telegram has blocked this phone number.",
            "PHONE_CODE_INVALID" | "PHONE_CODE_EMPTY" => "That code isn't right. Check it and try again.",
            "PHONE_CODE_EXPIRED" => "That code has expired. Ask for a new one.",
            "PASSWORD_HASH_INVALID" => "That password isn't right.",
            "API_ID_INVALID" => "Telegram doesn't accept this app's API ID and hash.",
            "MESSAGE_ID_INVALID" => "This file is no longer in Telegram.",
            "EDIT_TIME_EXPIRED" => "Telegram no longer allows editing this message, so it can't be moved or renamed.",
            "CHAT_FORWARDS_RESTRICTED" => "This chat doesn't allow forwarding, so its files can't be copied. You can still open and download them.",
            "CHAT_WRITE_FORBIDDEN" | "CHAT_SEND_MEDIA_FORBIDDEN" | "CHAT_SEND_DOCS_FORBIDDEN" | "USER_IS_BLOCKED" | "CHAT_ADMIN_REQUIRED" => "This account can't send files there.",
            "CHANNEL_PRIVATE" => "This account can't use that channel any more.",
            _ => return write!(f, "Telegram answered: {name}"),
        })
    }
}
impl std::error::Error for Error {}

impl From<RpcError> for Error {
    fn from(e: RpcError) -> Self {
        match e.value {
            Some(n) if e.name == "FILE_PART_MISSING" => Error::MissingPart(n),
            value => Error::Telegram { code: e.code, name: e.name, value },
        }
    }
}
impl From<InvocationError> for Error {
    fn from(e: InvocationError) -> Self {
        match e {
            InvocationError::Rpc(e) => e.into(),
            // "I don't know this key". Not taken as signed out by itself: it can also pass.
            InvocationError::Transport(transport::Error::BadStatus { status: 404 }) => Error::Other("Telegram didn't recognize this device. Try again, and sign in again if it keeps happening.".into()),
            InvocationError::Io(_) | InvocationError::Transport(_) | InvocationError::Dropped(_) => Error::Offline,
            _ => Error::Other("Telegram's answer couldn't be read. Try again.".into()),
        }
    }
}

type Res<T> = Result<T, Error>;
pub type Later<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Sends one request to one of Telegram's servers.
pub trait Wire: Send + Sync {
    fn send(&self, server: i32, request: Vec<u8>) -> Later<'_, Res<Vec<u8>>>;
    fn home(&self) -> i32;
    fn set_home(&self, server: i32) -> Later<'_, ()>;
    /// The key of the home server, once there is one.
    fn key(&self) -> Option<[u8; 256]>;
    /// Where another account of a stand-in server signs in.
    fn another(&self) -> Option<Arc<dyn Wire>> {
        None
    }
}

struct Net {
    session: Arc<MemorySession>,
    handle: SenderPoolFatHandle,
}
impl Wire for Net {
    fn send(&self, server: i32, request: Vec<u8>) -> Later<'_, Res<Vec<u8>>> {
        Box::pin(async move { Ok(self.handle.thin.raw_invoke_in_dc(server, request).await?) })
    }
    fn home(&self) -> i32 {
        self.session.home_dc_id().unwrap_or(2)
    }
    fn set_home(&self, server: i32) -> Later<'_, ()> {
        Box::pin(async move {
            self.handle.thin.disconnect_from_dc(self.home());
            let _ = self.session.set_home_dc_id(server).await;
        })
    }
    fn key(&self) -> Option<[u8; 256]> {
        self.session.dc_option(self.home()).ok().flatten()?.auth_key
    }
}
impl Drop for Net {
    fn drop(&mut self) {
        self.handle.thin.quit();
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Api {
    pub id: i32,
    pub hash: String,
    /// Shown in Telegram → Settings → Devices, e.g. "Nimbus on Pixel 8".
    pub device: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phone: Option<String>,
}

/// The app's private channel, as today's settings keep it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Channel {
    pub id: String,
    pub hash: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SignIn {
    Done(Account),
    /// Two-step verification is on: ask for the password.
    Password { hint: Option<String> },
}

#[derive(Debug, Clone, PartialEq)]
pub enum Qr {
    /// Show this link as a QR code and ask again: every few seconds, and with a new link once it expires.
    Show { link: String, expires: i32 },
    Then(SignIn),
}

/// What belongs with a file when it's stored.
#[derive(Debug, Clone, Default)]
pub struct Stored {
    /// The file's name in Telegram ("film.mkv.001" for a part), and the one people see.
    pub name: String,
    pub display_name: String,
    pub mime: String,
    pub meta: Meta,
    /// A small JPEG.
    pub thumb: Option<Vec<u8>>,
    pub picture: Option<(i32, i32)>,
    pub video: Option<(i32, i32, f64)>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Upload {
    pub id: i64,
    pub size: u64,
    pub parts: i32,
}

pub struct Telegram {
    wire: Arc<dyn Wire>,
    api: Api,
    app: App,
    channel: Mutex<Option<(i64, i64)>>,
    /// Servers this sign-in was already taken to: files can be on another server than the account.
    known: tokio::sync::Mutex<HashSet<i32>>,
    /// Where files' bytes are. Telegram's links to them expire, so they aren't kept on disk.
    places: Mutex<HashMap<(String, i64), Place>>,
    /// How to reach the person's chats.
    talks: Mutex<HashMap<String, enums::InputPeer>>,
}

#[derive(Clone)]
struct Place {
    server: i32,
    file: enums::InputFileLocation,
    thumb: Option<enums::InputFileLocation>,
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    getrandom::getrandom(&mut b).expect("the system's random numbers are unavailable");
    b
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Telegram {
    /// Doesn't connect until something is asked. Must be called inside a Tokio runtime.
    pub fn new(app: App, api: Api, saved: SessionData) -> Telegram {
        let session = Arc::new(MemorySession::from(saved));
        let params = ConnectionParams { device_model: api.device.clone(), ..Default::default() };
        let SenderPool { runner, handle, mut updates } = SenderPool::with_configuration(session.clone(), api.id, params);
        tokio::spawn(runner.run());
        // Not used yet, but a full queue would hold up everything else.
        tokio::spawn(async move { while updates.recv().await.is_some() {} });
        Self::over(app, api, Arc::new(Net { session, handle }))
    }

    pub fn over(app: App, api: Api, wire: Arc<dyn Wire>) -> Telegram {
        Telegram { wire, api, app, channel: Mutex::default(), known: Default::default(), places: Mutex::default(), talks: Mutex::default() }
    }

    async fn at<R: RemoteCall>(&self, server: i32, r: &R) -> Res<R::Return> {
        let answer = self.wire.send(server, r.to_bytes()).await?;
        R::Return::from_bytes(&answer).map_err(|_| Error::Other("Telegram's answer couldn't be read. Try again.".into()))
    }

    /// The same app with nobody signed in yet, for the moment another account is needed.
    pub fn another(&self) -> Telegram {
        match self.wire.another() {
            Some(w) => Self::over(self.app, self.api.clone(), w),
            None => Self::new(self.app, self.api.clone(), SessionData::default()),
        }
    }

    #[doc(hidden)]
    pub async fn use_server(&self, server: i32) {
        self.wire.set_home(server).await;
    }

    #[doc(hidden)] // for the test on Telegram's test network, which also has to make an account
    pub async fn ask<R: RemoteCall>(&self, r: &R) -> Res<R::Return> {
        self.at(self.wire.home(), r).await
    }

    /// Signing in can answer "your account is on server N": go there and ask again.
    async fn ask_moving<R: RemoteCall>(&self, r: &R) -> Res<R::Return> {
        match self.ask(r).await {
            Err(Error::Telegram { code: 303, value: Some(n), .. }) => {
                self.wire.set_home(n as i32).await;
                self.ask(r).await
            }
            x => x,
        }
    }

    // ---- sign-in -----------------------------------------------------------------------------

    /// Text to keep in the system's protected storage. It gives full access to the account.
    pub fn session(&self) -> Option<String> {
        session::export(self.wire.home(), &self.wire.key()?)
    }

    pub async fn account(&self) -> Res<Account> {
        let me = self.ask(&functions::users::GetUsers { id: vec![enums::InputUser::UserSelf] }).await?;
        me.into_iter().next().and_then(account).ok_or_else(|| Error::Other("Telegram didn't say whose account this is. Try again.".into()))
    }

    /// Sends a code to the person's Telegram app (or by SMS). Returns what `sign_in` needs with it.
    pub async fn send_code(&self, phone: &str) -> Res<String> {
        let settings = types::CodeSettings {
            allow_flashcall: false, current_number: false, allow_app_hash: false, allow_missed_call: false, allow_firebase: false,
            unknown_number: false, logout_tokens: None, token: None, app_sandbox: None,
        };
        let r = functions::auth::SendCode { phone_number: phone.into(), api_id: self.api.id, api_hash: self.api.hash.clone(), settings: settings.into() };
        match self.ask_moving(&r).await? {
            enums::auth::SentCode::Code(c) => Ok(c.phone_code_hash),
            _ => Err(Error::Other("Telegram can't send a code to this number here. Sign in with the QR code instead.".into())),
        }
    }

    pub async fn sign_in(&self, phone: &str, sent: &str, code: &str) -> Res<SignIn> {
        let r = functions::auth::SignIn { phone_number: phone.into(), phone_code_hash: sent.into(), phone_code: Some(code.trim().into()), email_verification: None };
        self.signed(self.ask(&r).await).await
    }

    async fn signed(&self, r: Res<enums::auth::Authorization>) -> Res<SignIn> {
        match r {
            Ok(enums::auth::Authorization::Authorization(a)) => {
                account(a.user).map(SignIn::Done).ok_or_else(|| Error::Other("Telegram didn't say whose account this is. Try again.".into()))
            }
            Ok(_) => Err(Error::Other("There's no Telegram account with this number. Make one in the Telegram app first.".into())),
            Err(e) if e.is("SESSION_PASSWORD_NEEDED") => {
                let enums::account::Password::Password(p) = self.ask(&functions::account::GetPassword {}).await?;
                Ok(SignIn::Password { hint: p.hint.filter(|h| !h.is_empty()) })
            }
            Err(e) => Err(e),
        }
    }

    /// The two-step password. It never leaves the device: only a proof of knowing it is sent.
    pub async fn password(&self, password: &str) -> Res<SignIn> {
        let odd = || Error::Other("This account's password uses a method this app doesn't support yet.".into());
        // Asked for at the last moment: Telegram's side of the proof is only good for a short time.
        let enums::account::Password::Password(p) = self.ask(&functions::account::GetPassword {}).await?;
        let (Some(enums::PasswordKdfAlgo::Sha256Sha256Pbkdf2Hmacsha512iter100000Sha256ModPow(k)), Some(b), Some(srp_id)) = (p.current_algo, p.srp_b, p.srp_id) else { return Err(odd()) };
        let password = Zeroizing::new(password.to_string());
        // About a tenth of a second of work: not on the thread that also moves the bytes.
        let proof = tokio::task::spawn_blocking(move || {
            (b.len() <= 256 && grammers_crypto::two_factor_auth::check_p_and_g(&k.p, &k.g))
                .then(|| grammers_crypto::two_factor_auth::calculate_2fa(&k.salt1, &k.salt2, &k.p, &k.g, b, random::<256>().to_vec(), password.as_bytes()))
        });
        let (m1, a) = proof.await.ok().flatten().ok_or_else(odd)?;
        let r = functions::auth::CheckPassword { password: types::InputCheckPasswordSrp { srp_id, a: a.to_vec(), m1: m1.to_vec() }.into() };
        self.signed(self.ask(&r).await).await
    }

    pub async fn qr(&self) -> Res<Qr> {
        let r = functions::auth::ExportLoginToken { api_id: self.api.id, api_hash: self.api.hash.clone(), except_ids: vec![] };
        let mut got = self.ask(&r).await;
        // The code is asked for again and again while it's on screen: a connection that's gone for a moment doesn't end that.
        for rest in [2, 5] {
            if !matches!(got, Err(Error::Offline)) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(rest)).await;
            got = self.ask(&r).await;
        }
        if let Ok(enums::auth::LoginToken::MigrateTo(m)) = got {
            self.wire.set_home(m.dc_id).await;
            got = self.ask(&functions::auth::ImportLoginToken { token: m.token }).await;
        }
        match got {
            Ok(enums::auth::LoginToken::Token(t)) => Ok(Qr::Show { link: format!("tg://login?token={}", URL_SAFE_NO_PAD.encode(t.token)), expires: t.expires }),
            Ok(enums::auth::LoginToken::Success(s)) => self.signed(Ok(s.authorization)).await.map(Qr::Then),
            Ok(enums::auth::LoginToken::MigrateTo(_)) => Err(Error::Other("Telegram couldn't sign you in with that code. Try again.".into())),
            Err(e) => self.signed(Err(e)).await.map(Qr::Then),
        }
    }

    pub async fn log_out(&self) -> Res<()> {
        self.ask(&functions::auth::LogOut {}).await.map(drop)
    }

    // ---- where files are kept -----------------------------------------------------------------

    /// None: Saved Messages.
    pub fn use_channel(&self, c: Option<&Channel>) -> Res<()> {
        let bad = |_: std::num::ParseIntError| Error::Other("The saved channel isn't readable.".into());
        let ids = c.filter(|c| c.id != SAVED).map(|c| -> Res<(i64, i64)> { Ok((c.id.parse().map_err(bad)?, c.hash.parse().map_err(bad)?)) }).transpose()?;
        *lock(&self.channel) = ids;
        lock(&self.places).clear();
        Ok(())
    }

    /// Finds this app's private channel, or makes it. All chats are looked through first, and any doubt
    /// is an error: a second, empty channel would look like a lost library.
    pub async fn find_or_make_channel(&self) -> Res<Channel> {
        let title = match self.app {
            App::Nimbus => "Nimbus Cloud",
            App::Tv => "Nimbus TV",
        };
        let ours = |c: enums::Chat| match c {
            enums::Chat::Channel(c) if c.title == title && c.creator && c.broadcast => Some(Channel { id: c.id.to_string(), hash: c.access_hash?.to_string(), title: c.title }),
            _ => None,
        };
        let mut found = None;
        self.chats(|chats| {
            found = chats.into_iter().find_map(ours);
            found.is_some()
        }).await?;
        if let Some(c) = found {
            return Ok(c);
        }
        let about = format!("Private storage for {0}. Files here are managed by the app.", self.app.name());
        self.make_channel(title, about).await?.into_iter().find_map(ours).ok_or_else(|| Error::Other("Telegram didn't create the channel. Try again.".into()))
    }

    async fn make_channel(&self, title: &str, about: String) -> Res<Vec<enums::Chat>> {
        let made = self.ask(&functions::channels::CreateChannel { broadcast: true, megagroup: false, for_import: false, forum: false, title: title.into(), about, geo_point: None, address: None, ttl_period: None }).await?;
        Ok(chats_in(made))
    }

    /// Goes through everything in the person's list of chats, page by page, until `enough` has what it wants.
    async fn chats(&self, mut enough: impl FnMut(Vec<enums::Chat>) -> bool) -> Res<()> {
        self.dialogs(|_, chats, _| enough(chats)).await
    }
    async fn dialogs(&self, mut enough: impl FnMut(Vec<enums::Dialog>, Vec<enums::Chat>, Vec<enums::User>) -> bool) -> Res<()> {
        let mut r = functions::messages::GetDialogs { exclude_pinned: false, folder_id: None, offset_date: 0, offset_id: 0, offset_peer: enums::InputPeer::Empty, limit: 100, hash: 0 };
        let mut seen = HashSet::new();
        loop {
            let (dialogs, messages, chats, users, last) = match self.ask(&r).await? {
                enums::messages::Dialogs::Dialogs(d) => (d.dialogs, d.messages, d.chats, d.users, true),
                enums::messages::Dialogs::Slice(d) => (d.dialogs, d.messages, d.chats, d.users, false),
                enums::messages::Dialogs::NotModified(_) => return Err(unsure()),
            };
            let place = dialogs.iter().rev().find_map(|d| next_dialogs(d, &messages, &chats, &users));
            let new = dialogs.iter().filter(|d| seen.insert(chat_key(d))).count();
            let end = last || dialogs.is_empty();
            if enough(dialogs, chats, users) || end {
                return Ok(());
            }
            match place {
                Some((date, id, peer)) if new > 0 => (r.offset_date, r.offset_id, r.offset_peer, r.exclude_pinned) = (date, id, peer, true),
                _ => return Err(unsure()),
            }
        }
    }

    fn channel_of(&self, src: &str) -> Res<Option<(i64, i64)>> {
        match src {
            "main" => Ok(*lock(&self.channel)),
            "saved" => Ok(None),
            _ if ["chat:", "space:", "share:"].iter().any(|s| src.starts_with(s)) => Ok(match self.peer(src)? {
                enums::InputPeer::Channel(c) => Some((c.channel_id, c.access_hash)),
                _ => None,
            }),
            _ => Err(Error::Other(format!("Unknown storage: {src}"))),
        }
    }

    fn peer(&self, src: &str) -> Res<enums::InputPeer> {
        if let Some(chat) = src.strip_prefix("chat:") {
            return lock(&self.talks).get(chat).cloned().ok_or_else(|| Error::Other("That chat isn't there any more. Open the list of chats again.".into()));
        }
        if src.starts_with("space:") {
            return lock(&self.talks).get(src).cloned().ok_or_else(|| Error::Other("This space isn't available any more.".into()));
        }
        if src.starts_with("share:") {
            return lock(&self.talks).get(src).cloned().ok_or_else(|| Error::Other("This shared library isn't available any more.".into()));
        }
        if src.starts_with("party:") {
            return lock(&self.talks).get(src).cloned().ok_or_else(|| Error::Other("The watch party ended.".into()));
        }
        Ok(match self.channel_of(src)? {
            Some((channel_id, access_hash)) => types::InputPeerChannel { channel_id, access_hash }.into(),
            None => enums::InputPeer::PeerSelf,
        })
    }

    // ---- reading ------------------------------------------------------------------------------

    /// Every stored message, newest first. `progress` gets how many were looked at so far.
    pub async fn list(&self, progress: &(dyn Fn(usize) + Send + Sync)) -> Res<Vec<RawItem>> {
        let (mut out, mut seen) = (vec![], 0);
        let peer = self.peer("main")?;
        let mut r = functions::messages::GetHistory { peer, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 };
        while let Some(next) = self.page(self.ask(&r).await?, "main", r.offset_id, &mut out, &mut seen, progress)? {
            r.offset_id = next;
        }
        // Files the app saved to Saved Messages belong to the library too.
        if self.channel_of("main")?.is_some() {
            let mut r = functions::messages::Search {
                peer: enums::InputPeer::PeerSelf, q: META_TAG.into(), from_id: None, saved_peer_id: None, saved_reaction: None, top_msg_id: None,
                filter: enums::MessagesFilter::InputMessagesFilterEmpty, min_date: 0, max_date: 0, offset_id: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0,
            };
            while let Some(next) = self.page(self.ask(&r).await?, "saved", r.offset_id, &mut out, &mut seen, progress)? {
                r.offset_id = next;
            }
        }
        progress(seen);
        Ok(out)
    }

    /// Takes one page of messages; returns where the next one starts.
    fn page(&self, got: enums::messages::Messages, src: &str, before: i32, out: &mut Vec<RawItem>, seen: &mut usize, progress: &(dyn Fn(usize) + Send + Sync)) -> Res<Option<i32>> {
        let whole = matches!(got, enums::messages::Messages::Messages(_));
        let messages = messages_in(got)?;
        let oldest = messages.iter().map(enums::Message::id).min();
        *seen += messages.len();
        out.extend(messages.into_iter().filter_map(|m| self.raw(m, src)));
        progress(*seen);
        Ok(oldest.filter(|o| !whole && (before == 0 || *o < before) && *o > 1))
    }

    /// Remembers where the message's file is, and describes it.
    fn raw(&self, m: enums::Message, src: &str) -> Option<RawItem> {
        let (item, place) = to_raw(m, src)?;
        if let Some(p) = place {
            lock(&self.places).insert((item.src.clone(), item.id), p);
        }
        Some(item)
    }

    async fn fresh(&self, src: &str, id: i64) -> Res<RawItem> {
        self.fresh_many(src, &[id]).await?.pop().ok_or_else(|| Error::Other("This file no longer exists in Telegram.".into()))
    }

    /// Up to 100 stored messages as they are now, without the ones that are gone.
    pub async fn fresh_many(&self, src: &str, ids: &[i64]) -> Res<Vec<RawItem>> {
        let ids = ids.iter().filter_map(|i| Some(types::InputMessageId { id: i32::try_from(*i).ok()? }.into())).collect();
        let got = match self.channel_of(src)? {
            Some((channel_id, access_hash)) => self.ask(&functions::channels::GetMessages { channel: types::InputChannel { channel_id, access_hash }.into(), id: ids }).await?,
            None => self.ask(&functions::messages::GetMessages { id: ids }).await?,
        };
        Ok(messages_in(got)?.into_iter().filter_map(|m| self.raw(m, src)).collect())
    }

    /// Piece `index` (CHUNK bytes; fewer, or none, at the end) of a stored message's file.
    pub async fn read_chunk(&self, src: &str, id: i64, index: u64) -> Res<Vec<u8>> {
        self.read(src, id, index, |p| Some(p.file.clone())).await
    }

    /// The small picture Telegram has of a file.
    pub async fn thumbnail(&self, src: &str, id: i64) -> Res<Vec<u8>> {
        self.read(src, id, 0, |p| p.thumb.clone()).await
    }

    async fn read(&self, src: &str, id: i64, index: u64, which: fn(&Place) -> Option<enums::InputFileLocation>) -> Res<Vec<u8>> {
        let k = (src.to_string(), id);
        let offset = i64::try_from(index.saturating_mul(CHUNK as u64)).map_err(|_| Error::Other("That's past the end of the file.".into()))?;
        let mut again = false;
        loop {
            let known = lock(&self.places).get(&k).cloned();
            let place = match known {
                Some(p) => p,
                None => {
                    self.fresh(src, id).await?;
                    lock(&self.places).get(&k).cloned().ok_or_else(|| Error::Other("This message has no file.".into()))?
                }
            };
            let Some(location) = which(&place) else { return Ok(vec![]) };
            let r = functions::upload::GetFile { precise: false, cdn_supported: false, location, offset, limit: CHUNK as i32 };
            match self.at_file_server(place.server, &r).await {
                Ok(enums::upload::File::File(f)) => return Ok(f.bytes),
                Ok(_) => return Err(Error::Other("Telegram sent this file in a way the app can't read.".into())),
                // The link to the bytes has expired: get the message again, once.
                Err(Error::Telegram { name, .. }) if !again && name.starts_with("FILE_REFERENCE") => {
                    again = true;
                    lock(&self.places).remove(&k);
                }
                Err(e) => return Err(e),
            }
        }
    }

    async fn at_file_server<R: RemoteCall>(&self, mut server: i32, r: &R) -> Res<R::Return> {
        for _ in 0..3 {
            match self.at(server, r).await {
                Err(Error::Telegram { code: 303, value: Some(n), .. }) => server = n as i32,
                Err(e) if e.is("AUTH_KEY_UNREGISTERED") && server != self.wire.home() => self.introduce(server).await?,
                x => return x,
            }
        }
        Err(Error::Other("Telegram's file server didn't accept the sign-in. Try again.".into()))
    }

    /// Takes the sign-in along to another of Telegram's servers.
    async fn introduce(&self, server: i32) -> Res<()> {
        // Many pieces are read at once: only the first does this, the others wait for it.
        let mut known = self.known.lock().await;
        if known.contains(&server) {
            return Ok(());
        }
        let enums::auth::ExportedAuthorization::Authorization(a) = self.ask(&functions::auth::ExportAuthorization { dc_id: server }).await?;
        self.at(server, &functions::auth::ImportAuthorization { id: a.id, bytes: a.bytes }).await?;
        known.insert(server);
        Ok(())
    }

    // ---- storing ------------------------------------------------------------------------------

    /// Starts an upload. Keep the result to go on after a stop: Telegram holds sent parts for a while.
    pub fn begin_upload(size: u64) -> Upload {
        Upload { id: i64::from_le_bytes(random()), size, parts: size.div_ceil(CHUNK as u64).max(1) as i32 }
    }

    pub async fn upload_part(&self, u: &Upload, index: i32, bytes: &[u8]) -> Res<()> {
        let bytes = bytes.to_vec();
        let mut tries = 0;
        loop {
            let sent = if u.size > BIG_FILE {
                self.ask(&functions::upload::SaveBigFilePart { file_id: u.id, file_part: index, file_total_parts: u.parts, bytes: bytes.clone() }).await
            } else {
                self.ask(&functions::upload::SaveFilePart { file_id: u.id, file_part: index, bytes: bytes.clone() }).await
            };
            let e = match sent {
                Ok(true) => return Ok(()),
                Ok(false) => Error::Other("Telegram rejected a file part. Try again.".into()),
                Err(e) => e,
            };
            // Asking again won't change these answers.
            let final_answer = e.signed_out() || matches!(&e, Error::Telegram { code: 400, .. });
            tries += 1;
            if tries >= 5 || final_answer {
                return Err(e);
            }
            let wait = match e {
                Error::Telegram { value: Some(s), ref name, .. } if name.starts_with("FLOOD") => {
                    let s = u64::from(s).min(60);
                    crate::pace::asked_to_wait(s);
                    s
                }
                _ => tries,
            };
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
    }

    fn input_file(u: &Upload, name: &str) -> enums::InputFile {
        if u.size > BIG_FILE {
            types::InputFileBig { id: u.id, parts: u.parts, name: name.into() }.into()
        } else {
            types::InputFile { id: u.id, parts: u.parts, name: name.into(), md5_checksum: String::new() }.into()
        }
    }

    pub async fn finish_upload(&self, u: &Upload, f: &Stored) -> Res<RawItem> {
        self.finish_upload_in(u, f, "main").await
    }
    /// In a shared space it's posted without a sound for everyone in it.
    pub async fn finish_upload_in(&self, u: &Upload, f: &Stored, src: &str) -> Res<RawItem> {
        let thumb = match f.thumb.as_deref().filter(|t| !t.is_empty() && t.len() <= CHUNK) {
            Some(t) => {
                let small = Self::begin_upload(t.len() as u64);
                self.upload_part(&small, 0, t).await?;
                Some(Self::input_file(&small, "thumb.jpg"))
            }
            None => None,
        };
        let mut attributes: Vec<enums::DocumentAttribute> = vec![types::DocumentAttributeFilename { file_name: f.name.clone() }.into()];
        if let Some((w, h)) = f.picture {
            attributes.push(types::DocumentAttributeImageSize { w, h }.into());
        }
        if let Some((w, h, duration)) = f.video {
            attributes.push(types::DocumentAttributeVideo { round_message: false, supports_streaming: true, nosound: false, duration, w, h, preload_prefix_size: None, video_start_ts: None, video_codec: None }.into());
        }
        let media = types::InputMediaUploadedDocument {
            nosound_video: false,
            force_file: true, // the original file, not compressed again
            spoiler: false,
            file: Self::input_file(u, &f.name),
            thumb,
            mime_type: if f.mime.is_empty() { "application/octet-stream".into() } else { f.mime.clone() },
            attributes,
            stickers: None,
            video_cover: None,
            video_timestamp: None,
            ttl_seconds: None,
        };
        let r = functions::messages::SendMedia {
            silent: src != "main", background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false,
            peer: self.peer(src)?, reply_to: None, media: media.into(), message: meta::build_caption(self.app, &f.display_name, &f.meta), random_id: i64::from_le_bytes(random()),
            reply_markup: None, entities: None, schedule_date: None, schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None,
        };
        self.sent(self.ask(&r).await?, src).await
    }

    /// Reads back what was just stored.
    async fn sent(&self, u: enums::Updates, src: &str) -> Res<RawItem> {
        let list = match u {
            enums::Updates::Updates(u) => u.updates,
            enums::Updates::Combined(u) => u.updates,
            enums::Updates::UpdateShortSentMessage(m) => return self.fresh(src, m.id.into()).await,
            _ => vec![],
        };
        let message = list.into_iter().find_map(|u| match u {
            enums::Update::NewMessage(m) => Some(m.message),
            enums::Update::NewChannelMessage(m) => Some(m.message),
            _ => None,
        });
        message.and_then(|m| self.raw(m, src)).ok_or_else(|| Error::Other("Stored, but Telegram's answer couldn't be read. Refresh the library.".into()))
    }

    /// Stores details without a file: an empty folder, a vault's key and so on.
    pub async fn add_marker(&self, m: &Meta) -> Res<RawItem> {
        let r = functions::messages::SendMessage {
            no_webpage: true, silent: false, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false,
            peer: self.peer("main")?, reply_to: None, message: meta::build_caption(self.app, "", m), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None,
            schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None, rich_message: None,
        };
        self.sent(self.ask(&r).await?, "main").await
    }

    /// Stores the same file once more, without sending its bytes again. Its details are the other's until they're changed.
    pub async fn copy(&self, src: &str, id: i64) -> Res<RawItem> {
        let made = self.forward(self.peer(src)?, vec![id as i32], vec![i64::from_le_bytes(random())], self.peer(src)?, How { silent: true, words: true }).await?;
        self.sent(made, src).await
    }

    /// Telegram copies the messages itself.
    async fn forward(&self, from_peer: enums::InputPeer, id: Vec<i32>, random_id: Vec<i64>, to_peer: enums::InputPeer, how: How) -> Res<enums::Updates> {
        self.ask(&functions::messages::ForwardMessages {
            silent: how.silent, background: false, from_ephemeral: false, with_my_score: false, drop_author: true, drop_media_captions: !how.words, noforwards: false, allow_paid_floodskip: false,
            from_peer, id, random_id, to_peer, top_msg_id: None, reply_to: None, schedule_date: None, schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None,
            video_timestamp: None, allow_paid_stars: None, suggested_post: None,
        }).await
    }

    /// What follows `tag` in the app's own text note in Saved Messages.
    pub async fn note(&self, tag: &str) -> Res<Option<String>> {
        Ok(self.notes(tag).await?.into_iter().next().map(|n| n.1))
    }
    /// Every message that is one, the newest first: there may be an older one that couldn't be deleted.
    async fn notes(&self, tag: &str) -> Res<Vec<(i64, String)>> {
        let r = functions::messages::Search {
            peer: enums::InputPeer::PeerSelf, q: tag.into(), from_id: None, saved_peer_id: None, saved_reaction: None, top_msg_id: None,
            filter: enums::MessagesFilter::InputMessagesFilterEmpty, min_date: 0, max_date: 0, offset_id: 0, add_offset: 0, limit: 10, max_id: 0, min_id: 0, hash: 0,
        };
        let read = |m: enums::messages::Messages| -> Res<Vec<(i64, String)>> {
            Ok(messages_in(m)?.into_iter().filter_map(|m| match m {
                enums::Message::Message(m) if m.media.is_none() => m.message.rfind(tag).map(|i| (m.id.into(), m.message[i + tag.len()..].trim().to_string())),
                _ => None,
            }).collect())
        };
        let found = read(self.ask(&r).await?)?;
        if !found.is_empty() {
            return Ok(found);
        }
        // Telegram's search doesn't know the newest messages yet.
        read(self.ask(&functions::messages::GetHistory { peer: enums::InputPeer::PeerSelf, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 }).await?)
    }

    pub async fn update_meta(&self, src: &str, id: i64, name: &str, m: &Meta) -> Res<()> {
        self.write_caption(self.peer(src)?, id, name, m).await
    }
    async fn write_caption(&self, peer: enums::InputPeer, id: i64, name: &str, m: &Meta) -> Res<()> {
        let r = functions::messages::EditMessage {
            no_webpage: true, invert_media: false, peer, id: id as i32, message: Some(meta::build_caption(self.app, name, m)), media: None, reply_markup: None, entities: None,
            schedule_date: None, schedule_repeat_period: None, quick_reply_shortcut_id: None, rich_message: None,
        };
        match self.ask(&r).await {
            Err(e) if !e.is("MESSAGE_NOT_MODIFIED") => Err(e),
            _ => Ok(()),
        }
    }

    /// Deletes messages from Telegram for good.
    pub async fn remove(&self, src: &str, ids: &[i64]) -> Res<()> {
        let ids: Vec<i32> = ids.iter().map(|i| *i as i32).collect();
        for id in ids.chunks(100).map(<[i32]>::to_vec) {
            match self.channel_of(src)? {
                Some((channel_id, access_hash)) => self.ask(&functions::channels::DeleteMessages { channel: types::InputChannel { channel_id, access_hash }.into(), id: id.clone() }).await?,
                None => self.ask(&functions::messages::DeleteMessages { revoke: true, id: id.clone() }).await?,
            };
            let mut places = lock(&self.places);
            for i in id {
                places.remove(&(src.to_string(), i.into()));
            }
        }
        Ok(())
    }
}

/// `words`: with what's written there, which for stored files is Nimbus's details.
struct How {
    silent: bool,
    words: bool,
}

fn chats_in(u: enums::Updates) -> Vec<enums::Chat> {
    match u {
        enums::Updates::Updates(u) => u.chats,
        enums::Updates::Combined(u) => u.chats,
        _ => vec![],
    }
}

fn unsure() -> Error {
    Error::Other("Couldn't look through all your chats. Try again.".into())
}

fn chat_key(d: &enums::Dialog) -> (u8, i64) {
    match d {
        enums::Dialog::Dialog(types::Dialog { peer, .. }) => match peer {
            enums::Peer::User(p) => (0, p.user_id),
            enums::Peer::Chat(p) => (1, p.chat_id),
            enums::Peer::Channel(p) => (2, p.channel_id),
        },
        _ => (3, 0),
    }
}

fn account(u: enums::User) -> Option<Account> {
    let enums::User::User(u) = u else { return None };
    let text = |s: Option<String>| s.filter(|s| !s.is_empty());
    let name = [text(u.first_name), text(u.last_name)].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let username = text(u.username);
    let name = text(Some(name)).or_else(|| username.clone()).unwrap_or_else(|| "Telegram user".into());
    Some(Account { id: u.id.to_string(), name, username, phone: text(u.phone) })
}

fn messages_in(m: enums::messages::Messages) -> Res<Vec<enums::Message>> {
    Ok(match m {
        enums::messages::Messages::Messages(m) => m.messages,
        enums::messages::Messages::Slice(m) => m.messages,
        enums::messages::Messages::ChannelMessages(m) => m.messages,
        enums::messages::Messages::NotModified(_) => return Err(Error::Other("Telegram's answer couldn't be read. Try again.".into())),
    })
}

/// Where the page after this chat starts: its last message's date and number, and the chat.
fn next_dialogs(d: &enums::Dialog, messages: &[enums::Message], chats: &[enums::Chat], users: &[enums::User]) -> Option<(i32, i32, enums::InputPeer)> {
    let enums::Dialog::Dialog(d) = d else { return None };
    let date = messages.iter().find_map(|m| match m {
        enums::Message::Message(m) if m.id == d.top_message && m.peer_id == d.peer => Some(m.date),
        enums::Message::Service(m) if m.id == d.top_message && m.peer_id == d.peer => Some(m.date),
        _ => None,
    })?;
    let peer = match &d.peer {
        enums::Peer::User(p) => users.iter().find_map(|u| match u {
            enums::User::User(u) if u.id == p.user_id => Some(types::InputPeerUser { user_id: u.id, access_hash: u.access_hash? }.into()),
            _ => None,
        })?,
        enums::Peer::Chat(p) => types::InputPeerChat { chat_id: p.chat_id }.into(),
        enums::Peer::Channel(p) => chats.iter().find_map(|c| match c {
            enums::Chat::Channel(c) if c.id == p.channel_id => Some(types::InputPeerChannel { channel_id: c.id, access_hash: c.access_hash? }.into()),
            enums::Chat::ChannelForbidden(c) if c.id == p.channel_id => Some(types::InputPeerChannel { channel_id: c.id, access_hash: c.access_hash }.into()),
            _ => None,
        })?,
    };
    Some((date, d.top_message, peer))
}

/// A picture size's name, width, height and bytes; None for ones without a real file behind them.
fn picture(s: &enums::PhotoSize) -> Option<(&str, i32, i32, i32)> {
    match s {
        enums::PhotoSize::Size(s) => Some((&s.r#type, s.w, s.h, s.size)),
        enums::PhotoSize::Progressive(s) => Some((&s.r#type, s.w, s.h, s.sizes.iter().copied().max().unwrap_or(0))),
        _ => None,
    }
}

fn to_raw(m: enums::Message, src: &str) -> Option<(RawItem, Option<Place>)> {
    let enums::Message::Message(m) = m else { return None };
    let meta = meta::parse_caption(&m.message);
    let id = i64::from(m.id);
    let item = RawItem { src: src.into(), id, date: i64::from(m.date) * 1000, name: String::new(), size: 0, mime: String::new(), meta, has_thumb: false, media: None, folder_marker: false, raw: None };
    match m.media {
        Some(enums::MessageMedia::Document(types::MessageMediaDocument { document: Some(enums::Document::Document(d)), .. })) => {
            let mime = if d.mime_type.is_empty() { "application/octet-stream".into() } else { d.mime_type };
            let (mut name, mut size, mut video) = (None, None, None);
            for a in d.attributes {
                match a {
                    enums::DocumentAttribute::Filename(f) => name = name.or(Some(f.file_name)),
                    enums::DocumentAttribute::ImageSize(i) => size = size.or(Some(json!({ "w": i.w, "h": i.h }))),
                    enums::DocumentAttribute::Video(v) => video = video.or(Some(json!({ "w": v.w, "h": v.h, "dur": (v.duration + 0.5).floor() as i64 }))),
                    _ => {}
                }
            }
            let ext = match mime.split('/').nth(1) {
                Some("jpeg") => ".jpg", Some("mpeg") => ".mp3", Some("mp4") => ".mp4", Some("pdf") => ".pdf", Some("zip") => ".zip", Some("png") => ".png",
                _ => "",
            };
            let thumbs = d.thumbs.unwrap_or_default();
            let best = thumbs.iter().filter_map(picture).max_by_key(|p| p.1).map(|p| p.0.to_string());
            let at = |thumb_size: String| -> enums::InputFileLocation { types::InputDocumentFileLocation { id: d.id, access_hash: d.access_hash, file_reference: d.file_reference.clone(), thumb_size }.into() };
            let place = Place { server: d.dc_id, file: at(String::new()), thumb: best.clone().map(at) };
            let name = name.filter(|n| !n.is_empty()).unwrap_or_else(|| format!("file_{id}{ext}"));
            Some((RawItem { name, size: d.size, mime, has_thumb: best.is_some(), media: video.or(size), ..item }, Some(place)))
        }
        Some(enums::MessageMedia::Photo(types::MessageMediaPhoto { photo: Some(enums::Photo::Photo(p)), .. })) => {
            let sizes: Vec<_> = p.sizes.iter().filter_map(picture).collect();
            let largest = sizes.iter().max_by_key(|s| i64::from(s.1) * i64::from(s.2));
            let small = sizes.iter().find(|s| s.0 == "m").or(sizes.first());
            let at = |s: &(&str, i32, i32, i32)| -> enums::InputFileLocation { types::InputPhotoFileLocation { id: p.id, access_hash: p.access_hash, file_reference: p.file_reference.clone(), thumb_size: s.0.into() }.into() };
            let place = largest.map(|l| Place { server: p.dc_id, file: at(l), thumb: small.map(at) });
            let media: Option<Value> = largest.map(|l| json!({ "w": l.1, "h": l.2 }));
            let size = sizes.iter().map(|s| i64::from(s.3)).max().unwrap_or(0);
            Some((RawItem { name: format!("photo_{id}.jpg"), size, mime: "image/jpeg".into(), has_thumb: true, media, ..item }, place))
        }
        None => {
            let k = item.meta.as_ref()?.get("k")?.as_str()?;
            let ours = ["folder", "vault", "prefs", "links", "profiles", "mylist", "share", "about"].contains(&k);
            ours.then(|| (RawItem { folder_marker: true, ..item }, None))
        }
        _ => None,
    }
}

/// Asks Telegram for nothing but a sign of life; needs no account. For tests and connection checks.
pub async fn reach(saved: SessionData) -> Res<()> {
    let session = Arc::new(MemorySession::from(saved));
    let SenderPool { runner, handle, .. } = SenderPool::new(session.clone(), 0);
    let run = tokio::spawn(runner.run());
    let net = Net { session, handle };
    let r = net.send(net.home(), functions::Ping { ping_id: 1 }.to_bytes()).await.and_then(|b| {
        enums::Pong::deserialize(&mut Cursor::from_slice(&b)).map(drop).map_err(|_| Error::Offline)
    });
    run.abort();
    // Any answer from Telegram means it was reached, also "that's not a real app number".
    r.or_else(|e| if matches!(e, Error::Telegram { .. }) { Ok(()) } else { Err(e) })
}

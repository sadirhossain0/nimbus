//! A made-up account on a stand-in Telegram inside the app, for tests and screenshots of the real screens.
//! Everything above `Wire` is the real code. Any phone number; the code is 12345.
use crate::client::Client;
use crate::config::App;
use crate::telegram::{Api, Channel, Error, Later, Telegram, Wire};
use grammers_tl_types::{enums, functions as f, types, Cursor, Deserializable, Identifiable, RemoteCall, Serializable};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

mod bots;

const CHANNEL: i64 = 7;
/// Where the second account keeps a copy, once it's made.
const COPY: i64 = 8;
const ME: i64 = 42;
/// The other account of the same person.
const OTHER: i64 = 43;

#[derive(Default, Clone)]
struct Stored {
    gone: bool,
    caption: String,
    name: String,
    mime: String,
    bytes: Vec<u8>,
    picture: Option<std::borrow::Cow<'static, [u8]>>,
    seconds: Option<f64>,
    /// A photo's width and height.
    size: Option<(i32, i32)>,
    /// The file's own number, which its copies have too.
    doc: i64,
    /// In a group with topics, the one it's in.
    topic: Option<i32>,
    /// In a shared space, who sent it, and whether that's so long ago that Telegram doesn't let them change its words any more.
    by: i64,
    late: bool,
    /// Written into a watch party just now: these come with the real time.
    when: i32,
}

/// The group behind a shared space, or a channel only its owner writes in.
struct Group {
    wide: bool,
    title: String,
    owner: i64,
    open: bool,
    members: Vec<i64>,
    /// 0: long ago.
    made: i32,
}
const GROUP: i64 = 3000;
const PEOPLE: [(i64, &str); 4] = [(OTHER, "Second Account"), (105, "Alex Morgan"), (201, "Maya Chen"), (202, "Priya Nair")];
fn person(id: i64) -> enums::User {
    PEOPLE.iter().find(|p| p.0 == id && id != OTHER).map_or_else(|| user(id), |p| talk_user(p.0, p.1, false))
}

#[derive(Default)]
struct Server {
    messages: Vec<Stored>,
    /// The copy on the second account, with its name.
    copy: Option<(String, Vec<Stored>)>,
    /// Saved Messages, and what's in each of the chats.
    talks: HashMap<i64, Vec<Stored>>,
    docs: i64,
    /// How many there were at first: later ones are newer, and the dates of these don't move.
    first: i32,
    /// When the last of those was stored; 0: always the same moment.
    today: i32,
    parts: HashMap<(i64, i32), Vec<u8>>,
    /// Photos made ready to be sent, and the names of the album channels.
    photos: HashMap<i64, Stored>,
    albums: HashMap<i64, String>,
    groups: std::collections::BTreeMap<i64, Group>,
    /// The message pinned in the channel, and the bots that may post there.
    pin: i32,
    admins: Vec<i64>,
}

/// What the bot told people, for tests.
pub static SAID: Mutex<Vec<String>> = Mutex::new(vec![]);
const ALBUM: i64 = 2000;

/// One account on the server.
struct Demo(Arc<Mutex<Server>>, i64);

/// Takes the connection away, for tests.
pub static AWAY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn no(code: i32, name: &str) -> Error {
    Error::Telegram { code, name: name.into(), value: None }
}
fn read<R: Deserializable>(b: &[u8]) -> Result<R, Error> {
    R::deserialize(&mut Cursor::from_slice(b)).map_err(|_| no(400, "INPUT_REQUEST_INVALID"))
}
fn answer<R: RemoteCall>(v: R::Return) -> Result<Vec<u8>, Error>
where
    R::Return: Serializable,
{
    Ok(v.to_bytes())
}
/// Something with dozens of optional fields, written as the bytes Telegram sends.
fn built<T: Deserializable>(parts: &[Vec<u8>]) -> T {
    T::from_bytes(&parts.concat()).expect("the demo account is broken")
}
fn text(s: &str) -> Vec<u8> {
    s.to_string().to_bytes()
}

fn user(id: i64) -> enums::User {
    built(&[types::User::CONSTRUCTOR_ID.to_bytes(), 0b0111i32.to_bytes(), 0i32.to_bytes(), id.to_bytes(), 1i64.to_bytes(), text(if id == ME { "Demo" } else { "Second" }), text("Account")])
}
/// A private channel as one of the accounts sees it: its own, or one it may post in.
fn channel(id: i64, title: &str, own: bool) -> enums::Chat {
    let rights = types::ChatAdminRights {
        change_info: false, post_messages: true, edit_messages: false, delete_messages: false, ban_users: false, invite_users: false, pin_messages: false, add_admins: false, anonymous: false,
        manage_call: false, other: false, manage_topics: false, post_stories: false, edit_stories: false, delete_stories: false, manage_direct_messages: false, manage_ranks: false,
        manage_linked_peers: false, manage_welcome_messages: false,
    };
    let flags = 1 << 5 | 1 << 13 | if own { 1 } else { 1 << 14 };
    let photo: enums::ChatPhoto = enums::ChatPhoto::Empty;
    let rights: enums::ChatAdminRights = rights.into();
    built(&[types::Channel::CONSTRUCTOR_ID.to_bytes(), i32::to_bytes(&flags), 0i32.to_bytes(), id.to_bytes(), 1i64.to_bytes(), text(title), photo.to_bytes(), 0i32.to_bytes(), if own { vec![] } else { rights.to_bytes() }])
}
fn updates(updates: Vec<enums::Update>, chats: Vec<enums::Chat>) -> enums::Updates {
    types::Updates { updates, users: vec![], chats, date: 0, seq: 0 }.into()
}
fn place(p: &enums::InputPeer) -> i64 {
    match p {
        enums::InputPeer::Channel(c) => c.channel_id,
        enums::InputPeer::User(u) => u.user_id,
        enums::InputPeer::PeerSelf => ME,
        _ => CHANNEL,
    }
}
/// The chats: a number, a name, and what it is.
/// The last is there for Nimbus TV: what the other app stored.
const TALKS: [(i64, &str, &str); 8] = [
    (102, "Night photos", "channel"), (103, "Film club", "group"), (104, "Street recordings", "forum"), (105, "Alex Morgan", "user"), (106, "Members only", "closed"), (107, "Work notes", "mine"), (108, "Print helper", "bot"), (NIMBUS, "Nimbus Cloud", "mine"),
];
pub const NIMBUS: i64 = 109;
/// Somebody shares this with whoever has the link t.me/+samlibrary.
pub const SHARED: i64 = GROUP + 5;
const TOPICS: [(i32, &str); 3] = [(10, "Rain"), (20, "Trains"), (1, "General")];
fn talk_user(id: i64, name: &str, bot: bool) -> enums::User {
    let (first, last) = name.split_once(' ').unwrap_or((name, ""));
    let flags = 0b0111i32 | if bot { 1 << 14 } else { 0 };
    built(&[types::User::CONSTRUCTOR_ID.to_bytes(), flags.to_bytes(), 0i32.to_bytes(), id.to_bytes(), 1i64.to_bytes(), text(first), text(last), if bot { 1i32.to_bytes() } else { vec![] }])
}
fn talk_chat(id: i64, title: &str, what: &str) -> enums::Chat {
    let flags = 1 << 13 | match what { "group" => 1 << 8, "forum" => 1 << 8 | 1 << 30, "mine" => 1 << 5 | 1, _ => 1 << 5 };
    let photo: enums::ChatPhoto = enums::ChatPhoto::Empty;
    built(&[types::Channel::CONSTRUCTOR_ID.to_bytes(), i32::to_bytes(&flags), 0i32.to_bytes(), id.to_bytes(), 1i64.to_bytes(), text(title), photo.to_bytes(), 0i32.to_bytes()])
}
fn moment() -> i32 {
    chrono::Utc::now().timestamp() as i32
}
fn quiet() -> enums::PeerNotifySettings {
    types::PeerNotifySettings {
        show_previews: None, silent: None, mute_until: None, ios_sound: None, android_sound: None, other_sound: None, stories_muted: None, stories_hide_sender: None, stories_ios_sound: None,
        stories_android_sound: None, stories_other_sound: None,
    }.into()
}
fn place_of(c: &enums::InputChannel) -> i64 {
    if let enums::InputChannel::Channel(c) = c { c.channel_id } else { CHANNEL }
}

impl Server {
    fn group(&self, at: i64) -> Option<&Group> {
        self.groups.get(&at)
    }
    fn group_chat(&self, who: i64, id: i64) -> Option<enums::Chat> {
        let g = self.group(id)?;
        let not = !g.open;
        let rights: enums::ChatBannedRights = types::ChatBannedRights {
            view_messages: false, send_messages: not, send_media: not, send_stickers: not, send_gifs: not, send_games: not, send_inline: not, embed_links: false, send_polls: not, change_info: true, invite_users: false,
            pin_messages: true, manage_topics: false, send_photos: not, send_videos: not, send_roundvideos: not, send_audios: not, send_voices: not, send_docs: not, send_plain: not, edit_rank: false,
            send_reactions: false, manage_linked_peers: false, until_date: 0,
        }.into();
        let flags = if g.wide { 1 << 5 } else { 1 << 8 } | 1 << 13 | 1 << 18 | i32::from(g.owner == who) | i32::from(!g.members.contains(&who)) << 2;
        let photo: enums::ChatPhoto = enums::ChatPhoto::Empty;
        Some(built(&[types::Channel::CONSTRUCTOR_ID.to_bytes(), i32::to_bytes(&flags), 0i32.to_bytes(), id.to_bytes(), 1i64.to_bytes(), text(&g.title), photo.to_bytes(), g.made.to_bytes(), rights.to_bytes()]))
    }
    /// A group's own number is in its invite link.
    fn invited(&self, hash: &str) -> Result<i64, Error> {
        let id = if hash == "recipes" { Some(GROUP + 3) } else if hash == "samlibrary" { Some(SHARED) } else { hash.strip_prefix("space").and_then(|n| n.parse().ok()) };
        id.filter(|i| self.groups.contains_key(i)).ok_or_else(|| no(400, "INVITE_HASH_EXPIRED"))
    }
    /// Telegram's own rules for a group: who may be in it, post in it, and change or delete what's there.
    fn may_post(&self, who: i64, at: i64) -> Result<(), Error> {
        self.in_group(who, at)?;
        if self.group(at).is_some_and(|g| !g.open && g.owner != who) { Err(no(403, "CHAT_SEND_MEDIA_FORBIDDEN")) } else { Ok(()) }
    }
    fn in_group(&self, who: i64, at: i64) -> Result<(), Error> {
        if at > GROUP && !self.group(at).is_some_and(|g| g.members.contains(&who)) { Err(no(400, "CHANNEL_PRIVATE")) } else { Ok(()) }
    }
    fn may_delete(&self, who: i64, at: i64, id: i32) -> Result<(), Error> {
        self.in_group(who, at)?;
        let by = self.list(at)?.get((id as usize).wrapping_sub(1)).map(|m| m.by);
        if self.group(at).is_some_and(|g| g.owner != who && by != Some(who)) { Err(no(403, "MESSAGE_DELETE_FORBIDDEN")) } else { Ok(()) }
    }

    fn list(&self, at: i64) -> Result<&Vec<Stored>, Error> {
        if at == COPY { self.copy.as_ref().map(|c| &c.1).ok_or_else(|| no(400, "CHANNEL_INVALID")) } else { Ok(self.talks.get(&at).unwrap_or(&self.messages)) }
    }
    fn list_mut(&mut self, at: i64) -> Result<&mut Vec<Stored>, Error> {
        if at == COPY { self.copy.as_mut().map(|c| &mut c.1).ok_or_else(|| no(400, "CHANNEL_INVALID")) } else { Ok(self.talks.get_mut(&at).unwrap_or(&mut self.messages)) }
    }

    /// What a bot reads in the channel.
    fn pinned(&self) -> Option<String> {
        self.messages.get((self.pin as usize).wrapping_sub(1)).filter(|m| !m.gone).map(|m| m.caption.clone())
    }
    fn ready(&mut self, p: &types::InputMediaPhoto) -> Result<Stored, Error> {
        let enums::InputPhoto::Photo(p) = &p.id else { return Err(no(400, "PHOTO_INVALID")) };
        self.photos.remove(&p.id).ok_or_else(|| no(400, "PHOTO_INVALID"))
    }
    /// An uploaded file, put together from its parts.
    fn whole(&mut self, id: i64, parts: i32) -> Result<Vec<u8>, Error> {
        if let Some(i) = (0..parts).find(|i| !self.parts.contains_key(&(id, *i))) {
            return Err(Error::MissingPart(i as u32));
        }
        Ok((0..parts).filter_map(|i| self.parts.remove(&(id, i))).flatten().collect())
    }

    fn message(&self, at: i64, id: i32) -> enums::Message {
        let peer: enums::Peer = types::PeerChannel { channel_id: at }.into();
        let Some(s) = self.list(at).ok().and_then(|l| l.get((id as usize).wrapping_sub(1))).filter(|s| !s.gone) else {
            return types::MessageEmpty { id, peer_id: Some(peer) }.into();
        };
        let media = (!s.name.is_empty()).then(|| -> enums::MessageMedia {
            let mut attributes = vec![types::DocumentAttributeFilename { file_name: s.name.clone() }.into()];
            if let Some(duration) = s.seconds {
                attributes.push(types::DocumentAttributeVideo { round_message: false, supports_streaming: true, nosound: false, duration, w: s.size.map_or(640, |z| z.0), h: s.size.map_or(480, |z| z.1), preload_prefix_size: None, video_start_ts: None, video_codec: None }.into());
            }
            if let (Some((w, h)), None) = (s.size, s.seconds) {
                attributes.push(types::DocumentAttributeImageSize { w, h }.into());
            }
            let small = s.picture.as_ref().map(|p| vec![types::PhotoSize { r#type: "m".into(), w: 320, h: 240, size: p.len() as i32 }.into()]);
            let document = types::Document {
                id: s.doc, access_hash: 1, file_reference: vec![1], date: 0, mime_type: s.mime.clone(), size: s.bytes.len() as i64, thumbs: small, video_thumbs: None, dc_id: 2,
                attributes,
            };
            types::MessageMediaDocument {
                nopremium: false, spoiler: false, video: false, round: false, voice: false, document: Some(document.into()), alt_documents: None, video_cover: None, video_timestamp: None, ttl_seconds: None,
            }.into()
        });
        let answers = s.topic.map(|t| -> enums::MessageReplyHeader {
            types::MessageReplyHeader {
                reply_to_scheduled: false, forum_topic: true, quote: false, reply_to_ephemeral: false, reply_to_msg_id: Some(t), reply_to_peer_id: None, reply_from: None, reply_media: None, reply_to_top_id: None,
                quote_text: None, quote_entities: None, quote_offset: None, todo_item_id: None, poll_option: None, quote_rich: None,
            }.into()
        });
        let from: Option<enums::Peer> = (s.by != 0).then(|| types::PeerUser { user_id: s.by }.into());
        let date = if s.when > 0 { s.when } else if self.group(at).is_some() { if id > 12 { 1_798_000_000 + id * 60 } else { 1_797_600_000 + id * 30_000 } } else if self.talks.contains_key(&at) { 1_797_000_000 + id * 4_000 } else if id > self.first { self.newest() + (id - self.first) * 60 } else { self.newest() - (self.first - id) * 40_000 };
        built(&[
            types::Message::CONSTRUCTOR_ID.to_bytes(), (i32::from(media.is_some()) << 9 | i32::from(answers.is_some()) << 3 | i32::from(s.by != 0) << 8 | i32::from(s.by == ME) << 1).to_bytes(), 0i32.to_bytes(), id.to_bytes(),
            from.map(|p| p.to_bytes()).unwrap_or_default(), peer.to_bytes(),
            answers.map(|a| a.to_bytes()).unwrap_or_default(), date.to_bytes(), text(&s.caption),
            media.map(|m| m.to_bytes()).unwrap_or_default(),
        ])
    }

    /// When the newest file there from the start was stored.
    fn newest(&self) -> i32 {
        if self.today == 0 { 1_798_000_000 } else { self.today }
    }

    /// A page of what fits, newest first.
    fn found(&self, at: i64, before: i32, after: i32, limit: i32, fits: impl Fn(&Stored) -> bool) -> Result<enums::messages::Messages, Error> {
        let list = self.list(at)?;
        let all: Vec<i32> = (1..=list.len() as i32).rev().filter(|i| !list[*i as usize - 1].gone && fits(&list[*i as usize - 1])).collect();
        let some = all.iter().filter(|i| (before == 0 || **i < before) && **i > after).take(limit.clamp(1, 100) as usize).map(|i| self.message(at, *i)).collect();
        let enums::messages::Messages::Slice(mut p) = self.page(some) else { return Err(no(500, "INTERNAL")) };
        p.count = all.len() as i32;
        if self.group(at).is_some() {
            p.users = [ME, 105, 201, 202].map(person).to_vec();
        }
        Ok(p.into())
    }

    fn page(&self, messages: Vec<enums::Message>) -> enums::messages::Messages {
        types::messages::MessagesSlice { inexact: false, count: self.messages.len() as i32, next_rate: None, offset_id_offset: None, search_flood: None, messages, topics: vec![], chats: vec![], users: vec![] }.into()
    }

    fn just_stored(&mut self, at: i64, mut s: Stored) -> Result<enums::Updates, Error> {
        if s.doc == 0 {
            self.docs += 1;
            s.doc = self.docs;
        }
        // Only the account that's signed in sends anything here.
        (s.by, s.late) = (if at > GROUP { ME } else { 0 }, false);
        let list = self.list_mut(at)?;
        list.push(s);
        let id = list.len() as i32;
        Ok(updates(vec![types::UpdateNewChannelMessage { message: self.message(at, id), pts: 0, pts_count: 0 }.into()], vec![]))
    }

    fn at(&mut self, at: i64, id: i32) -> Result<&mut Stored, Error> {
        self.list_mut(at)?.get_mut((id as usize).wrapping_sub(1)).filter(|m| !m.gone).ok_or_else(|| no(400, "MESSAGE_ID_INVALID"))
    }

    fn answer(&mut self, who: i64, id: u32, b: &[u8]) -> Result<Vec<u8>, Error> {
        match id {
            f::auth::SendCode::CONSTRUCTOR_ID => {
                answer::<f::auth::SendCode>(types::auth::SentCode { r#type: types::auth::SentCodeTypeApp { length: 5 }.into(), phone_code_hash: "demo".into(), next_type: None, timeout: None }.into())
            }
            f::auth::SignIn::CONSTRUCTOR_ID => {
                if read::<f::auth::SignIn>(b)?.phone_code.as_deref() != Some("12345") {
                    return Err(no(400, "PHONE_CODE_INVALID"));
                }
                answer::<f::auth::SignIn>(types::auth::Authorization { setup_password_required: false, otherwise_relogin_days: None, tmp_sessions: None, future_auth_token: None, user: user(who) }.into())
            }
            f::auth::ExportLoginToken::CONSTRUCTOR_ID => answer::<f::auth::ExportLoginToken>(types::auth::LoginToken { expires: i32::MAX, token: b"demo".to_vec() }.into()),
            f::auth::LogOut::CONSTRUCTOR_ID => answer::<f::auth::LogOut>(types::auth::LoggedOut { future_auth_token: None }.into()),
            f::users::GetUsers::CONSTRUCTOR_ID => answer::<f::users::GetUsers>(vec![user(who)]),
            f::messages::GetHistory::CONSTRUCTOR_ID => {
                let r: f::messages::GetHistory = read(b)?;
                self.in_group(who, place(&r.peer))?;
                answer::<f::messages::GetHistory>(self.found(place(&r.peer), r.offset_id, r.min_id, r.limit, |_| true)?)
            }
            f::messages::Search::CONSTRUCTOR_ID => {
                let r: f::messages::Search = read(b)?;
                let words = r.q.to_lowercase();
                let kind = |m: &str| match r.filter {
                    enums::MessagesFilter::InputMessagesFilterVideo => m.starts_with("video/"),
                    enums::MessagesFilter::InputMessagesFilterPhotos => m.starts_with("image/"),
                    enums::MessagesFilter::InputMessagesFilterMusic => m.starts_with("audio/"),
                    enums::MessagesFilter::InputMessagesFilterDocument => !m.is_empty() && !m.starts_with("image/"),
                    _ => true,
                };
                let fits = |s: &Stored| kind(&s.mime) && format!("{} {}", s.name, s.caption).to_lowercase().contains(&words) && r.top_msg_id.is_none_or(|t| s.topic == Some(t));
                answer::<f::messages::Search>(self.found(place(&r.peer), r.offset_id, r.min_id, r.limit, fits)?)
            }
            f::messages::GetReplies::CONSTRUCTOR_ID => {
                let r: f::messages::GetReplies = read(b)?;
                answer::<f::messages::GetReplies>(self.found(place(&r.peer), r.offset_id, r.min_id, r.limit, |s| s.topic == Some(r.msg_id))?)
            }
            f::messages::GetForumTopics::CONSTRUCTOR_ID => {
                let topics: Vec<enums::ForumTopic> = TOPICS.iter().map(|(id, title)| types::ForumTopic {
                    my: false, closed: false, pinned: false, short: false, hidden: false, title_missing: false, id: *id, date: 0, peer: types::PeerChannel { channel_id: 104 }.into(), title: title.to_string(), icon_color: 0,
                    icon_emoji_id: None, top_message: 1, read_inbox_max_id: 0, read_outbox_max_id: 0, unread_count: 0, unread_mentions_count: 0, unread_reactions_count: 0, unread_poll_votes_count: 0,
                    from_id: types::PeerUser { user_id: ME }.into(), notify_settings: quiet(), draft: None,
                }.into()).collect();
                answer::<f::messages::GetForumTopics>(types::messages::ForumTopics { order_by_create_date: false, count: topics.len() as i32, topics, messages: vec![], chats: vec![], users: vec![], pts: 0 }.into())
            }
            f::upload::GetFile::CONSTRUCTOR_ID => {
                let r: f::upload::GetFile = read(b)?;
                let enums::InputFileLocation::InputDocumentFileLocation(l) = r.location else { return Err(no(400, "LOCATION_INVALID")) };
                let all = self.messages.iter().chain(self.copy.iter().flat_map(|c| &c.1)).chain(self.talks.values().flatten());
                let m = all.into_iter().find(|m| m.doc == l.id && !m.gone).ok_or_else(|| no(400, "LOCATION_INVALID"))?;
                let all = if l.thumb_size.is_empty() { &m.bytes[..] } else { m.picture.as_deref().unwrap_or_default() };
                let from = (r.offset as usize).min(all.len());
                let bytes = all[from..(from + r.limit as usize).min(all.len())].to_vec();
                answer::<f::upload::GetFile>(types::upload::File { r#type: enums::storage::FileType::FileUnknown, mtime: 0, bytes }.into())
            }
            f::upload::SaveFilePart::CONSTRUCTOR_ID => {
                let r: f::upload::SaveFilePart = read(b)?;
                self.parts.insert((r.file_id, r.file_part), r.bytes);
                answer::<f::upload::SaveFilePart>(true)
            }
            f::upload::SaveBigFilePart::CONSTRUCTOR_ID => {
                let r: f::upload::SaveBigFilePart = read(b)?;
                self.parts.insert((r.file_id, r.file_part), r.bytes);
                answer::<f::upload::SaveBigFilePart>(true)
            }
            f::messages::SendMedia::CONSTRUCTOR_ID => {
                let r: f::messages::SendMedia = read(b)?;
                self.may_post(who, place(&r.peer))?;
                // Something that's in Telegram already, once more.
                if let enums::InputMedia::Document(d) = &r.media {
                    let enums::InputDocument::Document(d) = &d.id else { return Err(no(400, "MEDIA_INVALID")) };
                    let same = self.messages.iter().chain(self.talks.values().flatten()).find(|m| m.doc == d.id && !m.gone).cloned().ok_or_else(|| no(400, "MEDIA_INVALID"))?;
                    return answer::<f::messages::SendMedia>(self.just_stored(place(&r.peer), Stored { caption: r.message, ..same })?);
                }
                if let enums::InputMedia::Photo(p) = &r.media {
                    let s = self.ready(p)?;
                    return answer::<f::messages::SendMedia>(self.just_stored(place(&r.peer), s)?);
                }
                let enums::InputMedia::UploadedDocument(d) = r.media else { return Err(no(400, "MEDIA_INVALID")) };
                let (id, parts, name) = match d.file {
                    enums::InputFile::File(x) => (x.id, x.parts, x.name),
                    enums::InputFile::Big(x) => (x.id, x.parts, x.name),
                    enums::InputFile::StoryDocument(_) => return Err(no(400, "MEDIA_INVALID")),
                };
                let picture = d.thumb.and_then(|t| if let enums::InputFile::File(t) = t { self.parts.remove(&(t.id, 0)) } else { None }).map(Into::into);
                let seconds = d.attributes.iter().find_map(|a| if let enums::DocumentAttribute::Video(v) = a { Some(v.duration) } else { None });
                let size = d.attributes.iter().find_map(|a| if let enums::DocumentAttribute::ImageSize(i) = a { Some((i.w, i.h)) } else { None });
                let bytes = self.whole(id, parts)?;
                answer::<f::messages::SendMedia>(self.just_stored(place(&r.peer), Stored { caption: r.message, name, mime: d.mime_type, bytes, picture, seconds, size, ..Default::default() })?)
            }
            f::messages::UploadMedia::CONSTRUCTOR_ID => {
                let r: f::messages::UploadMedia = read(b)?;
                let enums::InputMedia::UploadedPhoto(p) = r.media else { return Err(no(400, "MEDIA_INVALID")) };
                let enums::InputFile::File(x) = p.file else { return Err(no(400, "PHOTO_INVALID")) };
                let bytes = self.whole(x.id, x.parts)?;
                self.docs += 1;
                self.photos.insert(self.docs, Stored { doc: self.docs, name: x.name, mime: "image/jpeg".into(), bytes, ..Default::default() });
                let photo = types::Photo { has_stickers: false, id: self.docs, access_hash: 1, file_reference: vec![1], date: 0, sizes: vec![], video_sizes: None, dc_id: 2 };
                answer::<f::messages::UploadMedia>(types::MessageMediaPhoto { spoiler: false, live_photo: false, photo: Some(photo.into()), ttl_seconds: None, video: None }.into())
            }
            f::messages::SendMultiMedia::CONSTRUCTOR_ID => {
                let r: f::messages::SendMultiMedia = read(b)?;
                for enums::InputSingleMedia::Media(m) in r.multi_media {
                    let enums::InputMedia::Photo(p) = &m.media else { return Err(no(400, "MEDIA_INVALID")) };
                    let s = self.ready(p)?;
                    self.just_stored(place(&r.peer), s)?;
                }
                answer::<f::messages::SendMultiMedia>(updates(vec![], vec![]))
            }
            f::messages::UpdatePinnedMessage::CONSTRUCTOR_ID => {
                let r = read::<f::messages::UpdatePinnedMessage>(b)?;
                if place(&r.peer) == CHANNEL { self.pin = r.id }
                answer::<f::messages::UpdatePinnedMessage>(updates(vec![], vec![]))
            }
            f::contacts::ResolveUsername::CONSTRUCTOR_ID => {
                let name = read::<f::contacts::ResolveUsername>(b)?.username;
                let (id, first, bot) = match name.as_str() {
                    "my_uploads_bot" => (900, "My uploads", true),
                    "my_downloader_bot" => (901, "Downloads", true),
                    "alexmorgan" => (105, "Alex", false),
                    _ => return Err(no(400, "USERNAME_NOT_OCCUPIED")),
                };
                let flags = 0b1011i32 | if bot { 1 << 14 } else { 0 };
                let who: enums::User = built(&[types::User::CONSTRUCTOR_ID.to_bytes(), flags.to_bytes(), 0i32.to_bytes(), i64::to_bytes(&id), 1i64.to_bytes(), text(first), text(&name), if bot { 1i32.to_bytes() } else { vec![] }]);
                answer::<f::contacts::ResolveUsername>(types::contacts::ResolvedPeer { peer: types::PeerUser { user_id: id }.into(), chats: vec![], users: vec![who] }.into())
            }
            f::channels::CheckUsername::CONSTRUCTOR_ID => answer::<f::channels::CheckUsername>(true),
            f::channels::UpdateUsername::CONSTRUCTOR_ID => answer::<f::channels::UpdateUsername>(true),
            f::messages::SendMessage::CONSTRUCTOR_ID => {
                let r: f::messages::SendMessage = read(b)?;
                let at = place(&r.peer);
                self.in_group(who, at)?;
                let party = self.group(at).is_some_and(|g| g.title.ends_with(" party"));
                let sent = self.just_stored(at, Stored { caption: r.message, ..Default::default() })?;
                if let Some(s) = self.list_mut(at)?.last_mut().filter(|_| party) { (s.by, s.when) = (who, moment()) }
                answer::<f::messages::SendMessage>(sent)
            }
            f::messages::ForwardMessages::CONSTRUCTOR_ID => {
                let r: f::messages::ForwardMessages = read(b)?;
                let (from, to) = (place(&r.from_peer), place(&r.to_peer));
                self.in_group(who, from)?;
                self.may_post(who, to)?;
                if from == 106 {
                    return Err(no(400, "CHAT_FORWARDS_RESTRICTED"));
                }
                let mut all = vec![];
                for (id, random_id) in r.id.iter().zip(r.random_id) {
                    let Ok(mut same) = self.at(from, *id).map(|s| s.clone()) else { continue };
                    same.topic = None;
                    if r.drop_media_captions {
                        same.caption.clear();
                    }
                    let enums::Updates::Updates(made) = self.just_stored(to, same)? else { continue };
                    all.push(types::UpdateMessageId { id: self.list(to)?.len() as i32, random_id }.into());
                    all.extend(made.updates);
                }
                if all.is_empty() {
                    return Err(no(400, "MESSAGE_ID_INVALID"));
                }
                answer::<f::messages::ForwardMessages>(updates(all, vec![]))
            }
            f::messages::EditMessage::CONSTRUCTOR_ID => {
                let r: f::messages::EditMessage = read(b)?;
                let at = place(&r.peer);
                self.in_group(who, at)?;
                let m = self.at(at, r.id)?;
                if at > GROUP && m.by != who {
                    return Err(no(403, "MESSAGE_AUTHOR_REQUIRED"));
                }
                if m.late {
                    return Err(no(400, "MESSAGE_EDIT_TIME_EXPIRED"));
                }
                m.caption = r.message.unwrap_or_default();
                answer::<f::messages::EditMessage>(updates(vec![], vec![]))
            }
            f::channels::GetMessages::CONSTRUCTOR_ID => {
                let r: f::channels::GetMessages = read(b)?;
                let at = place_of(&r.channel);
                let ids = r.id.into_iter().filter_map(|i| match i {
                    enums::InputMessage::Id(i) => Some(i.id),
                    _ => None,
                });
                answer::<f::channels::GetMessages>(self.page(ids.map(|i| self.message(at, i)).collect()))
            }
            f::channels::DeleteMessages::CONSTRUCTOR_ID => {
                let r: f::channels::DeleteMessages = read(b)?;
                for i in &r.id {
                    self.may_delete(who, place_of(&r.channel), *i)?;
                }
                for i in r.id {
                    if let Ok(m) = self.at(place_of(&r.channel), i) {
                        *m = Stored { gone: true, ..Default::default() };
                    }
                }
                answer::<f::channels::DeleteMessages>(types::messages::AffectedMessages { pts: 0, pts_count: 0 }.into())
            }
            f::messages::DeleteMessages::CONSTRUCTOR_ID => {
                for i in read::<f::messages::DeleteMessages>(b)?.id {
                    if let Ok(m) = self.at(ME, i) {
                        *m = Stored { gone: true, ..Default::default() };
                    }
                }
                answer::<f::messages::DeleteMessages>(types::messages::AffectedMessages { pts: 0, pts_count: 0 }.into())
            }
            f::messages::GetDialogs::CONSTRUCTOR_ID => {
                let mut chats = if who == ME { vec![channel(CHANNEL, "Nimbus Cloud", true)] } else { vec![] };
                chats.extend(self.copy.iter().map(|c| channel(COPY, &c.0, who == OTHER)));
                chats.extend(self.groups.iter().filter(|g| g.1.members.contains(&who)).filter_map(|g| self.group_chat(who, *g.0)));
                let (mut dialogs, mut users): (Vec<enums::Dialog>, _) = (vec![], vec![]);
                for (id, name, what) in TALKS.iter().filter(|t| who == ME && self.talks.contains_key(&t.0)) {
                    let person = matches!(*what, "user" | "bot");
                    let peer: enums::Peer = if person { types::PeerUser { user_id: *id }.into() } else { types::PeerChannel { channel_id: *id }.into() };
                    if person { users.push(talk_user(*id, name, *what == "bot")) } else { chats.push(talk_chat(*id, name, what)) }
                    dialogs.push(types::Dialog {
                        pinned: false, unread_mark: false, view_forum_as_messages: false, peer, top_message: 1, read_inbox_max_id: 0, read_outbox_max_id: 0, unread_count: 0, unread_mentions_count: 0, unread_reactions_count: 0,
                        unread_poll_votes_count: 0, notify_settings: quiet(), pts: None, draft: None, folder_id: None, ttl_period: None,
                    }.into());
                }
                answer::<f::messages::GetDialogs>(types::messages::Dialogs { dialogs, messages: vec![], chats, users }.into())
            }
            f::channels::CreateChannel::CONSTRUCTOR_ID => {
                let r: f::channels::CreateChannel = read(b)?;
                if r.megagroup || r.title.ends_with(&format!(" · {}", App::Tv.name())) && !r.title.contains(" copy · ") {
                    let id = self.groups.keys().max().copied().unwrap_or(GROUP) + 1;
                    self.groups.insert(id, Group { wide: r.broadcast, title: r.title, owner: who, open: !r.broadcast, members: vec![who], made: moment() });
                    self.talks.insert(id, vec![]);
                    return answer::<f::channels::CreateChannel>(updates(vec![], self.group_chat(who, id).into_iter().collect()));
                }
                if !r.title.contains(" copy · ") {
                    let id = ALBUM + self.albums.len() as i64 + 1;
                    let made = channel(id, &r.title, true);
                    self.albums.insert(id, r.title);
                    self.talks.insert(id, vec![]);
                    return answer::<f::channels::CreateChannel>(updates(vec![], vec![made]));
                }
                let made = channel(COPY, &r.title, true);
                self.copy = Some((r.title, vec![]));
                answer::<f::channels::CreateChannel>(updates(vec![], vec![made]))
            }
            f::channels::DeleteChannel::CONSTRUCTOR_ID => {
                let at = place_of(&read::<f::channels::DeleteChannel>(b)?.channel);
                if at > GROUP {
                    self.in_group(who, at)?;
                    if self.group(at).is_some_and(|g| g.owner != who) {
                        return Err(no(403, "CHAT_ADMIN_REQUIRED"));
                    }
                    self.groups.remove(&at);
                    self.talks.insert(at, vec![]);
                } else if at > ALBUM {
                    // Its number isn't given again.
                    self.talks.remove(&at).ok_or_else(|| no(400, "CHANNEL_INVALID"))?;
                } else {
                    self.copy = None;
                }
                answer::<f::channels::DeleteChannel>(updates(vec![], vec![]))
            }
            f::messages::ExportChatInvite::CONSTRUCTOR_ID | f::messages::EditExportedChatInvite::CONSTRUCTOR_ID => {
                let to = if id == f::messages::ExportChatInvite::CONSTRUCTOR_ID { place(&read::<f::messages::ExportChatInvite>(b)?.peer) } else { COPY };
                let link = if to > GROUP { format!("https://t.me/+space{to}") } else if to > ALBUM { format!("https://t.me/+album{}", to - ALBUM) } else { "https://t.me/+demo".into() };
                let invite = types::ChatInviteExported {
                    revoked: false, permanent: false, request_needed: false, link, admin_id: who, date: 0, start_date: None, expire_date: None, usage_limit: Some(1), usage: None,
                    requested: None, subscription_expired: None, title: None, subscription_pricing: None,
                }.into();
                if id == f::messages::ExportChatInvite::CONSTRUCTOR_ID {
                    answer::<f::messages::ExportChatInvite>(invite)
                } else {
                    answer::<f::messages::EditExportedChatInvite>(types::messages::ExportedChatInvite { invite, users: vec![] }.into())
                }
            }
            f::messages::ImportChatInvite::CONSTRUCTOR_ID => {
                let hash = read::<f::messages::ImportChatInvite>(b)?.hash;
                if hash != "demo" {
                    let id = self.invited(&hash)?;
                    let g = self.groups.get_mut(&id).ok_or_else(|| no(400, "INVITE_HASH_EXPIRED"))?;
                    if g.members.contains(&who) {
                        return Err(no(400, "USER_ALREADY_PARTICIPANT"));
                    }
                    g.members.push(who);
                    let chats = self.group_chat(who, id).into_iter().collect();
                    return answer::<f::messages::ImportChatInvite>(types::messages::ChatInviteJoinResultOk { updates: updates(vec![], chats) }.into());
                }
                let chats = self.copy.iter().map(|c| channel(COPY, &c.0, false)).collect();
                answer::<f::messages::ImportChatInvite>(types::messages::ChatInviteJoinResultOk { updates: updates(vec![], chats) }.into())
            }
            f::messages::CheckChatInvite::CONSTRUCTOR_ID => {
                let hash = read::<f::messages::CheckChatInvite>(b)?.hash;
                let id = self.invited(&hash).or_else(|e| if hash == "filmclub" { Ok(103) } else { Err(e) })?;
                let g = self.group(id);
                if g.is_some_and(|g| g.members.contains(&who)) {
                    let chat = self.group_chat(who, id).ok_or_else(|| no(400, "INVITE_HASH_EXPIRED"))?;
                    return answer::<f::messages::CheckChatInvite>(types::ChatInviteAlready { chat }.into());
                }
                answer::<f::messages::CheckChatInvite>(types::ChatInvite {
                    channel: true, broadcast: g.is_some_and(|g| g.wide), public: false, megagroup: !g.is_some_and(|g| g.wide), request_needed: false, verified: false, scam: false, fake: false, can_refulfill_subscription: false,
                    title: g.map_or("Film club", |g| &g.title).into(), about: None, photo: types::PhotoEmpty { id: 0 }.into(), participants_count: g.map_or(1, |g| g.members.len() as i32), participants: None, color: 0,
                    subscription_pricing: None, subscription_form_id: None, bot_verification: None,
                }.into())
            }
            f::channels::GetChannels::CONSTRUCTOR_ID => {
                let r: f::channels::GetChannels = read(b)?;
                let chats = r.id.iter().filter_map(|c| self.group_chat(who, place_of(c))).collect();
                answer::<f::channels::GetChannels>(types::messages::Chats { chats }.into())
            }
            f::channels::TogglePreHistoryHidden::CONSTRUCTOR_ID => answer::<f::channels::TogglePreHistoryHidden>(updates(vec![], vec![])),
            f::messages::EditChatDefaultBannedRights::CONSTRUCTOR_ID => {
                let r: f::messages::EditChatDefaultBannedRights = read(b)?;
                let enums::ChatBannedRights::Rights(rights) = r.banned_rights;
                let g = self.groups.get_mut(&place(&r.peer)).ok_or_else(|| no(400, "CHANNEL_PRIVATE"))?;
                if g.owner != who {
                    return Err(no(403, "CHAT_ADMIN_REQUIRED"));
                }
                if g.open != rights.send_media {
                    return Err(no(400, "CHAT_NOT_MODIFIED"));
                }
                g.open = !rights.send_media;
                answer::<f::messages::EditChatDefaultBannedRights>(updates(vec![], vec![]))
            }
            f::channels::LeaveChannel::CONSTRUCTOR_ID => {
                let at = place_of(&read::<f::channels::LeaveChannel>(b)?.channel);
                self.in_group(who, at)?;
                if let Some(g) = self.groups.get_mut(&at) {
                    g.members.retain(|m| *m != who);
                }
                answer::<f::channels::LeaveChannel>(updates(vec![], vec![]))
            }
            f::channels::GetParticipants::CONSTRUCTOR_ID => {
                let at = place_of(&read::<f::channels::GetParticipants>(b)?.channel);
                if at > GROUP {
                    self.in_group(who, at)?;
                    let g = self.group(at).ok_or_else(|| no(400, "CHANNEL_PRIVATE"))?;
                    let participants: Vec<enums::ChannelParticipant> = g.members.iter().map(|m| if *m == g.owner {
                        let nothing = types::ChatAdminRights {
                            change_info: true, post_messages: true, edit_messages: true, delete_messages: true, ban_users: true, invite_users: true, pin_messages: true, add_admins: true, anonymous: false, manage_call: true,
                            other: true, manage_topics: true, post_stories: false, edit_stories: false, delete_stories: false, manage_direct_messages: false, manage_ranks: false, manage_linked_peers: false, manage_welcome_messages: false,
                        };
                        types::ChannelParticipantCreator { user_id: *m, admin_rights: nothing.into(), rank: None }.into()
                    } else {
                        types::ChannelParticipant { user_id: *m, date: 0, subscription_until_date: None, rank: None }.into()
                    }).collect();
                    let users = g.members.iter().map(|m| person(*m)).collect();
                    return answer::<f::channels::GetParticipants>(types::channels::ChannelParticipants { count: g.members.len() as i32, participants, chats: vec![], users }.into());
                }
                answer::<f::channels::GetParticipants>(types::channels::ChannelParticipants { count: 2, participants: vec![], chats: vec![], users: vec![user(OTHER), user(ME)] }.into())
            }
            f::channels::EditAdmin::CONSTRUCTOR_ID => {
                if let enums::InputUser::User(u) = read::<f::channels::EditAdmin>(b)?.user_id {
                    self.admins.push(u.user_id);
                }
                answer::<f::channels::EditAdmin>(updates(vec![], vec![]))
            }
            _ => Err(no(400, "METHOD_INVALID")),
        }
    }
}

impl Wire for Demo {
    fn send(&self, _: i32, r: Vec<u8>) -> Later<'_, Result<Vec<u8>, Error>> {
        Box::pin(async move {
            // About as slow as a good connection, so progress can be seen.
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            if AWAY.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(Error::Offline);
            }
            let id = u32::from_le_bytes(r[..4].try_into().map_err(|_| no(400, "INPUT_REQUEST_INVALID"))?);
            self.0.lock().unwrap_or_else(PoisonError::into_inner).answer(self.1, id, &r[4..])
        })
    }
    fn home(&self) -> i32 {
        2
    }
    fn set_home(&self, _: i32) -> Later<'_, ()> {
        Box::pin(async {})
    }
    fn key(&self) -> Option<[u8; 256]> {
        Some([1; 256])
    }
    fn another(&self) -> Option<Arc<dyn Wire>> {
        Some(Arc::new(Demo(self.0.clone(), if self.1 == ME { OTHER } else { ME })))
    }
}

macro_rules! pictures {
    ($($n:literal)*) => { [$((include_bytes!(concat!("../demo/", $n, ".jpg")), include_bytes!(concat!("../demo/", $n, "-small.jpg")))),*] };
}
/// Each with its small version, the size Telegram makes them.
const PICTURES: [(&[u8], &[u8]); 8] = pictures!("dawn" "lake" "desert" "forest" "dusk" "field" "snow" "night");

/// Pages to look at.
const PLAN: &[u8] = include_bytes!("../demo/plan.pdf");

/// An archive with folders in it.
fn archive() -> Vec<u8> {
    use std::io::Write;
    let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
    let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in [("Read me.txt", b"Everything for the shed.\nStart with the drawings.\n".as_slice()), ("Drawings/Plan.pdf", PLAN), ("Drawings/Sizes.csv", b"part,cm\nwall,240\ndoor,90\n"), ("Photos/Before.jpg", PICTURES[5].0), ("Photos/After.jpg", PICTURES[3].0)] {
        z.start_file(name, o).and_then(|()| z.write_all(bytes).map_err(Into::into)).expect("the demo archive is broken");
    }
    z.finish().expect("the demo archive is broken").into_inner()
}

/// A small export from Google Photos, made in the app's temporary folder.
pub fn export() -> crate::client::Export {
    use std::io::Write;
    let at = std::env::temp_dir().join(format!("nimbus-demo-{}-takeout.zip", std::process::id()));
    let mut z = zip::ZipWriter::new(std::fs::File::create(&at).expect("no room for the demo export"));
    let mut add = |name: &str, bytes: &[u8]| {
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        z.start_file(format!("Takeout/Google Photos/{name}"), o).and_then(|()| z.write_all(bytes).map_err(Into::into)).expect("the demo export is broken");
    };
    let about = |day: i64, more: &str| format!(r#"{{"title":"x","photoTakenTime":{{"timestamp":"{day}"}}{more}}}"#).into_bytes();
    for (i, name) in ["Ferry.jpg", "Cliffs.jpg", "Market.jpg", "Lighthouse.jpg", "Beach.jpg"].iter().enumerate() {
        let year = if i < 3 { 2021 } else { 2022 };
        let day = 1_625_000_000 + i as i64 * 86_400 + if i < 3 { 0 } else { 31_536_000 };
        let more = [r#","favorited":true,"geoData":{"latitude":37.0891,"longitude":-8.2479}"#, r#","description":"The path along the edge""#, "", r#","geoData":{"latitude":37.0231,"longitude":-8.9945}"#, ""][i];
        add(&format!("Photos from {year}/{name}"), PICTURES[i].0);
        add(&format!("Photos from {year}/{name}.supplemental-metadata.json"), &about(day, more));
        if i < 2 {
            add(&format!("Algarve/{name}"), PICTURES[i].0);
        }
    }
    add("Algarve/metadata.json", br#"{"title":"Algarve"}"#);
    // There already, and one that was thrown away.
    add("Photos from 2022/IMG_2043.jpg", PICTURES[5].0);
    add("Photos from 2022/IMG_2043.jpg.json", &about(1_656_600_000, ""));
    add("Photos from 2022/Blurry.jpg", PICTURES[6].0);
    add("Photos from 2022/Blurry.jpg.json", &about(1_656_700_000, r#","trashed":true"#));
    z.finish().expect("the demo export is broken");
    crate::client::Export { path: at, fd: None, name: String::new() }
}

/// What a camera adds to a JPEG: north and east, in thousandths of a degree.
fn taken_at(lat: u32, lon: u32) -> Vec<u8> {
    let mut t = b"II*\0\x08\0\0\0".to_vec();
    let entry = |tag: u16, kind: u16, count: u32, value: u32| [&tag.to_le_bytes()[..], &kind.to_le_bytes(), &count.to_le_bytes(), &value.to_le_bytes()].concat();
    t.extend([1, 0]);
    t.extend(entry(0x8825, 4, 1, 26));
    t.extend([0; 4]);
    t.extend([4, 0]);
    for e in [entry(1, 2, 2, u32::from(b'N')), entry(2, 5, 3, 80), entry(3, 2, 2, u32::from(b'E')), entry(4, 5, 3, 104)] {
        t.extend(e);
    }
    t.extend([0; 4]);
    for (n, d) in [(lat, 1000u32), (0, 1), (0, 1), (lon, 1000), (0, 1), (0, 1)] {
        t.extend(n.to_le_bytes());
        t.extend(d.to_le_bytes());
    }
    [&[0xff, 0xe1], &((t.len() + 8) as u16).to_be_bytes()[..], b"Exif\0\0", &t].concat()
}

/// A quiet note going up and down, for 72 seconds.
fn recording() -> Vec<u8> {
    const RATE: u32 = 44_100;
    let size = RATE * 72 * 2;
    let mut wav = [b"RIFF".as_slice(), &(36 + size).to_le_bytes(), b"WAVEfmt ", &16u32.to_le_bytes(), &1u16.to_le_bytes(), &1u16.to_le_bytes(), &RATE.to_le_bytes(), &(RATE * 2).to_le_bytes(), &2u16.to_le_bytes(), &16u16.to_le_bytes(), b"data", &size.to_le_bytes()].concat();
    // Four seconds over and over, which fit together.
    let round: Vec<u8> = (0..RATE * 4).flat_map(|i| {
        let t = f64::from(i) / f64::from(RATE) * std::f64::consts::TAU;
        (((t * 220.0 + (t * 0.25).sin() * 60.0).sin() * 1200.0) as i16).to_le_bytes()
    }).collect();
    wav.extend(round.repeat(18));
    wav
}

/// A file of another app's made-up account.
#[derive(Default)]
pub struct Made {
    pub name: String,
    pub bytes: Vec<u8>,
    pub meta: crate::meta::Meta,
    /// A small JPEG.
    pub picture: Option<Vec<u8>>,
    /// Width, height and seconds of a video.
    pub video: Option<(i32, i32, f64)>,
}
/// An account with these files, the oldest first. One without a name is a list the apps keep: only its details.
pub fn made(app: App, signed_in: bool, cache: &std::path::Path, files: Vec<Made>, chats: Vec<(i64, Option<i32>, Made)>) -> Client {
    let docs = files.len() as i64;
    let messages: Vec<Stored> = files.into_iter().enumerate().map(|(i, m)| Stored {
        caption: crate::meta::build_caption(app, &m.name, &m.meta), mime: if m.name.is_empty() { String::new() } else { crate::meta::guess_mime(&m.name, "") }, name: m.name, bytes: m.bytes,
        picture: m.picture.map(Into::into), seconds: m.video.map(|v| v.2), size: m.video.map(|v| (v.0, v.1)), doc: i as i64 + 1, ..Default::default()
    }).collect();
    let mut talks: HashMap<i64, Vec<Stored>> = [ME, 102, 103, 104, 105, 106, 107, 108].map(|t| (t, vec![])).into();
    for (i, (chat, topic, m)) in chats.into_iter().enumerate() {
        // Only the other app's storage has details in the words.
        let caption = if chat == NIMBUS { crate::meta::build_caption(App::Nimbus, &m.name, &m.meta) } else if chat == SHARED { crate::meta::build_caption(app, &m.name, &m.meta) } else { String::new() };
        talks.entry(chat).or_default().push(Stored { by: if chat == SHARED { 105 } else { 0 }, caption, topic, mime: crate::meta::guess_mime(&m.name, ""), name: m.name, bytes: m.bytes, picture: m.picture.map(Into::into), seconds: m.video.map(|v| v.2), size: m.video.map(|v| (v.0, v.1)), doc: 10_000 + i as i64, ..Default::default() });
    }
    let groups = talks.contains_key(&SHARED).then(|| (SHARED, Group { wide: true, title: format!("Sam's library · {}", app.name()), owner: 105, open: false, members: vec![105], made: 0 })).into_iter().collect();
    opened(app, signed_in, cache, Server { talks, groups, first: messages.len() as i32, docs, messages, today: chrono::Utc::now().timestamp() as i32 - 3600, ..Default::default() })
}
fn opened(app: App, signed_in: bool, cache: &std::path::Path, server: Server) -> Client {
    let server = Arc::new(Mutex::new(server));
    let bots = Arc::new(bots::Bots::new(server.clone()));
    let wire = Arc::new(Demo(server, ME));
    let tg = Telegram::over(app, Api { id: 1, hash: String::new(), device: "Demo".into() }, wire);
    let c = Client::demo(app, tg, Channel { id: CHANNEL.to_string(), hash: "1".into(), title: if app == App::Tv { "Nimbus TV" } else { "Nimbus Cloud" }.into() }, signed_in, cache);
    c.bots_at(bots);
    c
}

/// NIMBUS_DEMO_FILES=5000 adds that many photos, to see how the apps do with a large library.
pub fn client(app: App, signed_in: bool, cache: &std::path::Path) -> Client {
    let file = |folder: &str, name: &str, bytes: Vec<u8>, fav: bool| {
        let mut meta = crate::client::upload_details(name, folder, "").meta;
        if fav {
            meta.insert("f".into(), 1.into());
        }
        Stored { caption: crate::meta::build_caption(app, name, &meta), name: name.into(), mime: crate::meta::guess_mime(name, ""), bytes, ..Default::default() }
    };
    let photo = |folder: &str, name: &str, n: usize, fav: bool| Stored { picture: Some(PICTURES[n % 8].1.into()), ..file(folder, name, PICTURES[n % 8].0.to_vec(), fav) };
    // Taken on this day some years ago, for the memories.
    let old = |mut s: Stored, years: u32, place: (f64, f64)| {
        let at = chrono::Local::now().checked_sub_months(chrono::Months::new(12 * years)).map_or(0, |t| t.timestamp_millis());
        let (name, mut meta) = (s.name.clone(), crate::client::upload_details(&s.name, "/Trips/Lisbon", "").meta);
        if s.caption.contains("\"f\":1") {
            meta.insert("f".into(), 1.into());
        }
        meta.insert("ct".into(), at.into());
        meta.insert("gp".into(), serde_json::json!([place.0, place.1]));
        s.caption = crate::meta::build_caption(app, &name, &meta);
        s
    };
    // Taken somewhere: said by its details, or only by the photo itself.
    let at = |mut s: Stored, folder: &str, lat: f64, lon: f64| {
        let mut meta = crate::client::upload_details(&s.name, folder, "").meta;
        meta.insert("gp".into(), serde_json::json!([lat, lon]));
        s.caption = crate::meta::build_caption(app, &s.name, &meta);
        s
    };
    let inside = |mut s: Stored, lat: u32, lon: u32| {
        s.bytes.splice(2..2, taken_at(lat, lon));
        s
    };
    let video = |folder: &str, name: &str, n: usize, seconds: f64| Stored { seconds: Some(seconds), ..Stored { picture: Some(PICTURES[n].1.into()), ..file(folder, name, include_bytes!("../demo/walk.mp4").to_vec(), false) } };
    let note = |s: &str| s.as_bytes().to_vec();
    let many = std::env::var("NIMBUS_DEMO_FILES").ok().and_then(|n| n.parse().ok()).unwrap_or(0);
    let mut messages: Vec<Stored> = (0..many).map(|i| photo("/Camera", &format!("IMG_{:05}.jpg", i + 1), i, false)).collect();
    messages.extend([
        file("/Documents", "Rental agreement.pdf", PLAN.to_vec(), true),
        file("/Documents", "Budget 2026.csv", note("month,rent,food\nJan,900,310\nFeb,900,280\n"), false),
        file("/Documents/School", "Biology notes.txt", note("Cells: the smallest unit of life.\n"), false),
        file("/Work", "Presentation.pptx", vec![0; 2_411_724], false),
        file("/Work", "Project files.zip", archive(), false),
        file("/Trips/Lisbon", "Packing list.txt", note("Passport\nCharger\nSunscreen\n"), false),
        file("/Trips/Lisbon", "Tickets.pdf", PLAN.to_vec(), false),
        file("/Music", "Rainy evening.mp3", include_bytes!("../demo/song.mp3").to_vec(), true),
        file("/Music", "Long way home.mp3", include_bytes!("../demo/song.mp3").to_vec(), false),
        old(photo("/Trips/Lisbon", "Harbour.jpg", 4, true), 1, (38.7069, -9.1449)),
        old(photo("/Trips/Lisbon", "Old town.jpg", 2, false), 3, (38.7117, -9.1303)),
        file("/Camera", "Morning walk.srt", note("1\n00:00:01,000 --> 00:00:14,000\nThe lake is quiet this early.\n\n2\n00:00:15,000 --> 00:00:40,000\n<i>Birds in the distance</i>\n"), false),
        inside(photo("/Camera", "IMG_2041.jpg", 7, false), 60_391, 5_322),
        inside(photo("/Camera", "IMG_2042.jpg", 6, false), 60_397, 5_305),
        photo("/Camera", "IMG_2043.jpg", 5, true),
        file("/", "Recording.wav", recording(), false),
        file("/", "Garden plan.pdf", PLAN.to_vec(), false),
        file("/", "Welcome.txt", note("This is a demo account. Nothing here is in Telegram.\n"), false),
        photo("/Camera", "IMG_2044.jpg", 3, false),
        at(photo("/Camera", "IMG_2045.jpg", 2, false), "/Camera", 46.0207, 7.7491),
        video("/Camera", "Morning walk.mp4", 1, 45.0),
        at(photo("/Camera", "IMG_2046.jpg", 1, false), "/Camera", 45.9766, 7.6585),
        photo("/Camera", "IMG_2047.jpg", 0, false),
    ]);
    for (i, m) in messages.iter_mut().enumerate() {
        m.doc = i as i64 + 1;
    }
    // What's in the chats. Nothing of it is a stored file yet, so there are no details in the words.
    let said = |mut s: Stored, words: &str| { s.caption = words.into(); s };
    let words_only = |t: &str| Stored { caption: t.into(), ..Default::default() };
    let hum: Vec<u8> = { let r = recording(); let mut b = r[..44 + 88_200].to_vec(); b[4..8].copy_from_slice(&(36u32 + 88_200).to_le_bytes()); b[40..44].copy_from_slice(&88_200u32.to_le_bytes()); b };
    let mut talks: HashMap<i64, Vec<Stored>> = HashMap::from([
        (ME, vec![]), (105, vec![words_only("See you on Friday?")]), (107, vec![]), (108, vec![words_only("Send me a PDF and I'll print it.")]),
        (102, ["Harbour at dawn", "Night market", "Mountain road", "Old cinema", "Rain on glass", "City lights"].iter().enumerate().map(|(i, t)| said(photo("/", &format!("{t}.jpg"), i, false), &format!("{t} · shot on film"))).collect()),
        (103, vec![
            words_only("Welcome!"), said(file("/", "Watch list.txt", note("Lantern Road\nGlass Harbor\nNight Shift\n"), false), "This month's picks"), words_only("I vote for the second one."),
            said(file("/", "Club rules.txt", note("Be kind. No spoilers before Sunday.\n"), false), ""), said(photo("/", "Movie night poster.jpg", 7, false), "Friday 8 pm"),
            said(video("/", "Trailer.mp4", 4, 45.0), "The trailer for Friday"),
        ]),
        (106, vec![said(photo("/", "Members' picnic.jpg", 5, false), "")]),
        (104, (0..130).map(|i| {
            let (topic, name) = if i < 40 { (Some(10), format!("Rain {:02}.wav", i + 1)) } else if i < 75 { (Some(20), format!("Train {:02}.wav", i - 39)) } else { (None, format!("Street {:03}.wav", i - 74)) };
            Stored { topic, ..said(file("/", &name, hum.clone(), false), if i % 3 == 0 { "Recorded from the window" } else { "" }) }
        }).collect()),
    ]);
    // The shared spaces: one of the person's own, one somebody else made, and one to join with the link t.me/+recipes.
    let shared = |by: i64, s: Stored| Stored { by, ..s };
    let title = |t: &str| format!("{t} · {} space", app.name());
    let groups = [
        (GROUP + 1, Group { wide: false, title: title("Summer trip"), owner: ME, open: true, members: vec![ME, 105, 201], made: 0 }),
        (GROUP + 2, Group { wide: false, title: title("Film night"), owner: 105, open: true, members: vec![105, ME, 202], made: 0 }),
        (GROUP + 3, Group { wide: false, title: title("Recipes"), owner: 202, open: false, members: vec![202, 105], made: 0 }),
    ].into_iter().collect();
    talks.extend([
        (GROUP + 1, vec![
            Stored { late: true, ..shared(ME, file("/Plans", "Route.pdf", PLAN.to_vec(), false)) }, shared(201, file("/Plans", "Costs.csv", note("what,who,cost\nCabin,Maya,240\nCar,Alex,180\n"), false)),
            shared(105, photo("/Photos", "Cabin.jpg", 3, false)), Stored { by: 105, caption: "See you all on Saturday!".into(), ..Default::default() }, shared(201, photo("/Photos", "Lake.jpg", 1, false)),
            shared(ME, photo("/Photos", "First morning.jpg", 0, false)), shared(201, video("/Photos", "Walk.mp4", 1, 45.0)), shared(ME, file("/", "Packing list.txt", note("Tent\nTorch\nTea\n"), false)),
        ]),
        (GROUP + 2, vec![
            shared(105, file("/", "Watch list.txt", note("Lantern Road\nGlass Harbor\nNight Shift\n"), false)), shared(202, photo("/Posters", "Lantern Road.jpg", 7, false)), shared(202, photo("/Posters", "Glass Harbor.jpg", 4, false)),
            shared(ME, file("/", "Snacks.txt", note("Popcorn\nPlums\n"), false)),
        ]),
        (GROUP + 3, vec![shared(202, file("/Bread", "Rye bread.txt", note("Flour, water, salt, time.\n"), false)), shared(202, photo("/", "Kitchen.jpg", 5, false))]),
    ]);
    for (i, m) in talks.values_mut().flatten().enumerate() {
        m.doc = 10_000 + i as i64;
    }
    opened(app, signed_in, cache, Server { talks, groups, first: messages.len() as i32, docs: messages.len() as i64, messages, ..Default::default() })
}

/// The made-up account's vault has something to look at, stored like anything else in it.
pub async fn fill_vault(c: &Client) -> Result<(), Error> {
    let room = std::env::temp_dir().join(format!("nimbus-demo-{}", std::process::id()));
    let broken = |_| Error::Other("The demo account is broken.".into());
    std::fs::create_dir_all(&room).map_err(broken)?;
    for (name, bytes) in [("Bank letter.pdf", PLAN), ("Door codes.txt", b"Front door: ask Sam\nShed: the old one\n".as_slice()), ("Passport.jpg", PICTURES[5].0), ("Surprise.jpg", PICTURES[4].0), ("The ring.jpg", PICTURES[7].0)] {
        let path = room.join(name);
        std::fs::write(&path, bytes).map_err(broken)?;
        c.upload(crate::client::Upload { path, name: name.into(), vault: true, ..Default::default() }, &Default::default()).await?;
    }
    let _ = std::fs::remove_dir_all(room);
    Ok(())
}

//! A made-up account on a stand-in Telegram inside the app, for tests and screenshots of the real screens.
//! Everything above `Wire` is the real code. Any phone number; the code is 12345.
use crate::client::Client;
use crate::config::App;
use crate::telegram::{Api, Channel, Error, Later, Telegram, Wire};
use grammers_tl_types::{enums, functions as f, types, Cursor, Deserializable, Identifiable, RemoteCall, Serializable};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

const CHANNEL: i64 = 7;

struct Stored {
    caption: String,
    name: String,
    mime: String,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct Server {
    messages: Vec<Stored>,
    parts: HashMap<(i64, i32), Vec<u8>>,
}

struct Demo(Mutex<Server>);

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

fn user() -> enums::User {
    built(&[types::User::CONSTRUCTOR_ID.to_bytes(), 0b0111i32.to_bytes(), 0i32.to_bytes(), 42i64.to_bytes(), 1i64.to_bytes(), text("Demo"), text("Account")])
}

impl Server {
    fn message(&self, id: i32) -> enums::Message {
        let s = &self.messages[id as usize - 1];
        let media = (!s.name.is_empty()).then(|| -> enums::MessageMedia {
            let document = types::Document {
                id: id.into(), access_hash: 1, file_reference: vec![1], date: 0, mime_type: s.mime.clone(), size: s.bytes.len() as i64, thumbs: None, video_thumbs: None, dc_id: 2,
                attributes: vec![types::DocumentAttributeFilename { file_name: s.name.clone() }.into()],
            };
            types::MessageMediaDocument {
                nopremium: false, spoiler: false, video: false, round: false, voice: false, document: Some(document.into()), alt_documents: None, video_cover: None, video_timestamp: None, ttl_seconds: None,
            }.into()
        });
        let peer: enums::Peer = types::PeerChannel { channel_id: CHANNEL }.into();
        built(&[
            types::Message::CONSTRUCTOR_ID.to_bytes(), (i32::from(media.is_some()) << 9).to_bytes(), 0i32.to_bytes(), id.to_bytes(), peer.to_bytes(), (1_765_000_000 + id * 40_000).to_bytes(), text(&s.caption),
            media.map(|m| m.to_bytes()).unwrap_or_default(),
        ])
    }

    fn page(&self, messages: Vec<enums::Message>) -> enums::messages::Messages {
        types::messages::MessagesSlice { inexact: false, count: self.messages.len() as i32, next_rate: None, offset_id_offset: None, search_flood: None, messages, topics: vec![], chats: vec![], users: vec![] }.into()
    }

    fn answer(&mut self, id: u32, b: &[u8]) -> Result<Vec<u8>, Error> {
        match id {
            f::auth::SendCode::CONSTRUCTOR_ID => {
                answer::<f::auth::SendCode>(types::auth::SentCode { r#type: types::auth::SentCodeTypeApp { length: 5 }.into(), phone_code_hash: "demo".into(), next_type: None, timeout: None }.into())
            }
            f::auth::SignIn::CONSTRUCTOR_ID => {
                if read::<f::auth::SignIn>(b)?.phone_code.as_deref() != Some("12345") {
                    return Err(no(400, "PHONE_CODE_INVALID"));
                }
                answer::<f::auth::SignIn>(types::auth::Authorization { setup_password_required: false, otherwise_relogin_days: None, tmp_sessions: None, future_auth_token: None, user: user() }.into())
            }
            f::auth::ExportLoginToken::CONSTRUCTOR_ID => answer::<f::auth::ExportLoginToken>(types::auth::LoginToken { expires: i32::MAX, token: b"demo".to_vec() }.into()),
            f::auth::LogOut::CONSTRUCTOR_ID => answer::<f::auth::LogOut>(types::auth::LoggedOut { future_auth_token: None }.into()),
            f::users::GetUsers::CONSTRUCTOR_ID => answer::<f::users::GetUsers>(vec![user()]),
            f::messages::GetHistory::CONSTRUCTOR_ID => {
                let r: f::messages::GetHistory = read(b)?;
                let top = if r.offset_id == 0 { self.messages.len() as i32 + 1 } else { r.offset_id };
                answer::<f::messages::GetHistory>(self.page((1..top).rev().take(100).map(|i| self.message(i)).collect()))
            }
            f::messages::Search::CONSTRUCTOR_ID => answer::<f::messages::Search>(self.page(vec![])),
            f::upload::GetFile::CONSTRUCTOR_ID => {
                let r: f::upload::GetFile = read(b)?;
                let enums::InputFileLocation::InputDocumentFileLocation(l) = r.location else { return Err(no(400, "LOCATION_INVALID")) };
                let all = &self.messages[l.id as usize - 1].bytes;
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
                let enums::InputMedia::UploadedDocument(d) = r.media else { return Err(no(400, "MEDIA_INVALID")) };
                let (id, parts, name) = match d.file {
                    enums::InputFile::File(x) => (x.id, x.parts, x.name),
                    enums::InputFile::Big(x) => (x.id, x.parts, x.name),
                    enums::InputFile::StoryDocument(_) => return Err(no(400, "MEDIA_INVALID")),
                };
                let mut bytes = vec![];
                for i in 0..parts {
                    bytes.extend(self.parts.remove(&(id, i)).ok_or(Error::MissingPart(i as u32))?);
                }
                self.messages.push(Stored { caption: r.message, name, mime: d.mime_type, bytes });
                let got = types::UpdateNewChannelMessage { message: self.message(self.messages.len() as i32), pts: 0, pts_count: 0 };
                answer::<f::messages::SendMedia>(types::Updates { updates: vec![got.into()], users: vec![], chats: vec![], date: 0, seq: 0 }.into())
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
            let id = u32::from_le_bytes(r[..4].try_into().map_err(|_| no(400, "INPUT_REQUEST_INVALID"))?);
            self.0.lock().unwrap_or_else(PoisonError::into_inner).answer(id, &r[4..])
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
}

pub fn client(app: App, signed_in: bool) -> Client {
    let file = |folder: &str, name: &str, bytes: Vec<u8>| Stored {
        caption: crate::meta::build_caption(app, name, &crate::client::upload_details(name, folder, "").meta), name: name.into(), mime: crate::meta::guess_mime(name, ""), bytes,
    };
    let note = |s: &str| s.as_bytes().to_vec();
    let messages = vec![
        file("/Documents", "Rental agreement.pdf", vec![0; 184_320]),
        file("/Documents", "Budget 2026.csv", note("month,rent,food\nJan,900,310\nFeb,900,280\n")),
        file("/Documents/School", "Biology notes.txt", note("Cells: the smallest unit of life.\n")),
        file("/Trips/Lisbon", "Packing list.txt", note("Passport\nCharger\nSunscreen\n")),
        file("/Trips/Lisbon", "Tickets.pdf", vec![0; 92_160]),
        file("/Music", "Rainy evening.mp3", vec![0; 3_145_728]),
        file("/", "Welcome.txt", note("This is a demo account. Nothing here is in Telegram.\n")),
        file("/", "Garden plan.pdf", vec![0; 1_258_291]),
        file("/", "Recording.wav", vec![0; 12_582_912]),
    ];
    let wire = Arc::new(Demo(Mutex::new(Server { messages, parts: HashMap::new() })));
    let tg = Telegram::over(app, Api { id: 1, hash: String::new(), device: "Demo".into() }, wire);
    Client::demo(app, tg, Channel { id: CHANNEL.to_string(), hash: "1".into(), title: "Nimbus Cloud".into() }, signed_in)
}

//! Telegram's side of a bot, made up: any key is good unless it starts with 1111, and Sam Lee opens each upload link and sends
//! two files. When the link is turned off, one more.
use super::*;
use crate::client::{BotApi, Refused};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const BOT: i64 = 900;
const SAM: i64 = 500;

#[derive(Default)]
struct Talk {
    updates: Vec<Value>,
    last: i64,
    /// Links Sam opened, and when, and whether they sent the last one.
    opened: HashMap<String, (Instant, u8)>,
    /// What's pinned in Sam's chat.
    pinned: Option<Value>,
    said: Vec<Value>,
}
pub(super) struct Bots(pub Arc<Mutex<Server>>, Mutex<Talk>);
impl Bots {
    pub fn new(server: Arc<Mutex<Server>>) -> Bots {
        Bots(server, Mutex::default())
    }
}

fn refused(code: i64, text: &str) -> Refused {
    Refused { code, text: text.into(), after: None }
}
/// What Sam sends, by the message's number.
fn sent(message: i64) -> Option<Stored> {
    let (name, n) = match message % 10 { 2 => ("", 3), 3 => ("Group photo.jpg", 1), _ => return None };
    Some(Stored { name: name.into(), mime: "image/jpeg".into(), bytes: PICTURES[n].0.to_vec(), picture: Some(PICTURES[n].1.into()), ..Default::default() })
}

impl Talk {
    fn comes(&mut self, message: i64, what: Value) {
        self.last += 1;
        let mut m = json!({ "message_id": message, "date": 1_798_100_000, "chat": { "id": SAM, "type": "private" }, "from": { "id": SAM, "is_bot": false, "first_name": "Sam", "last_name": "Lee" } });
        m.as_object_mut().unwrap().extend(what.as_object().cloned().unwrap_or_default());
        self.updates.push(json!({ "update_id": self.last, "message": m }));
    }
    /// Sam looks at the links there are.
    fn live(&mut self, links: &[Value]) {
        for l in links {
            let code = l["c"].as_str().unwrap_or_default();
            let on = l.get("off").is_none();
            let n = self.opened.len() as i64 * 10;
            match self.opened.get_mut(code) {
                None if on => {
                    self.opened.insert(code.into(), (Instant::now(), 0));
                    self.comes(n + 1, json!({ "text": format!("/start {code}") }));
                }
                Some((when, done @ 0)) if when.elapsed() > Duration::from_millis(1500) => {
                    *done = 1;
                    self.comes(n - 8, json!({ "photo": [{}], "caption": "From the boat\nyesterday" }));
                    self.comes(n - 7, json!({ "document": { "file_name": "Group photo.jpg" } }));
                    self.comes(n - 6, json!({ "text": "That's all!" }));
                    self.comes(n - 5, json!({ "video_note": {} }));
                }
                Some((_, done @ 1)) if !on => {
                    *done = 2;
                    self.comes(n - 7, json!({ "document": { "file_name": "Late.jpg" } }));
                }
                _ => {}
            }
        }
    }
}

impl BotApi for Bots {
    fn ask(&self, key: &str, method: &str, form: &[(&str, String)]) -> Result<Value, Refused> {
        if AWAY.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(refused(0, "Can't reach Telegram's bot server. Check your internet connection."));
        }
        if key.starts_with("1111") {
            return Err(refused(401, "Unauthorized"));
        }
        let of = |k: &str| form.iter().find(|f| f.0 == k).map(|f| f.1.as_str()).unwrap_or_default();
        let number = |k: &str| of(k).parse::<i64>().unwrap_or(0);
        let list = || self.0.lock().unwrap_or_else(PoisonError::into_inner).pinned();
        let mut t = self.1.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(match method {
            "getMe" => json!({ "id": BOT, "is_bot": true, "first_name": "My uploads", "username": "my_uploads_bot" }),
            "getWebhookInfo" => json!({ "url": "" }),
            "getChatMember" if self.0.lock().unwrap_or_else(PoisonError::into_inner).admins.contains(&BOT) => json!({ "status": "administrator", "can_post_messages": true }),
            "getChatMember" => json!({ "status": "left" }),
            "getChat" if number("chat_id") == SAM => json!({ "id": SAM, "pinned_message": t.pinned }),
            "getChat" => json!({ "pinned_message": list().map(|text| json!({ "text": text })) }),
            "sendMessage" => {
                let m = json!({ "message_id": 1000 + t.said.len(), "text": of("text") });
                SAID.lock().unwrap_or_else(PoisonError::into_inner).push(of("text").into());
                t.said.push(m.clone());
                m
            }
            "pinChatMessage" => {
                t.pinned = t.said.get((number("message_id") - 1000) as usize).cloned();
                json!(true)
            }
            "unpinAllChatMessages" => {
                t.pinned = None;
                json!(true)
            }
            "copyMessage" => {
                let s = sent(number("message_id")).ok_or_else(|| refused(400, "Bad Request: message to copy not found"))?;
                let mut server = self.0.lock().unwrap_or_else(PoisonError::into_inner);
                let caption = of("caption").to_string();
                let name = if s.name.is_empty() { "photo.jpg".into() } else { s.name.clone() };
                server.just_stored(CHANNEL, Stored { caption, name, ..s }).map_err(|_| refused(400, "Bad Request"))?;
                json!({ "message_id": server.messages.len() })
            }
            "getUpdates" => {
                let from = number("offset");
                drop(t);
                let until = Instant::now() + Duration::from_secs(2);
                loop {
                    let links = list().and_then(|l| crate::meta::parse_caption(&l)).and_then(|m| m.get("lk")?.as_array().cloned()).unwrap_or_default();
                    let mut t = self.1.lock().unwrap_or_else(PoisonError::into_inner);
                    t.updates.retain(|u| u["update_id"].as_i64() >= Some(from));
                    t.live(&links);
                    if !t.updates.is_empty() || Instant::now() > until {
                        break json!(t.updates);
                    }
                    drop(t);
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            _ => json!(true),
        })
    }
}

//! The person's own chats: what's in them, taking files out of them into storage, and sending stored files to them.
//! Telegram copies the messages itself; nothing is downloaded or uploaded.
use super::second::doc_of;
use super::*;

/// A group, channel or person this account talks with. Its files have the place "chat:" and this id.
#[derive(Debug, Clone, PartialEq)]
pub struct Chat {
    pub id: String,
    pub title: String,
    /// saved, group, channel, user or bot.
    pub kind: &'static str,
    /// It has topics.
    pub forum: bool,
    /// This account may write in it.
    pub post: bool,
    /// A channel this account made.
    pub mine: bool,
}

/// A file in a chat.
#[derive(Debug, Clone)]
pub struct Found {
    pub item: RawItem,
    /// What was written with it.
    pub text: String,
    /// 1 is General. Only in groups with topics.
    pub topic: Option<i64>,
    pub doc: Option<i64>,
}
pub struct Page {
    pub files: Vec<Found>,
    /// Where the page after this one starts.
    pub next: Option<i64>,
    pub count: Option<usize>,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    All,
    Video,
    Photo,
    File,
    Music,
}
/// What to look for in a chat.
#[derive(Default, Clone, Copy)]
pub struct Wanted<'a> {
    pub kind: Sort,
    pub query: &'a str,
    pub topic: Option<i64>,
    /// Only older than this message.
    pub before: Option<i64>,
    pub limit: i32,
}

const MOST: usize = 500;

impl Telegram {
    /// Saved Messages, and then the chats in the order Telegram has them.
    pub async fn talks(&self) -> Res<Vec<Chat>> {
        let mine = self.channel_of("main")?;
        let mut out = vec![Chat { id: "self".into(), title: "Saved Messages".into(), kind: "saved", forum: false, post: true, mine: false }];
        let mut peers = HashMap::from([("self".to_string(), enums::InputPeer::PeerSelf)]);
        self.dialogs(|dialogs, chats, users| {
            for d in dialogs {
                let enums::Dialog::Dialog(d) = d else { continue };
                if let Some((c, peer)) = talk(&d.peer, &chats, &users).filter(|c| mine.is_none_or(|m| c.0.id != format!("-100{}", m.0)) && !peers.contains_key(&c.0.id)) {
                    peers.insert(c.id.clone(), peer);
                    out.push(c);
                }
            }
            out.len() > MOST
        }).await?;
        lock(&self.talks).extend(peers);
        Ok(out)
    }

    /// Whether files of this chat can be asked for already. If not: `talks` first.
    pub fn knows(&self, chat: &str) -> bool {
        lock(&self.talks).contains_key(chat)
    }

    /// Everything in a chat that's an app's storage, with the app's own details.
    pub async fn stored_in(&self, chat: &str) -> Res<Vec<RawItem>> {
        let src = format!("chat:{chat}");
        let (mut out, mut seen) = (vec![], 0);
        let mut r = functions::messages::GetHistory { peer: self.peer(&src)?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 };
        while let Some(next) = self.page(self.ask(&r).await?, &src, r.offset_id, &mut out, &mut seen, &|_| {})? {
            r.offset_id = next;
        }
        Ok(out)
    }

    /// One page of a chat's files, newest first.
    pub async fn talk_files(&self, chat: &str, forum: bool, w: Wanted<'_>) -> Res<Page> {
        let src = format!("chat:{chat}");
        let peer = self.peer(&src)?;
        let filter = match w.kind {
            Sort::All => enums::MessagesFilter::InputMessagesFilterEmpty,
            Sort::Video => enums::MessagesFilter::InputMessagesFilterVideo,
            Sort::Photo => enums::MessagesFilter::InputMessagesFilterPhotos,
            Sort::File => enums::MessagesFilter::InputMessagesFilterDocument,
            Sort::Music => enums::MessagesFilter::InputMessagesFilterMusic,
        };
        let limit = w.limit.clamp(1, 100);
        let offset_id = w.before.unwrap_or(0) as i32;
        let topic = w.topic.filter(|t| *t != 1).map(|t| t as i32);
        let got = if w.kind != Sort::All || !w.query.is_empty() {
            self.ask(&functions::messages::Search {
                peer, q: w.query.into(), from_id: None, saved_peer_id: None, saved_reaction: None, top_msg_id: topic, filter, min_date: 0, max_date: 0, offset_id, add_offset: 0, limit, max_id: 0, min_id: 0, hash: 0,
            }).await?
        } else if let Some(msg_id) = topic {
            self.ask(&functions::messages::GetReplies { peer, msg_id, offset_id, offset_date: 0, add_offset: 0, limit, max_id: 0, min_id: 0, hash: 0 }).await?
        } else {
            self.ask(&functions::messages::GetHistory { peer, offset_id, offset_date: 0, add_offset: 0, limit, max_id: 0, min_id: 0, hash: 0 }).await?
        };
        let (whole, count) = match &got {
            enums::messages::Messages::Messages(m) => (true, Some(m.messages.len())),
            enums::messages::Messages::Slice(m) => (false, Some(m.count as usize)),
            enums::messages::Messages::ChannelMessages(m) => (false, Some(m.count as usize)),
            enums::messages::Messages::NotModified(_) => (true, None),
        };
        let messages = messages_in(got)?;
        // Telegram sometimes gives a page that isn't full before the end: only an empty one is the end.
        let next = messages.iter().map(enums::Message::id).min().filter(|o| !whole && *o > 1 && (offset_id == 0 || *o < offset_id)).map(i64::from);
        let mut files = vec![];
        for m in messages {
            let enums::Message::Message(x) = &m else { continue };
            let text = x.message.chars().take(400).collect();
            // General is what isn't posted in any other topic.
            let topic = forum.then(|| match &x.reply_to {
                Some(enums::MessageReplyHeader::Header(h)) if h.forum_topic => h.reply_to_top_id.or(h.reply_to_msg_id).unwrap_or(1).into(),
                _ => 1,
            });
            if w.topic == Some(1) && topic != Some(1) {
                continue;
            }
            let Some((mut item, Some(place))) = to_raw(m, &src) else { continue };
            // Other people's words aren't Nimbus's details, but a file it named keeps that name.
            if let Some(meta) = item.meta.take().filter(|m| !m.contains_key("vk")) {
                if let Some(n) = meta.get("n").and_then(Value::as_str).filter(|n| !n.is_empty()) {
                    item.name = n.into();
                }
            }
            let doc = doc_of(&place);
            lock(&self.places).insert((item.src.clone(), item.id), place);
            files.push(Found { item, text, topic, doc });
        }
        Ok(Page { files, next, count })
    }

    /// A group's topics, General first.
    pub async fn talk_topics(&self, chat: &str) -> Res<Vec<(i64, String)>> {
        let mut r = functions::messages::GetForumTopics { peer: self.peer(&format!("chat:{chat}"))?, q: None, offset_date: 0, offset_id: 0, offset_topic: 0, limit: 100 };
        let mut out: Vec<(i64, String)> = vec![];
        for _ in 0..20 {
            let enums::messages::ForumTopics::Topics(got) = self.ask(&r).await?;
            let n = got.topics.len();
            let mut last = None;
            for t in got.topics {
                let enums::ForumTopic::Topic(t) = t else { continue };
                last = Some((t.id, t.top_message));
                if !out.iter().any(|o| o.0 == i64::from(t.id)) {
                    out.push((t.id.into(), if t.id == 1 { "General".into() } else if t.title.is_empty() { "Topic".into() } else { t.title }));
                }
            }
            let Some((id, top)) = last.filter(|_| n >= 100) else { break };
            (r.offset_topic, r.offset_id) = (id, top);
            r.offset_date = got.messages.iter().find_map(|m| match m {
                enums::Message::Message(m) if m.id == top => Some(m.date),
                enums::Message::Service(m) if m.id == top => Some(m.date),
                _ => None,
            }).unwrap_or(0);
        }
        if !out.iter().any(|t| t.0 == 1) {
            out.insert(0, (1, "General".into()));
        }
        out.sort_by_key(|t| t.0 != 1);
        Ok(out)
    }

    /// Up to 100 files of one chat, copied into storage without their words. None: that one couldn't be.
    pub async fn take(&self, src: &str, wanted: &[i64]) -> Res<Vec<Option<RawItem>>> {
        self.take_to(src, wanted, "main").await
    }
    pub async fn take_to(&self, src: &str, wanted: &[i64], to: &str) -> Res<Vec<Option<RawItem>>> {
        let marks: Vec<i64> = wanted.iter().map(|_| i64::from_le_bytes(random())).collect();
        let made = match self.forward(self.peer(src)?, wanted.iter().map(|i| *i as i32).collect(), marks.clone(), self.peer(to)?, How { silent: true, words: false }).await {
            Err(e) if e.is("MESSAGE_ID_INVALID") => return Ok(vec![None; wanted.len()]),
            x => x?,
        };
        let updates = match made {
            enums::Updates::Updates(u) => u.updates,
            enums::Updates::Combined(u) => u.updates,
            _ => vec![],
        };
        let (mut new, mut there) = (HashMap::new(), HashMap::new());
        for u in updates {
            match u {
                enums::Update::MessageId(m) => drop(new.insert(m.random_id, m.id)),
                enums::Update::NewMessage(m) => drop(there.insert(m.message.id(), m.message)),
                enums::Update::NewChannelMessage(m) => drop(there.insert(m.message.id(), m.message)),
                _ => {}
            }
        }
        Ok(marks.iter().map(|m| self.raw(there.remove(new.get(m)?)?, to)).collect())
    }

    /// The number of the newest stored message.
    pub async fn newest(&self) -> Res<i64> {
        let r = functions::messages::GetHistory { peer: self.peer("main")?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 1, max_id: 0, min_id: 0, hash: 0 };
        Ok(messages_in(self.ask(&r).await?)?.iter().map(enums::Message::id).max().unwrap_or(0).into())
    }

    /// Copies of these files that were stored after this message, for when the app stopped before it heard of them. Each counts once.
    pub async fn taken(&self, docs: &[Option<i64>], after: i64) -> Res<Vec<Option<RawItem>>> {
        let mut r = functions::messages::GetHistory { peer: self.peer("main")?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: after as i32, hash: 0 };
        let mut there = vec![];
        for _ in 0..5 {
            let got = messages_in(self.ask(&r).await?)?;
            let Some(oldest) = got.iter().map(enums::Message::id).min() else { break };
            there.extend(got.into_iter().filter(|m| i64::from(m.id()) > after));
            if i64::from(oldest) <= after + 1 || oldest == r.offset_id {
                break;
            }
            r.offset_id = oldest;
        }
        let mut out = vec![None; docs.len()];
        for m in there.into_iter().rev() {
            let Some((item, Some(place))) = to_raw(m, "main") else { continue };
            let doc = doc_of(&place);
            if let Some(i) = (0..docs.len()).find(|i| out[*i].is_none() && doc.is_some() && docs[*i] == doc) {
                lock(&self.places).insert((item.src.clone(), item.id), place);
                out[i] = Some(item);
            }
        }
        Ok(out)
    }

    /// Up to 100 messages of one place, as the person's own and without Nimbus's details.
    pub async fn send_to(&self, src: &str, ids: &[i64], chat: &str) -> Res<()> {
        let marks = ids.iter().map(|_| i64::from_le_bytes(random())).collect();
        self.forward(self.peer(src)?, ids.iter().map(|i| *i as i32).collect(), marks, self.peer(&format!("chat:{chat}"))?, How { silent: false, words: false }).await.map(drop)
    }
}

fn talk(p: &enums::Peer, chats: &[enums::Chat], users: &[enums::User]) -> Option<(Chat, enums::InputPeer)> {
    let named = |t: &str| if t.trim().is_empty() { "Chat".to_string() } else { t.trim().to_string() };
    match p {
        enums::Peer::User(p) => users.iter().find_map(|u| match u {
            enums::User::User(u) if u.id == p.user_id && !u.is_self && !u.deleted => {
                let name = [u.first_name.as_deref(), u.last_name.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(" ");
                let peer = types::InputPeerUser { user_id: u.id, access_hash: u.access_hash? }.into();
                Some((Chat { id: u.id.to_string(), title: named(&name), kind: if u.bot { "bot" } else { "user" }, forum: false, post: true, mine: false }, peer))
            }
            _ => None,
        }),
        enums::Peer::Chat(p) => chats.iter().find_map(|c| match c {
            enums::Chat::Chat(c) if c.id == p.chat_id && !c.left && !c.deactivated => {
                Some((Chat { id: format!("-{}", c.id), title: named(&c.title), kind: "group", forum: false, post: true, mine: false }, types::InputPeerChat { chat_id: c.id }.into()))
            }
            _ => None,
        }),
        enums::Peer::Channel(p) => chats.iter().find_map(|c| match c {
            enums::Chat::Channel(c) if c.id == p.channel_id && !c.left && !super::spaces::is_space(c) && !super::party::is_party(c) => {
                let may = c.creator || c.admin_rights.as_ref().is_some_and(|enums::ChatAdminRights::Rights(r)| r.post_messages);
                let chat = Chat { id: format!("-100{}", c.id), title: named(&c.title), kind: if c.megagroup { "group" } else { "channel" }, forum: c.forum, post: c.megagroup || may, mine: c.creator && c.broadcast };
                Some((chat, types::InputPeerChannel { channel_id: c.id, access_hash: c.access_hash? }.into()))
            }
            _ => None,
        }),
    }
}

//! Nimbus TV's watch parties: each is a small Telegram group, made by whoever starts it, that the apps write short lines into.
//! What the lines say is the app's business (nimbus-tv/native/core/src/party.rs).
use super::spaces::invite_hash;
use super::*;

/// How such a group's name ends.
fn suffix(app: App) -> String {
    format!(" · {} party", app.name())
}
pub(super) fn is_party(c: &types::Channel) -> bool {
    c.megagroup && [App::Nimbus, App::Tv].iter().any(|a| c.title.ends_with(&suffix(*a)))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Party {
    pub id: String,
    /// With the number, what it takes to reach it again after a restart.
    pub hash: i64,
    pub title: String,
    /// This account made it.
    pub mine: bool,
    /// When this account came in, in milliseconds.
    pub date: i64,
}
/// Something written in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub id: i64,
    pub text: String,
    /// In milliseconds, to a whole second.
    pub date: i64,
}

impl Error {
    /// The group is gone, or this account isn't in it any more.
    pub fn party_over(&self) -> bool {
        ["CHANNEL_INVALID", "CHANNEL_PRIVATE", "CHAT_FORBIDDEN", "USER_BANNED_IN_CHANNEL", "CHAT_WRITE_FORBIDDEN"].iter().any(|n| self.is(n))
    }
    /// Telegram asks to wait this many seconds.
    pub fn flood(&self) -> Option<i64> {
        match self {
            Error::Telegram { name, value, .. } if name.starts_with("FLOOD") => Some(value.map_or(10, i64::from)),
            _ => None,
        }
    }
}

impl Telegram {
    fn party(&self, c: &types::Channel) -> Option<Party> {
        let title = c.title.strip_suffix(&suffix(self.app)).filter(|_| c.megagroup && !c.left)?.trim().to_string();
        let p = Party { id: c.id.to_string(), hash: c.access_hash?, title, mine: c.creator, date: i64::from(c.date) * 1000 };
        self.party_known(&p);
        Some(p)
    }
    /// Remembers how to reach it.
    pub fn party_known(&self, p: &Party) {
        let Ok(channel_id) = p.id.parse() else { return };
        lock(&self.talks).insert(format!("party:{}", p.id), types::InputPeerChannel { channel_id, access_hash: p.hash }.into());
    }
    fn party_channel(&self, id: &str) -> Res<enums::InputChannel> {
        match self.peer(&format!("party:{id}"))? {
            enums::InputPeer::Channel(c) => Ok(types::InputChannel { channel_id: c.channel_id, access_hash: c.access_hash }.into()),
            _ => Err(Error::Other("The watch party ended.".into())),
        }
    }

    /// A new one, with its first line and its invite link. Nothing half-made stays.
    pub async fn make_party(&self, title: &str, first: &str) -> Res<(Party, String)> {
        let title: String = title.trim().chars().take(80).collect();
        let name = self.app.name();
        let made = self.ask(&functions::channels::CreateChannel {
            broadcast: false, megagroup: true, for_import: false, forum: false, title: format!("{title}{}", suffix(self.app)),
            about: format!("A {name} watch party. {name} keeps everyone's video in step; it ends when the one who started it ends it."), geo_point: None, address: None, ttl_period: None,
        }).await?;
        let p = chats_in(made).iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.party(c) } else { None }).ok_or_else(|| Error::Other("Telegram didn't make the party's group. Try again.".into()))?;
        let rest = async {
            // New members see what came before (the app doesn't rely on it, but it helps).
            let _ = self.ask(&functions::channels::TogglePreHistoryHidden { channel: self.party_channel(&p.id)?, enabled: false }).await;
            if let Some(id) = self.party_say(&p.id, first).await? {
                let _ = self.pin(&format!("party:{}", p.id), id).await;
            }
            self.group_link(&format!("party:{}", p.id)).await
        };
        match rest.await {
            Ok(link) => Ok((p, link)),
            Err(e) => {
                let _ = self.end_party(&p.id).await;
                Err(e)
            }
        }
    }

    pub async fn join_party(&self, link: &str) -> Res<Party> {
        invite_hash(link).ok_or_else(|| Error::Other("That isn't an invite link. It looks like t.me/+AbCdEf…".into()))?;
        let wrong = format!("That link isn't for a {} watch party.", self.app.name());
        let chats = self.join_group(link, &suffix(self.app), &wrong).await?;
        chats.iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.party(c) } else { None }).ok_or(Error::Other(wrong))
    }

    /// Those this account is in.
    pub async fn parties(&self) -> Res<Vec<Party>> {
        let mut out: Vec<Party> = vec![];
        self.chats(|chats| {
            for c in &chats {
                let enums::Chat::Channel(c) = c else { continue };
                if let Some(p) = self.party(c).filter(|p| !out.iter().any(|o| o.id == p.id)) { out.push(p) }
            }
            false
        }).await?;
        Ok(out)
    }

    /// What was written after this line, oldest first; at most the newest hundred.
    pub async fn party_lines(&self, id: &str, after: i64) -> Res<Vec<Line>> {
        let got = self.ask(&functions::messages::GetHistory { peer: self.peer(&format!("party:{id}"))?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: after as i32, hash: 0 }).await?;
        let mut out: Vec<Line> = messages_in(got)?.into_iter().filter_map(|m| match m {
            enums::Message::Message(m) if i64::from(m.id) > after => Some(Line { id: m.id.into(), text: m.message, date: i64::from(m.date) * 1000 }),
            _ => None,
        }).collect();
        out.sort_by_key(|l| l.id);
        Ok(out)
    }
    /// Answers with the line's number, when Telegram says it.
    pub async fn party_say(&self, id: &str, text: &str) -> Res<Option<i64>> {
        let sent = self.ask(&functions::messages::SendMessage {
            no_webpage: true, silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false,
            peer: self.peer(&format!("party:{id}"))?, reply_to: None, message: text.into(), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None,
            schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None, rich_message: None,
        }).await?;
        let all = match sent {
            enums::Updates::Updates(u) => u.updates,
            enums::Updates::Combined(u) => u.updates,
            enums::Updates::UpdateShortSentMessage(u) => return Ok(Some(u.id.into())),
            _ => vec![],
        };
        Ok(all.iter().find_map(|u| match u {
            enums::Update::NewChannelMessage(m) => Some(m.message.id().into()),
            _ => None,
        }))
    }

    /// Both are fine when it's gone already.
    pub async fn leave_party(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::LeaveChannel { channel: self.party_channel(id)? }).await.map(drop);
        self.left_party(id, r)
    }
    /// For everyone in it.
    pub async fn end_party(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::DeleteChannel { channel: self.party_channel(id)? }).await.map(drop);
        self.left_party(id, r)
    }
    fn left_party(&self, id: &str, r: Res<()>) -> Res<()> {
        match r {
            Err(e) if !e.party_over() && !e.is("USER_NOT_PARTICIPANT") => Err(e),
            _ => { lock(&self.talks).remove(&format!("party:{id}")); Ok(()) }
        }
    }
}

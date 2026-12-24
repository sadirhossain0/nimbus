//! Nimbus TV's shared libraries: each is a private Telegram channel its owner's app keeps filled with copies of the titles they picked.
//! Telegram copies the messages itself; nothing is uploaded again. What goes in and what's read of it is the app's business
//! (nimbus-tv/native/core/src/shares.rs).
use super::*;

/// How such a channel's name ends.
fn suffix(app: App) -> String {
    format!(" · {}", app.name())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Share {
    pub id: String,
    /// With the number, what it takes to reach it again after a restart. Written as text, like the web app does.
    pub hash: String,
    /// The channel's name, as it is in Telegram.
    pub title: String,
}
/// What to copy into one: a stored message, and what its copy says of itself.
#[derive(Debug, Clone)]
pub struct Copy {
    pub src: String,
    pub id: i64,
    pub name: String,
    pub meta: Meta,
}

impl Telegram {
    /// Those in the list that are somebody else's.
    fn share(&self, c: &types::Channel) -> Option<Share> {
        let s = Share { id: c.id.to_string(), hash: c.access_hash?.to_string(), title: c.title.clone() };
        if !c.broadcast || c.left || !c.title.ends_with(&suffix(self.app)) { return None }
        self.share_known(&s.id, &s.hash);
        Some(s)
    }
    /// Remembers how to reach it.
    pub fn share_known(&self, id: &str, hash: &str) {
        let (Ok(channel_id), Ok(access_hash)) = (id.parse(), hash.parse()) else { return };
        lock(&self.talks).insert(format!("share:{id}"), types::InputPeerChannel { channel_id, access_hash }.into());
    }
    fn share_channel(&self, id: &str) -> Res<enums::InputChannel> {
        match self.peer(&format!("share:{id}"))? {
            enums::InputPeer::Channel(c) => Ok(types::InputChannel { channel_id: c.channel_id, access_hash: c.access_hash }.into()),
            _ => Err(Error::Other("This shared library isn't available any more.".into())),
        }
    }

    /// A new one with its first message, which says what it is, and its invite link. Nothing half-made stays.
    pub async fn make_share(&self, title: &str, about: &Meta) -> Res<(Share, String)> {
        let (name, end) = (self.app.name(), suffix(self.app));
        let title: String = title.trim().chars().take(100).collect();
        let made = self.ask(&functions::channels::CreateChannel {
            broadcast: true, megagroup: false, for_import: false, forum: false, title: format!("{title}{end}"), about: format!("Shared with {name}. Open it in {name} with this Telegram account."),
            geo_point: None, address: None, ttl_period: None,
        }).await?;
        let s = chats_in(made).iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.share(c) } else { None }).ok_or_else(|| Error::Other("Telegram didn't make the channel. Try again.".into()))?;
        let src = format!("share:{}", s.id);
        let rest = async {
            let first = self.ask(&functions::messages::SendMessage {
                no_webpage: true, silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false,
                peer: self.peer(&src)?, reply_to: None, message: meta::build_caption(self.app, "", about), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None,
                schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None, rich_message: None,
            }).await?;
            if let Ok(m) = self.sent(first, &src).await { let _ = self.pin(&src, m.id).await; }
            self.group_link(&src).await
        };
        match rest.await {
            Ok(link) => Ok((s, link)),
            Err(e) => {
                let _ = self.delete_share(&s.id).await;
                Err(e)
            }
        }
    }

    /// Those other people share with this account, as far as their names tell.
    pub async fn shares(&self) -> Res<Vec<Share>> {
        let mut out: Vec<Share> = vec![];
        self.chats(|chats| {
            for c in &chats {
                let enums::Chat::Channel(c) = c else { continue };
                if let Some(s) = self.share(c).filter(|s| !c.creator && !out.iter().any(|o| o.id == s.id)) { out.push(s) }
            }
            false
        }).await?;
        Ok(out)
    }
    pub async fn join_share(&self, link: &str) -> Res<Share> {
        let wrong = format!("That link isn't for a {} shared library.", self.app.name());
        let chats = self.join_named(link, &suffix(self.app), true, &wrong).await?;
        chats.iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.share(c) } else { None }).ok_or(Error::Other(wrong))
    }

    /// Everything in it, the message about it too.
    pub async fn share_items(&self, id: &str) -> Res<Vec<RawItem>> {
        let src = format!("share:{id}");
        let (mut out, mut seen) = (vec![], 0);
        let mut r = functions::messages::GetHistory { peer: self.peer(&src)?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 };
        while let Some(next) = self.page(self.ask(&r).await?, &src, r.offset_id, &mut out, &mut seen, &|_| {})? {
            r.offset_id = next;
        }
        Ok(out)
    }
    /// Copies up to 100 messages of the person's own into it, without what's written there; what a copy says is written next. Answers
    /// how many didn't arrive. One left without words is taken away the next time the share is looked at.
    pub async fn copy_to_share(&self, id: &str, what: &[Copy]) -> Res<usize> {
        let to = format!("share:{id}");
        let mut missed = 0;
        for src in ["main", "saved"] {
            let some: Vec<&Copy> = what.iter().filter(|c| c.src == src).collect();
            if some.is_empty() { continue }
            let made = self.take_to(src, &some.iter().map(|c| c.id).collect::<Vec<_>>(), &to).await?;
            for (c, new) in some.iter().zip(made) {
                let Some(new) = new else { missed += 1; continue };
                match self.update_meta(&to, new.id, &c.name, &c.meta).await {
                    Err(e) if e.flood().is_some() || matches!(e, Error::Offline) => return Err(e),
                    Err(_) => missed += 1,
                    Ok(()) => {}
                }
            }
        }
        Ok(missed + what.iter().filter(|c| c.src != "main" && c.src != "saved").count())
    }

    /// Both are fine when it's gone already.
    pub async fn leave_share(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::LeaveChannel { channel: self.share_channel(id)? }).await.map(drop);
        self.left_share(id, r)
    }
    /// For everyone in it.
    pub async fn delete_share(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::DeleteChannel { channel: self.share_channel(id)? }).await.map(drop);
        self.left_share(id, r)
    }
    fn left_share(&self, id: &str, r: Res<()>) -> Res<()> {
        match r {
            Err(e) if !e.party_over() && !e.is("USER_NOT_PARTICIPANT") => return Err(e),
            _ => {}
        }
        let src = format!("share:{id}");
        lock(&self.talks).remove(&src);
        lock(&self.places).retain(|k, _| k.0 != src);
        Ok(())
    }
}

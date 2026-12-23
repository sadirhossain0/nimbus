//! Another of the person's accounts holds a copy of the library in a private channel of its own, where this account may post.
use super::*;

/// How such a channel's name starts, in every app.
pub(crate) fn copy_title(app: App) -> String {
    format!("{} copy · ", app.name())
}

/// A message in the copy: the Telegram file it holds (None for one without a file) and its details.
#[derive(Debug, Clone, PartialEq)]
pub struct There {
    pub id: i64,
    pub doc: Option<i64>,
    pub meta: Option<Meta>,
    pub folder_marker: bool,
}

pub(super) fn doc_of(p: &Place) -> Option<i64> {
    match &p.file {
        enums::InputFileLocation::InputDocumentFileLocation(d) => Some(d.id),
        enums::InputFileLocation::InputPhotoFileLocation(p) => Some(p.id),
        _ => None,
    }
}
fn ids(c: &Channel) -> Res<(i64, i64)> {
    c.id.parse().ok().zip(c.hash.parse().ok()).ok_or_else(|| Error::Other("The saved channel isn't readable.".into()))
}
pub(super) fn peer(c: &Channel) -> Res<enums::InputPeer> {
    let (channel_id, access_hash) = ids(c)?;
    Ok(types::InputPeerChannel { channel_id, access_hash }.into())
}
pub(super) fn channel(c: &Channel) -> Res<enums::InputChannel> {
    let (channel_id, access_hash) = ids(c)?;
    Ok(types::InputChannel { channel_id, access_hash }.into())
}
pub(super) fn known(c: &types::Channel) -> Option<Channel> {
    Some(Channel { id: c.id.to_string(), hash: c.access_hash?.to_string(), title: c.title.clone() })
}

impl Telegram {
    /// The copies this account holds, and those of other accounts it may add to.
    pub async fn copy_channels(&self) -> Res<(Vec<Channel>, Vec<Channel>)> {
        let title = copy_title(self.app);
        let (mut own, mut posting) = (vec![], vec![]);
        self.chats(|chats| {
            for c in chats {
                let enums::Chat::Channel(c) = c else { continue };
                if !c.broadcast || c.left || !c.title.starts_with(&title) {
                    continue;
                }
                let may_post = c.admin_rights.as_ref().is_some_and(|enums::ChatAdminRights::Rights(r)| r.post_messages);
                let list = if c.creator { &mut own } else if may_post { &mut posting } else { continue };
                list.extend(known(&c).filter(|c| !list.contains(c)));
            }
            false
        }).await?;
        Ok((own, posting))
    }

    /// With `other` signed in: makes the channel there and lets this account post in it. Nothing half-made stays.
    pub async fn make_copy_channel(&self, other: &Telegram) -> Res<Channel> {
        let (me, them) = (self.account().await?, other.account().await?);
        if me.id == them.id {
            return Err(Error::Other("That's the account you're using now. Sign in with your other phone number.".into()));
        }
        let name = self.app.name();
        let title: String = format!("{}{}", copy_title(self.app), me.name).chars().take(120).collect();
        let about = format!("A copy of a {name} library. Don't delete it; to use it, sign in to {name} with this account.");
        let made = other.make_channel(&title, about).await?.into_iter().find_map(|c| if let enums::Chat::Channel(c) = c { known(&c) } else { None });
        let there = made.ok_or_else(|| Error::Other("Telegram didn't create the channel. Try again.".into()))?;
        let r = self.join_copy(other, &there, &me).await;
        if r.is_err() {
            let _ = other.ask(&functions::channels::DeleteChannel { channel: channel(&there)? }).await;
        }
        r
    }

    async fn join_copy(&self, other: &Telegram, there: &Channel, me: &Account) -> Res<Channel> {
        let odd = |t: &str| Error::Other(format!("{t} Try again."));
        let invite = functions::messages::ExportChatInvite { legacy_revoke_permanent: false, request_needed: false, peer: peer(there)?, expire_date: None, usage_limit: Some(1), title: Some(self.app.name().into()), subscription_pricing: None };
        let enums::ExportedChatInvite::ChatInviteExported(invite) = other.ask(&invite).await? else { return Err(odd("Telegram didn't make an invite link.")) };
        let hash = invite.link.trim_end_matches('/').rsplit('/').next().unwrap_or_default().trim_start_matches('+').to_string();
        let no_entry = || odd("Your main account couldn't join the new channel.");
        let enums::messages::ChatInviteJoinResult::Ok(joined) = self.ask(&functions::messages::ImportChatInvite { hash }).await? else { return Err(no_entry()) };
        // Each account has its own way of reaching the channel.
        let mine = chats_in(joined.updates).into_iter().find_map(|c| if let enums::Chat::Channel(c) = c { known(&c).filter(|c| c.id == there.id) } else { None }).ok_or_else(no_entry)?;
        let who = functions::channels::GetParticipants { channel: channel(there)?, filter: enums::ChannelParticipantsFilter::ChannelParticipantsRecent, offset: 0, limit: 10, hash: 0 };
        let enums::channels::ChannelParticipants::Participants(who) = other.ask(&who).await? else { return Err(no_entry()) };
        let user_id = who.users.into_iter().find_map(|u| match u {
            enums::User::User(u) if u.id.to_string() == me.id => Some(types::InputUser { user_id: u.id, access_hash: u.access_hash? }.into()),
            _ => None,
        }).ok_or_else(no_entry)?;
        let rights = types::ChatAdminRights {
            change_info: false, post_messages: true, edit_messages: false, delete_messages: false, ban_users: false, invite_users: false, pin_messages: false, add_admins: false, anonymous: false,
            manage_call: false, other: false, manage_topics: false, post_stories: false, edit_stories: false, delete_stories: false, manage_direct_messages: false, manage_ranks: false,
            manage_linked_peers: false, manage_welcome_messages: false,
        };
        other.ask(&functions::channels::EditAdmin { channel: channel(there)?, user_id, admin_rights: rights.into(), rank: Some(self.app.name().into()) }).await?;
        // Good for one person, who has come in: only tidying up.
        let _ = other.ask(&functions::messages::EditExportedChatInvite { revoked: true, peer: peer(there)?, link: invite.link, expire_date: None, usage_limit: None, request_needed: None, title: None }).await;
        Ok(mine)
    }

    /// Up to 100 stored messages of one place, copied by Telegram itself. Answers with each one's number there; None: it couldn't be.
    pub async fn copy_into(&self, to: &Channel, src: &str, wanted: &[i64]) -> Res<Vec<Option<i64>>> {
        let marks: Vec<i64> = wanted.iter().map(|_| i64::from_le_bytes(random())).collect();
        let made = match self.forward(self.peer(src)?, wanted.iter().map(|i| *i as i32).collect(), marks.clone(), peer(to)?, How { silent: true, words: true }).await {
            // All of them are gone here.
            Err(e) if e.is("MESSAGE_ID_INVALID") => return Ok(vec![None; wanted.len()]),
            x => x?,
        };
        let updates = match made {
            enums::Updates::Updates(u) => u.updates,
            enums::Updates::Combined(u) => u.updates,
            _ => vec![],
        };
        let new: HashMap<i64, i64> = updates.into_iter().filter_map(|u| if let enums::Update::MessageId(m) = u { Some((m.random_id, m.id.into())) } else { None }).collect();
        Ok(marks.iter().map(|m| new.get(m).copied()).collect())
    }

    /// Gives a copy the details the original has now. False: it was deleted there.
    pub async fn copy_details(&self, to: &Channel, id: i64, name: &str, m: &Meta) -> Res<bool> {
        match self.write_caption(peer(to)?, id, name, m).await {
            Err(e) if e.is("MESSAGE_ID_INVALID") => Ok(false),
            x => x.map(|()| true),
        }
    }

    /// The number of the newest message in the copy.
    pub async fn copy_newest(&self, to: &Channel) -> Res<i64> {
        let r = functions::messages::GetHistory { peer: peer(to)?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 1, max_id: 0, min_id: 0, hash: 0 };
        Ok(messages_in(self.ask(&r).await?)?.iter().map(enums::Message::id).max().unwrap_or(0).into())
    }

    /// Everything in the copy.
    pub async fn copy_list(&self, to: &Channel) -> Res<Vec<There>> {
        let mut out = vec![];
        let mut r = functions::messages::GetHistory { peer: peer(to)?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 };
        loop {
            let got = self.ask(&r).await?;
            let whole = matches!(got, enums::messages::Messages::Messages(_));
            let messages = messages_in(got)?;
            let oldest = messages.iter().map(enums::Message::id).min();
            out.extend(messages.into_iter().filter_map(|m| to_raw(m, "main")).map(|(i, p)| There { id: i.id, doc: p.as_ref().and_then(doc_of), meta: i.meta, folder_marker: i.folder_marker }));
            match oldest.filter(|o| !whole && (r.offset_id == 0 || *o < r.offset_id) && *o > 1) {
                Some(o) => r.offset_id = o,
                None => return Ok(out),
            }
        }
    }

    /// The Telegram file behind each of these. The same file keeps its number wherever it's copied to.
    pub async fn file_ids(&self, items: &[RawItem]) -> Res<HashMap<(String, i64), i64>> {
        let key = |i: &RawItem| (i.src.clone(), i.id);
        for src in ["main", "saved"] {
            let lost: Vec<i64> = {
                let places = lock(&self.places);
                items.iter().filter(|i| i.src == src && !i.folder_marker && !places.contains_key(&key(i))).map(|i| i.id).collect()
            };
            for ids in lost.chunks(100) {
                self.fresh_many(src, ids).await?;
            }
        }
        let places = lock(&self.places);
        Ok(items.iter().filter_map(|i| Some((key(i), doc_of(places.get(&key(i))?)?))).collect())
    }
}

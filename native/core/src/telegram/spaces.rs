//! Shared spaces: each is a Telegram group several people keep files in. Telegram's own rules decide who may do what: everyone in it may
//! add (unless its owner allows only themselves), people change what they added, and its owner may delete anything.
use super::*;

/// How such a group's name ends, in every app.
fn suffix(app: App) -> String {
    format!(" · {} space", app.name())
}

/// Any of the apps': these are listed as spaces, not as chats.
pub(super) fn is_space(c: &types::Channel) -> bool {
    c.megagroup && [App::Nimbus, App::Tv].iter().any(|a| c.title.ends_with(&suffix(*a)))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Space {
    pub id: String,
    pub title: String,
    /// This account made it.
    pub mine: bool,
    /// Everyone in it may add files.
    pub open: bool,
}
/// A file in a space, and who added it.
#[derive(Debug, Clone, PartialEq)]
pub struct Shared {
    pub item: RawItem,
    pub by: String,
    pub name: String,
}
#[derive(Debug, Clone, PartialEq)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub owner: bool,
}

fn someone() -> String {
    "Someone".into()
}
fn full_name(u: &types::User) -> String {
    let name = [u.first_name.as_deref(), u.last_name.as_deref()].into_iter().flatten().filter(|n| !n.is_empty()).collect::<Vec<_>>().join(" ");
    if name.is_empty() { u.username.clone().unwrap_or_else(someone) } else { name }
}
/// The part of an invite link that counts.
pub(super) fn invite_hash(link: &str) -> Option<String> {
    let l = link.trim();
    let l = l.strip_prefix("https://").or_else(|| l.strip_prefix("http://")).unwrap_or(l);
    let hash = ["t.me/+", "t.me/joinchat/", "telegram.me/+", "telegram.me/joinchat/", "tg://join?invite="].iter().find_map(|p| l.strip_prefix(p))?;
    let hash: String = hash.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).collect();
    (hash.len() >= 4).then_some(hash)
}

impl Telegram {
    /// Remembers how to reach it.
    fn space(&self, c: &types::Channel) -> Option<Space> {
        let end = suffix(self.app);
        let title = c.title.strip_suffix(&end).filter(|_| c.megagroup && !c.left)?.trim().to_string();
        let peer = types::InputPeerChannel { channel_id: c.id, access_hash: c.access_hash? }.into();
        lock(&self.talks).insert(format!("space:{}", c.id), peer);
        let open = !matches!(&c.default_banned_rights, Some(enums::ChatBannedRights::Rights(r)) if r.send_media);
        Some(Space { id: c.id.to_string(), title: if title.is_empty() { "Space".into() } else { title }, mine: c.creator, open })
    }
    pub fn knows_space(&self, id: &str) -> bool {
        lock(&self.talks).contains_key(&format!("space:{id}"))
    }
    fn space_channel(&self, id: &str) -> Res<enums::InputChannel> {
        match self.peer(&format!("space:{id}"))? {
            enums::InputPeer::Channel(c) => Ok(types::InputChannel { channel_id: c.channel_id, access_hash: c.access_hash }.into()),
            _ => Err(Error::Other("This space isn't available any more.".into())),
        }
    }

    pub async fn spaces(&self) -> Res<Vec<Space>> {
        let mut out: Vec<Space> = vec![];
        self.chats(|chats| {
            for c in &chats {
                let enums::Chat::Channel(c) = c else { continue };
                if let Some(s) = self.space(c).filter(|s| !out.iter().any(|o| o.id == s.id)) {
                    out.push(s);
                }
            }
            false
        }).await?;
        Ok(out)
    }

    /// A new space with a link to it. Nothing half-made stays.
    pub async fn make_space(&self, title: &str) -> Res<(Space, String)> {
        let title: String = title.trim().chars().take(100).collect();
        let name = self.app.name();
        let made = self.ask(&functions::channels::CreateChannel {
            broadcast: false, megagroup: true, for_import: false, forum: false, title: format!("{}{}", if title.is_empty() { "Shared space" } else { &title }, suffix(self.app)),
            about: format!("A shared space in {name}: files everyone here keeps together. Open it in {name} to see them in folders."), geo_point: None, address: None, ttl_period: None,
        }).await?;
        let s = chats_in(made).iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.space(c) } else { None }).ok_or_else(|| Error::Other("Telegram didn't make the space's group. Try again.".into()))?;
        // People who join later see everything that's already there.
        let _ = self.ask(&functions::channels::TogglePreHistoryHidden { channel: self.space_channel(&s.id)?, enabled: false }).await;
        match self.space_link(&s.id).await {
            Ok(link) => Ok((s, link)),
            Err(e) => {
                let _ = self.delete_space(&s.id).await;
                Err(e)
            }
        }
    }

    /// A new link that lets anyone who has it in. Older ones go on working.
    pub async fn space_link(&self, id: &str) -> Res<String> {
        self.group_link(&format!("space:{id}")).await
    }
    pub(super) async fn group_link(&self, src: &str) -> Res<String> {
        let r = functions::messages::ExportChatInvite { legacy_revoke_permanent: false, request_needed: false, peer: self.peer(src)?, expire_date: None, usage_limit: None, title: Some(self.app.name().into()), subscription_pricing: None };
        match self.ask(&r).await? {
            enums::ExportedChatInvite::ChatInviteExported(i) => Ok(i.link),
            _ => Err(Error::Other("Telegram didn't make an invite link. Try again.".into())),
        }
    }

    /// Joins it with its link.
    pub async fn join_space(&self, link: &str) -> Res<Space> {
        let wrong = format!("That link isn't for a {} shared space.", self.app.name());
        let chats = self.join_group(link, &suffix(self.app), &wrong).await?;
        let s = chats.iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.space(c) } else { None }).ok_or(Error::Other(wrong))?;
        // The invite's copy of the group may not say who can add files: read it again.
        let again = self.ask(&functions::channels::GetChannels { id: vec![self.space_channel(&s.id)?] }).await;
        let chats = match again {
            Ok(enums::messages::Chats::Chats(c)) => c.chats,
            Ok(enums::messages::Chats::Slice(c)) => c.chats,
            _ => vec![],
        };
        Ok(chats.iter().find_map(|c| if let enums::Chat::Channel(c) = c { self.space(c) } else { None }).unwrap_or(s))
    }

    /// Joins a group whose name ends like this. The invite is looked at first, so a link to some other chat isn't joined by mistake.
    pub(super) async fn join_group(&self, link: &str, suffix: &str, wrong: &str) -> Res<Vec<enums::Chat>> {
        self.join_named(link, suffix, false, wrong).await
    }
    /// `wide`: a channel, not a group.
    pub(super) async fn join_named(&self, link: &str, suffix: &str, wide: bool, wrong: &str) -> Res<Vec<enums::Chat>> {
        let hash = invite_hash(link).ok_or_else(|| Error::Other("That isn't an invite link. It looks like t.me/+AbCdEf…".into()))?;
        let plain = |e: Error| match &e {
            Error::Telegram { name, .. } if name.starts_with("INVITE_HASH_") => Error::Other("This invite link doesn't work any more. Ask for a new one.".into()),
            Error::Telegram { name, .. } if name == "INVITE_REQUEST_SENT" => Error::Other("Your request to join was sent. Try again once it's accepted.".into()),
            Error::Telegram { name, .. } if name == "CHANNELS_TOO_MUCH" => Error::Other("You're in too many Telegram channels and groups. Leave one, then try again.".into()),
            _ => e,
        };
        let look = functions::messages::CheckChatInvite { hash: hash.clone() };
        let ours = |c: &enums::Chat| matches!(c, enums::Chat::Channel(c) if (if wide { c.broadcast } else { c.megagroup }) && c.title.ends_with(suffix));
        let there = match self.ask(&look).await.map_err(plain)? {
            enums::ChatInvite::Already(i) if ours(&i.chat) => Some(i.chat),
            enums::ChatInvite::Peek(i) if ours(&i.chat) => None,
            enums::ChatInvite::Invite(i) if (if wide { i.broadcast } else { i.megagroup }) && i.title.ends_with(suffix) => None,
            _ => return Err(Error::Other(wrong.into())),
        };
        Ok(match there {
            Some(c) => vec![c],
            None => match self.ask(&functions::messages::ImportChatInvite { hash }).await {
                Ok(enums::messages::ChatInviteJoinResult::Ok(j)) => chats_in(j.updates),
                Ok(_) => return Err(Error::Other("Telegram asks something before you can join. Open the link in Telegram.".into())),
                Err(e) if e.is("USER_ALREADY_PARTICIPANT") => match self.ask(&look).await.map_err(plain)? {
                    enums::ChatInvite::Already(i) => vec![i.chat],
                    _ => vec![],
                },
                Err(e) => return Err(plain(e)),
            },
        })
    }

    /// Every file in it, newest first, with who added it. `me` is this account's number.
    pub async fn space_files(&self, id: &str, me: &str) -> Res<Vec<Shared>> {
        let src = format!("space:{id}");
        let mut out = vec![];
        let mut r = functions::messages::GetHistory { peer: self.peer(&src)?, offset_id: 0, offset_date: 0, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 };
        loop {
            let got = self.ask(&r).await?;
            let whole = matches!(got, enums::messages::Messages::Messages(_));
            let names: HashMap<i64, String> = match &got {
                enums::messages::Messages::Messages(m) => &m.users[..],
                enums::messages::Messages::Slice(m) => &m.users[..],
                enums::messages::Messages::ChannelMessages(m) => &m.users[..],
                enums::messages::Messages::NotModified(_) => &[],
            }.iter().filter_map(|u| if let enums::User::User(u) = u { Some((u.id, u.first_name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| full_name(u)))) } else { None }).collect();
            let messages = messages_in(got)?;
            let oldest = messages.iter().map(enums::Message::id).min();
            for m in messages {
                let by = match &m {
                    enums::Message::Message(x) if x.out => me.to_string(),
                    enums::Message::Message(types::Message { from_id: Some(enums::Peer::User(p)), .. }) => p.user_id.to_string(),
                    _ => String::new(),
                };
                let name = by.parse().ok().and_then(|n: i64| names.get(&n)).cloned().unwrap_or_else(someone);
                // A file: the rest of what people write in the group isn't shown.
                if let Some(item) = self.raw(m, &src).filter(|i| !i.folder_marker) {
                    out.push(Shared { item, by, name });
                }
            }
            match oldest.filter(|o| !whole && (r.offset_id == 0 || *o < r.offset_id) && *o > 1) {
                Some(o) => r.offset_id = o,
                None => return Ok(out),
            }
        }
    }

    /// Up to 200 of the people in it.
    pub async fn space_people(&self, id: &str) -> Res<Vec<Person>> {
        let who = functions::channels::GetParticipants { channel: self.space_channel(id)?, filter: enums::ChannelParticipantsFilter::ChannelParticipantsRecent, offset: 0, limit: 200, hash: 0 };
        let enums::channels::ChannelParticipants::Participants(who) = self.ask(&who).await? else { return Ok(vec![]) };
        let names: HashMap<i64, String> = who.users.iter().filter_map(|u| if let enums::User::User(u) = u { Some((u.id, full_name(u))) } else { None }).collect();
        Ok(who.participants.iter().filter_map(|p| {
            let (id, owner) = match p {
                enums::ChannelParticipant::Participant(p) => (p.user_id, false),
                enums::ChannelParticipant::ParticipantSelf(p) => (p.user_id, false),
                enums::ChannelParticipant::Creator(p) => (p.user_id, true),
                enums::ChannelParticipant::Admin(p) => (p.user_id, false),
                _ => return None,
            };
            Some(Person { id: id.to_string(), name: names.get(&id).cloned().unwrap_or_else(someone), owner })
        }).collect())
    }

    /// Whether everyone in it may add files, or only its owner.
    pub async fn open_space(&self, id: &str, open: bool) -> Res<()> {
        let no = !open;
        let rights = types::ChatBannedRights {
            view_messages: false, send_messages: no, send_media: no, send_stickers: no, send_gifs: no, send_games: no, send_inline: no, embed_links: false, send_polls: no, change_info: true, invite_users: false,
            pin_messages: true, manage_topics: false, send_photos: no, send_videos: no, send_roundvideos: no, send_audios: no, send_voices: no, send_docs: no, send_plain: no, edit_rank: false,
            send_reactions: false, manage_linked_peers: false, until_date: 0,
        };
        match self.ask(&functions::messages::EditChatDefaultBannedRights { peer: self.peer(&format!("space:{id}"))?, banned_rights: rights.into() }).await {
            Err(e) if !e.is("CHAT_NOT_MODIFIED") => Err(e),
            _ => Ok(()),
        }
    }

    /// Fine when it's gone already.
    pub async fn leave_space(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::LeaveChannel { channel: self.space_channel(id)? }).await.map(drop);
        self.left_space(id, r)
    }
    /// For everyone in it.
    pub async fn delete_space(&self, id: &str) -> Res<()> {
        let r = self.ask(&functions::channels::DeleteChannel { channel: self.space_channel(id)? }).await.map(drop);
        self.left_space(id, r)
    }
    fn left_space(&self, id: &str, r: Res<()>) -> Res<()> {
        match r {
            Err(e) if !e.is("CHANNEL_INVALID") && !e.is("CHANNEL_PRIVATE") && !e.is("USER_NOT_PARTICIPANT") => return Err(e),
            _ => {}
        }
        let src = format!("space:{id}");
        lock(&self.talks).remove(&src);
        lock(&self.places).retain(|k, _| k.0 != src);
        Ok(())
    }

    /// Changes what a file in a space says of itself. Telegram allows that for a while; after it the same file is posted once more
    /// (nothing is uploaded) and the older one deleted. Answers with the new message, if there is one.
    pub async fn space_details(&self, item: &RawItem, name: &str, m: &Meta) -> Res<Option<RawItem>> {
        match self.update_meta(&item.src, item.id, name, m).await {
            Err(Error::Telegram { name, .. }) if ["MESSAGE_AUTHOR_REQUIRED", "CHAT_ADMIN_REQUIRED", "MESSAGE_ID_INVALID"].contains(&name.as_str()) => return Err(Error::Other("Only the person who added this can change it.".into())),
            Err(e) if e.is("MESSAGE_EDIT_TIME_EXPIRED") => {}
            x => return x.map(|()| None),
        }
        self.fresh(&item.src, item.id).await?;
        let place = lock(&self.places).get(&(item.src.clone(), item.id)).cloned();
        let media: enums::InputMedia = match place.map(|p| p.file) {
            Some(enums::InputFileLocation::InputDocumentFileLocation(d)) => {
                types::InputMediaDocument { spoiler: false, id: types::InputDocument { id: d.id, access_hash: d.access_hash, file_reference: d.file_reference }.into(), video_cover: None, video_timestamp: None, ttl_seconds: None, query: None }.into()
            }
            Some(enums::InputFileLocation::InputPhotoFileLocation(p)) => {
                types::InputMediaPhoto { spoiler: false, live_photo: false, id: types::InputPhoto { id: p.id, access_hash: p.access_hash, file_reference: p.file_reference }.into(), ttl_seconds: None, video: None }.into()
            }
            _ => return Err(Error::Other("This can't be changed any more.".into())),
        };
        let r = functions::messages::SendMedia {
            silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false, peer: self.peer(&item.src)?, reply_to: None, media,
            message: meta::build_caption(self.app, name, m), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None, schedule_repeat_period: None, send_as: None,
            quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None,
        };
        let new = self.sent(self.ask(&r).await?, &item.src).await?;
        let _ = self.remove(&item.src, &[item.id]).await;
        Ok(Some(new))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn links() {
        let h = super::invite_hash;
        assert_eq!(h(" https://t.me/+AbC_d-9?x=1 ").as_deref(), Some("AbC_d-9"));
        assert_eq!(h("t.me/joinchat/AbCd").as_deref(), Some("AbCd"));
        assert_eq!(h("tg://join?invite=AbCd&y").as_deref(), Some("AbCd"));
        assert_eq!(h("https://t.me/somebody"), None);
        assert_eq!(h("https://example.com/+AbCd"), None);
    }
}

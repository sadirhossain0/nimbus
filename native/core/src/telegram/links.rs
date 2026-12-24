//! What upload links and album links need from Telegram: the list the bot reads, notes in Saved Messages, bots that may post
//! into the storage channel, and a channel for each album.
use super::second::{channel, known, peer};
use super::*;

impl Telegram {
    /// The storage channel's number the way bots write it. None: files are in Saved Messages.
    pub fn storage_number(&self) -> Option<String> {
        lock(&self.channel).map(|c| format!("-100{}", c.0))
    }

    /// Where a bot can read it: it sees a channel's pinned message, not what came before it joined.
    pub async fn pin(&self, src: &str, id: i64) -> Res<()> {
        self.ask(&functions::messages::UpdatePinnedMessage { silent: true, unpin: false, pm_oneside: false, peer: self.peer(src)?, id: id as i32 }).await.map(drop)
    }

    /// Writes the app's own text note in Saved Messages, in place of the one before. None: it's gone.
    pub async fn set_note(&self, tag: &str, text: Option<&str>) -> Res<()> {
        let old = self.notes(tag).await?;
        if let Some(text) = text {
            self.ask(&functions::messages::SendMessage {
                no_webpage: true, silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false,
                peer: enums::InputPeer::PeerSelf, reply_to: None, message: text.into(), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None,
                schedule_repeat_period: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None, rich_message: None,
            }).await?;
        }
        let ids: Vec<i64> = old.iter().map(|n| n.0).collect();
        if ids.is_empty() { Ok(()) } else { self.remove("saved", &ids).await }
    }

    /// Lets a bot post into the storage channel. Answers with its name.
    pub async fn let_bot_post(&self, username: &str, rank: &str) -> Res<String> {
        let (channel_id, access_hash) = lock(&self.channel).ok_or_else(|| Error::Other("The bot posts into your private channel, and this library is in Saved Messages.".into()))?;
        let name = username.trim();
        let name = name.strip_prefix("https://").or_else(|| name.strip_prefix("http://")).unwrap_or(name);
        let name = name.strip_prefix("t.me/").unwrap_or(name).trim_start_matches('@').split(['/', '?']).next().unwrap_or_default().to_string();
        if !(4..=32).contains(&name.len()) || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(Error::Other("Enter the bot's username, like @my_downloader_bot.".into()));
        }
        let nobody = || Error::Other(format!("No Telegram account is called @{name}."));
        let enums::contacts::ResolvedPeer::Peer(found) = match self.ask(&functions::contacts::ResolveUsername { username: name.clone(), referer: None }).await {
            Err(Error::Telegram { code: 400, .. }) => return Err(nobody()),
            x => x?,
        };
        let is = |u: &types::User| u.username.iter().any(|n| n.eq_ignore_ascii_case(&name)) || u.usernames.iter().flatten().any(|enums::Username::Username(n)| n.username.eq_ignore_ascii_case(&name));
        let user = found.users.into_iter().find_map(|u| if let enums::User::User(u) = u { is(&u).then_some(u) } else { None }).ok_or_else(nobody)?;
        if !user.bot {
            return Err(Error::Other(format!("@{name} isn't a bot.")));
        }
        let rights = types::ChatAdminRights {
            change_info: false, post_messages: true, edit_messages: false, delete_messages: false, ban_users: false, invite_users: false, pin_messages: false, add_admins: false, anonymous: false,
            manage_call: false, other: false, manage_topics: false, post_stories: false, edit_stories: false, delete_stories: false, manage_direct_messages: false, manage_ranks: false,
            manage_linked_peers: false, manage_welcome_messages: false,
        };
        let user_id = types::InputUser { user_id: user.id, access_hash: user.access_hash.ok_or_else(nobody)? }.into();
        self.ask(&functions::channels::EditAdmin { channel: types::InputChannel { channel_id, access_hash }.into(), user_id, admin_rights: rights.into(), rank: Some(rank.into()) }).await?;
        Ok(user.first_name.filter(|n| !n.is_empty()).unwrap_or_else(|| format!("@{name}")))
    }

    // ---- albums ---------------------------------------------------------------------------------

    /// A new private channel with a link to it. Nothing half-made stays.
    pub async fn make_album(&self, title: &str) -> Res<(Channel, String)> {
        let title: String = title.trim().chars().take(128).collect();
        let made = self.make_channel(if title.is_empty() { "Album" } else { &title }, format!("Photos shared from {}.", self.app.name())).await?;
        let there = made.into_iter().find_map(|c| if let enums::Chat::Channel(c) = c { known(&c) } else { None }).ok_or_else(|| Error::Other("Telegram didn't create the album's channel. Try again.".into()))?;
        match self.invite(&there).await {
            Ok(link) => Ok((there, link)),
            Err(e) => {
                let _ = self.delete_channel(&there).await;
                Err(e)
            }
        }
    }

    /// A new link that lets anyone who has it in.
    pub async fn invite(&self, to: &Channel) -> Res<String> {
        let r = functions::messages::ExportChatInvite { legacy_revoke_permanent: false, request_needed: false, peer: peer(to)?, expire_date: None, usage_limit: None, title: Some(self.app.name().into()), subscription_pricing: None };
        match self.ask(&r).await? {
            enums::ExportedChatInvite::ChatInviteExported(i) => Ok(i.link),
            _ => Err(Error::Other("Telegram didn't make an invite link. Try again.".into())),
        }
    }

    /// Up to ten, sent as pictures: a gallery in Telegram and on the web page.
    pub async fn album_photos(&self, to: &Channel, photos: Vec<(String, Vec<u8>)>) -> Res<()> {
        let odd = || Error::Other("Telegram didn't take this photo.".into());
        let mut media = vec![];
        for (name, bytes) in photos {
            let up = Self::begin_upload(bytes.len() as u64);
            for (i, part) in bytes.chunks(CHUNK).enumerate() {
                self.upload_part(&up, i as i32, part).await?;
            }
            let photo = types::InputMediaUploadedPhoto { spoiler: false, live_photo: false, file: Self::input_file(&up, &name), stickers: None, ttl_seconds: None, video: None };
            let enums::MessageMedia::Photo(types::MessageMediaPhoto { photo: Some(enums::Photo::Photo(p)), .. }) = self.ask(&functions::messages::UploadMedia { business_connection_id: None, peer: peer(to)?, media: photo.into() }).await? else { return Err(odd()) };
            let id = types::InputPhoto { id: p.id, access_hash: p.access_hash, file_reference: p.file_reference }.into();
            media.push(types::InputMediaPhoto { spoiler: false, live_photo: false, id, ttl_seconds: None, video: None }.into());
        }
        if media.len() == 1 {
            let r = functions::messages::SendMedia {
                silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false, peer: peer(to)?, reply_to: None,
                media: media.remove(0), message: String::new(), random_id: i64::from_le_bytes(random()), reply_markup: None, entities: None, schedule_date: None, schedule_repeat_period: None, send_as: None,
                quick_reply_shortcut: None, effect: None, allow_paid_stars: None, suggested_post: None,
            };
            return self.ask(&r).await.map(drop);
        }
        let multi_media = media.into_iter().map(|media| types::InputSingleMedia { media, random_id: i64::from_le_bytes(random()), message: String::new(), entities: None }.into()).collect();
        self.ask(&functions::messages::SendMultiMedia {
            silent: true, background: false, clear_draft: false, noforwards: false, update_stickersets_order: false, invert_media: false, allow_paid_floodskip: false, peer: peer(to)?, reply_to: None, multi_media,
            schedule_date: None, send_as: None, quick_reply_shortcut: None, effect: None, allow_paid_stars: None,
        }).await.map(drop)
    }

    /// Up to 100 stored messages of one place, without who they're from and without what's written with them.
    pub async fn album_forward(&self, to: &Channel, src: &str, ids: &[i64]) -> Res<()> {
        let marks = ids.iter().map(|_| i64::from_le_bytes(random())).collect();
        self.forward(self.peer(src)?, ids.iter().map(|i| *i as i32).collect(), marks, peer(to)?, How { silent: true, words: false }).await.map(drop)
    }

    /// Public under a long random name, or private with a new link. Answers with the link, and the name when it's public.
    pub async fn album_public(&self, to: &Channel, on: bool) -> Res<(String, Option<String>)> {
        if !on {
            match self.ask(&functions::channels::UpdateUsername { channel: channel(to)?, username: String::new() }).await {
                Err(e) if !e.is("USERNAME_NOT_MODIFIED") => return Err(e),
                _ => {}
            }
            return Ok((self.invite(to).await?, None));
        }
        // Not something anyone would guess or stumble on.
        const ABC: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
        for _ in 0..5 {
            let r: [u8; 14] = random();
            let username = format!("nimbus_{}", r.map(|b| ABC[usize::from(b) % ABC.len()] as char).iter().collect::<String>());
            let made = async {
                Ok::<_, Error>(self.ask(&functions::channels::CheckUsername { channel: channel(to)?, username: username.clone() }).await?
                    && self.ask(&functions::channels::UpdateUsername { channel: channel(to)?, username: username.clone() }).await?)
            }.await;
            match made {
                Ok(true) => return Ok((format!("https://t.me/{username}"), Some(username))),
                Ok(false) => {}
                Err(e) if e.is("CHANNELS_ADMIN_PUBLIC_TOO_MUCH") => {
                    return Err(Error::Other("Telegram allows only a few public channels per account. Make one of your public album links private first, or keep this one private.".into()));
                }
                Err(e) if e.is("USERNAME_OCCUPIED") || e.is("USERNAME_INVALID") => {}
                Err(e) => return Err(e),
            }
        }
        Err(Error::Other("Telegram didn't accept a public name for the album. Try again.".into()))
    }

    /// Deletes a channel this account made. Fine when it's gone already.
    pub async fn delete_channel(&self, c: &Channel) -> Res<()> {
        match self.ask(&functions::channels::DeleteChannel { channel: channel(c)? }).await {
            Err(e) if !e.is("CHANNEL_INVALID") && !e.is("CHANNEL_PRIVATE") => Err(e),
            _ => Ok(()),
        }
    }
}

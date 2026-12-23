//! Album links (src/core/albumLinks.ts): a link that shows one folder's photos and videos to anyone who gets it. Each album is
//! its own Telegram channel with copies. Private is an invite link that opens in Telegram; public gives the channel a random
//! t.me name, which has a web page too, so anyone with the link can look without Telegram.
//!
//! Photos are sent again as pictures; videos and the rest are forwarded as stored. Notes and tags never go along. The list is a
//! note in Saved Messages, so every device and the current app see the same.
use super::*;

const TAG: &str = "#nimbusalbumlinks";
/// A Telegram message holds 4096 characters.
const MOST: usize = 4000;
/// Telegram's own limit for a picture; bigger ones go over as files.
const PICTURE: i64 = 10 * 1024 * 1024;

/// As the current app writes it, with short names so that many fit.
#[derive(Clone, Serialize, Deserialize)]
struct Album {
    i: String,
    h: String,
    /// Its folder, and the album's name.
    f: String,
    t: String,
    /// The link.
    l: String,
    /// Its public name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    u: Option<String>,
    /// The newest file that's in it.
    a: i64,
    n: usize,
}
impl Album {
    fn channel(&self) -> Channel {
        Channel { id: self.i.clone(), hash: self.h.clone(), title: self.t.clone() }
    }
}

fn body(all: &[Album]) -> String {
    serde_json::to_string(all).unwrap_or_default()
}
fn room(all: &[Album]) -> Res<()> {
    if TAG.len() + crate::js::len(&body(all)) + 100 <= MOST { Ok(()) } else { Err(other("That's more album links than Nimbus can keep. Stop sharing a few you don't need.")) }
}
fn read(note: Option<String>) -> Vec<Album> {
    // Edited by hand: a new list is started. The albums stay in Telegram.
    note.and_then(|n| serde_json::from_str(&n).ok()).unwrap_or_default()
}
fn items(n: usize) -> String {
    format!("{n} item{}", if n == 1 { "" } else { "s" })
}
/// The name a photo goes over with, if it goes as a picture.
fn picture(f: &CloudFile) -> Option<String> {
    let ext = match f.mime.as_str() { "image/jpeg" => "jpg", "image/png" => "png", _ => return None };
    (f.category == Category::Photo && f.size <= PICTURE).then(|| format!("{}.{ext}", f.name.rsplit_once('.').map_or(f.name.as_str(), |n| n.0)))
}
/// A problem with these pictures only: they go as files then.
fn odd_picture(e: &Error) -> bool {
    match e {
        Error::Telegram { code: 400, name, .. } => !name.starts_with("CHANNEL") && !name.starts_with("CHAT") && !name.starts_with("AUTH"),
        Error::Other(_) => true,
        _ => false,
    }
}

impl Client {
    async fn albums(&self) -> Res<Vec<Album>> {
        Ok(read(self.tg.note(TAG).await?))
    }
    /// Changes the list as it is now: another device may have changed it. One that couldn't be read is never written over.
    async fn albums_change(&self, change: impl FnOnce(&mut Vec<Album>)) -> Res<()> {
        let mut all = self.albums().await?;
        change(&mut all);
        room(&all)?;
        let text = format!("🖼 Album links shared from Nimbus. Deleting this message forgets the list (the albums stay).\n{TAG} {}", body(&all));
        self.tg.set_note(TAG, (!all.is_empty()).then_some(text.as_str())).await
    }

    /// Photos and videos right in the folder, added after this.
    fn album_files(&self, folder: &str, after: i64) -> Vec<CloudFile> {
        lock(&self.library).files.iter().filter(|f| {
            f.folder == folder && f.trashed.is_none() && !vault::sealed(f) && f.old.is_none() && f.missing.is_empty() && matches!(f.category, Category::Photo | Category::Video) && f.parts.len() == 1 && f.date > after
        }).cloned().collect()
    }

    fn album_shown(&self, a: &Album) -> Value {
        let new = self.album_files(&a.f, a.a).len();
        json!({
            "id": a.i, "folder": a.f, "title": a.t, "link": a.l, "public": a.u.is_some(), "page": a.u.as_ref().map(|u| format!("https://t.me/s/{u}")), "new": new,
            "words": format!("{} · {}", if a.u.is_some() { "Public: opens in any browser" } else { "Private: opens in Telegram" }, items(a.n)),
            "add": (new > 0).then(|| format!("Add {new} new one{}", if new == 1 { "" } else { "s" })),
        })
    }

    pub async fn album_links(&self) -> Res<Value> {
        Ok(self.albums().await?.iter().map(|a| self.album_shown(a)).collect())
    }

    /// For one folder: its `album` if there is one, and otherwise how many photos and videos would go in (`count`).
    pub async fn album_of(&self, folder: &str) -> Res<Value> {
        let folder = meta::norm_path(folder);
        let album = self.albums().await?.iter().find(|a| a.f == folder).map(|a| self.album_shown(a));
        Ok(json!({ "album": album, "count": self.album_files(&folder, i64::MIN).len(), "name": if folder == "/" { "Home" } else { last(&folder) } }))
    }

    /// Photos ten at a time as a gallery, the rest forwarded. `done` hears of each step, so a copy that stopped knows how far it got.
    async fn album_copy(&self, to: &Channel, files: &[CloudFile], op: &Op, mut done: impl FnMut(&[&CloudFile])) -> Res<()> {
        op.total.store(files.len() as u64, Relaxed);
        let mut at = 0;
        while at < files.len() {
            if op.cancelled.load(Relaxed) {
                return Err(cancelled());
            }
            let pictures = files[at..].iter().take(10).take_while(|f| picture(f).is_some()).count();
            let some: Vec<&CloudFile> = files[at..at + pictures.max(1)].iter().collect();
            let mut sent = false;
            if pictures > 0 {
                let mut photos = vec![];
                for f in &some {
                    photos.push((picture(f).unwrap_or_default(), op.or_cancelled(self.smart_bytes(f)).await?));
                }
                match self.patient(op, || self.tg.album_photos(to, photos.clone())).await {
                    Ok(()) => sent = true,
                    Err(e) if odd_picture(&e) => {}
                    Err(e) => return Err(e),
                }
            }
            if !sent {
                for f in &some {
                    let (src, id) = (&f.parts[0].src, [f.parts[0].id]);
                    self.patient(op, || self.tg.album_forward(to, src, &id)).await?;
                }
            }
            at += some.len();
            op.done.store(at as u64, Relaxed);
            done(&some);
        }
        Ok(())
    }

    /// Makes it. `problem`: it's there, but couldn't be made public.
    pub async fn album_make(&self, folder: &str, title: &str, public: bool, op: &Op) -> Res<Value> {
        let folder = meta::norm_path(folder);
        let now = self.albums().await?;
        if now.iter().any(|a| a.f == folder) {
            return Err(other("This folder already has an album link."));
        }
        let mut files = self.album_files(&folder, i64::MIN);
        files.sort_by_key(when);
        let Some(newest) = files.iter().map(|f| f.date).max() else { return Err(other("There are no photos or videos in this folder.")) };
        let title: String = title.trim().chars().take(100).collect();
        let title = if !title.is_empty() { title } else if folder == "/" { "Home".into() } else { last(&folder).into() };
        // Room for it in the list, before anything is copied.
        let like = Album { i: "1".repeat(19), h: "-".repeat(20), f: folder.clone(), t: title.clone(), l: format!("https://t.me/+{}", "x".repeat(22)), u: Some("x".repeat(21)), a: newest, n: files.len() };
        room(&now.into_iter().chain([like]).collect::<Vec<_>>())?;
        let (there, link) = self.tg.make_album(&title).await?;
        let mut album = Album { i: there.id.clone(), h: there.hash.clone(), f: folder.clone(), t: title, l: link, u: None, a: newest, n: files.len() };
        let made = async {
            self.album_copy(&there, &files, op, |_| {}).await?;
            self.albums_change(|all| {
                all.retain(|a| a.f != folder);
                all.push(album.clone());
            }).await
        }.await;
        if let Err(e) = made {
            let _ = self.tg.delete_channel(&there).await;
            return Err(e);
        }
        let mut problem = None;
        if public {
            match self.album_open(&album, true).await {
                Ok(a) => album = a,
                Err(e) => problem = Some(format!("The album was made with a private link. It couldn't be made public: {e}")),
            }
        }
        Ok(json!({ "album": self.album_shown(&album), "problem": problem }))
    }

    async fn album(&self, id: &str) -> Res<Album> {
        self.albums().await?.into_iter().find(|a| a.i == id).ok_or_else(|| other("That album link is gone. It may have been stopped on another device."))
    }
    async fn album_open(&self, a: &Album, on: bool) -> Res<Album> {
        let (link, name) = self.tg.album_public(&a.channel(), on).await?;
        self.albums_change(|all| if let Some(x) = all.iter_mut().find(|x| x.i == a.i) { (x.l, x.u) = (link.clone(), name.clone()) }).await?;
        Ok(Album { l: link, u: name, ..a.clone() })
    }

    pub async fn album_public(&self, id: &str, on: bool) -> Res<Value> {
        let a = self.album(id).await?;
        Ok(self.album_shown(&self.album_open(&a, on).await?))
    }

    /// Puts in what came to the folder since.
    pub async fn album_add(&self, id: &str, op: &Op) -> Res<Value> {
        let a = self.album(id).await?;
        // In the order they were added, so how far it got is one date.
        let mut files = self.album_files(&a.f, a.a);
        files.sort_by_key(|f| f.date);
        let (mut at, mut n) = (a.a, 0);
        let r = self.album_copy(&a.channel(), &files, op, |some| {
            n += some.len();
            at = some.iter().map(|f| f.date).max().unwrap_or(at).max(at);
        }).await;
        if n > 0 {
            self.albums_change(|all| if let Some(x) = all.iter_mut().find(|x| x.i == a.i) { (x.a, x.n) = (at.max(x.a), x.n + n) }).await?;
        }
        r?;
        Ok(self.album_shown(&Album { a: at, n: a.n + n, ..a }))
    }

    /// The link stops working and the copies go. The person's own files stay.
    pub async fn album_stop(&self, id: &str) -> Res<Value> {
        let a = self.album(id).await?;
        self.tg.delete_channel(&a.channel()).await?;
        self.albums_change(|all| all.retain(|x| x.i != a.i)).await?;
        Ok(Value::Null)
    }

    /// Whether a folder, or one inside it, has an album.
    pub(super) async fn has_albums(&self, path: &str) -> Res<bool> {
        Ok(self.albums().await?.iter().any(|a| under(&a.f, path)))
    }
    /// They follow a folder that was renamed.
    pub(super) async fn albums_follow(&self, from: &str, to: &str) -> Res<()> {
        self.albums_change(|all| all.iter_mut().filter(|a| under(&a.f, from)).for_each(|a| a.f = format!("{to}{}", &a.f[from.len()..]))).await
    }
}

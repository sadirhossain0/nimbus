//! The caption format and how stored messages become files (src/core/meta.ts).
//!
//! A caption's details stay a JSON object rather than a struct: what a newer app wrote and this one
//! doesn't know is kept, in order, when the caption is written again.
use crate::config::{App, META_TAG};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

pub type Meta = Map<String, Value>;

pub fn norm_path(p: &str) -> String {
    let parts: Vec<&str> = p.split('/').map(js::trim).filter(|s| !s.is_empty()).collect();
    format!("/{}", parts.join("/"))
}

pub fn parent_path(p: &str) -> String {
    let n = norm_path(p);
    match n.rfind('/') {
        Some(i) if i > 0 => n[..i].to_string(),
        _ => "/".into(),
    }
}

fn text<'a>(m: &'a Meta, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}
fn int(m: &Meta, k: &str) -> Option<i64> {
    m.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}
/// `x || fallback` for numbers.
fn int_or(m: &Meta, k: &str, fallback: i64) -> i64 {
    int(m, k).filter(|n| *n != 0).unwrap_or(fallback)
}
fn string_or<'a>(m: &'a Meta, k: &str, fallback: &'a str) -> &'a str {
    text(m, k).filter(|s| !s.is_empty()).unwrap_or(fallback)
}

pub fn parse_caption(caption: &str) -> Option<Meta> {
    let i = caption.rfind(META_TAG)?;
    let mut v: Value = serde_json::from_str(js::trim(&caption[i + META_TAG.len()..])).ok()?;
    js::whole_numbers(&mut v);
    let Value::Object(mut meta) = v else { return None };
    if int(&meta, "v") != Some(1) || !meta["v"].is_i64() && !meta["v"].is_u64() {
        return None;
    }
    let p = match meta.get("p") {
        Some(Value::String(s)) => norm_path(s),
        other if !js::truthy(other) => "/".into(),
        _ => return None,
    };
    meta.insert("p".into(), Value::String(p));
    Some(meta)
}

fn part_of(meta: &Meta) -> String {
    let c = int_or(meta, "c", 1);
    if c > 1 {
        format!(" · part {}/{c}", int(meta, "i").unwrap_or(0) + 1)
    } else {
        String::new()
    }
}

/// Short readable lines, then the details line: always whole, always last.
pub fn build_caption(app: App, name: &str, meta: &Meta) -> String {
    let mut v = Value::Object(meta.clone());
    js::whole_numbers(&mut v);
    let json = format!("{META_TAG}{v}");
    let me = app.name();
    let p = text(meta, "p").unwrap_or("/");
    let empty = Meta::new();
    let sub = |k: &str| meta.get(k).and_then(Value::as_object).unwrap_or(&empty);
    let mut head = match text(meta, "k") {
        Some("folder") => format!("📁 {p}"),
        Some("prefs") => {
            let pf = sub("pf");
            let when = int(pf, "at").map(js::iso_minute).unwrap_or_default();
            let dev = text(pf, "dev").filter(|d| !d.is_empty()).map(|d| format!(" · {d}")).unwrap_or_default();
            return format!("⚙️ {me} settings backup {when} UTC{dev}\nRestore it in the app's Settings, under Backup & restore.\n{json}");
        }
        Some("links") => return format!("🔗 {me} upload links. The app keeps this list pinned; don't unpin or delete it.\n{json}"),
        Some("profiles") => return format!("👤 {me} profiles. The app keeps this list; don't delete it.\n{json}"),
        Some("mylist") => return format!("📌 {me} My List of one profile. The app keeps this list; don't delete it.\n{json}"),
        Some("share") => {
            let n = text(sub("sd"), "n").unwrap_or("");
            return format!("🎬 {me} shared library “{n}”. The app keeps this; don't delete it (Stop sharing in the app instead).\n{json}");
        }
        Some("about") => {
            let who = text(meta, "o").filter(|o| !o.is_empty()).map(|o| format!("{o} shares")).unwrap_or_else(|| "Shared".into());
            let n = text(meta, "n").unwrap_or("");
            return format!("🎬 {who} “{n}” with you. Watch it in {me}, signed in with this Telegram account: it shows up in your library.\n{json}");
        }
        Some("vault") => "🔐 Nimbus private vault key (encrypted). Don't delete this message: without it, vault files can't be opened.".into(),
        _ if js::truthy(meta.get("vk")) => format!("🔒 Encrypted file{}", part_of(meta)),
        _ => {
            let mut h = format!("📄 {name}{}\n📂 {p}", part_of(meta));
            let tags: Vec<String> = meta.get("tg").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(|t| format!("#{t}")).collect()).unwrap_or_default();
            if !tags.is_empty() {
                h += &format!("\n🏷 {}", tags.join(" "));
            }
            h
        }
    };
    let used = js::len(&json) + 1;
    if used >= 1000 {
        return json;
    }
    let room = 1000 - used;
    if js::len(&head) > room {
        head = js::head(&head, room - 1) + "…";
    }
    format!("{head}\n{json}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Photo,
    Video,
    Audio,
    Document,
    Archive,
    Other,
}

pub fn ext_of(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((_, e)) if (1..=8).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_alphanumeric()) => e.to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn category_of(name: &str, mime: &str) -> Category {
    match ext_of(name).as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "heic" | "heif" | "avif" | "svg" | "tif" | "tiff" => return Category::Photo,
        "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v" | "3gp" | "flv" | "wmv" | "ts" | "mpg" | "mpeg" => return Category::Video,
        "mp3" | "m4a" | "aac" | "ogg" | "oga" | "opus" | "wav" | "flac" | "wma" | "amr" => return Category::Audio,
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "zst" => return Category::Archive,
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "csv" | "rtf" | "odt" | "ods" | "odp" | "epub" | "json" | "xml" | "html" | "htm" | "log" | "srt" | "vtt" => return Category::Document,
        _ => {}
    }
    if mime.starts_with("image/") {
        Category::Photo
    } else if mime.starts_with("video/") {
        Category::Video
    } else if mime.starts_with("audio/") {
        Category::Audio
    } else if mime == "application/pdf" || mime.starts_with("text/") {
        Category::Document
    } else if ["zip", "rar", "7z", "tar", "gzip", "compressed"].iter().any(|x| mime.contains(x)) {
        Category::Archive
    } else {
        Category::Other
    }
}

pub fn guess_mime(name: &str, fallback: &str) -> String {
    let known = match ext_of(name).as_str() {
        "jpg" | "jpeg" => "image/jpeg", "png" => "image/png", "gif" => "image/gif", "webp" => "image/webp", "bmp" => "image/bmp",
        "svg" => "image/svg+xml", "avif" => "image/avif", "heic" => "image/heic",
        "mp4" | "m4v" => "video/mp4", "webm" => "video/webm", "mkv" => "video/x-matroska", "mov" => "video/quicktime",
        "avi" => "video/x-msvideo", "3gp" => "video/3gpp", "ts" => "video/mp2t",
        "mp3" => "audio/mpeg", "m4a" => "audio/mp4", "aac" => "audio/aac", "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav", "flac" => "audio/flac",
        "pdf" => "application/pdf", "txt" | "log" | "srt" => "text/plain", "md" => "text/markdown", "csv" => "text/csv", "json" => "application/json",
        "html" | "htm" => "text/html", "xml" => "application/xml", "vtt" => "text/vtt",
        "zip" => "application/zip", "rar" => "application/vnd.rar", "7z" => "application/x-7z-compressed",
        "doc" => "application/msword", "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel", "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint", "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "epub" => "application/epub+zip", "apk" => "application/vnd.android.package-archive",
        _ => fallback,
    };
    if known.is_empty() { "application/octet-stream".into() } else { known.into() }
}

/// One stored Telegram message.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawItem {
    pub src: String,
    pub id: i64,
    #[serde(default)]
    pub date: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: i64,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub meta: Option<Meta>,
    #[serde(default)]
    pub has_thumb: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Value>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub folder_marker: bool,
    /// Vault files: the message as stored (this item is its decrypted view).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<Box<RawItem>>,
}

/// A file as the person sees it: one message, or the parts of a split one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudFile {
    pub key: String,
    pub src: String,
    pub name: String,
    pub size: i64,
    pub mime: String,
    pub category: Category,
    pub folder: String,
    pub date: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    pub fav: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<i64>,
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taken: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lineage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rot: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geo: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    pub parts: Vec<RawItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_parts: Option<Vec<RawItem>>,
    pub part_count: i64,
    pub missing: Vec<i64>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Library {
    pub files: Vec<CloudFile>,
    pub folders: Vec<String>,
    pub versions: Vec<CloudFile>,
}

fn file(it: &RawItem, m: &Meta) -> CloudFile {
    CloudFile {
        key: format!("m:{}:{}", it.src, it.id),
        src: it.src.clone(),
        name: String::new(),
        size: it.size,
        mime: String::new(),
        category: Category::Other,
        folder: "/".into(),
        date: it.date,
        hash: text(m, "h").map(Into::into),
        fav: js::truthy(m.get("f")),
        trashed: int(m, "x"),
        tags: m.get("tg").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(Into::into).collect()).unwrap_or_default(),
        note: text(m, "nt").map(Into::into),
        taken: int(m, "ct"),
        media: it.media.clone(),
        lineage: text(m, "vl").map(Into::into),
        old: int(m, "vo"),
        rot: int(m, "ro"),
        geo: m.get("gp").cloned(),
        from: None,
        parts: vec![],
        extra_parts: None,
        part_count: 1,
        missing: vec![],
    }
}

/// Groups stored messages into files, and lists the folders.
pub fn assemble(items: &[RawItem]) -> Library {
    let none = Meta::new();
    let mut folders = BTreeSet::from(["/".to_string()]);
    let mut files: Vec<CloudFile> = vec![];
    let mut order: Vec<String> = vec![];
    let mut groups: HashMap<String, Vec<&RawItem>> = HashMap::new();
    let mut sent: HashMap<String, usize> = HashMap::new();

    for it in items {
        let m = it.meta.as_ref().unwrap_or(&none);
        if it.folder_marker {
            if it.meta.is_some() && matches!(text(m, "k"), None | Some("") | Some("folder")) && !js::truthy(m.get("x")) {
                add_folders(&mut folders, text(m, "p").unwrap_or("/"));
            }
            continue;
        }
        // Vault files are only listed, decrypted, inside the vault.
        if js::truthy(m.get("vk")) && it.raw.is_none() {
            continue;
        }
        if let Some(g) = text(m, "g").filter(|g| !g.is_empty() && int_or(m, "c", 1) > 1) {
            let k = format!("{}:{g}", it.src);
            groups.entry(k.clone()).or_insert_with(|| { order.push(k); vec![] }).push(it);
            continue;
        }
        let ul = m.get("ul").and_then(Value::as_object);
        let sent_key = ul.map(|u| format!("{}:{}:{}", it.src, int(u, "g").unwrap_or(0), int(u, "m").unwrap_or(0)));
        // Two devices answering the upload bot at once can store a sent file twice: the oldest is read.
        if let Some(&at) = sent_key.as_ref().and_then(|k| sent.get(k)) {
            let twin = &mut files[at];
            let mut extra = it.clone();
            if twin.parts[0].id > it.id {
                std::mem::swap(&mut extra, &mut twin.parts[0]);
                twin.date = it.date;
                twin.key = format!("m:{}:{}", it.src, it.id);
            }
            twin.extra_parts.get_or_insert_with(Vec::new).push(extra);
            continue;
        }
        let name = string_or(m, "n", &it.name).to_string();
        let mime = if it.mime.is_empty() { guess_mime(&name, "") } else { it.mime.clone() };
        if let Some(k) = sent_key {
            sent.insert(k, files.len());
        }
        files.push(CloudFile {
            // The real size of a vault file is in its details: its pieces are stored a little bigger.
            size: int(m, "t").filter(|_| js::truthy(m.get("vk"))).unwrap_or(it.size),
            category: category_of(&name, &mime),
            folder: string_or(m, "p", if it.src == "saved" { "/Quick Save" } else { "/" }).into(),
            from: ul.and_then(|u| text(u, "b")).map(Into::into),
            parts: vec![it.clone()],
            name,
            mime,
            ..file(it, m)
        });
    }

    for k in order {
        // An interrupted upload can leave a part stored twice: the oldest is read, the others stay with the file.
        let mut all = groups.remove(&k).unwrap_or_default();
        let index = |r: &RawItem| r.meta.as_ref().and_then(|m| int(m, "i"));
        all.sort_by_key(|r| (index(r).unwrap_or(0), r.id));
        let (mut parts, mut extra): (Vec<RawItem>, Vec<RawItem>) = (vec![], vec![]);
        for p in all {
            let again = parts.last().is_some_and(|l| index(l) == index(p));
            if again { &mut extra } else { &mut parts }.push(p.clone());
        }
        let first = &parts[0];
        let m = first.meta.as_ref().unwrap_or(&none);
        let count = int_or(m, "c", parts.len() as i64);
        let have: HashSet<i64> = parts.iter().filter_map(index).collect();
        let short = first.name.rsplit_once('.').filter(|(_, e)| e.len() == 3 && e.bytes().all(|b| b.is_ascii_digit())).map_or(first.name.as_str(), |(n, _)| n);
        let name = string_or(m, "n", short).to_string();
        let mime = guess_mime(&name, &first.mime);
        files.push(CloudFile {
            key: format!("g:{k}"),
            size: int_or(m, "t", parts.iter().map(|p| p.size).sum()),
            category: category_of(&name, &mime),
            folder: text(m, "p").unwrap_or("/").into(),
            date: parts.iter().map(|p| p.date).min().unwrap_or(0),
            hash: parts.iter().filter_map(|p| p.meta.as_ref()).filter_map(|m| text(m, "h")).find(|h| !h.is_empty()).map(Into::into),
            extra_parts: (!extra.is_empty()).then_some(extra),
            part_count: count,
            missing: (0..count).filter(|i| !have.contains(i)).collect(),
            name,
            mime,
            ..file(first, m)
        });
        files.last_mut().unwrap().parts = parts;
    }

    let (mut shown, versions) = split_versions(files);
    for f in shown.iter().filter(|f| !js_time(f.trashed)) {
        add_folders(&mut folders, &f.folder);
    }
    shown.sort_by_key(|f| std::cmp::Reverse(f.date));
    let mut folders: Vec<String> = folders.into_iter().collect();
    folders.sort_by(|a, b| natural(a, b));
    Library { files: shown, folders, versions }
}

fn js_time(t: Option<i64>) -> bool {
    t.unwrap_or(0) != 0
}

/// Earlier versions are kept apart. When a file's current version is gone, its newest earlier one shows
/// instead, so nothing is hidden for good.
fn split_versions(all: Vec<CloudFile>) -> (Vec<CloudFile>, Vec<CloudFile>) {
    let line = |f: &CloudFile| f.lineage.clone().filter(|l| !l.is_empty());
    let current: HashSet<String> = all.iter().filter(|f| !js_time(f.old)).filter_map(line).collect();
    let mut newest: HashMap<String, (i64, usize)> = HashMap::new();
    for (i, f) in all.iter().enumerate() {
        let (Some(l), true) = (line(f), js_time(f.old)) else { continue };
        let old = f.old.unwrap_or(0);
        if !current.contains(&l) && newest.get(&l).is_none_or(|(best, _)| old > *best) {
            newest.insert(l, (old, i));
        }
    }
    let (mut shown, mut versions) = (vec![], vec![]);
    for (i, mut f) in all.into_iter().enumerate() {
        if !js_time(f.old) {
            shown.push(f);
        } else if line(&f).is_none_or(|l| newest.get(&l).is_some_and(|(_, at)| *at == i)) {
            f.old = None;
            shown.push(f);
        } else {
            versions.push(f);
        }
    }
    (shown, versions)
}

fn add_folders(set: &mut BTreeSet<String>, path: &str) {
    let mut p = norm_path(path);
    while p != "/" {
        let up = parent_path(&p);
        set.insert(p);
        p = up;
    }
}

/// Order for names: numbers by value ("Folder 2" before "Folder 10"), capitals alike.
/// Accented letters come after z here; the apps can sort by the person's language when they show a list.
pub fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    natural_lower((&a.to_lowercase(), a), (&b.to_lowercase(), b))
}

/// The same, for long lists: each name comes with its lowercase form, made once.
pub fn natural_lower((la, a): (&str, &str), (lb, b): (&str, &str)) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    let (mut x, mut y) = (la, lb);
    loop {
        let (Some(cx), Some(cy)) = (x.chars().next(), y.chars().next()) else {
            return x.len().cmp(&y.len()).then_with(|| a.cmp(b));
        };
        if cx.is_ascii_digit() && cy.is_ascii_digit() {
            let run = |s: &str| s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
            let (i, j) = (run(x), run(y));
            let (n, m) = (x[..i].trim_start_matches('0'), y[..j].trim_start_matches('0'));
            match n.len().cmp(&m.len()).then_with(|| n.cmp(m)) {
                Equal => (x, y) = (&x[i..], &y[j..]),
                o => return o,
            }
        } else if cx != cy {
            return cx.cmp(&cy);
        } else {
            (x, y) = (&x[cx.len_utf8()..], &y[cy.len_utf8()..]);
        }
    }
}

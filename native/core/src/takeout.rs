//! Google Photos export (src/core/takeout.ts): works out what's in it, from the names in the ZIPs and the small .json file next
//! to each picture, which has when and where it was taken. client/takeout.rs reads the ZIPs and stores the files.
//!
//! How Google writes it: "Takeout/Google Photos/Photos from 2019/IMG_1.jpg" with "IMG_1.jpg.supplemental-metadata.json" (or
//! "IMG_1.jpg.json" in older exports), the .json name cut at 46 letters; a second IMG_1.jpg is "IMG_1(1).jpg" with
//! "IMG_1.jpg.supplemental-metadata(1).json"; "IMG_1-edited.jpg" and the video of a live photo have none of their own. A photo
//! in an album is there twice: in its year and in the album's folder. Folder names are in the person's language, and a photo and
//! its .json can be in different ZIPs.
use crate::meta::{category_of, Category};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Clone, Debug, Default)]
pub struct Entry {
    pub path: String,
    pub size: u64,
    pub crc: u32,
    /// Which ZIP, and which of the files in it.
    pub at: (usize, usize),
    /// When the ZIP says it was changed.
    pub changed: Option<i64>,
}
#[derive(Clone, Debug, Default)]
pub struct Item {
    pub entry: Entry,
    pub name: String,
    /// Album it goes in, or none: then its year.
    pub album: Option<String>,
    /// Other albums it's in.
    pub more: Vec<String>,
    pub year: String,
    pub taken: Option<i64>,
    pub place: Option<(f64, f64)>,
    pub note: Option<String>,
    pub fav: bool,
}
#[derive(Debug, Default)]
pub struct Found {
    pub items: Vec<Item>,
    pub albums: Vec<String>,
    /// Left out: in Google's trash or locked folder.
    pub trashed: usize,
    pub locked: usize,
}

const KNOWN_YEAR: [&str; 13] = ["photos from ", "fotos von ", "photos de ", "fotos de ", "foto del ", "foto dal ", "foto's uit ", "foton från ", "bilder fra ", "billeder fra ", "zdjęcia z ", "фото за ", "фото з "];

fn dir_of(p: &str) -> &str {
    p.rfind('/').map_or("", |i| &p[..i])
}
fn base(p: &str) -> &str {
    p.rfind('/').map_or(p, |i| &p[i + 1..])
}
fn json_name(n: &str) -> Option<&str> {
    let at = n.len().checked_sub(5)?;
    (n.is_char_boundary(at) && n[at..].eq_ignore_ascii_case(".json")).then(|| &n[..at])
}
fn is_media(p: &str) -> bool {
    matches!(category_of(base(p), ""), Category::Photo | Category::Video)
}
/// "a(2).jpg" → "a.jpg", 2
fn numbered(name: &str) -> (String, u32) {
    let same = || (name.to_string(), 0);
    let Some(close) = name.rfind(')') else { return same() };
    let tail = &name[close + 1..];
    if !tail.is_empty() && !(tail.starts_with('.') && !tail[1..].contains('.')) {
        return same();
    }
    let Some(open) = name[..close].rfind('(').filter(|o| *o > 0) else { return same() };
    let n = &name[open + 1..close];
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return same();
    }
    (format!("{}{tail}", &name[..open]), n.parse().unwrap_or(0))
}
fn stem(n: &str) -> &str {
    n.rfind('.').filter(|d| *d > 0).map_or(n, |d| &n[..d])
}
fn first(s: &str, n: usize) -> &str {
    s.char_indices().nth(n).map_or(s, |(i, _)| &s[..i])
}

/// Finds the .json that belongs to a picture, among those in its folder.
struct Sidecars<'a> {
    exact: HashMap<(u32, String), &'a str>,
    /// By the name up to any of its dots ("a.HEIC.supplemental" → "a", "a.heic").
    start: HashMap<(u32, String), &'a str>,
}
impl<'a> Sidecars<'a> {
    fn new(jsons: &[&'a str]) -> Self {
        let (mut exact, mut start) = (HashMap::new(), HashMap::new());
        for j in jsons {
            let (b, k) = numbered(json_name(j).unwrap_or(j));
            for (i, _) in b.match_indices('.').filter(|(i, _)| *i > 0) {
                start.entry((k, b[..i].to_lowercase())).or_insert(*j);
            }
            exact.entry((k, b)).or_insert(*j);
        }
        Sidecars { exact, start }
    }
    fn find(&self, n: &str, k: u32) -> Option<&'a str> {
        let full = format!("{n}.supplemental-metadata");
        let (most, least) = (full.chars().count(), n.chars().count().min(40));
        (least..=most).rev().find_map(|l| self.exact.get(&(k, first(&full, l).to_string())).copied())
    }
    fn of(&self, name: &str) -> Option<&'a str> {
        let (plain, k) = numbered(name);
        let own = self.find(name, 0).or_else(|| if k > 0 { self.find(&plain, k) } else { None });
        own.or_else(|| {
            // Edited in Google Photos ("-edited", in the person's language): the original's.
            let s = stem(&plain);
            let dash = s.rfind('-').filter(|d| *d > 0 && s.len() < plain.len() && s.len() > d + 1 && s[d + 1..].chars().all(char::is_alphabetic))?;
            self.find(&format!("{}{}", &s[..dash], &plain[s.len()..]), k).or_else(|| self.start.get(&(k, s[..dash].to_lowercase())).copied())
        })
        // The video of a live photo: the photo's.
        .or_else(|| self.start.get(&(k, stem(&plain).to_lowercase())).copied())
    }
}

fn place(j: &Value, k: &str) -> Option<(f64, f64)> {
    let (a, b) = (j[k]["latitude"].as_f64()?, j[k]["longitude"].as_f64()?);
    let round = |x: f64| (x * 1e5).round() / 1e5;
    ((a != 0.0 || b != 0.0) && a.abs() <= 90.0 && b.abs() <= 180.0).then(|| (round(a), round(b)))
}
fn tidy(s: &str) -> String {
    let s: String = s.chars().map(|c| if c < ' ' { ' ' } else if c == '/' || c == '\\' { '-' } else { c }).collect();
    first(s.trim(), 80).trim().into()
}
/// "Aufnahmen 2019": the words before the year, and the year.
fn year_in(dir: &str) -> Option<(&str, &str)> {
    let d = dir.find(|c: char| c.is_ascii_digit()).filter(|d| *d > 0)?;
    let y = dir.get(d..d + 4).filter(|y| y.bytes().all(|b| b.is_ascii_digit()))?;
    let rest = &dir[d + 4..];
    (rest.chars().count() <= 4 && !rest.contains(|c: char| c.is_ascii_digit())).then_some((&dir[..d], y))
}
fn known_year(dir: &str) -> Option<&str> {
    let lower = dir.to_lowercase();
    let words = KNOWN_YEAR.iter().find(|k| lower.starts_with(**k))?;
    // The words are as long in small letters.
    let y = dir.get(words.len()..words.len() + 4).filter(|y| y.bytes().all(|b| b.is_ascii_digit()))?;
    (!dir[words.len() + 4..].starts_with(|c: char| c.is_alphanumeric() || c == '_')).then_some(y)
}
fn untitled(dir: &str) -> bool {
    numbered(dir).0.eq_ignore_ascii_case("untitled")
}

/// The .json files worth reading: those next to pictures.
pub fn to_read(entries: &[Entry]) -> Vec<&Entry> {
    let dirs: HashSet<&str> = entries.iter().filter(|e| is_media(&e.path)).map(|e| dir_of(&e.path)).collect();
    entries.iter().filter(|e| json_name(&e.path).is_some() && e.size < 200_000 && dirs.contains(dir_of(&e.path))).collect()
}

#[derive(Default)]
struct Dir<'a> {
    media: Vec<&'a Entry>,
    side: Vec<&'a str>,
    album: Option<&'a str>,
}

pub fn sort_out(entries: &[Entry], jsons: &HashMap<String, Value>) -> Found {
    let mut order: Vec<&str> = vec![];
    let mut dirs: HashMap<&str, Dir> = HashMap::new();
    for e in entries {
        let d = dir_of(&e.path);
        let x = dirs.entry(d).or_insert_with(|| { order.push(d); Dir::default() });
        if is_media(&e.path) {
            x.media.push(e);
        }
        let Some(j) = json_name(&e.path).and_then(|_| jsons.get(&e.path)) else { continue };
        if j["photoTakenTime"].is_object() {
            x.side.push(base(&e.path));
        } else if let Some(t) = j["title"].as_str() {
            x.album = Some(t);
        }
    }
    // Google Photos' part of the export (it can hold other Google services too).
    let roots: HashSet<&str> = dirs.iter().filter(|(_, x)| !x.side.is_empty()).map(|(d, _)| dir_of(d)).collect();
    let mut prefixes: HashMap<&str, usize> = HashMap::new();
    for (d, x) in &dirs {
        if let Some((words, _)) = year_in(base(d)).filter(|_| roots.contains(dir_of(d)) && !x.media.is_empty() && x.album.is_none()) {
            *prefixes.entry(words).or_default() += 1;
        }
    }

    struct Part<'a> { item: Item, j: Option<&'a Value>, albums: BTreeSet<(String, String)> }
    let mut out: Vec<Part> = vec![];
    let mut known: HashMap<(String, u64, u32), usize> = HashMap::new();
    for d in order.iter().filter(|d| roots.contains(dir_of(d))) {
        let (x, name) = (&dirs[d], base(d));
        let year = known_year(name).or_else(|| year_in(name).filter(|(words, _)| x.album.is_none() && prefixes.get(words).is_some_and(|n| *n > 1)).map(|y| y.1)).unwrap_or_default();
        let album = if !year.is_empty() || untitled(name) || x.album == Some("") { String::new() } else { x.album.map_or_else(|| tidy(&numbered(name).0), tidy) };
        let side = Sidecars::new(&x.side);
        for e in &x.media {
            let name = base(&e.path);
            let j = side.of(name).and_then(|s| jsons.get(&format!("{d}/{s}")));
            // The same picture in its year and in an album has the same bytes.
            let n = *known.entry((numbered(name).0.to_lowercase(), e.size, e.crc)).or_insert_with(|| {
                out.push(Part { item: Item { entry: (*e).clone(), name: name.into(), ..Default::default() }, j: None, albums: BTreeSet::new() });
                out.len() - 1
            });
            let p = &mut out[n];
            if !year.is_empty() {
                p.item.year = year.into();
            }
            if !album.is_empty() {
                p.albums.insert((album.to_lowercase(), album.clone()));
            }
            p.j = if year.is_empty() { p.j.or(j) } else { j.or(p.j) };
        }
    }

    let mut found = Found::default();
    let mut albums = BTreeSet::new();
    for Part { mut item, j, albums: a } in out {
        if let Some(j) = j {
            if j["trashed"] == true {
                found.trashed += 1;
                continue;
            }
            if j["inLockedFolder"] == true {
                found.locked += 1;
                continue;
            }
            let t = &j["photoTakenTime"]["timestamp"];
            item.taken = t.as_str().and_then(|t| t.trim().parse().ok()).or(t.as_i64()).filter(|t: &i64| *t != 0).and_then(|t| t.checked_mul(1000));
            item.place = place(j, "geoData").or_else(|| place(j, "geoDataExif"));
            item.note = j["description"].as_str().map(str::trim).filter(|d| !d.is_empty()).map(|d| first(d, 300).into());
            item.fav = j["favorited"] == true;
            // Google cuts long names; the full one is in the .json.
            let plain = numbered(&item.name).0;
            let title = tidy(j["title"].as_str().unwrap_or_default());
            if title.len() > plain.len() && stem(&plain).chars().count() > 40 && title.starts_with(stem(&plain)) && category_of(&title, "") == category_of(&plain, "") {
                item.name = title;
            }
        }
        if item.year.is_empty() {
            item.year = item.taken.and_then(chrono::DateTime::from_timestamp_millis).map_or(String::new(), |t| t.with_timezone(&chrono::Local).format("%Y").to_string());
        }
        albums.extend(a.iter().cloned());
        let mut a = a.into_iter().map(|x| x.1);
        item.album = a.next();
        item.more = a.collect();
        found.items.push(item);
    }
    found.albums = albums.into_iter().map(|a| a.1).collect();
    found.items.sort_by_key(|i| i.taken.unwrap_or(0));
    found
}

/// When it was taken: the camera's own clock when Google agrees up to the time zone, else Google's (a date set in Google Photos,
/// or a picture without one).
pub fn when_taken(google: Option<i64>, camera: Option<i64>) -> Option<i64> {
    match (google, camera) {
        (Some(g), Some(c)) if (g - c).abs() > 26 * 3_600_000 => Some(g),
        (g, c) => c.or(g),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn side(name: &str, jsons: &[&str]) -> String {
        Sidecars::new(jsons).of(name).unwrap_or("none").into()
    }

    #[test]
    fn each_picture_finds_its_json() {
        let two = ["a.jpg.supplemental-metadata.json", "a.jpg.supplemental-metadata(1).json"];
        let long = "PXL_20230815_101112345.PORTRAIT.ORIGINAL.jpg";
        let cut = format!("{}.json", &format!("{long}.supplemental-metadata")[..46]);
        for (name, jsons, want) in [
            ("a.jpg", &["b.jpg.json", two[0]][..], two[0]), ("a.jpg", &["a.jpg.json"], "a.jpg.json"), ("a.jpg", &["a.jpeg.json", "ab.jpg.json"], "a.jpeg.json"),
            ("a.jpg", &two, two[0]), ("a(1).jpg", &two, two[1]), ("a(1).jpg", &["a(1).jpg.json", "a.jpg.json"], "a(1).jpg.json"),
            ("a-edited.jpg", &two, two[0]), ("a-bearbeitet(1).jpg", &two, two[1]), ("a.MP4", &["a.HEIC.json"], "a.HEIC.json"), ("a(1).MP4", &["a.HEIC.json", "a.HEIC(1).json"], "a.HEIC(1).json"),
            (long, &[&cut], &cut), ("a.jpg", &["metadata.json"], "none"), ("IMG_1.jpg", &["IMG_10.jpg.json"], "none"),
        ] {
            assert_eq!(side(name, jsons), want, "{name}");
        }
    }

    const G: &str = "Takeout/Google Photos";
    fn e(path: String, crc: u32) -> Entry {
        Entry { path, size: 100, crc, ..Default::default() }
    }
    fn taken(day: &str, more: Value) -> Value {
        let t = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").unwrap().and_hms_opt(12, 0, 0).unwrap().and_utc().timestamp();
        let mut j = json!({ "title": "x", "photoTakenTime": { "timestamp": t.to_string() } });
        j.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        j
    }

    #[test]
    fn once_each_in_its_album_or_year() {
        let j: HashMap<String, Value> = [
            ("Photos from 2019/a.jpg.json", taken("2019-05-01", json!({ "geoData": { "latitude": 48.85837, "longitude": 2.294481 }, "favorited": true, "description": " Tower " }))),
            ("Photos from 2019/t.jpg.json", taken("2019-05-02", json!({ "trashed": true }))),
            ("Photos from 2020/b.jpg.json", taken("2020-01-01", json!({ "geoData": { "latitude": 0, "longitude": 0 } }))),
            ("Paris/metadata.json", json!({ "title": "Paris: 2019/May" })), ("Paris/a.jpg.json", taken("2019-05-01", json!({}))),
            ("Best/metadata.json", json!({ "title": "Best" })), ("Best/a.jpg.json", taken("2019-05-01", json!({}))),
            ("Summer 2018/metadata.json", json!({ "title": "Summer 2018" })), ("Untitled(2)/b.jpg.json", taken("2020-01-01", json!({}))),
        ].into_iter().map(|(p, v)| (format!("{G}/{p}"), v)).collect();
        let mut all: Vec<Entry> = j.keys().enumerate().map(|(i, p)| e(p.clone(), i as u32)).collect();
        for (p, crc) in [("Photos from 2019/a.jpg", 901), ("Paris/a.jpg", 901), ("Best/a.jpg", 901), ("Photos from 2019/t.jpg", 903), ("Photos from 2020/b.jpg", 902), ("Untitled(2)/b.jpg", 902), ("Summer 2018/c.jpg", 904)] {
            all.push(e(format!("{G}/{p}"), crc));
        }
        all.extend([e("Takeout/Drive/scan.jpg".into(), 905), e("Takeout/archive_browser.html".into(), 906)]);
        assert_eq!(to_read(&all).len(), j.len());
        let f = sort_out(&all, &j);
        let got: Vec<_> = f.items.iter().map(|i| (i.name.as_str(), i.album.as_deref(), i.more.join("|"), i.year.as_str(), i.place, i.note.as_deref(), i.fav)).collect();
        assert_eq!(got, [
            ("c.jpg", Some("Summer 2018"), String::new(), "", None, None, false),
            ("a.jpg", Some("Best"), "Paris: 2019-May".into(), "2019", Some((48.85837, 2.29448)), Some("Tower"), true),
            ("b.jpg", None, String::new(), "2020", None, None, false),
        ]);
        assert_eq!((f.trashed, f.albums), (1, vec!["Best".to_string(), "Paris: 2019-May".into(), "Summer 2018".into()]));
    }

    #[test]
    fn year_folders_in_any_language_and_very_many() {
        let g = "Takeout/Google Fotos/Aufnahmen";
        let j: HashMap<String, Value> = [("2019", "a"), ("2020", "b")].map(|(y, n)| (format!("{g} {y}/{n}.jpg.json"), taken(&format!("{y}-05-01"), json!({})))).into();
        let mut all: Vec<Entry> = j.keys().map(|p| e(p.clone(), 1)).collect();
        all.extend([e(format!("{g} 2019/a.jpg"), 2), e(format!("{g} 2020/b.jpg"), 3)]);
        assert_eq!(sort_out(&all, &j).items.iter().map(|i| (i.album.clone(), i.year.as_str())).collect::<Vec<_>>(), [(None, "2019"), (None, "2020")]);

        let paths: Vec<String> = (0..40_000).map(|i| format!("{G}/Photos from {}/IMG_{i}.jpg", 2010 + i % 4)).collect();
        let j: HashMap<String, Value> = paths.iter().map(|p| (format!("{p}.supplemental-metadata.json"), taken("2012-01-01", json!({})))).collect();
        let all: Vec<Entry> = paths.iter().chain(j.keys()).enumerate().map(|(i, p)| e(p.clone(), i as u32)).collect();
        assert_eq!(sort_out(&all, &j).items.len(), 40_000);
    }

    #[test]
    fn the_cameras_clock_unless_the_date_was_changed() {
        let (t, h) = (1_577_880_000_000, 3_600_000);
        assert_eq!([when_taken(Some(t), Some(t + 9 * h)), when_taken(Some(t), Some(t + 90 * h)), when_taken(None, Some(t)), when_taken(Some(t), None)], [Some(t + 9 * h), Some(t), Some(t), Some(t)]);
    }
}

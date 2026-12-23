//! Search: what someone types becomes words and filters, as in the current app (src/core/search.ts):
//! "videos last week over 500mb", "pdf from march", "#college notes", "starred photos 2025".
use crate::meta::{Category, CloudFile};
use chrono::{Datelike, Days, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filters {
    pub cats: Vec<Category>,
    pub exts: Vec<String>,
    /// [from, to) in milliseconds.
    pub from: Option<i64>,
    pub to: Option<i64>,
    pub min_size: Option<i64>,
    pub max_size: Option<i64>,
    pub tags: Vec<String>,
    pub fav: bool,
    /// Kept on this device.
    pub offline: bool,
}

/// What someone chose in an app's filter window.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Picked {
    cats: Vec<Category>,
    exts: Vec<String>,
    tags: Vec<String>,
    fav: bool,
    offline: bool,
    min_size: Option<i64>,
    max_size: Option<i64>,
    /// "today", "last month": as it could be typed.
    when: Option<String>,
    /// Days ("2026-12-23"), both included.
    since: Option<NaiveDate>,
    until: Option<NaiveDate>,
}
impl Picked {
    pub fn filters(self) -> Filters {
        let typed = self.when.map(|w| parse(&w, Local::now().date_naive()).filters).unwrap_or_default();
        Filters {
            cats: self.cats, exts: self.exts, tags: self.tags, fav: self.fav, offline: self.offline, min_size: self.min_size, max_size: self.max_size,
            from: self.since.map(ms).or(typed.from), to: self.until.and_then(|d| d.succ_opt()).map(ms).or(typed.to),
        }
    }
}

/// Something that was understood, for a chip, and the text without it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Part {
    pub label: String,
    pub rest: String,
}

#[derive(Debug, Default, PartialEq)]
pub struct Parsed {
    pub words: Vec<String>,
    pub filters: Filters,
    pub parts: Vec<Part>,
}

/// Words for several endings at once.
type Group = (&'static [&'static str], &'static str, &'static [&'static str]);
const GROUPS: [Group; 2] = [
    (&["spreadsheet", "spreadsheets"], "Spreadsheets", &["xls", "xlsx", "csv", "ods", "numbers", "tsv"]),
    (&["installer", "installers"], "Apps", &["apk", "aab", "exe", "msi", "dmg", "pkg", "appimage", "deb", "rpm"]),
];
const EXTS: [&str; 35] = [
    "pdf", "mp4", "mkv", "webm", "mov", "avi", "zip", "rar", "7z", "jpg", "jpeg", "png", "gif", "webp", "heic", "mp3", "m4a", "ogg", "opus", "wav", "flac", "txt", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
    "csv", "apk", "iso", "srt", "epub", "exe", "json",
];
const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const KB: f64 = 1024.0;

fn category(w: &str) -> Option<(Category, &'static str)> {
    Some(match w {
        "photo" | "photos" | "image" | "images" | "picture" | "pictures" | "pic" | "pics" => (Category::Photo, "Photos"),
        "video" | "videos" | "movie" | "movies" | "clip" | "clips" => (Category::Video, "Videos"),
        "audio" | "audios" | "music" | "song" | "songs" | "voice" => (Category::Audio, "Audio"),
        "documents" | "document" | "docs" => (Category::Document, "Documents"),
        "archive" | "archives" | "compressed" => (Category::Archive, "Archives"),
        _ => return None,
    })
}
fn unit(u: &str) -> Option<f64> {
    Some(match u {
        "b" => 1.0,
        "k" | "kb" => KB,
        "m" | "mb" => KB * KB,
        "g" | "gb" => KB * KB * KB,
        "t" | "tb" => KB * KB * KB * KB,
        _ => return None,
    })
}
fn number(s: &str) -> Option<f64> {
    let fine = s.starts_with(|c: char| c.is_ascii_digit()) && s.ends_with(|c: char| c.is_ascii_digit()) && s.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    fine.then(|| s.parse().ok()).flatten()
}
/// "2025"
fn year(s: &str) -> Option<i32> {
    (s.len() == 4 && (s.starts_with("19") || s.starts_with("20"))).then(|| s.parse().ok()).flatten()
}
fn month(w: &str) -> Option<u32> {
    if w == "sept" {
        return Some(9);
    }
    MONTHS.iter().position(|m| { let m = m.to_lowercase(); m == w || m[..3] == *w }).map(|i| i as u32 + 1)
}
fn ms(d: NaiveDate) -> i64 {
    // Where the clock jumps at midnight, the day starts later.
    let at = |h| Local.from_local_datetime(&d.and_hms_opt(h, 0, 0).unwrap_or_default()).earliest();
    at(0).or_else(|| at(1)).map_or(0, |t| t.timestamp_millis())
}
fn first(y: i32, m: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, 1).unwrap_or_default()
}
fn next_month(d: NaiveDate) -> NaiveDate {
    if d.month() == 12 { first(d.year() + 1, 1) } else { first(d.year(), d.month() + 1) }
}
pub(crate) fn bytes_text(mut n: f64) -> String {
    let mut i = 0;
    while n >= 1024.0 && i < 4 {
        n /= 1024.0;
        i += 1;
    }
    let u = ["B", "KB", "MB", "GB", "TB"][i];
    if n.fract() == 0.0 { format!("{n} {u}") } else { format!("{n:.1} {u}") }
}

pub fn parse(query: &str, today: NaiveDate) -> Parsed {
    let mut toks: Vec<(String, usize, usize)> = vec![];
    let mut start = None;
    for (i, c) in query.char_indices().chain([(query.len(), ' ')]) {
        match (c.is_whitespace(), start) {
            (false, None) => start = Some(i),
            (true, Some(s)) => {
                toks.push((query[s..i].to_lowercase(), s, i));
                start = None;
            }
            _ => {}
        }
    }
    let w = |i: usize| toks.get(i).map_or("", |t| t.0.as_str());
    let mut p = Parsed::default();
    let tomorrow = today + Days::new(1);

    // "500mb", "500 mb", "1.5gb", with how many words that was, and whether a plus followed.
    let size_at = |i: usize| -> Option<(f64, usize, bool)> {
        let plus = w(i).ends_with('+');
        let one = w(i).trim_end_matches('+');
        let digits = one.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(one.len());
        if let (Some(n), Some(u)) = (number(&one[..digits]), unit(&one[digits..])) {
            return Some((n * u, 1, plus));
        }
        Some((number(w(i))? * unit(w(i + 1))?, 2, false))
    };
    // A month, with its year if there is one. "march" in February means last year's.
    let month_at = |i: usize, need_year: bool| -> Option<(NaiveDate, String, usize)> {
        let m = month(w(i))?;
        let y = year(w(i + 1));
        if need_year && y.is_none() {
            return None;
        }
        let of = y.unwrap_or(if m > today.month() { today.year() - 1 } else { today.year() });
        Some((first(of, m), format!("{} {of}", MONTHS[m as usize - 1]), 1 + usize::from(y.is_some())))
    };

    let mut i = 0;
    while i < toks.len() {
        let (a, b, c) = (w(i), w(i + 1), w(i + 2));
        let mut found: Option<(String, usize)> = None;
        let mut time = |from: NaiveDate, to: NaiveDate| (p.filters.from, p.filters.to) = (Some(ms(from)), Some(ms(to)));

        match (a, b) {
            ("today", _) => {
                time(today, tomorrow);
                found = Some(("Today".into(), 1));
            }
            ("yesterday", _) => {
                time(today - Days::new(1), today);
                found = Some(("Yesterday".into(), 1));
            }
            ("this" | "last" | "past", "week" | "month" | "year") => {
                let this = a == "this";
                let (now, before) = match b {
                    "week" => { let s = today - Days::new(today.weekday().num_days_from_monday().into()); (s, s - Days::new(7)) }
                    "month" => { let s = first(today.year(), today.month()); (s, first((s - Days::new(1)).year(), (s - Days::new(1)).month())) }
                    _ => (first(today.year(), 1), first(today.year() - 1, 1)),
                };
                if this { time(now, tomorrow) } else { time(before, now) }
                found = Some((format!("{} {b}", if this { "This" } else { "Last" }), 2));
            }
            ("last" | "past", n) if n.parse::<u64>().is_ok() && matches!(c.trim_end_matches('s'), "day" | "week" | "month") => {
                let n: u64 = n.parse().unwrap_or(1);
                let one = c.trim_end_matches('s');
                let days = n.saturating_mul(match one { "day" => 1, "week" => 7, _ => 30 }).clamp(1, 36_500);
                time(today - Days::new(days - 1), tomorrow);
                found = Some((format!("Last {n} {one}{}", if n == 1 { "" } else { "s" }), 3));
            }
            ("from" | "in" | "during", _) => {
                if let Some((d, name, n)) = month_at(i + 1, false) {
                    time(d, next_month(d));
                    found = Some((name, 1 + n));
                } else if let Some(y) = year(b) {
                    time(first(y, 1), first(y + 1, 1));
                    found = Some((y.to_string(), 2));
                }
            }
            ("before" | "after", _) => {
                let before = a == "before";
                let day = NaiveDate::parse_from_str(b, "%Y-%m-%d").ok().filter(|_| b.len() == 10);
                let at = if let Some((d, name, n)) = month_at(i + 1, false) {
                    Some((if before { d } else { next_month(d) }, name, n))
                } else if let Some(d) = day {
                    Some((if before { d } else { d + Days::new(1) }, d.format("%-d %b %Y").to_string(), 1))
                } else {
                    year(b).map(|y| (first(if before { y } else { y + 1 }, 1), y.to_string(), 1))
                };
                if let Some((d, name, n)) = at {
                    if before {
                        p.filters.to = Some(ms(d));
                    } else {
                        p.filters.from = Some(ms(d));
                    }
                    found = Some((format!("{} {name}", if before { "Before" } else { "After" }), 1 + n));
                }
            }
            _ => {}
        }
        if found.is_none() {
            // A month only counts with a year, so "report march" stays text.
            if let Some((d, name, n)) = month_at(i, true) {
                (p.filters.from, p.filters.to) = (Some(ms(d)), Some(ms(next_month(d))));
                found = Some((name, n));
            }
        }
        if found.is_none() {
            let over = if matches!(a, "over" | "above" | ">" | ">=" | "min") { 1 } else if matches!(a, "bigger" | "larger" | "more" | "greater") && b == "than" { 2 } else { 0 };
            let under = if matches!(a, "under" | "below" | "<" | "<=" | "max") { 1 } else if matches!(a, "smaller" | "less") && b == "than" { 2 } else { 0 };
            let many = 1 + usize::from(b == "files");
            if let Some((s, n, _)) = (over + under > 0).then(|| size_at(i + over + under)).flatten() {
                *(if over > 0 { &mut p.filters.min_size } else { &mut p.filters.max_size }) = Some(s as i64);
                found = Some((format!("{} {}", if over > 0 { "Over" } else { "Under" }, bytes_text(s)), over + under + n));
            } else if let Some((s, n, true)) = size_at(i) {
                p.filters.min_size = Some(s as i64);
                found = Some((format!("Over {}", bytes_text(s)), n));
            } else if matches!(a, "large" | "big") {
                p.filters.min_size = Some(100 << 20);
                found = Some(("Over 100 MB".into(), many));
            } else if a == "huge" {
                p.filters.min_size = Some(1 << 30);
                found = Some(("Over 1 GB".into(), many));
            } else if matches!(a, "small" | "tiny") {
                p.filters.max_size = Some(10 << 20);
                found = Some(("Under 10 MB".into(), many));
            }
        }
        if found.is_none() {
            let dotless = a.trim_start_matches('.');
            let ext = EXTS.iter().find(|e| **e == dotless).or_else(|| EXTS.iter().find(|e| a.strip_suffix('s').is_some_and(|x| x.trim_start_matches('.') == **e)));
            if a.len() > 1 && a.starts_with('#') {
                p.filters.tags.push(a[1..].into());
                found = Some((a.into(), 1));
            } else if matches!(a, "starred" | "star" | "favorite" | "favorites" | "favourite" | "favourites" | "fav" | "favs") {
                p.filters.fav = true;
                found = Some(("Favorites".into(), 1));
            } else if let Some((cat, name)) = category(a) {
                if !p.filters.cats.contains(&cat) {
                    p.filters.cats.push(cat);
                }
                found = Some((name.into(), 1));
            } else if let Some((name, exts)) = GROUPS.iter().find(|g| g.0.contains(&a)).map(|g| (g.1, g.2)) {
                p.filters.exts.extend(exts.iter().map(|e| e.to_string()));
                found = Some((name.into(), 1));
            } else if let Some(e) = ext {
                let e = if *e == "jpeg" { "jpg" } else { e };
                if !p.filters.exts.iter().any(|x| x == e) {
                    p.filters.exts.push(e.into());
                }
                found = Some((format!(".{}", e.to_uppercase()), 1));
            }
        }
        match found {
            Some((label, n)) => {
                let (from, to) = (toks[i].1, toks[(i + n).min(toks.len()) - 1].2);
                p.parts.push(Part { label, rest: format!("{} {}", &query[..from], &query[to..]).split_whitespace().collect::<Vec<_>>().join(" ") });
                i += n;
            }
            None => {
                if !matches!(a, "file" | "files" | "my" | "all" | "show" | "me" | "the" | "find" | "search") {
                    p.words.push(a.into());
                }
                i += 1;
            }
        }
    }
    // "the files" is all there is: then it's meant.
    if p.words.is_empty() && p.parts.is_empty() {
        p.words = toks.into_iter().map(|t| t.0).collect();
    }
    p
}

impl Filters {
    pub fn any(&self) -> bool {
        *self != Filters::default()
    }
    /// With what was typed on top.
    pub fn and(mut self, b: Filters) -> Filters {
        self.cats.extend(b.cats);
        self.exts.extend(b.exts);
        self.tags.extend(b.tags);
        self.fav |= b.fav;
        self.offline |= b.offline;
        self.from = b.from.or(self.from);
        self.to = b.to.or(self.to);
        self.min_size = b.min_size.or(self.min_size);
        self.max_size = b.max_size.or(self.max_size);
        self
    }
    pub fn fits(&self, f: &CloudFile, date: i64) -> bool {
        let ext = || { let e = crate::meta::ext_of(&f.name); if e == "jpeg" { "jpg".to_string() } else { e.to_string() } };
        (self.cats.is_empty() || self.cats.contains(&f.category)) && (self.exts.is_empty() || self.exts.contains(&ext())) && self.from.is_none_or(|t| date >= t) && self.to.is_none_or(|t| date < t)
            && self.min_size.is_none_or(|s| f.size >= s) && self.max_size.is_none_or(|s| f.size <= s) && (!self.fav || f.fav)
            && self.tags.iter().all(|t| f.tags.iter().any(|x| x.to_lowercase() == t.to_lowercase()))
    }
}

/// Whether a file has all the words in its name, folder, tags or note.
pub fn has_words(f: &CloudFile, words: &[String]) -> bool {
    if words.is_empty() {
        return true;
    }
    let mut hay = format!("{} {}", f.name, f.folder);
    for t in &f.tags {
        hay += " #";
        hay += t;
    }
    if let Some(n) = &f.note {
        hay += " ";
        hay += n;
    }
    let hay = hay.to_lowercase();
    words.iter().all(|w| hay.contains(w.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(q: &str) -> Parsed {
        parse(q, NaiveDate::from_ymd_opt(2026, 7, 15).unwrap()) // a Wednesday
    }
    fn day(y: i32, m: u32, d: u32) -> Option<i64> {
        Some(ms(NaiveDate::from_ymd_opt(y, m, d).unwrap()))
    }

    #[test]
    fn typed_words_become_filters() {
        let p = at("Beach videos last week over 1.5gb");
        assert_eq!((p.words, p.filters.cats, p.filters.min_size), (vec!["beach".to_string()], vec![Category::Video], Some(1_610_612_736)));
        assert_eq!((p.filters.from, p.filters.to), (day(2026, 7, 6), day(2026, 7, 13)));
        assert_eq!(p.parts.iter().map(|p| p.label.as_str()).collect::<Vec<_>>(), ["Videos", "Last week", "Over 1.5 GB"]);
        assert_eq!(p.parts[1].rest, "Beach videos over 1.5gb");

        let p = at("pdfs from march");
        assert_eq!((p.filters.exts, p.filters.from, p.filters.to), (vec!["pdf".to_string()], day(2026, 3, 1), day(2026, 4, 1)));
        assert_eq!(at("in november").filters.from, day(2025, 11, 1));
        assert_eq!(at("december 2024").filters.to, day(2025, 1, 1));
        assert_eq!(at("report march").words, ["report", "march"]);
        assert_eq!((at("before 2025").filters.to, at("after 2026-02-03").filters.from), (day(2025, 1, 1), day(2026, 2, 4)));
        assert_eq!((at("last 3 days").filters.from, at("this month").filters.from, at("last year").filters.to), (day(2026, 7, 13), day(2026, 7, 1), day(2026, 1, 1)));
        assert_eq!((at("500mb+").filters.min_size, at("under 20 kb").filters.max_size, at("large files").filters.min_size), (Some(500 << 20), Some(20 << 10), Some(100 << 20)));
        let p = at("#College starred notes");
        assert_eq!((p.filters.tags, p.filters.fav, p.words), (vec!["college".to_string()], true, vec!["notes".to_string()]));
        assert_eq!(at("my files").words, ["my", "files"]);
        assert_eq!(at("").words, Vec::<String>::new());
        assert!(!at("größe für 日本").filters.any());
        // Odd input must not crash.
        for q in ["last 99999999999999999999 days", "last 999999999 months", "over", "over mb", "1.2.3mb", "#", "+", "after 0000-00-00", "from from from", "é+ 5é", "99999999999999999999999tb+"] {
            at(q);
        }
    }
}

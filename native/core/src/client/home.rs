//! What the first page shows. There are four to choose from; each is a list of parts, which every app draws with its own
//! system's elements.

use super::*;
use chrono::{DateTime, Days, Local, Timelike};

pub(super) const OPENED_LAST: &str = "opened-last.json";

/// Groups for "Browse by type": what's shown, two or three letters like on a file's icon, their colour, and the search that finds them.
const TYPES: [[&str; 4]; 8] = [
    ["Documents", "DOC", "#4b8df8", "documents"], ["Photos", "JPG", "#2bb3c9", "photos"], ["Videos", "MP4", "#9a6bf2", "videos"], ["Music", "MP3", "#e45fa5", "music"],
    ["PDFs", "PDF", "#ef5b6b", "pdf"], ["Archives", "ZIP", "#f2b538", "archives"], ["Spreadsheets", "XLS", "#34c17b", "spreadsheets"], ["Apps", "APK", "#f08a3c", "installers"],
];

impl Client {
    /// The person opened this file: it's suggested on the first page. Not what's in the vault, a chat or a shared space.
    pub fn opened(&self, key: &str) -> Value {
        if lock(&self.library).files.iter().any(|f| f.key == key) {
            let mut all = self.opened_last();
            all.retain(|k| k != key);
            all.insert(0, key.into());
            all.truncate(30);
            let to = self.cache.join(OPENED_LAST);
            let _ = private_folder(&self.cache).and_then(|()| std::fs::write(beside(&to), json!(all).to_string())).and_then(|()| std::fs::rename(beside(&to), &to));
        }
        Value::Null
    }
    fn opened_last(&self) -> Vec<String> {
        std::fs::read(self.cache.join(OPENED_LAST)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
    pub(super) fn forget_home(&self) {
        let _ = std::fs::remove_file(self.cache.join(OPENED_LAST));
    }

    /// The first page as the settings say.
    pub fn home(&self, now: DateTime<Local>) -> Value {
        let layout = crate::about::settings().layout;
        let (files, folders, live) = {
            let lib = lock(&self.library);
            let live: Vec<CloudFile> = lib.files.iter().filter(|f| f.trashed.is_none()).cloned().collect();
            (live.len(), described(&lib, lib.folders.iter().filter(|p| p.as_str() != "/" && meta::parent_path(p) == "/")), live)
        };
        let folders = json!({ "is": "folders", "title": "Folders", "folders": folders });
        let types = || {
            let all = TYPES.map(|[name, badge, colour, query]| {
                let q = search::parse(query, now.date_naive());
                json!({ "name": name, "badge": badge, "colour": colour, "query": query, "files": live.iter().filter(|f| q.filters.fits(f, when(f))).count() })
            });
            json!({ "is": "types", "title": "Browse by type", "types": all })
        };
        let parts = match layout.as_str() {
            "dashboard" => {
                let mut storage = self.storage();
                storage["is"] = json!("storage");
                vec![json!({ "is": "actions" }), storage, self.suggested(&live, "Recent", false, now), folders]
            }
            "types" => vec![json!({ "is": "search", "big": false }), types(), self.suggested(&live, "Recent", false, now)],
            "search" => vec![json!({ "is": "search", "big": true }), json!({ "is": "chips", "chips": chips(&live, now) }), self.suggested(&live, "Pick up where you left off", true, now)],
            _ => vec![folders, json!({ "is": "memories" }), self.suggested(&live, "Suggested", true, now)],
        };
        let hello = match now.hour() { 5..=11 => "Good morning", 12..=17 => "Good afternoon", _ => "Good evening" };
        let status = layout == "dashboard";
        json!({ "layout": layout, "files": files, "title": (layout == "dashboard" || layout == "search").then_some(hello), "status": status.then(|| self.how_it_is()), "parts": parts })
    }

    /// How things stand, in a sentence or two.
    fn how_it_is(&self) -> String {
        if !self.fresh.load(Relaxed) {
            return "You're offline. Offline files still open.".into();
        }
        let backups = self.backups_health();
        let mut all = vec![match &backups {
            None => "Your files are safe in Telegram.".into(),
            Some(b) if matches!(b["tone"].as_str(), Some("bad" | "warn")) => "A backup needs a look.".into(),
            Some(b) if b["tone"] == "busy" => "A backup is on its way.".into(),
            Some(_) => "Everything is backed up.".to_string(),
        }];
        match lock(&self.unfinished).iter().filter(|r| r.sent() > 0).count() {
            0 => {}
            1 => all.push("1 upload didn't finish.".into()),
            n => all.push(format!("{n} uploads didn't finish.")),
        }
        all.join(" ")
    }

    /// What was being watched, what was opened, and then the newest: each with why it's there. Or only the newest.
    fn suggested(&self, live: &[CloudFile], title: &str, all: bool, now: DateTime<Local>) -> Value {
        const MOST: usize = 12;
        let mut out: Vec<(&CloudFile, Option<String>)> = vec![];
        let mut add = |f: Option<&'_ CloudFile>, why: Option<String>| {
            // (A closure can't say that both live equally long, so the file is looked up again.)
            if let Some(f) = f.and_then(|f| live.iter().find(|x| x.key == f.key)) {
                if out.len() < MOST && f.missing.is_empty() && !out.iter().any(|o| o.0.key == f.key) {
                    out.push((f, why));
                }
            }
        };
        let of = |key: &str| live.iter().find(|f| f.key == key);
        if all {
            for (key, left) in self.stopped_at() {
                add(of(&key), Some(format!("{} left", if left < 90.0 { "1 min".into() } else { format!("{} min", (left / 60.0).round()) })));
            }
            for key in self.opened_last().iter().take(6) {
                add(of(key), Some("Opened recently".into()));
            }
        }
        let mut newest: Vec<&CloudFile> = live.iter().collect();
        newest.sort_by_key(|f| std::cmp::Reverse(f.date));
        for f in newest.into_iter().take(MOST * 2) {
            add(Some(f), all.then(|| format!("Added {}", day_words(f.date, now))));
        }
        let files: Vec<Value> = out.into_iter().map(|(f, why)| { let mut v = self.shown(f); v["why"] = json!(why); v }).collect();
        json!({ "is": "files", "title": title, "files": files })
    }
}

/// "today", "yesterday", "on Monday", "on 12 Dec".
fn day_words(at: i64, now: DateTime<Local>) -> String {
    let Some(t) = DateTime::from_timestamp_millis(at).map(|t| t.with_timezone(&Local)) else { return String::new() };
    let (d, today) = (t.date_naive(), now.date_naive());
    if d >= today {
        "today".into()
    } else if d + Days::new(1) == today {
        "yesterday".into()
    } else if d + Days::new(6) >= today {
        d.format("on %A").to_string()
    } else if t.format("%Y").to_string() == now.format("%Y").to_string() {
        d.format("on %-d %b").to_string()
    } else {
        d.format("on %-d %b %Y").to_string()
    }
}

/// Searches worth offering: only ones that find something.
fn chips(live: &[CloudFile], now: DateTime<Local>) -> Vec<Value> {
    let mut tags: std::collections::BTreeMap<&str, usize> = Default::default();
    for t in live.iter().flat_map(|f| &f.tags) {
        *tags.entry(t).or_default() += 1;
    }
    let top = tags.into_iter().max_by_key(|t| t.1).map(|t| (format!("Tagged {}", t.0), format!("#{}", t.0)));
    [("PDFs from this month", "pdf this month"), ("Photos from this week", "photos this week"), ("Favorites", "favorites"), ("Large videos", "videos over 500mb"), ("Documents from this year", "documents this year"), ("Photos from last year", "photos last year")]
        .map(|(l, q)| (l.to_string(), q.to_string())).into_iter().chain(top)
        .filter(|(_, q)| { let q = search::parse(q, now.date_naive()); live.iter().any(|f| q.filters.fits(f, when(f)) && search::has_words(f, &q.words)) })
        .take(5).map(|(label, query)| json!({ "label": label, "query": query })).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn days_are_said_like_people_do() {
        let now = Local.with_ymd_and_hms(2026, 3, 12, 9, 0, 0).unwrap();
        let at = |m, d| day_words(Local.with_ymd_and_hms(2026, m, d, 8, 0, 0).unwrap().timestamp_millis(), now);
        assert_eq!([at(3, 12), at(3, 11), at(3, 9), at(3, 1), at(2, 3)], ["today", "yesterday", "on Monday", "on 1 Mar", "on 3 Feb"]);
        assert_eq!(day_words(Local.with_ymd_and_hms(2024, 12, 1, 8, 0, 0).unwrap().timestamp_millis(), now), "on 1 Dec 2024");
    }

    #[test]
    fn every_type_is_a_search() {
        for [name, _, _, q] in TYPES {
            let p = search::parse(q, Local::now().date_naive());
            assert!(p.filters.any() && p.words.is_empty(), "{name}");
        }
    }
}

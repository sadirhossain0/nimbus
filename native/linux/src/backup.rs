//! Settings, Backup: folders on this computer that are stored in Nimbus, and a copy of everything on another drive.
//! The engine does both by itself while the app runs. This shows how they're going.
use crate::engine::{ask, now, text};
use crate::items::{count, size};
use crate::window::Ui;
use adw::prelude::*;
use gtk::{gio, glib};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

/// One backed-up folder, or the copy.
struct Row {
    id: String,
    all: adw::ExpanderRow,
    about: gtk::Label,
    inside: gtk::ListBoxRow,
    to: adw::ActionRow,
    part: gtk::ProgressBar,
    now: gtk::Button,
    pause: gtk::Button,
    mark: gtk::Image,
    past: Vec<adw::ActionRow>,
    seen: Value,
}
struct Page {
    ui: Rc<Ui>,
    folders: adw::PreferencesGroup,
    copy: adw::PreferencesGroup,
    pick: gtk::Button,
    rows: RefCell<Vec<Row>>,
    mirror: RefCell<Option<Row>>,
}

pub fn button(icon: &str, words: &str) -> gtk::Button {
    let b = gtk::Button::builder().icon_name(icon).tooltip_text(words).valign(gtk::Align::Center).css_classes(["flat"]).build();
    b.update_property(&[gtk::accessible::Property::Label(words)]);
    b
}
pub fn when(ms: &Value) -> String {
    ms.as_i64().and_then(|d| glib::DateTime::from_unix_local(d / 1000).ok()).and_then(|d| d.format("%e %b, %H:%M").ok()).unwrap_or_default().trim().into()
}

impl Row {
    fn new(id: &str, title: &str, place: &str) -> Row {
        let all = adw::ExpanderRow::builder().title(title).use_markup(false).build();
        let mark = gtk::Image::from_icon_name("folder-symbolic");
        all.add_prefix(&mark);
        let (now, pause) = (button("view-refresh-symbolic", if id.is_empty() { "Check now" } else { "Back up now" }), button("media-playback-pause-symbolic", "Pause"));
        all.add_suffix(&now);
        all.add_suffix(&pause);
        let inside = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(8).margin_top(12).margin_bottom(12).margin_start(12).margin_end(12).build();
        let about = gtk::Label::builder().wrap(true).xalign(0.0).build();
        let part = gtk::ProgressBar::builder().visible(false).build();
        inside.append(&about);
        inside.append(&part);
        let inside = gtk::ListBoxRow::builder().child(&inside).activatable(false).selectable(false).build();
        all.add_row(&inside);
        let to = adw::ActionRow::builder().title(place).use_markup(false).build();
        all.add_row(&to);
        Row { id: id.into(), all, about, inside, to, part, now, pause, mark, past: vec![], seen: Value::Null }
    }
    fn show(&mut self, v: &Value) {
        if self.seen == *v {
            return;
        }
        let paused = v["paused"] == true;
        let fine = v["level"] == "ok";
        self.all.set_subtitle(&if fine { format!("{}. {}", text(v, "title"), text(v, "detail")) } else { text(v, "title") });
        let bad = matches!(v["level"].as_str().or(v["state"].as_str()), Some("problem" | "stopped" | "error" | "away"));
        self.mark.set_icon_name(Some(if bad { "dialog-warning-symbolic" } else if paused { "media-playback-pause-symbolic" } else { "folder-symbolic" }));
        self.mark.set_css_classes(if bad { &["warning"] } else { &[] });
        let more: Vec<String> = ["detail", "fix", "skipped"].iter().map(|k| if fine && *k == "detail" { String::new() } else { text(v, k) }).filter(|t| !t.is_empty()).collect();
        self.about.set_label(&more.join("\n"));
        self.about.set_visible(!more.is_empty());
        self.inside.set_visible(!more.is_empty() || v["part"].is_number());
        self.part.set_visible(v["part"].is_number());
        self.part.set_fraction(v["part"].as_f64().unwrap_or(0.0));
        let busy = v["busy"] == true || matches!(v["state"].as_str(), Some("checking" | "copying"));
        self.now.set_sensitive(!busy && !paused);
        let words = if paused { "Resume" } else { "Pause" };
        self.pause.set_icon_name(if paused { "media-playback-start-symbolic" } else { "media-playback-pause-symbolic" });
        self.pause.set_tooltip_text(Some(words));
        self.pause.update_property(&[gtk::accessible::Property::Label(words)]);
        if self.seen["runs"] != v["runs"] {
            self.past.drain(..).for_each(|r| self.all.remove(&r));
            for r in v["runs"].as_array().into_iter().flatten().take(5) {
                let (up, failed) = (r["up"].as_u64().unwrap_or(0), r["failed"].as_u64().unwrap_or(0));
                let mut did = vec![];
                if up > 0 { did.push(format!("{} uploaded", count(up))) }
                if failed > 0 { did.push(format!("{} didn't upload", count(failed))) }
                did.extend(["error", "hold"].iter().map(|k| text(r, k)).filter(|t| !t.is_empty()));
                let row = adw::ActionRow::builder().title(did.join(". ")).subtitle(when(&r["at"])).use_markup(false).build();
                self.all.add_row(&row);
                self.past.push(row);
            }
        }
        self.seen = v.clone();
    }
}

impl Page {
    fn act(self: &Rc<Self>, b: &gtk::Button, f: impl Fn(&Rc<Page>) -> Value + 'static) {
        let me = Rc::downgrade(self);
        b.connect_clicked(move |_| if let Some(me) = me.upgrade() {
            let request = f(&me);
            me.send(request);
        });
    }
    fn send(self: &Rc<Self>, request: Value) {
        let me = self.clone();
        glib::spawn_future_local(async move {
            if let Err(p) = ask(request).await { me.ui.trouble(p) }
            me.draw();
        });
    }

    fn draw(self: &Rc<Self>) {
        let list = now(json!({ "call": "backups" })).unwrap_or_default()["list"].take();
        let list = list.as_array().cloned().unwrap_or_default();
        {
            let mut rows = self.rows.borrow_mut();
            rows.retain(|r| list.iter().any(|v| v["id"] == r.id.as_str()) || { self.folders.remove(&r.all); false });
            for v in &list {
                let id = text(v, "id");
                if !rows.iter().any(|r| r.id == id) {
                    let row = Row::new(&id, &text(v, "name"), "Goes into");
                    row.all.set_tooltip_text(v["dir"].as_str());
                    let change = gtk::Button::builder().label("Change…").valign(gtk::Align::Center).build();
                    row.to.add_suffix(&change);
                    let (me, i) = (Rc::downgrade(self), id.clone());
                    change.connect_clicked(move |_| if let Some(me) = me.upgrade() {
                        let (m, i) = (me.clone(), i.clone());
                        me.ui.pick_folder("Back up into", "Choose", None, move |_, to| m.send(json!({ "call": "backupSet", "id": i, "folder": to })));
                    });
                    let place = adw::ActionRow::builder().title("On this computer").subtitle(text(v, "dir")).use_markup(false).subtitle_selectable(true).build();
                    let stop = gtk::Button::builder().label("Stop backing up…").valign(gtk::Align::Center).css_classes(["destructive-action"]).build();
                    place.add_suffix(&stop);
                    row.all.add_row(&place);
                    let i = id.clone();
                    self.act(&row.now, move |_| json!({ "call": "backupNow", "id": i }));
                    let i = id.clone();
                    self.act(&row.pause, move |me| {
                        let on = me.rows.borrow().iter().any(|r| r.id == i && r.seen["paused"] == true);
                        json!({ "call": "backupSet", "id": i, "paused": !on })
                    });
                    self.sure(&stop, "Stop backing up this folder?", "Files already in Nimbus stay there. Nothing on this computer is touched.", "Stop backing up", json!({ "call": "backupRemove", "id": id }));
                    self.folders.add(&row.all);
                    rows.push(row);
                }
                if let Some(r) = rows.iter_mut().find(|r| r.id == id) {
                    r.to.set_subtitle(&text(v, "folder"));
                    r.show(v);
                }
            }
        }
        let v = now(json!({ "call": "libraryCopy" })).unwrap_or_default();
        self.pick.set_visible(v.is_null());
        let mut mirror = self.mirror.borrow_mut();
        // Another folder is another row.
        if mirror.as_ref().is_some_and(|r| r.seen["dir"] != v["dir"]) {
            self.copy.remove(&mirror.take().unwrap().all);
        }
        if v.is_null() {
            return;
        }
        let row = mirror.get_or_insert_with(|| {
            let row = Row::new("", "Copy of your library", "Folder");
            row.to.set_subtitle(&text(&v, "dir"));
            let open = button("folder-open-symbolic", "Open the folder");
            row.to.add_suffix(&open);
            let stop = gtk::Button::builder().label("Stop copying…").valign(gtk::Align::Center).css_classes(["destructive-action"]).build();
            row.to.add_suffix(&stop);
            let (me, dir) = (Rc::downgrade(self), text(&v, "dir"));
            open.connect_clicked(move |_| if let Some(me) = me.upgrade() {
                gtk::FileLauncher::new(Some(&gio::File::for_path(&dir))).launch(Some(&me.ui.window), gio::Cancellable::NONE, |_| {});
            });
            self.act(&row.now, |_| json!({ "call": "libraryCopyNow" }));
            self.act(&row.pause, |me| json!({ "call": "libraryCopyPause", "on": me.mirror.borrow().as_ref().is_some_and(|r| r.seen["paused"] != true) }));
            self.sure(&stop, "Stop keeping this copy?", "The files already in the folder stay there.", "Stop copying", json!({ "call": "libraryCopyStop" }));
            self.copy.add(&row.all);
            row
        });
        let mut v = v;
        v["detail"] = json!(match v["state"].as_str() {
            Some("copying") => format!("{} left", size(&v["bytes"])),
            _ => format!("{} in the copy", count(v["files"].as_u64().unwrap_or(0))),
        });
        row.show(&v);
    }
    fn sure(self: &Rc<Self>, b: &gtk::Button, title: &'static str, words: &'static str, yes: &'static str, request: Value) {
        let me = Rc::downgrade(self);
        b.connect_clicked(move |_| {
            let d = adw::AlertDialog::new(Some(title), Some(words));
            d.add_responses(&[("cancel", "Cancel"), ("yes", yes)]);
            d.set_response_appearance("yes", adw::ResponseAppearance::Destructive);
            d.set_close_response("cancel");
            let (me, request) = (me.clone(), request.clone());
            let Some(page) = me.upgrade() else { return };
            d.connect_response(Some("yes"), move |_, _| if let Some(me) = me.upgrade() { me.send(request.clone()) });
            d.present(Some(&page.ui.window));
        });
    }

    async fn choose(self: &Rc<Self>, title: &str) -> Option<PathBuf> {
        // The walk through the app can't use the system's own window: one folder for each of the two questions.
        if let Some(p) = std::env::var("NIMBUS_PICK").ok().filter(|_| self.ui.demo) {
            return p.split(':').nth(title.contains("copy") as usize).map(Into::into);
        }
        gtk::FileDialog::builder().title(title).build().select_folder_future(Some(&self.ui.window)).await.ok()?.path()
    }
    async fn add_backup(self: &Rc<Self>) {
        let Some(dir) = self.choose("Choose a folder to back up").await else { return };
        match ask(json!({ "call": "backupAdd", "path": dir })).await {
            Ok(_) => self.draw(),
            Err(p) => self.ui.trouble(p),
        }
    }
    async fn add_copy(self: &Rc<Self>) {
        let Some(dir) = self.choose("Choose where the copy goes").await else { return };
        let a = match ask(json!({ "call": "libraryCopyTo", "path": dir })).await {
            Ok(a) => a,
            Err(p) => return self.ui.trouble(p),
        };
        let to = text(&a, "dir");
        let words = if a["again"] == true {
            format!("{to} already has a copy. Nimbus carries on with it and adds what's missing.")
        } else {
            let (need, free) = (a["bytes"].as_u64().unwrap_or(0), a["free"].as_u64().unwrap_or(0));
            let room = if need > free { format!("That's more than the {} free there, so not everything will fit.", size(&a["free"])) } else { format!("{} is free there.", size(&a["free"])) };
            format!("{} ({}) will be downloaded to {to}. {room}", count(a["files"].as_u64().unwrap_or(0)), size(&a["bytes"]))
        };
        let d = adw::AlertDialog::new(Some("Copy your library here?"), Some(&words));
        d.add_responses(&[("cancel", "Cancel"), ("yes", "Start copying")]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        d.set_default_response(Some("yes"));
        d.set_close_response("cancel");
        let me = self.clone();
        d.connect_response(Some("yes"), move |_, _| me.send(json!({ "call": "libraryCopyTo", "path": dir, "go": true })));
        d.present(Some(&self.ui.window));
    }
}

impl Ui {
    /// The second page of the settings. Looked at again every second while it's open.
    pub fn backup_page(self: &Rc<Self>, d: &adw::PreferencesDialog) {
        let page = adw::PreferencesPage::builder().title("Backup").name("backup").icon_name("folder-download-symbolic").build();
        let group = |title: &str, about: &str, icon: &str, words: &str| {
            let (inside, sign) = (gtk::Box::builder().spacing(6).build(), gtk::Image::from_icon_name(icon));
            inside.append(&sign);
            inside.append(&gtk::Label::new(Some(words)));
            let b = gtk::Button::builder().child(&inside).valign(gtk::Align::Start).css_classes(["flat"]).build();
            crate::moves::plus(&b, &sign);
            let g = adw::PreferencesGroup::builder().title(title).description(about).header_suffix(&b).build();
            page.add(&g);
            (g, b)
        };
        let (folders, add) = group("Folder backup", "Files in these folders are uploaded to Nimbus while it runs. New files are added, and a changed file becomes a new version. Deleting or moving files here changes nothing in Nimbus.", "list-add-symbolic", "Add folder…");
        let (copy, pick) = group("Copy of your library", "Keeps a second copy of your files outside Telegram, in a folder here or on another drive. Files you delete in Nimbus stay in the copy, and changes in the copy don't change Nimbus. The vault isn't copied, and the files in the copy aren't encrypted.", "list-add-symbolic", "Choose folder…");
        let p = Rc::new(Page { ui: self.clone(), folders, copy, pick, rows: RefCell::default(), mirror: RefCell::default() });
        let me = Rc::downgrade(&p);
        add.connect_clicked(move |_| if let Some(me) = me.upgrade() { glib::spawn_future_local(async move { me.add_backup().await }); });
        let me = Rc::downgrade(&p);
        p.pick.connect_clicked(move |_| if let Some(me) = me.upgrade() { glib::spawn_future_local(async move { me.add_copy().await }); });
        p.draw();
        let more = crate::carry::Carry::new(self, &page, d);
        d.add(&page);
        let open = Rc::new(Cell::new(true));
        let o = open.clone();
        d.connect_closed(move |_| o.set(false));
        glib::timeout_add_local(Duration::from_secs(1), move || {
            if open.get() { p.draw(); more.draw(); }
            if open.get() { glib::ControlFlow::Continue } else { glib::ControlFlow::Break }
        });
    }

    /// Files the backup stored show up in the list, and a backup that needs someone says so once.
    pub fn follow_backups(self: &Rc<Self>) {
        let (ui, stored, told) = (Rc::downgrade(self), Cell::new(0), Cell::new(false));
        let news = Cell::new(0);
        glib::timeout_add_seconds_local(3, move || {
            let Some(ui) = ui.upgrade() else { return glib::ControlFlow::Break };
            let Ok(b) = now(json!({ "call": "backups" })) else { return glib::ControlFlow::Continue };
            let n = b["stored"].as_u64().unwrap_or(0);
            if stored.replace(n) != n && n > 0 && ui.showing_files() {
                ui.show(false);
            }
            // Files people sent through an upload link.
            let n = b["news"]["n"].as_u64().unwrap_or(0);
            if news.replace(n) != n && n > 0 {
                ui.files.toast(&text(&b["news"], "words"));
                ui.files.notice(&text(&b["news"], "words"));
            }
            let bad = b["attention"] == true;
            if bad && !told.get() {
                if let Some(v) = b["list"].as_array().into_iter().flatten().find(|v| matches!(v["level"].as_str(), Some("problem" | "stopped"))) {
                    ui.files.toast(&format!("Backup of {}: {}. See Settings, Backup.", text(v, "name"), text(v, "title").to_lowercase()));
                }
            }
            told.set(bad);
            glib::ControlFlow::Continue
        });
    }
}

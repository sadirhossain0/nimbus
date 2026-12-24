//! Reading inside files: PDFs, text, and what's in ZIP and RAR archives. Also making a ZIP, and checking a file.
use super::*;
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::{DecryptionError, LoadPdfError, Pdf};
use std::collections::HashMap;
use std::sync::mpsc;

/// What a window here shows: a file in Nimbus, or one taken out of an archive.
#[derive(Clone)]
enum What {
    Stored(Shared),
    Here(std::path::PathBuf, String),
}
impl What {
    fn name(&self) -> &str {
        match self { What::Stored(e) => &e.name, What::Here(_, n) => n }
    }
}

/// A large window over the files, which waits until there's something to show.
struct Sheet {
    dialog: adw::Dialog,
    bar: adw::HeaderBar,
    title: adw::WindowTitle,
    stack: gtk::Stack,
    part: gtk::ProgressBar,
    op: String,
}

enum Page {
    Loaded(Vec<(f32, f32)>),
    Drawn(usize, f32, gdk::MemoryTexture),
    Locked(bool),
    Broken,
}

impl Ui {
    /// Shows it here if this app can. False: another app has to.
    pub(super) fn read(self: &Rc<Self>, e: &Shared) -> bool {
        match e.opens.as_str() {
            "pdf" => self.pdf(What::Stored(e.clone())),
            "text" => self.words(What::Stored(e.clone())),
            "archive" => self.archive(e),
            _ => return false,
        }
        true
    }

    fn sheet(self: &Rc<Self>, what: &What, width: i32) -> Rc<Sheet> {
        let n = self.files.next_job.get() + 1;
        self.files.next_job.set(n);
        let part = gtk::ProgressBar::builder().width_request(220).visible(false).build();
        let waiting = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).halign(gtk::Align::Center).valign(gtk::Align::Center).build();
        waiting.append(&spinner());
        waiting.append(&part);
        let title = adw::WindowTitle::new(what.name(), "");
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        let stack = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).vexpand(true).build();
        stack.add_named(&waiting, Some("wait"));
        let view = adw::ToolbarView::builder().content(&stack).top_bar_style(adw::ToolbarStyle::Raised).build();
        view.add_top_bar(&bar);
        let dialog = adw::Dialog::builder().title(what.name()).content_width(width).content_height(900).child(&view).build();
        let s = Rc::new(Sheet { dialog, bar, title, stack, part, op: format!("read{n}") });
        if let What::Stored(e) = what {
            let save = icon_button("document-save-symbolic", "Save a copy…");
            let (ui, e) = (Rc::downgrade(self), e.clone());
            save.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.save_copy(&e) });
            s.bar.pack_end(&save);
        }
        let me = Rc::downgrade(&s);
        glib::spawn_future_local(async move {
            loop {
                glib::timeout_future(Duration::from_millis(300)).await;
                let Some(s) = me.upgrade().filter(|s| s.stack.visible_child_name().as_deref() == Some("wait")) else { return };
                if let Ok(p) = ask(json!({ "call": "progress", "op": s.op })).await {
                    if let (Some(d), Some(t)) = (p["done"].as_f64(), p["total"].as_f64().filter(|t| *t > 0.0)) {
                        s.part.set_visible(true);
                        s.part.set_fraction((d / t).min(1.0));
                    }
                }
            }
        });
        // Closed before it's there: nobody waits for it any more.
        let op = s.op.clone();
        s.dialog.connect_closed(move |_| drop(glib::spawn_future_local(ask(json!({ "call": "cancel", "op": op })))));
        s.dialog.present(Some(&self.window));
        s
    }
    /// Closes the window and says why, unless the person closed it.
    fn no_sheet(self: &Rc<Self>, s: &Sheet, p: Problem) {
        if s.dialog.is_mapped() {
            s.dialog.close();
            self.trouble(p);
        }
    }

    // ---- text ----------------------------------------------------------------------------------

    fn words(self: &Rc<Self>, what: What) {
        let (ui, s) = (self.clone(), self.sheet(&what, 820));
        glib::spawn_future_local(async move {
            let q = match &what {
                What::Stored(e) => json!({ "call": "text", "key": e.id, "op": s.op }),
                What::Here(p, _) => json!({ "call": "text", "path": p, "op": s.op }),
            };
            match ask(q).await {
                Ok(a) => {
                    let t = gtk::TextView::builder().editable(false).cursor_visible(false).monospace(true).wrap_mode(gtk::WrapMode::WordChar).left_margin(18).right_margin(18).top_margin(14).bottom_margin(18).build();
                    t.update_property(&[gtk::accessible::Property::Label(what.name())]);
                    t.buffer().set_text(a["text"].as_str().unwrap_or_default());
                    s.stack.add_named(&gtk::ScrolledWindow::builder().child(&t).build(), Some("it"));
                    s.stack.set_visible_child_name("it");
                    t.grab_focus();
                }
                Err(p) => ui.no_sheet(&s, p),
            }
        });
    }

    // ---- PDF -----------------------------------------------------------------------------------

    fn pdf(self: &Rc<Self>, what: What) {
        let (ui, s) = (self.clone(), self.sheet(&what, 960));
        glib::spawn_future_local(async move {
            let path = match &what {
                What::Stored(e) => match ask(json!({ "call": "open", "key": e.id, "op": s.op })).await {
                    Ok(a) => text(&a, "path").into(),
                    Err(p) => return ui.no_sheet(&s, p),
                },
                What::Here(p, _) => p.clone(),
            };
            let mut password = None;
            loop {
                let (say, asked) = mpsc::channel();
                let (tell, told) = async_channel::unbounded();
                let (p, w) = (path.clone(), password.take());
                std::thread::spawn(move || draw_pages(&p, w.as_deref(), &asked, &tell));
                match told.recv().await {
                    Ok(Page::Loaded(sizes)) => return show_pages(&s, sizes, say, told),
                    Ok(Page::Locked(wrong)) => match ui.ask_password(wrong, "This PDF needs a password").await {
                        Some(w) => password = Some(w),
                        None => {
                            s.dialog.close();
                            return;
                        }
                    },
                    _ => {
                        if let What::Stored(e) = &what {
                            s.dialog.close();
                            return ui.open_outside(e);
                        }
                        return ui.no_sheet(&s, Problem::new("This PDF is damaged, or of a kind Nimbus can't show.", "PDF"));
                    }
                }
            }
        });
    }

    async fn ask_password(self: &Rc<Self>, wrong: bool, title: &str) -> Option<String> {
        let e = gtk::PasswordEntry::builder().show_peek_icon(true).activates_default(true).build();
        e.update_property(&[gtk::accessible::Property::Label("Password")]);
        let d = adw::AlertDialog::builder().heading(title).body(if wrong { "That password isn't right. Try again." } else { "" }).close_response("no").default_response("yes").extra_child(&e).build();
        d.add_responses(&[("no", "Cancel"), ("yes", "Open")]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        let f = e.clone();
        glib::timeout_add_local_once(Duration::from_millis(60), move || { f.grab_focus(); });
        (d.choose_future(&self.window).await == "yes").then(|| e.text().into())
    }

    // ---- archives ------------------------------------------------------------------------------

    fn archive(self: &Rc<Self>, e: &Shared) {
        let s = self.sheet(&What::Stored(e.clone()), 640);
        let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).valign(gtk::Align::Start).build();
        let clamp = adw::Clamp::builder().maximum_size(720).child(&list).margin_top(12).margin_bottom(18).margin_start(12).margin_end(12).build();
        let up = icon_button("go-up-symbolic", "Up to the folder around");
        up.set_sensitive(false);
        s.bar.pack_start(&up);
        let nimbus = gtk::Button::builder().css_classes(["suggested-action"]).build();
        let here = gtk::Button::builder().label("Save on this computer…").build();
        let acts = gtk::CenterBox::builder().margin_top(9).margin_bottom(9).margin_start(12).margin_end(12).start_widget(&here).end_widget(&nimbus).build();
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
        page.append(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).vexpand(true).child(&clamp).build());
        page.append(&gtk::Separator::new(gtk::Orientation::Horizontal));
        page.append(&acts);
        s.stack.add_named(&page, Some("it"));
        let a = Rc::new(Archive { ui: Rc::downgrade(self), file: e.clone(), s, list, up, nimbus, here, folder: RefCell::default(), chosen: RefCell::default(), password: RefCell::default(), rows: RefCell::default() });
        let me = Rc::downgrade(&a);
        a.up.connect_clicked(move |_| if let Some(a) = me.upgrade() {
            let to = a.folder.borrow().rsplit_once('/').map_or(String::new(), |f| f.0.into());
            a.look(to);
        });
        let me = Rc::downgrade(&a);
        a.nimbus.connect_clicked(move |_| if let Some(a) = me.upgrade() { a.take_out(true) });
        let me = Rc::downgrade(&a);
        a.here.connect_clicked(move |_| if let Some(a) = me.upgrade() { a.take_out(false) });
        // The rows only point back at it: the window keeps it, and lets go when it closes.
        let me = Rc::downgrade(&a);
        a.list.connect_row_activated(move |_, r| if let Some(a) = me.upgrade() { a.pressed(r.index() as usize) });
        a.look(String::new());
        let keep = RefCell::new(Some(a.clone()));
        a.s.dialog.connect_closed(move |_| drop(keep.take()));
    }

    // ---- making a ZIP, and checking a file -------------------------------------------------------

    pub(super) fn ask_zip(self: &Rc<Self>, files: Vec<Shared>) {
        let Some(first) = files.first() else { return };
        let name = adw::EntryRow::builder().title("Name").text(if files.len() == 1 { format!("{}.zip", first.name.rsplit_once('.').map_or(first.name.as_str(), |n| n.0)) } else { "Archive.zip".into() }).activates_default(true).build();
        let password = adw::PasswordEntryRow::builder().title("Password, if you want one").activates_default(true).build();
        let group = adw::PreferencesGroup::builder().width_request(380).build();
        group.add(&name);
        group.add(&password);
        let d = adw::AlertDialog::builder().heading("Make a ZIP").body(format!("{} in one archive. Nobody can open it without the password, if you give it one.", count(files.len() as u64))).close_response("no").default_response("yes").extra_child(&group).build();
        d.add_responses(&[("no", "Cancel"), ("here", "Save on this computer…"), ("yes", "Put in Nimbus")]);
        d.set_response_appearance("yes", adw::ResponseAppearance::Suggested);
        let (w, n) = (d.downgrade(), name.clone());
        name.connect_changed(move |_| if let Some(d) = w.upgrade() {
            for r in ["yes", "here"] { d.set_response_enabled(r, !n.text().trim().is_empty()); }
        });
        let folder = { let p = self.files.place.borrow(); if p.view == "folder" { p.folder.clone() } else { first.folder.clone() } };
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let f = name.clone();
            glib::timeout_add_local_once(Duration::from_millis(60), move || { f.grab_focus(); f.select_region(0, f.text().rsplit_once('.').map_or(-1, |n| n.0.chars().count() as i32)); });
            let answer = d.choose_future(&ui.window).await;
            let mut n = name.text().trim().to_string();
            if !n.to_lowercase().ends_with(".zip") {
                n += ".zip";
            }
            let keys: Vec<&str> = files.iter().map(|f| f.id.as_str()).collect();
            let mut q = json!({ "call": "pack", "keys": keys, "name": n, "password": password.text().as_str() });
            match answer.as_str() {
                "yes" => q["folder"] = json!(folder),
                "here" => match ui.where_to(&n).await {
                    Some(to) => q["to"] = json!(to),
                    None => return,
                },
                _ => return,
            }
            let done = if q["to"].is_null() { format!("{n} made") } else { format!("{n} saved") };
            ui.change(&format!("Making {n}"), q, Self::said(done));
        });
    }
    async fn where_to(&self, name: &str) -> Option<std::path::PathBuf> {
        let mut d = gtk::FileDialog::builder().title("Save").initial_name(name.replace('/', "_"));
        if let Some(f) = glib::user_special_dir(glib::UserDirectory::Downloads).map(gio::File::for_path) {
            d = d.initial_folder(&f);
        }
        d.build().save_future(Some(&self.window)).await.ok()?.path()
    }

    /// A line in the details that reads the whole file again, and says if it's still what was stored.
    pub(super) fn check_row(self: &Rc<Self>, key: &str) -> adw::ActionRow {
        let r = adw::ActionRow::builder().title("Check this file").subtitle("Reads all of it again, to see that nothing is damaged").build();
        let b = gtk::Button::builder().label("Check").valign(gtk::Align::Center).build();
        r.add_suffix(&b);
        let n = self.files.next_job.get() + 1;
        self.files.next_job.set(n);
        let (ui, key, op, row) = (Rc::downgrade(self), key.to_string(), format!("check{n}"), r.downgrade());
        let id = op.clone();
        r.connect_unmap(move |_| drop(glib::spawn_future_local(ask(json!({ "call": "cancel", "op": id })))));
        b.connect_clicked(move |b| {
            b.set_sensitive(false);
            let (ui, key, op, row, b) = (ui.clone(), key.clone(), op.clone(), row.clone(), b.clone());
            glib::spawn_future_local(async move {
                let going = Rc::new(Cell::new(true));
                let (on, id, r) = (going.clone(), op.clone(), row.clone());
                glib::spawn_future_local(async move {
                    while let (true, Some(r)) = (on.get(), r.upgrade()) {
                        let part = ask(json!({ "call": "progress", "op": id })).await.ok().and_then(|p| Some(p["done"].as_f64()? / p["total"].as_f64().filter(|t| *t > 0.0)?)).unwrap_or(0.0);
                        if on.get() {
                            r.set_subtitle(&format!("Checking… {}%", (part * 100.0) as u32));
                        }
                        glib::timeout_future(Duration::from_millis(250)).await;
                    }
                });
                let a = ask(json!({ "call": "check", "key": key, "op": op })).await;
                going.set(false);
                b.set_sensitive(true);
                let Some(r) = row.upgrade().filter(|r| r.is_mapped()) else { return };
                match a {
                    Ok(a) => r.set_subtitle(match a["same"].as_bool() {
                        Some(true) => "It's intact: exactly what was stored",
                        Some(false) => "It's damaged: not what was stored. Upload the original again.",
                        None => "All of it can be read. No checksum was kept to compare it with.",
                    }),
                    Err(p) => {
                        r.set_subtitle(&p.text);
                        if let (true, Some(ui)) = (p.signed_out, ui.upgrade()) { ui.trouble(p) }
                    }
                }
            });
        });
        r
    }
}

struct Archive {
    ui: std::rc::Weak<Ui>,
    file: Shared,
    s: Rc<Sheet>,
    list: gtk::ListBox,
    up: gtk::Button,
    nimbus: gtk::Button,
    here: gtk::Button,
    folder: RefCell<String>,
    chosen: RefCell<Vec<String>>,
    password: RefCell<Option<String>>,
    /// Path, name, whether it's a folder, and what it opens with.
    rows: RefCell<Vec<(String, String, bool, String)>>,
}
impl Archive {
    /// Asks the engine, and for a password when it needs one.
    async fn ask(&self, ui: &Rc<Ui>, mut q: Value) -> Option<Value> {
        loop {
            q["password"] = json!(*self.password.borrow());
            match ask(q.clone()).await {
                Ok(a) => return Some(a),
                Err(p) if p.code.starts_with("ARCHIVE_PASSWORD") => {
                    let w = ui.ask_password(p.code.ends_with("WRONG"), "This archive needs a password").await?;
                    self.password.replace(Some(w));
                }
                Err(p) => {
                    if self.s.dialog.is_mapped() && p.code != "CANCELLED" { ui.trouble(p) }
                    return None;
                }
            }
        }
    }

    fn look(self: &Rc<Self>, folder: String) {
        let me = self.clone();
        glib::spawn_future_local(async move {
            let Some(ui) = me.ui.upgrade() else { return };
            let q = json!({ "call": "archive", "key": me.file.id, "folder": folder, "op": me.s.op });
            let Some(a) = me.ask(&ui, q).await else {
                if me.s.stack.visible_child_name().as_deref() == Some("wait") { me.s.dialog.close(); }
                return;
            };
            me.show(folder, &a);
        });
    }
    fn show(self: &Rc<Self>, folder: String, a: &Value) {
        self.s.title.set_title(folder.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or(&self.file.name));
        let inside = if folder.is_empty() { a["count"].as_u64().unwrap_or(0) } else { a["files"].as_array().map_or(0, Vec::len) as u64 + a["folders"].as_array().into_iter().flatten().filter_map(|f| f["files"].as_u64()).sum::<u64>() };
        self.s.title.set_subtitle(&format!("{}{}", count(inside), if a["locked"] == true { ", with a password" } else { "" }));
        self.up.set_sensitive(!folder.is_empty());
        self.folder.replace(folder);
        self.list.remove_all();
        let mut rows = vec![];
        for (all, is_folder) in [(&a["folders"], true), (&a["files"], false)] {
            for f in all.as_array().into_iter().flatten() {
                let (path, name) = (text(f, "path"), text(f, "name"));
                let about = if is_folder { count(f["files"].as_u64().unwrap_or(0)) } else { size(&f["size"]) };
                let r = adw::ActionRow::builder().title(glib::markup_escape_text(&name)).title_lines(1).subtitle(about).activatable(true).build();
                let check = gtk::CheckButton::builder().valign(gtk::Align::Center).active(self.chosen.borrow().contains(&path)).build();
                check.update_property(&[gtk::accessible::Property::Label(&format!("Choose {name}"))]);
                let (me, p) = (Rc::downgrade(self), path.clone());
                check.connect_toggled(move |c| if let Some(me) = me.upgrade() {
                    me.chosen.borrow_mut().retain(|x| *x != p);
                    if c.is_active() { me.chosen.borrow_mut().push(p.clone()); }
                    me.count_chosen();
                });
                r.add_prefix(&gtk::Image::from_icon_name(match (is_folder, f["opens"].as_str()) { (true, _) => "folder-symbolic", (_, Some("photo")) => "image-x-generic-symbolic", (_, Some("video")) => "video-x-generic-symbolic", (_, Some("audio")) => "audio-x-generic-symbolic", _ => "text-x-generic-symbolic" }));
                r.add_prefix(&check);
                if f["locked"] == true {
                    r.add_suffix(&gtk::Image::from_icon_name("system-lock-screen-symbolic"));
                }
                if is_folder {
                    r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
                }
                self.list.append(&r);
                rows.push((path, name, is_folder, text(f, "opens")));
            }
        }
        if rows.is_empty() {
            self.list.append(&adw::ActionRow::builder().title("There's nothing in here").build());
        }
        self.rows.replace(rows);
        self.count_chosen();
        self.s.stack.set_visible_child_name("it");
        self.list.child_focus(gtk::DirectionType::TabForward);
    }
    fn count_chosen(&self) {
        let n = self.chosen.borrow().len();
        self.nimbus.set_label(&if n > 0 { format!("Put {n} in Nimbus…") } else { "Put all in Nimbus…".into() });
        self.here.set_label(&if n > 0 { format!("Save {n} on this computer…") } else { "Save all on this computer…".into() });
        // Out of the vault nothing goes back unencrypted.
        self.nimbus.set_visible(!self.file.vault);
        let any = n > 0 || !self.rows.borrow().is_empty();
        self.nimbus.set_sensitive(any);
        self.here.set_sensitive(any);
    }

    fn pressed(self: &Rc<Self>, row: usize) {
        let Some((path, name, is_folder, opens)) = self.rows.borrow().get(row).cloned() else { return };
        if is_folder {
            return self.look(path);
        }
        let me = self.clone();
        glib::spawn_future_local(async move {
            let Some(ui) = me.ui.upgrade() else { return };
            me.s.stack.set_visible_child_name("wait");
            let a = me.ask(&ui, json!({ "call": "unpack", "key": me.file.id, "paths": [path], "op": me.s.op })).await;
            me.s.stack.set_visible_child_name("it");
            let Some(at) = a.as_ref().and_then(|a| a["paths"][0].as_str()).filter(|_| me.s.dialog.is_mapped()) else { return };
            let it = What::Here(at.into(), name.clone());
            match opens.as_str() {
                "text" => ui.words(it),
                "pdf" => ui.pdf(it),
                "photo" => {
                    let s = ui.sheet(&it, 960);
                    let p = gtk::Picture::for_filename(at);
                    p.set_alternative_text(Some(&name));
                    s.stack.add_named(&p, Some("it"));
                    s.stack.set_visible_child_name("it");
                }
                _ => if gtk::FileLauncher::new(Some(&gio::File::for_path(at))).launch_future(Some(&ui.window)).await.is_err() {
                    ui.trouble(Problem::new("No app on this computer opened this file.", "NO_APP"));
                },
            }
        });
    }

    /// What's chosen, or everything. The window closes, so its progress can be seen.
    fn take_out(self: &Rc<Self>, to_nimbus: bool) {
        let Some(ui) = self.ui.upgrade() else { return };
        let mut q = json!({ "call": "unpack", "key": self.file.id });
        if !self.chosen.borrow().is_empty() {
            q["paths"] = json!(*self.chosen.borrow());
        }
        let me = self.clone();
        if to_nimbus {
            let stem = self.file.name.rsplit_once('.').map_or(self.file.name.clone(), |n| n.0.into());
            return ui.pick_folder("Put in…", "Put here", None, move |ui, to| {
                let (at, mut q) = (format!("{}/{stem}", to.trim_end_matches('/')), q.clone());
                q["folder"] = json!(to);
                me.go_on(ui, q, Some(at));
            });
        }
        glib::spawn_future_local(async move {
            let mut d = gtk::FileDialog::builder().title("Save in this folder").accept_label("Save here");
            if let Some(f) = glib::user_special_dir(glib::UserDirectory::Downloads).map(gio::File::for_path) {
                d = d.initial_folder(&f);
            }
            let Some(to) = d.build().select_folder_future(Some(&ui.window)).await.ok().and_then(|f| f.path()) else { return };
            q["to"] = json!(to);
            me.go_on(&ui, q, None);
        });
    }
    fn go_on(self: &Rc<Self>, ui: &Rc<Ui>, mut q: Value, at: Option<String>) {
        let (me, ui) = (self.clone(), ui.clone());
        glib::spawn_future_local(async move {
            loop {
                me.s.dialog.close();
                let job = Job::new(&ui.files, &format!("Taking files out of {}", me.file.name));
                q["op"] = json!(job.op);
                q["password"] = json!(*me.password.borrow());
                let r = ask(q.clone()).await;
                job.done(&ui.files);
                match r {
                    Ok(a) => {
                        let n = a.as_u64().or(a["paths"].as_array().map(|p| p.len() as u64)).unwrap_or(0);
                        let t = adw::Toast::builder().title(if at.is_some() { format!("{} put in Nimbus", count(n)) } else { format!("{} saved", count(n)) }).build();
                        if let Some(to) = at.clone() {
                            t.set_button_label(Some("Show"));
                            let ui = Rc::downgrade(&ui);
                            t.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.go(Place::folder(&to)) });
                        }
                        ui.files.all.add_toast(t);
                    }
                    Err(p) if p.code.starts_with("ARCHIVE_PASSWORD") => match ui.ask_password(p.code.ends_with("WRONG"), "This archive needs a password").await {
                        Some(w) => { me.password.replace(Some(w)); continue }
                        None => return,
                    },
                    Err(p) => ui.trouble(p),
                }
                return ui.show(false);
            }
        });
    }
}

// ---- drawing a PDF -------------------------------------------------------------------------------

/// On a thread of its own, for one file: draws the pages last asked for, until nobody listens.
fn draw_pages(path: &std::path::Path, password: Option<&str>, asked: &mpsc::Receiver<Vec<(usize, f32)>>, tell: &async_channel::Sender<Page>) {
    let Ok(bytes) = std::fs::read(path) else { return drop(tell.send_blocking(Page::Broken)) };
    let pdf = match Pdf::new_with_password(bytes, password.unwrap_or_default()) {
        Ok(p) if !p.pages().is_empty() => p,
        Err(LoadPdfError::Decryption(DecryptionError::PasswordProtected)) => return drop(tell.send_blocking(Page::Locked(password.is_some()))),
        _ => return drop(tell.send_blocking(Page::Broken)),
    };
    let _ = tell.send_blocking(Page::Loaded(pdf.pages().iter().map(|p| p.render_dimensions()).collect()));
    let (cache, settings) = (hayro::RenderCache::new(), InterpreterSettings::default());
    let mut todo: Vec<(usize, f32)> = vec![];
    loop {
        // Asked again meanwhile: what was asked before isn't on the screen any more.
        if todo.is_empty() {
            let Ok(t) = asked.recv() else { return };
            todo = t;
        }
        while let Ok(t) = asked.try_recv() {
            todo = t;
        }
        if todo.is_empty() {
            continue;
        }
        let (n, scale) = todo.remove(0);
        let Some(page) = pdf.pages().get(n) else { continue };
        let set = hayro::PixmapSettings { x_scale: scale, y_scale: scale, bg_color: hayro::vello_cpu::color::palette::css::WHITE };
        // One page it can't draw stays white: the others are still there to read.
        let Ok(p) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| hayro::render(page, &cache, &settings, &hayro::RenderSettings::default(), &set))) else { continue };
        let (w, h) = (i32::from(p.width()), i32::from(p.height()));
        let t = gdk::MemoryTexture::new(w, h, gdk::MemoryFormat::R8g8b8a8Premultiplied, &glib::Bytes::from(p.data_as_u8_slice()), w as usize * 4);
        if tell.send_blocking(Page::Drawn(n, scale, t)).is_err() {
            return;
        }
    }
}

const GAP: f64 = 12.0;

struct Pages {
    sizes: Vec<(f32, f32)>,
    sheets: Vec<gtk::Picture>,
    at: gtk::ScrolledWindow,
    zoom: Cell<f64>,
    width: Cell<f64>,
    /// Pages with a picture now, and how large it was drawn.
    drawn: RefCell<HashMap<usize, f32>>,
    say: mpsc::Sender<Vec<(usize, f32)>>,
}
impl Pages {
    fn scale(&self, n: usize) -> f64 {
        self.width.get() * self.zoom.get() / f64::from(self.sizes[n].0.max(1.0))
    }
    fn lay_out(&self) {
        let bar = self.at.vadjustment();
        let place = (bar.value() + bar.page_size() / 2.0) / bar.upper().max(1.0);
        self.width.set((f64::from(self.at.width()) - 2.0 * GAP).clamp(100.0, 900.0));
        for (n, p) in self.sheets.iter().enumerate() {
            let k = self.scale(n);
            p.set_size_request((f64::from(self.sizes[n].0) * k) as i32, (f64::from(self.sizes[n].1) * k) as i32);
        }
        // The same place stays in the middle.
        if bar.value() > 0.0 {
            glib::idle_add_local_once(move || bar.set_value(place * bar.upper() - bar.page_size() / 2.0));
        }
    }
    /// Asks for the pages on the screen and next to it, and lets go of those far away.
    fn draw(&self) {
        let bar = self.at.vadjustment();
        let (top, high) = (bar.value(), bar.page_size().max(1.0));
        let (mut y, mut want) = (GAP, vec![]);
        let mut drawn = self.drawn.borrow_mut();
        for n in 0..self.sheets.len() {
            let k = self.scale(n);
            let h = f64::from(self.sizes[n].1) * k;
            let away = (y - (top + high)).max(top - (y + h)).max(0.0);
            // No more than a page can have, or a screen can show.
            let scale = ((k * f64::from(self.at.scale_factor())) as f32).min(6000.0 / self.sizes[n].0.max(self.sizes[n].1).max(1.0));
            if away < high && drawn.get(&n).is_none_or(|d| (d - scale).abs() > 0.01) {
                want.push((away as i64, n, scale));
            } else if away > high * 4.0 && drawn.remove(&n).is_some() {
                self.sheets[n].set_paintable(gdk::Paintable::NONE);
            }
            y += h + GAP;
        }
        want.sort_by_key(|w| w.0);
        let _ = self.say.send(want.into_iter().map(|w| (w.1, w.2)).collect());
    }
    fn closer(&self, by: f64) {
        self.zoom.set((self.zoom.get() + by).clamp(0.5, 3.0));
        self.lay_out();
        self.draw();
    }
}

fn show_pages(s: &Rc<Sheet>, sizes: Vec<(f32, f32)>, say: mpsc::Sender<Vec<(usize, f32)>>, told: async_channel::Receiver<Page>) {
    let all = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(GAP as i32).margin_top(GAP as i32).margin_bottom(GAP as i32).margin_start(GAP as i32).margin_end(GAP as i32).halign(gtk::Align::Center).build();
    let sheets: Vec<_> = (1..=sizes.len()).map(|n| {
        let p = gtk::Picture::builder().content_fit(gtk::ContentFit::Fill).halign(gtk::Align::Center).alternative_text(format!("Page {n}")).css_classes(["sheet"]).build();
        all.append(&p);
        p
    }).collect();
    let at = gtk::ScrolledWindow::builder().child(&all).focusable(true).build();
    let n = sizes.len();
    s.title.set_subtitle(&if n == 1 { "1 page".into() } else { format!("{n} pages") });
    s.stack.add_named(&at, Some("it"));
    let p = Rc::new(Pages { sizes, sheets, at: at.clone(), zoom: Cell::new(1.0), width: Cell::new(100.0), drawn: RefCell::default(), say });
    let (nearer, further) = (icon_button("zoom-in-symbolic", "Larger (Ctrl++)"), icon_button("zoom-out-symbolic", "Smaller (Ctrl+-)"));
    for (b, by) in [(&nearer, 0.25), (&further, -0.25)] {
        let p = Rc::downgrade(&p);
        b.connect_clicked(move |_| if let Some(p) = p.upgrade() { p.closer(by) });
    }
    s.bar.pack_start(&further);
    s.bar.pack_start(&nearer);
    let keys = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
    let me = Rc::downgrade(&p);
    keys.connect_key_pressed(move |_, k, _, m| {
        let Some(p) = me.upgrade() else { return glib::Propagation::Proceed };
        let bar = p.at.vadjustment();
        let page = bar.page_size() * 0.9;
        match k {
            gdk::Key::plus | gdk::Key::equal | gdk::Key::KP_Add if m.contains(gdk::ModifierType::CONTROL_MASK) => p.closer(0.25),
            gdk::Key::minus | gdk::Key::KP_Subtract if m.contains(gdk::ModifierType::CONTROL_MASK) => p.closer(-0.25),
            gdk::Key::_0 if m.contains(gdk::ModifierType::CONTROL_MASK) => p.closer(1.0 - p.zoom.get()),
            gdk::Key::Page_Down | gdk::Key::space => bar.set_value(bar.value() + page),
            gdk::Key::Page_Up => bar.set_value(bar.value() - page),
            gdk::Key::Down => bar.set_value(bar.value() + 60.0),
            gdk::Key::Up => bar.set_value(bar.value() - 60.0),
            gdk::Key::Home => bar.set_value(0.0),
            gdk::Key::End => bar.set_value(bar.upper()),
            _ => return glib::Propagation::Proceed,
        }
        glib::Propagation::Stop
    });
    at.add_controller(keys);
    let wheel = gtk::EventControllerScroll::builder().flags(gtk::EventControllerScrollFlags::VERTICAL).propagation_phase(gtk::PropagationPhase::Capture).build();
    let me = Rc::downgrade(&p);
    wheel.connect_scroll(move |c, _, y| match me.upgrade().filter(|_| c.current_event_state().contains(gdk::ModifierType::CONTROL_MASK)) {
        Some(p) => { p.closer(-0.25 * y.signum()); glib::Propagation::Stop }
        None => glib::Propagation::Proceed,
    });
    at.add_controller(wheel);
    let me = Rc::downgrade(&p);
    at.vadjustment().connect_value_changed(move |_| if let Some(p) = me.upgrade() { p.draw() });
    let me = Rc::downgrade(&p);
    at.hadjustment().connect_page_size_notify(move |_| {
        let me = me.clone();
        glib::idle_add_local_once(move || if let Some(p) = me.upgrade() {
            p.lay_out();
            p.draw();
        });
    });
    s.stack.set_visible_child_name("it");
    at.grab_focus();
    // While the window is open; then the thread hears that nobody asks any more, and ends.
    let window = s.dialog.downgrade();
    glib::spawn_future_local(async move {
        while let Ok(Page::Drawn(n, scale, t)) = told.recv().await {
            if window.upgrade().is_none_or(|w| !w.is_mapped()) {
                return;
            }
            let (w, h) = p.sheets[n].size_request();
            let shot = gtk::Snapshot::new();
            shot.append_scaled_texture(&t, gtk::gsk::ScalingFilter::Trilinear, &gtk::graphene::Rect::new(0.0, 0.0, w as f32, h as f32));
            p.sheets[n].set_paintable(shot.to_paintable(Some(&gtk::graphene::Size::new(w as f32, h as f32))).as_ref());
            p.drawn.borrow_mut().insert(n, scale);
        }
    });
}

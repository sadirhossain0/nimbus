//! Upload links (people send files to a folder), album links (people look at a folder), and the bots behind the first.
use super::*;

const PUBLIC: &str = "Anyone who gets the link, or finds it, can see these photos in a web browser without Telegram. The link may be forwarded or picked up by search engines. Videos keep their file names and any location stored in them.";
const LENGTHS: [(u32, &str); 4] = [(0, "Until I turn it off"), (1, "1 day"), (7, "7 days"), (30, "30 days")];

fn words(text: &str, css: &[&str]) -> gtk::Label {
    gtk::Label::builder().label(text).wrap(true).wrap_mode(gtk::pango::WrapMode::WordChar).xalign(0.0).css_classes(css.to_vec()).build()
}
fn icon_press(icon: &str, tip: &str) -> gtk::Button {
    let b = gtk::Button::builder().icon_name(icon).tooltip_text(tip).valign(gtk::Align::Center).css_classes(["flat"]).build();
    b.update_property(&[gtk::accessible::Property::Label(tip)]);
    b
}
fn press(words: &str, css: &[&str]) -> gtk::Button {
    gtk::Button::builder().label(words).valign(gtk::Align::Center).css_classes(css.to_vec()).build()
}
fn row(title: &str, about: &str) -> adw::ActionRow {
    adw::ActionRow::builder().use_markup(false).title(title).subtitle(about).build()
}

/// A window whose middle is drawn again as things change.
#[derive(Clone)]
struct Sheet {
    window: adw::Dialog,
    page: gtk::Box,
    all: adw::ToastOverlay,
}
impl Sheet {
    fn new(title: &str) -> Sheet {
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(14).margin_start(18).margin_end(18).margin_top(12).margin_bottom(20).build();
        let bar = adw::ToolbarView::new();
        bar.add_top_bar(&adw::HeaderBar::new());
        bar.set_content(Some(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&page).build()));
        let all = adw::ToastOverlay::new();
        all.set_child(Some(&bar));
        Sheet { window: adw::Dialog::builder().title(title).content_width(460).child(&all).build(), page, all }
    }
    fn clear(&self) {
        while let Some(w) = self.page.first_child() {
            self.page.remove(&w);
        }
        // As high as what's put in now, once it's there.
        let s = self.clone();
        glib::idle_add_local_once(move || {
            s.fit();
            // What had the keyboard is gone, and Escape would reach nobody.
            s.page.child_focus(gtk::DirectionType::TabForward);
        });
    }
    fn fit(&self) {
        let (_, high, _, _) = self.page.measure(gtk::Orientation::Vertical, 460 - 36);
        self.window.set_content_height((high + 50).min(640));
    }
    fn put(&self, w: &impl IsA<gtk::Widget>) {
        self.page.append(w);
    }
    /// The link, to be copied.
    fn link(&self, ui: &Rc<Ui>, url: &str) {
        let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        let r = adw::ActionRow::builder().title("Link").use_markup(false).subtitle(url).subtitle_selectable(true).css_classes(["property"]).build();
        let b = press("Copy", &["suggested-action"]);
        let (ui, url, all) = (ui.clone(), url.to_string(), self.all.clone());
        b.connect_clicked(move |_| {
            ui.window.clipboard().set_text(&url);
            all.add_toast(adw::Toast::new("Link copied"));
        });
        r.add_suffix(&b);
        list.append(&r);
        self.put(&list);
    }
    fn wait(&self, what: &str) {
        self.clear();
        let b = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).margin_top(18).margin_bottom(18).build();
        b.append(&spinner());
        b.append(&words(what, &["dim-label"]));
        self.put(&b);
    }
}

impl Ui {
    // ---- upload link of one folder -------------------------------------------------------------
    pub(super) fn ask_upload_link(self: &Rc<Self>, d: &Shared) {
        let s = Sheet::new(&format!("Upload link for “{}”", d.name));
        s.wait("Loading…");
        s.window.present(Some(&self.window));
        let (ui, folder, name) = (self.clone(), d.id.clone(), d.name.clone());
        glib::spawn_future_local(async move {
            match simple("uploadLinks").await {
                Ok(all) => ui.draw_upload_link(&s, &folder, &name, &all, None),
                Err(p) => { s.window.close(); ui.trouble(p) }
            }
        });
    }
    fn draw_upload_link(self: &Rc<Self>, s: &Sheet, folder: &str, name: &str, all: &Value, made: Option<&Value>) {
        s.clear();
        let bot = format!("@{}", text(&all["bot"], "username"));
        if all["bot"].is_null() {
            s.put(&words("People send files to your own Telegram bot, and they land in this folder. Connect the bot first: it takes a minute.", &[]));
            let b = press("Set up", &["suggested-action", "pill"]);
            b.set_halign(gtk::Align::Center);
            let (ui, w) = (self.clone(), s.window.clone());
            b.connect_clicked(move |_| { w.close(); ui.settings_at("sharing") });
            return s.put(&b);
        }
        if let Some(l) = made {
            s.put(&words(&format!("Send this link to the people who should add files. They open it in Telegram and send their photos, videos or files to {bot}."), &[]));
            s.link(self, &text(l, "url"));
            s.put(&words(&format!("{}. Turn it off or delete it any time in Settings, Sharing.", text(l, "ends")), &["dim-label", "caption"]));
        } else {
            s.put(&words(&format!("Anyone with the link can send files into this folder through {bot}. They can't see what's already here."), &[]));
            let g = adw::PreferencesGroup::new();
            let called = adw::EntryRow::builder().title("Name people see").text(name).build();
            let days = adw::ComboRow::builder().title("Link works for").model(&gtk::StringList::new(&LENGTHS.map(|l| l.1))).selected(2).build();
            g.add(&called);
            g.add(&days);
            s.put(&g);
            let b = press("Make link", &["suggested-action", "pill"]);
            b.set_halign(gtk::Align::Center);
            s.put(&b);
            let (ui, s, folder, name, all) = (self.clone(), s.clone(), folder.to_string(), name.to_string(), all.clone());
            b.connect_clicked(move |b| {
                b.set_sensitive(false);
                b.set_label("Making the link…");
                let request = json!({ "call": "uploadLinkMake", "folder": folder, "name": called.text().as_str(), "days": LENGTHS[days.selected() as usize].0 });
                let (ui, s, folder, name, all, b) = (ui.clone(), s.clone(), folder.clone(), name.clone(), all.clone(), b.clone());
                glib::spawn_future_local(async move {
                    match ask(request).await {
                        Ok(l) => ui.draw_upload_link(&s, &folder, &name, &all, Some(&l)),
                        Err(p) => { b.set_sensitive(true); b.set_label("Make link"); ui.trouble(p) }
                    }
                });
            });
        }
        let before: Vec<&Value> = all["links"].as_array().into_iter().flatten().filter(|l| l["works"] == true && l["folder"] == folder && l["code"] != *made.map_or(&Value::Null, |m| &m["code"])).collect();
        if !before.is_empty() {
            let g = adw::PreferencesGroup::builder().title("Links already made for this folder").build();
            for l in before {
                let r = row(&text(l, "label"), &text(l, "ends"));
                r.add_suffix(&self.copy_button(&text(l, "url"), &text(l, "label"), &s.all));
                g.add(&r);
            }
            s.put(&g);
        }
    }
    fn copy_button(self: &Rc<Self>, url: &str, of: &str, all: &adw::ToastOverlay) -> gtk::Button {
        let b = icon_press("edit-copy-symbolic", &format!("Copy link for {of}"));
        let (ui, url, all) = (self.clone(), url.to_string(), all.clone());
        b.connect_clicked(move |_| {
            ui.window.clipboard().set_text(&url);
            all.add_toast(adw::Toast::new("Link copied"));
        });
        b
    }

    // ---- album link of one folder ---------------------------------------------------------------
    pub(super) fn ask_album_link(self: &Rc<Self>, folder: &str, name: &str) {
        let s = Sheet::new(&format!("Album link for “{name}”"));
        s.wait("Loading…");
        s.window.present(Some(&self.window));
        self.load_album(&s, folder);
    }
    fn load_album(self: &Rc<Self>, s: &Sheet, folder: &str) {
        let (ui, s, folder) = (self.clone(), s.clone(), folder.to_string());
        glib::spawn_future_local(async move {
            match ask(json!({ "call": "albumOf", "folder": folder })).await {
                Ok(a) => ui.draw_album(&s, &folder, &a),
                Err(p) => { s.window.close(); ui.trouble(p) }
            }
        });
    }
    /// Does something with the album, showing that it's at it, and draws what there is then.
    fn album_does(self: &Rc<Self>, s: &Sheet, folder: &str, what: &str, mut request: Value) {
        s.wait(&format!("{what}…"));
        let (ui, s, folder, job) = (self.clone(), s.clone(), folder.to_string(), Job::new(&self.files, what));
        request["op"] = json!(job.op);
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            job.done(&ui.files);
            match r {
                Ok(a) => if let Some(p) = a["problem"].as_str() { ui.trouble(Problem::new(p, "ALBUM")) },
                Err(p) => ui.trouble(p),
            }
            ui.load_album(&s, &folder);
        });
    }
    fn draw_album(self: &Rc<Self>, s: &Sheet, folder: &str, a: &Value) {
        s.clear();
        let count = a["count"].as_u64().unwrap_or(0);
        if a["album"].is_null() && count == 0 {
            return s.put(&words("There are no photos or videos directly in this folder.", &[]));
        }
        if a["album"].is_null() {
            s.put(&words(&format!("Nimbus copies the photos and videos in this folder ({count}) into an album you can send to people. Your notes and tags stay private. Photos added later can be added with one press."), &[]));
            let g = adw::PreferencesGroup::new();
            let title = adw::EntryRow::builder().title("Album name").text(text(a, "name")).build();
            g.add(&title);
            s.put(&g);
            let g = adw::PreferencesGroup::new();
            let (private, public) = (gtk::CheckButton::builder().active(true).build(), gtk::CheckButton::new());
            public.set_group(Some(&private));
            for (c, name, about) in [(&private, "Private link", "Opens in Telegram. Only people you send it to can join."), (&public, "Public link", "Opens in any web browser, no Telegram needed.")] {
                let r = row(name, about);
                r.add_prefix(c);
                r.set_activatable_widget(Some(c));
                g.add(&r);
            }
            s.put(&g);
            let warn = words(PUBLIC, &["warning", "caption"]);
            warn.set_visible(false);
            s.put(&warn);
            let s2 = s.clone();
            public.connect_toggled(move |p| { warn.set_visible(p.is_active()); s2.fit() });
            let b = press("Make link", &["suggested-action", "pill"]);
            b.set_halign(gtk::Align::Center);
            s.put(&b);
            let (ui, s, folder) = (self.clone(), s.clone(), folder.to_string());
            b.connect_clicked(move |_| ui.album_does(&s, &folder, "Making the album", json!({ "call": "albumMake", "folder": folder, "title": title.text().as_str(), "public": public.is_active() })));
            return;
        }
        let a = &a["album"];
        let (id, public) = (text(a, "id"), a["public"] == true);
        s.put(&words(&text(a, "words"), &["dim-label"]));
        s.link(self, &text(a, "link"));
        if public {
            s.put(&words(&format!("In a browser the photos are at {}", text(a, "page")), &["dim-label", "caption"]));
            s.put(&words(PUBLIC, &["warning", "caption"]));
        }
        let acts = gtk::Box::builder().spacing(8).halign(gtk::Align::Center).build();
        if let Some(new) = a["add"].as_str() {
            let b = press(new, &["suggested-action"]);
            let (ui, s, folder, id) = (self.clone(), s.clone(), folder.to_string(), id.clone());
            b.connect_clicked(move |_| ui.album_does(&s, &folder, "Adding to the album", json!({ "call": "albumAdd", "id": id })));
            acts.append(&b);
        }
        let b = press(if public { "Make private…" } else { "Make public…" }, &[]);
        let (ui, s2, f, i) = (self.clone(), s.clone(), folder.to_string(), id.clone());
        b.connect_clicked(move |_| {
            let (title, about, yes) = if public { ("Make this album private?", "The public link stops working. You get a new private link that opens in Telegram.", "Make private") } else { ("Make this album public?", PUBLIC, "Make public") };
            let (s, f, i) = (s2.clone(), f.clone(), i.clone());
            ui.sure(title, about, yes, !public, None, move |ui| ui.album_does(&s, &f, if public { "Making the album private" } else { "Making the album public" }, json!({ "call": "albumPublic", "id": i, "on": !public })));
        });
        acts.append(&b);
        let b = press("Stop sharing…", &["destructive-action"]);
        let (ui, s2, title) = (self.clone(), s.clone(), text(a, "title"));
        b.connect_clicked(move |_| {
            let (s, id) = (s2.clone(), id.clone());
            ui.sure("Stop sharing this album?", &format!("The link for “{title}” stops working and the copies in it are deleted. Your own files stay."), "Stop sharing", true, None, move |ui| {
                s.window.close();
                ui.change("Stopping the album link", json!({ "call": "albumStop", "id": id }), Self::said("The album isn't shared any more".into()));
            });
        });
        acts.append(&b);
        s.put(&acts);
    }

    // ---- settings -------------------------------------------------------------------------------
    pub(crate) fn sharing_page(self: &Rc<Self>, d: &adw::PreferencesDialog) {
        let page = adw::PreferencesPage::builder().title("Sharing").name("sharing").icon_name("emblem-shared-symbolic").build();
        d.add(&page);
        let p = Rc::new(Sharing { page, window: d.downgrade(), groups: RefCell::default(), seen: RefCell::default(), albums: RefCell::default() });
        self.load_sharing(&p, true);
        // The bot's state changes by itself, and other devices make links too.
        let (ui, open) = (Rc::downgrade(self), Rc::new(Cell::new(true)));
        let shut = open.clone();
        d.connect_closed(move |_| shut.set(false));
        glib::timeout_add_seconds_local(2, move || {
            let Some(ui) = ui.upgrade().filter(|_| open.get()) else { return glib::ControlFlow::Break };
            ui.load_sharing(&p, false);
            glib::ControlFlow::Continue
        });
    }
    fn load_sharing(self: &Rc<Self>, p: &Rc<Sharing>, albums: bool) {
        let (ui, p) = (self.clone(), p.clone());
        glib::spawn_future_local(async move {
            let links = simple("uploadLinks").await;
            if albums {
                let a = simple("albumLinks").await;
                p.albums.replace(a.unwrap_or_else(|e| json!({ "problem": e.text })));
            }
            let links = links.unwrap_or_else(|e| json!({ "problem": e.text }));
            if albums || *p.seen.borrow() != links {
                p.seen.replace(links);
                ui.draw_sharing(&p);
            }
        });
    }
    /// Asks for a change, then shows the page as it is.
    fn sharing_does(self: &Rc<Self>, p: &Rc<Sharing>, request: Value, then: impl FnOnce(&Rc<Ui>, &Rc<Sharing>, &Value) + 'static) {
        let (ui, p) = (self.clone(), p.clone());
        glib::spawn_future_local(async move {
            match ask(request).await {
                Ok(a) => then(&ui, &p, &a),
                Err(e) => ui.trouble(e),
            }
            p.seen.take();
            ui.load_sharing(&p, false);
        });
    }
    fn draw_sharing(self: &Rc<Self>, p: &Rc<Sharing>) {
        for g in p.groups.take() {
            p.page.remove(&g);
        }
        let group = |title: &str, about: &str| {
            let g = adw::PreferencesGroup::builder().title(title).description(about).build();
            p.page.add(&g);
            p.groups.borrow_mut().push(g.clone());
            g
        };
        let g = group("Upload links", "Anyone with a link can send files into one of your folders through your own Telegram bot. They only need Telegram. Files arrive while Nimbus or Nimbus TV is open on one of your devices; Telegram holds them for up to a day.");
        let all = p.seen.borrow().clone();
        let bot = &all["bot"];
        if let Some(e) = all["problem"].as_str() {
            g.add(&row("Upload links can't be read right now", e));
        } else if bot.is_null() {
            g.add(&row("1. Copy your bot's token", "In Telegram, on the account that made the bot: BotFather, /mybots, your bot, API Token."));
            let key = adw::PasswordEntryRow::builder().title("2. Paste it here").build();
            let b = press("Connect", &["suggested-action"]);
            b.set_sensitive(false);
            key.add_suffix(&b);
            let bb = b.clone();
            key.connect_changed(move |k| bb.set_sensitive(k.text().trim().len() >= 30));
            let (ui, p2, k) = (self.clone(), p.clone(), key.clone());
            b.connect_clicked(move |b| {
                b.set_sensitive(false);
                b.set_label("Connecting…");
                let b = b.clone();
                let (ui, p) = (ui.clone(), p2.clone());
                let request = json!({ "call": "uploadBotConnect", "token": k.text().as_str() });
                glib::spawn_future_local(async move {
                    match ask(request).await {
                        Ok(a) => { p.toast(&format!("@{} is ready. Make a link from a folder's menu.", text(&a["bot"], "username"))); ui.load_sharing(&p, false) }
                        Err(e) => { b.set_sensitive(true); b.set_label("Connect"); ui.trouble(e) }
                    }
                });
            });
            let p2 = b.clone();
            key.connect_entry_activated(move |_| if p2.is_sensitive() { p2.emit_clicked() });
            g.add(&key);
            let g = group("", "The token stays on your devices and in a note in your Saved Messages, so your other devices and Nimbus TV pick it up.");
            g.set_margin_top(0);
        } else {
            let r = row(&format!("@{}", text(bot, "username")), &text(bot, "words"));
            r.add_prefix(&gtk::Image::from_icon_name(if bot["status"] == "rejected" { "dialog-error-symbolic" } else { "emblem-ok-symbolic" }));
            let check = press("Check setup", &[]);
            let (ui, p2) = (self.clone(), p.clone());
            check.connect_clicked(move |_| ui.sharing_does(&p2, json!({ "call": "uploadBotCheck" }), |ui, _, a| ui.show_bot_check(a)));
            r.add_suffix(&check);
            let off = press("Disconnect", &["destructive-action"]);
            let (ui, p2) = (self.clone(), p.clone());
            off.connect_clicked(move |_| {
                let p = p2.clone();
                ui.sure("Disconnect the bot?", "On every device and in both apps. Your upload links stop working until you connect a bot again. Files already sent stay.", "Disconnect", true, None, move |ui| ui.sharing_does(&p, json!({ "call": "uploadBotDisconnect" }), |_, _, _| {}));
            });
            r.add_suffix(&off);
            g.add(&r);
            let links = all["links"].as_array().cloned().unwrap_or_default();
            if links.is_empty() {
                g.add(&row("No links yet", "Right-click a folder and choose Upload link."));
            }
            for l in links {
                let (code, label) = (text(&l, "code"), text(&l, "label"));
                let r = row(&label, &text(&l, "words"));
                let copy = icon_press("edit-copy-symbolic", &format!("Copy link for {label}"));
                copy.set_sensitive(l["works"] == true);
                let (ui, p2, url) = (self.clone(), p.clone(), text(&l, "url"));
                copy.connect_clicked(move |_| { ui.window.clipboard().set_text(&url); p2.toast("Link copied") });
                let on = gtk::Switch::builder().active(l["on"] == true).valign(gtk::Align::Center).tooltip_text(if l["on"] == true { "Turn off" } else { "Turn on" }).build();
                on.update_property(&[gtk::accessible::Property::Label(&format!("{label} link on"))]);
                let (ui, p2, c) = (self.clone(), p.clone(), code.clone());
                on.connect_active_notify(move |s| ui.sharing_does(&p2, json!({ "call": "uploadLinkSet", "code": c, "on": s.is_active() }), |_, _, _| {}));
                let gone = icon_press("user-trash-symbolic", &format!("Delete link for {label}"));
                let (ui, p2) = (self.clone(), p.clone());
                gone.connect_clicked(move |_| {
                    let (p, code) = (p2.clone(), code.clone());
                    ui.sure("Delete this upload link?", &format!("People who have the link for “{label}” won't be able to send files with it any more. Files already sent stay."), "Delete", true, None, move |ui| ui.sharing_does(&p, json!({ "call": "uploadLinkSet", "code": code }), |_, _, _| {}));
                });
                for w in [copy.upcast_ref::<gtk::Widget>(), on.upcast_ref(), gone.upcast_ref()] {
                    r.add_suffix(w);
                }
                g.add(&r);
            }
        }

        let g = group("Album links", "Share a folder's photos as an album: right-click the folder and choose Album link. Private links open in Telegram; public ones open in any browser.");
        let albums = p.albums.borrow().clone();
        if let Some(e) = albums["problem"].as_str() {
            g.add(&row("Album links can't be read right now", e));
        } else if albums.as_array().is_none_or(Vec::is_empty) {
            g.add(&row("No album links yet", ""));
        }
        for a in albums.as_array().into_iter().flatten() {
            let r = row(&text(a, "title"), &format!("{} · {}", text(a, "folder"), text(a, "words")));
            let b = press("Manage", &[]);
            let (ui, p2, folder) = (self.clone(), p.clone(), text(a, "folder"));
            b.connect_clicked(move |_| {
                if let Some(w) = p2.window.upgrade() { w.close(); }
                ui.ask_album_link(&folder, if folder == "/" { "Home" } else { folder.rsplit('/').next().unwrap_or_default() });
            });
            r.add_suffix(&b);
            g.add(&r);
        }

        let g = group("Downloader bot", "Your Telegram downloader bot can post what it downloads into your Nimbus channel. Files appear in Downloads, and big split files are joined back together.");
        let name = adw::EntryRow::builder().title("1. The bot's username").build();
        let b = press("Make admin", &["suggested-action"]);
        b.set_sensitive(false);
        name.add_suffix(&b);
        let bb = b.clone();
        name.connect_changed(move |n| bb.set_sensitive(n.text().trim().trim_start_matches('@').len() >= 4));
        let (ui, p2, n) = (self.clone(), p.clone(), name.clone());
        b.connect_clicked(move |_| {
            let p = p2.clone();
            let request = json!({ "call": "downloaderBot", "username": n.text().as_str() });
            let ui = ui.clone();
            glib::spawn_future_local(async move {
                match ask(request).await {
                    Ok(a) => p.toast(&format!("{} can now post into your Nimbus channel", text(&a, "added"))),
                    Err(e) => ui.trouble(e),
                }
            });
        });
        g.add(&name);
        let env = adw::ActionRow::builder().title("2. Put these in the bot's .env, then restart it").use_markup(false).subtitle("…").subtitle_selectable(true).build();
        let copy = icon_press("edit-copy-symbolic", "Copy the two lines");
        let (ui, p2, e) = (self.clone(), p.clone(), env.clone());
        copy.connect_clicked(move |_| { ui.window.clipboard().set_text(&e.subtitle().unwrap_or_default()); p2.toast("Copied") });
        env.add_suffix(&copy);
        g.add(&env);
        glib::spawn_future_local(async move {
            env.set_subtitle(&match simple("downloaderBot").await { Ok(a) => text(&a, "env"), Err(e) => e.text });
        });
    }
    fn show_bot_check(self: &Rc<Self>, lines: &Value) {
        let s = Sheet::new("Upload bot check");
        s.clear();
        let list = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        for l in lines.as_array().into_iter().flatten() {
            let ok = l["ok"] == true;
            let r = row(&text(l, "text"), "");
            r.set_title_lines(0);
            let i = gtk::Image::from_icon_name(if ok { "emblem-ok-symbolic" } else { "dialog-error-symbolic" });
            i.add_css_class(if ok { "success" } else { "error" });
            i.update_property(&[gtk::accessible::Property::Label(if ok { "Good" } else { "Not right" })]);
            r.add_prefix(&i);
            list.append(&r);
        }
        s.put(&list);
        s.window.present(Some(&self.window));
    }
}

struct Sharing {
    page: adw::PreferencesPage,
    window: glib::WeakRef<adw::PreferencesDialog>,
    groups: RefCell<Vec<adw::PreferencesGroup>>,
    seen: RefCell<Value>,
    albums: RefCell<Value>,
}
impl Sharing {
    fn toast(&self, words: &str) {
        if let Some(w) = self.window.upgrade() {
            w.add_toast(adw::Toast::builder().title(glib::markup_escape_text(words)).build());
        }
    }
}

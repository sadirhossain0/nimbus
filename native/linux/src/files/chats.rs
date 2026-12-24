//! Telegram chats: the list of them, what's in one, copying files into Nimbus, and sending files to a chat.
use super::*;

const KINDS: [(&str, &str); 5] = [("all", "All"), ("video", "Videos"), ("photo", "Photos"), ("file", "Files"), ("music", "Music")];

pub(super) struct Chats {
    /// The list of chats.
    pub all: gtk::ScrolledWindow,
    page: gtk::Box,
    list: RefCell<Vec<Value>>,
    /// Over a chat's files: which kind, which topic, how many, and copying everything.
    pub bar: gtk::Revealer,
    kinds: Vec<gtk::ToggleButton>,
    topic: gtk::DropDown,
    topics: RefCell<Vec<(Option<i64>, String)>>,
    count: gtk::Label,
    more: gtk::Button,
    take: gtk::Button,
    /// What's being copied, in both.
    copies: gtk::Box,
    pub copies_at: gtk::Revealer,
    seen: RefCell<Value>,
    kind: Cell<usize>,
    within: Cell<Option<i64>>,
    /// The bar is being filled in, not used.
    filling: Cell<bool>,
    /// The chat on screen, as the engine listed it, and for which words.
    now: RefCell<(String, String, Value)>,
    wants: Cell<bool>,
}
impl Chats {
    pub fn new() -> Chats {
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(24).margin_start(18).margin_end(18).margin_top(18).margin_bottom(32).build();
        let all = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&adw::Clamp::builder().maximum_size(720).child(&page).build()).build();
        let tabs = gtk::Box::builder().css_classes(["linked"]).build();
        let kinds: Vec<gtk::ToggleButton> = KINDS.iter().map(|k| gtk::ToggleButton::builder().label(k.1).build()).collect();
        for k in &kinds {
            k.set_group(Some(&kinds[0]).filter(|g| *g != k));
            tabs.append(k);
        }
        let topic = gtk::DropDown::builder().tooltip_text("Topic").visible(false).build();
        let count = gtk::Label::builder().hexpand(true).xalign(1.0).css_classes(["dim-label", "caption"]).build();
        let more = gtk::Button::builder().label("Load more").css_classes(["flat"]).visible(false).build();
        let take = gtk::Button::builder().label("Copy all to Nimbus…").build();
        let row = gtk::Box::builder().spacing(10).margin_start(12).margin_end(12).margin_top(4).margin_bottom(6).build();
        for w in [tabs.upcast_ref::<gtk::Widget>(), topic.upcast_ref(), count.upcast_ref(), more.upcast_ref(), take.upcast_ref()] {
            row.append(w);
        }
        let bar = gtk::Revealer::builder().child(&gtk::ScrolledWindow::builder().vscrollbar_policy(gtk::PolicyType::Never).child(&row).build()).build();
        let copies = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).margin_start(14).margin_end(8).margin_top(8).margin_bottom(8).build();
        let copies_at = gtk::Revealer::builder().child(&copies).build();
        Chats {
            all, page, list: RefCell::default(), bar, kinds, topic, topics: RefCell::default(), count, more, take, copies, copies_at, seen: RefCell::default(), kind: Cell::new(0), within: Cell::new(None), filling: Cell::new(false),
            now: RefCell::default(), wants: Cell::new(false),
        }
    }
    pub fn forget(&self) {
        self.list.take();
        self.now.take();
        self.seen.take();
        self.clear();
        self.bar.set_reveal_child(false);
        self.copies_at.set_reveal_child(false);
    }
    fn clear(&self) {
        while let Some(w) = self.page.first_child() {
            self.page.remove(&w);
        }
    }
    pub fn name(&self, id: &str) -> Option<String> {
        self.list.borrow().iter().find(|c| c["id"] == id).map(|c| text(c, "title"))
    }
    /// Every kind, every topic.
    pub fn from_the_start(&self) {
        self.filling.set(true);
        self.kind.set(0);
        self.within.set(None);
        self.kinds[0].set_active(true);
        self.filling.set(false);
    }
}

impl Place {
    pub(super) fn chat(&self) -> Option<&str> {
        self.view.strip_prefix("chat:")
    }
}

fn icon(kind: &str) -> &'static str {
    match kind { "saved" => "user-bookmarks-symbolic", "group" => "system-users-symbolic", "channel" => "audio-volume-high-symbolic", "bot" => "computer-symbolic", _ => "avatar-default-symbolic" }
}
fn row_of(c: &Value) -> adw::ActionRow {
    let r = adw::ActionRow::builder().title(text(c, "title")).subtitle(text(c, "words")).use_markup(false).activatable(true).build();
    let face = adw::Avatar::new(36, Some(&text(c, "title")), c["kind"] != "saved");
    if c["kind"] == "saved" { face.set_icon_name(Some(icon("saved"))) }
    r.add_prefix(&face);
    r
}
fn fits(c: &Value, words: &str) -> bool {
    text(c, "title").to_lowercase().contains(&words.to_lowercase())
}
fn list(title: &str, to: &gtk::Box) -> gtk::ListBox {
    let l = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
    let part = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).build();
    part.append(&gtk::Label::builder().label(title).xalign(0.0).css_classes(["heading"]).build());
    part.append(&l);
    to.append(&part);
    l
}

impl Ui {
    pub(super) fn connect_chats(self: &Rc<Self>) {
        let c = &self.files.chats;
        for (i, k) in c.kinds.iter().enumerate() {
            let ui = Rc::downgrade(self);
            k.connect_toggled(move |k| if let Some(ui) = ui.upgrade().filter(|ui| k.is_active() && !ui.files.chats.filling.get()) {
                ui.files.chats.kind.set(i);
                ui.show(true);
            });
        }
        let ui = Rc::downgrade(self);
        c.topic.connect_selected_notify(move |d| if let Some(ui) = ui.upgrade().filter(|ui| !ui.files.chats.filling.get()) {
            let to = ui.files.chats.topics.borrow().get(d.selected() as usize).and_then(|t| t.0);
            if ui.files.chats.within.replace(to) != to { ui.show(true) }
        });
        self.on(&c.more, |ui| ui.more_of_chat());
        self.on(&c.take, |ui| ui.ask_take_all());
        for s in [&self.files.grid_at, &self.files.lines_at] {
            let ui = Rc::downgrade(self);
            s.connect_edge_reached(move |_, side| if let Some(ui) = ui.upgrade().filter(|_| side == gtk::PositionType::Bottom) { ui.more_of_chat() });
        }
        self.action("take", |ui| ui.ask_take(ui.files.chosen()));
        self.action("save-all", |ui| ui.save_copies(ui.files.chosen()));
        self.action("send-to", |ui| ui.ask_send(ui.files.chosen()));
        let ui = Rc::downgrade(self);
        glib::timeout_add_local(Duration::from_millis(700), move || {
            let Some(ui) = ui.upgrade() else { return glib::ControlFlow::Break };
            let there = { let p = ui.files.place.borrow(); p.view == "chats" || p.chat().is_some() };
            if there && ui.files.loaded.get() { ui.follow_chat_copies() }
            glib::ControlFlow::Continue
        });
    }

    fn more_of_chat(self: &Rc<Self>) {
        let c = &self.files.chats;
        if self.files.place.borrow().chat().is_some() && c.now.borrow().2["more"] == true && !c.wants.replace(true) {
            c.more.set_sensitive(false);
            self.show(false);
        }
    }

    /// The files of a chat, like the engine's `list`. Asked again only for another chat, kind or word, or for the next page.
    pub(super) async fn chat_files(self: &Rc<Self>, chat: &str, words: &str) -> Result<Value, Problem> {
        let c = &self.files.chats;
        let more = c.wants.replace(false);
        let what = format!("{} {:?} {words}", c.kind.get(), c.within.get());
        {
            let now = c.now.borrow();
            if !more && now.0 == chat && now.1 == what {
                return Ok(now.2.clone());
            }
        }
        if !more {
            self.files.content.set_visible_child_name("loading");
        }
        let r = ask(json!({ "call": "chatFiles", "chat": chat, "kind": KINDS[c.kind.get()].0, "query": words, "topic": c.within.get(), "more": more })).await;
        c.more.set_sensitive(true);
        let a = r?;
        // Meanwhile another one can have been opened.
        if self.files.place.borrow().chat() == Some(chat) {
            c.now.replace((chat.into(), what, a.clone()));
        }
        Ok(a)
    }
    /// The bar over a chat's files.
    pub(super) fn show_chat_bar(&self, a: &Value) {
        let c = &self.files.chats;
        let none = vec![];
        let of = a["topics"].as_array().unwrap_or(&none);
        let topics: Vec<(Option<i64>, String)> = std::iter::once((None, "All topics".to_string())).chain(of.iter().map(|t| (t["id"].as_i64(), text(t, "title")))).collect();
        c.filling.set(true);
        if *c.topics.borrow() != topics {
            let names: Vec<&str> = topics.iter().map(|t| t.1.as_str()).collect();
            c.topic.set_model(Some(&gtk::StringList::new(&names)));
            *c.topics.borrow_mut() = topics;
        }
        c.topic.set_visible(!of.is_empty());
        let at = c.topics.borrow().iter().position(|t| t.0 == c.within.get()).unwrap_or(0);
        c.topic.set_selected(at as u32);
        c.filling.set(false);
        c.count.set_label(a["count"].as_str().unwrap_or_default());
        c.more.set_visible(a["more"] == true);
        c.take.set_sensitive(a["files"].as_array().is_some_and(|f| !f.is_empty()));
        self.files.title.set_title(&text(a, "title"));
        self.window.set_title(Some(&text(a, "title")));
        c.bar.set_reveal_child(true);
    }

    /// Asks for the chats once; after that they're there at once, and brought up to date behind it.
    pub(super) async fn show_chats(self: &Rc<Self>, words: &str, again: bool) -> Result<(), Problem> {
        let c = &self.files.chats;
        if c.list.borrow().is_empty() || again {
            if c.list.borrow().is_empty() {
                self.files.content.set_visible_child_name("loading");
            } else {
                self.draw_chats(words);
            }
            let a = simple("chats").await?;
            let new = a.as_array().cloned().unwrap_or_default();
            if *c.list.borrow() == new && !again {
                return Ok(());
            }
            *c.list.borrow_mut() = new;
            if self.files.place.borrow().view != "chats" {
                return Ok(());
            }
        }
        self.draw_chats(words);
        Ok(())
    }
    fn draw_chats(self: &Rc<Self>, words: &str) {
        let f = &self.files;
        let c = &f.chats;
        c.clear();
        let all: Vec<Value> = c.list.borrow().iter().filter(|x| x["kind"] != "saved").cloned().collect();
        let fitting: Vec<&Value> = all.iter().filter(|x| fits(x, words)).collect();
        if fitting.is_empty() {
            let (title, about) = if words.is_empty() { ("No chats", "This Telegram account has no groups, channels or chats yet.".to_string()) } else { ("Nothing found", format!("No chat is called “{words}”.")) };
            f.nothing.set_icon_name(Some(if words.is_empty() { "user-available-symbolic" } else { "system-search-symbolic" }));
            f.nothing.set_title(title);
            f.nothing.set_description(Some(&glib::markup_escape_text(&about)));
            return f.content.set_visible_child_name("nothing");
        }
        for (title, people) in [("Groups and channels", false), ("People and bots", true)] {
            let some: Vec<&&Value> = fitting.iter().filter(|x| matches!(x["kind"].as_str(), Some("user" | "bot")) == people).collect();
            if some.is_empty() {
                continue;
            }
            let l = list(title, &c.page);
            for x in some {
                let r = row_of(x);
                r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
                let (ui, id) = (Rc::downgrade(self), text(x, "id"));
                r.connect_activated(move |_| if let Some(ui) = ui.upgrade() {
                    ui.files.chats.from_the_start();
                    ui.go(Place::view(&format!("chat:{id}")));
                });
                l.append(&r);
            }
        }
        f.content.set_visible_child_name("chats");
        // Enter opens the only one that fits.
        if let (true, false, [x]) = (f.enter.take(), words.is_empty(), &fitting[..]) {
            f.chats.from_the_start();
            self.go(Place::view(&format!("chat:{}", text(x, "id"))));
        }
    }

    // ---- into Nimbus -----------------------------------------------------------------------------

    pub(super) fn ask_take(self: &Rc<Self>, files: Vec<Shared>) {
        if files.is_empty() {
            return;
        }
        let title = if let [f] = &files[..] { format!("Copy “{}”", f.name) } else { format!("Copy {}", count(files.len() as u64)) };
        self.pick_folder(&title, "Copy", Some(("/".into(), true)), move |ui, to| {
            let keys: Vec<&str> = files.iter().map(|f| f.id.as_str()).collect();
            ui.change("Copying to Nimbus", json!({ "call": "chatTake", "keys": keys, "folder": to }), |_, a| Some(changes::Done::said(text(a, "words"))));
        });
    }
    /// Several, into a folder on this computer.
    pub(super) fn save_copies(self: &Rc<Self>, files: Vec<Shared>) {
        if let [f] = &files[..] {
            return self.save_copy(f);
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let mut d = gtk::FileDialog::builder().title("Save copies in").accept_label("Save here");
            if let Some(f) = glib::user_special_dir(glib::UserDirectory::Downloads).map(gio::File::for_path) {
                d = d.initial_folder(&f);
            }
            let Ok(Some(to)) = d.build().select_folder_future(Some(&ui.window)).await.map(|f| f.path()) else { return };
            let keys: Vec<&str> = files.iter().map(|f| f.id.as_str()).collect();
            let words = format!("{} saved", count(files.len() as u64));
            ui.change(&format!("Saving {}", count(files.len() as u64)), json!({ "call": "downloadAll", "keys": keys, "folder": to }), Self::said(words));
        });
    }

    fn ask_take_all(self: &Rc<Self>) {
        let f = &self.files;
        let Some(chat) = f.place.borrow().chat().map(String::from) else { return };
        let a = f.chats.now.borrow().2.clone();
        let words = if f.search.is_active() { f.search_box.text().trim().to_string() } else { String::new() };
        let into = adw::EntryRow::builder().title("Folder").text(text(&a, "into").trim_start_matches('/')).build();
        let pick = gtk::Button::builder().icon_name("folder-open-symbolic").tooltip_text("Choose a folder").valign(gtk::Align::Center).css_classes(["flat"]).build();
        into.add_suffix(&pick);
        let n = a["topics"].as_array().map_or(0, Vec::len);
        let each = adw::SwitchRow::builder().title("Each topic in its own folder").subtitle(format!("{n} topics")).active(true).visible(n > 1 && f.chats.within.get().is_none()).build();
        let group = adw::PreferencesGroup::new();
        group.add(&into);
        group.add(&each);
        let (kind, topic) = (KINDS[f.chats.kind.get()].0, f.chats.within.get());
        let (to, per) = (into.clone(), each.clone());
        let title = format!("Copy {} to Nimbus?", text(&a, "what"));
        let d = self.sure(&title, "Telegram copies them itself, so nothing is downloaded or uploaded. It goes on by itself, also after the app was closed.", "Copy", false, Some(group.upcast_ref()), move |ui| {
            let request = json!({ "call": "chatTakeAll", "chat": chat, "kind": kind, "query": words, "topic": topic, "folder": to.text().as_str(), "perTopic": per.is_visible() && per.is_active() });
            let ui = ui.clone();
            glib::spawn_future_local(async move {
                match ask(request).await {
                    Ok(_) => ui.follow_chat_copies(),
                    Err(p) => ui.trouble(p),
                }
            });
        });
        let ui = Rc::downgrade(self);
        pick.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
            let (into, name) = (into.clone(), into.text().rsplit('/').next().unwrap_or_default().to_string());
            ui.pick_folder("Copy into", "Choose", Some(("/".into(), true)), move |_, p| into.set_text(format!("{p}/{name}").trim_start_matches('/')));
        });
        d.set_content_width(420);
    }

    /// How copying whole chats is going, with buttons to stop it.
    fn follow_chat_copies(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let Ok(a) = simple("chatCopies").await else { return };
            let c = &ui.files.chats;
            if *c.seen.borrow() == a["list"] {
                return;
            }
            c.seen.replace(a["list"].clone());
            while let Some(w) = c.copies.first_child() {
                c.copies.remove(&w);
            }
            for j in a["list"].as_array().into_iter().flatten() {
                let texts = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).hexpand(true).valign(gtk::Align::Center).build();
                texts.append(&gtk::Label::builder().label(text(j, "title")).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::Middle).build());
                let state = text(j, "state");
                let bar = gtk::ProgressBar::new();
                match j["part"].as_f64() {
                    Some(p) => bar.set_fraction(p),
                    None => bar.set_visible(false),
                }
                if state != "error" && state != "done" { texts.append(&bar) }
                let about = gtk::Label::builder().label(text(j, "about")).xalign(0.0).wrap(true).css_classes(["caption", if state == "error" { "error" } else { "dim-label" }]).build();
                texts.append(&about);
                let row = gtk::Box::builder().spacing(6).build();
                row.append(&texts);
                let add = |icon: &str, tip: &str, to: &'static str| {
                    let b = gtk::Button::builder().icon_name(icon).tooltip_text(tip).css_classes(["flat", "circular"]).valign(gtk::Align::Center).build();
                    let (ui, id) = (Rc::downgrade(&ui), text(j, "id"));
                    b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                        let request = json!({ "call": "chatCopySet", "id": id, "to": to });
                        glib::spawn_future_local(async move {
                            let _ = ask(request).await;
                            ui.follow_chat_copies();
                        });
                    });
                    row.append(&b);
                };
                match state.as_str() {
                    "running" | "waiting" => add("media-playback-pause-symbolic", "Pause", "pause"),
                    "paused" => add("media-playback-start-symbolic", "Go on", "go"),
                    "error" => add("view-refresh-symbolic", "Try again", "go"),
                    _ => {}
                }
                let over = state == "done" || state == "error";
                add(if over { "window-close-symbolic" } else { "process-stop-symbolic" }, if over { "Close" } else { "Stop. What was copied stays" }, "stop");
                c.copies.append(&row);
            }
            let there = { let p = ui.files.place.borrow(); p.view == "chats" || p.chat().is_some() };
            c.copies_at.set_reveal_child(there && c.copies.first_child().is_some());
        });
    }

    // ---- to a chat -------------------------------------------------------------------------------

    /// Which chat, and then whether to really send it there.
    pub(super) fn ask_send(self: &Rc<Self>, files: Vec<Shared>) {
        let keys: Vec<String> = files.iter().filter(|f| !f.is_folder).map(|f| f.id.clone()).collect();
        if keys.is_empty() {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let what = match ask(json!({ "call": "chatSend", "keys": keys })).await {
                Ok(a) => a,
                Err(p) => return ui.trouble(p),
            };
            let find = gtk::SearchEntry::builder().placeholder_text("Find a chat").hexpand(true).build();
            let l = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::Browse).css_classes(["navigation-sidebar"]).build();
            let none = adw::StatusPage::builder().title("Nothing found").icon_name("system-search-symbolic").css_classes(["compact"]).build();
            let pages = gtk::Stack::new();
            pages.add_named(&spinner(), Some("wait"));
            pages.add_named(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&l).build(), Some("list"));
            pages.add_named(&none, Some("none"));
            let looking = gtk::Box::builder().margin_start(12).margin_end(12).margin_bottom(6).build();
            looking.append(&find);
            let view = adw::ToolbarView::builder().content(&pages).build();
            view.add_top_bar(&adw::HeaderBar::builder().title_widget(&adw::WindowTitle::new("Send to a chat", &format!("{} · {}", text(&what, "what"), size(&what["bytes"])))).build());
            view.add_top_bar(&looking);
            let d = adw::Dialog::builder().title("Send to a chat").content_width(400).content_height(520).child(&view).build();
            d.set_focus(Some(&find));
            d.present(Some(&ui.window));
            let all: Vec<Value> = match simple("chats").await {
                Ok(a) => a.as_array().into_iter().flatten().filter(|c| c["post"] == true).cloned().collect(),
                Err(p) => {
                    d.close();
                    return ui.trouble(p);
                }
            };
            let shown: Rc<RefCell<Vec<Value>>> = Rc::default();
            let fill = {
                let (l, pages, shown) = (l.clone(), pages.clone(), shown.clone());
                move |words: &str| {
                    l.remove_all();
                    *shown.borrow_mut() = all.iter().filter(|c| fits(c, words)).cloned().collect();
                    for c in shown.borrow().iter() {
                        l.append(&row_of(c));
                    }
                    l.select_row(l.row_at_index(0).as_ref());
                    pages.set_visible_child_name(if shown.borrow().is_empty() { "none" } else { "list" });
                }
            };
            fill(find.text().trim());
            find.connect_search_changed(move |f| fill(f.text().trim()));
            let go = {
                let (ui, d) = (ui.clone(), d.downgrade());
                Rc::new(move |c: &Value| {
                    if let Some(d) = d.upgrade() { d.close(); }
                    ui.sure_send(&keys, &what, c);
                })
            };
            let (l2, all2, g) = (l.clone(), shown.clone(), go.clone());
            find.connect_activate(move |_| {
                let c = l2.selected_row().and_then(|r| all2.borrow().get(r.index() as usize).cloned());
                if let Some(c) = c { g(&c) }
            });
            l.connect_row_activated(move |_, r| {
                let c = shown.borrow().get(r.index() as usize).cloned();
                if let Some(c) = c { go(&c) }
            });
        });
    }
    fn sure_send(self: &Rc<Self>, keys: &[String], what: &Value, chat: &Value) {
        let about = format!("It arrives as your own message, straight from Telegram: nothing is uploaded again. {}", text(what, "note"));
        let request = json!({ "call": "chatSend", "keys": keys, "chat": chat["id"] });
        self.sure(&format!("Send {} to {}?", text(what, "what"), text(chat, "title")), about.trim(), "Send", false, None, move |ui| {
            ui.change("Sending", request.clone(), |_, a| Some(changes::Done::said(text(a, "words"))));
        });
    }
}

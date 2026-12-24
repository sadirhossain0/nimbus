//! Shared spaces: the list of them, joining and making one, who's in it, and what can be done with its files.
use super::*;
use std::collections::HashSet;

pub(super) struct Spaces {
    pub all: gtk::ScrolledWindow,
    page: gtk::Box,
    list: RefCell<Option<Vec<Value>>>,
    /// What's typed as a link stays while the list is drawn again.
    link: adw::EntryRow,
    /// Those that were read since the app started: they show at once, and are brought up to date behind it.
    read: RefCell<HashSet<String>>,
    reading: Cell<bool>,
    /// The one on screen.
    now: RefCell<Value>,
    pub menu: gtk::MenuButton,
}
impl Spaces {
    pub fn new() -> Spaces {
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).margin_start(18).margin_end(18).margin_top(18).margin_bottom(32).build();
        let all = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&adw::Clamp::builder().maximum_size(720).child(&page).build()).build();
        let link = adw::EntryRow::builder().title("Paste an invite link to join a space").show_apply_button(true).build();
        let menu = gtk::MenuButton::builder().icon_name("system-users-symbolic").tooltip_text("This shared space").visible(false).build();
        Spaces { all, page, list: RefCell::default(), link, read: RefCell::default(), reading: Cell::new(false), now: RefCell::default(), menu }
    }
    pub fn forget(&self) {
        self.list.take();
        self.read.take();
        self.now.take();
        self.link.set_text("");
        self.menu.set_visible(false);
        self.clear();
    }
    fn clear(&self) {
        while let Some(w) = self.page.first_child() {
            self.page.remove(&w);
        }
    }
    pub fn name(&self, id: &str) -> Option<String> {
        self.list.borrow().iter().flatten().find(|s| s["id"] == id).map(|s| text(s, "title"))
    }
    /// Whether files can be put in the one on screen.
    pub fn takes(&self) -> bool {
        self.now.borrow()["add"] == true
    }
    fn id(&self) -> String {
        text(&self.now.borrow(), "id")
    }
}

impl Place {
    /// The number of the shared space it's in.
    pub(super) fn space(&self) -> Option<&str> {
        self.folder.strip_prefix("/space:").map(|r| r.split('/').next().unwrap_or(r))
    }
}
fn keys(files: &[Shared]) -> Vec<&str> {
    files.iter().map(|f| f.id.as_str()).collect()
}
fn of(files: &[Shared]) -> String {
    if let [f] = files { format!("“{}”", f.name) } else { count(files.len() as u64) }
}

impl Ui {
    pub(super) fn connect_spaces(self: &Rc<Self>) {
        let s = &self.files.spaces;
        let ui = Rc::downgrade(self);
        s.link.connect_apply(move |_| if let Some(ui) = ui.upgrade() { ui.join_space() });
        self.action("space-new", |ui| ui.ask_new_space());
        self.action("space-invite", |ui| ui.show_invite(false));
        self.action("space-people", |ui| ui.show_space_people());
        self.action("space-open", |ui| {
            let open = ui.files.spaces.now.borrow()["open"] != true;
            let words = if open { "Everyone in the space can add files now" } else { "Only you can add files now" };
            ui.change("Changing the space", json!({ "call": "spaceOpen", "id": ui.files.spaces.id(), "open": open }), Self::said(words.into()));
        });
        self.action("space-leave", |ui| ui.ask_leave_space());
        self.action("space-add", |ui| ui.ask_add_to_space(ui.files.chosen()));
        let ui = Rc::downgrade(self);
        glib::timeout_add_seconds_local(30, move || {
            let Some(ui) = ui.upgrade() else { return glib::ControlFlow::Break };
            if ui.window.is_active() { ui.read_space(false) }
            glib::ControlFlow::Continue
        });
    }
    pub(super) fn in_space(&self) -> bool {
        self.files.place.borrow().view == "space"
    }

    // ---- the list of them -------------------------------------------------------------------------

    pub(super) async fn show_spaces(self: &Rc<Self>, words: &str) -> Result<(), Problem> {
        let s = &self.files.spaces;
        if s.list.borrow().is_none() { self.files.content.set_visible_child_name("loading") } else { self.draw_spaces(words) }
        // Not for every letter that's typed.
        if s.list.borrow().is_some() && !words.is_empty() { return Ok(()) }
        let a = simple("spaces").await?.as_array().cloned().unwrap_or_default();
        let new = s.list.borrow().as_ref() != Some(&a);
        s.list.replace(Some(a));
        if new && self.files.place.borrow().view == "spaces" { self.draw_spaces(words) }
        Ok(())
    }
    fn draw_spaces(self: &Rc<Self>, words: &str) {
        let f = &self.files;
        let s = &f.spaces;
        s.clear();
        s.page.append(&gtk::Label::builder().label("Folders you keep together with other people. Everyone in a space sees what the others added. Each space is a Telegram group, so the people in it can see each other's Telegram names.").xalign(0.0).wrap(true).css_classes(["dim-label"]).build());
        let ways = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
        let new = adw::ActionRow::builder().title("New shared space").subtitle("You get a link to send to the people you want in it").activatable(true).action_name("win.space-new").build();
        let plus = gtk::Image::from_icon_name("list-add-symbolic");
        new.add_prefix(&plus);
        crate::moves::plus(&new, &plus);
        new.connect_activated(|r| crate::moves::pressed(r.upcast_ref()));
        new.add_suffix(&crate::moves::relay());
        ways.append(&new);
        // It was in the list before this one.
        if let Some(old) = s.link.parent().and_downcast::<gtk::ListBox>() { old.remove(&s.link) }
        ways.append(&s.link);
        s.page.append(&ways);
        let list = s.list.borrow();
        let fitting: Vec<&Value> = list.iter().flatten().filter(|x| text(x, "title").to_lowercase().contains(&words.to_lowercase())).collect();
        if fitting.is_empty() {
            let (title, about) = if words.is_empty() { ("No shared spaces yet", "Make one and send its link, or paste a link someone sent you.".to_string()) } else { ("Nothing found", format!("No space is called “{words}”.")) };
            s.page.append(&adw::StatusPage::builder().icon_name("system-users-symbolic").title(title).description(glib::markup_escape_text(&about)).vexpand(true).build());
        } else {
            let l = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).build();
            for x in &fitting {
                let r = adw::ActionRow::builder().title(text(x, "title")).subtitle(text(x, "words")).use_markup(false).activatable(true).build();
                r.add_prefix(&gtk::Image::builder().icon_name("folder-publicshare-symbolic").pixel_size(24).css_classes(["accent"]).build());
                r.add_suffix(&gtk::Image::from_icon_name("go-next-symbolic"));
                let (ui, to) = (Rc::downgrade(self), text(x, "path"));
                r.connect_activated(move |_| if let Some(ui) = ui.upgrade() { ui.go(Place::folder(&to)) });
                l.append(&r);
            }
            s.page.append(&l);
        }
        f.content.set_visible_child_name("spaces");
        let only = (f.enter.take() && !words.is_empty() && fitting.len() == 1).then(|| text(fitting[0], "path"));
        drop(list);
        if let Some(p) = only { self.go(Place::folder(&p)) }
    }

    /// Asks for one, and goes there.
    fn to_space(self: &Rc<Self>, title: &str, request: Value, words: impl Fn(&str) -> String + 'static) {
        self.change(title, request, move |ui, a| {
            ui.files.spaces.list.take();
            ui.files.spaces.link.set_text("");
            ui.go(Place::folder(&text(a, "path")));
            Some(changes::Done::said(words(&text(a, "title"))))
        });
    }
    fn join_space(self: &Rc<Self>) {
        let link = self.files.spaces.link.text().trim().to_string();
        if !link.is_empty() {
            self.to_space("Joining", json!({ "call": "spaceJoin", "link": link }), |t| format!("You joined “{t}”"));
        }
    }
    fn ask_new_space(self: &Rc<Self>) {
        self.ask_name("New shared space", "", 0, "Create", |ui, name| {
            ui.to_space("Making a space", json!({ "call": "spaceMake", "name": name }), |t| format!("“{t}” is ready. Invite people with its link."));
        });
    }

    // ---- one of them ------------------------------------------------------------------------------

    /// Brings the one on screen up to date. The first time it's waited for.
    pub(super) fn read_space(self: &Rc<Self>, again: bool) {
        let s = &self.files.spaces;
        let at = self.files.place.borrow().clone();
        if at.view != "space" || !self.showing_files() && !again || s.reading.replace(true) {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "spaceRefresh", "path": at.folder })).await;
            ui.files.spaces.reading.set(false);
            match r {
                Ok(a) => if a["changed"] == true && ui.in_space() { ui.show(false) },
                Err(p) if p.code == "OFFLINE" => {}
                Err(p) => ui.left_space(&at, p),
            }
        });
    }
    /// It was deleted, or this account was taken out of it.
    fn left_space(self: &Rc<Self>, at: &Place, p: Problem) {
        self.files.spaces.list.take();
        if self.files.place.borrow().space() == at.space() {
            self.files.before.borrow_mut().retain(|b| b.space().is_none() || b.space() != at.space());
            self.go(Place::view("spaces"));
            self.files.before.borrow_mut().retain(|b| b.space().is_none() || b.space() != at.space());
            self.title();
        }
        self.trouble(p);
    }
    /// What `list` answers, once the space was read.
    pub(super) async fn space_files(self: &Rc<Self>, request: Value) -> Result<Value, Problem> {
        let s = &self.files.spaces;
        let at = self.files.place.borrow().clone();
        let id = at.space().unwrap_or_default().to_string();
        if !s.read.borrow().contains(&id) {
            self.files.content.set_visible_child_name("loading");
            if let Err(p) = ask(json!({ "call": "spaceRefresh", "path": at.folder })).await {
                if p.code != "OFFLINE" {
                    self.left_space(&at, p);
                    return Ok(Value::Null);
                }
                return Err(p);
            }
            s.read.borrow_mut().insert(id);
        }
        ask(request).await
    }
    /// The button in the bar, and whether files can be added.
    pub(super) fn show_space(&self, about: &Value) {
        let f = &self.files;
        f.spaces.now.replace(about.clone());
        let mine = about["mine"] == true;
        let (menu, last) = (gio::Menu::new(), gio::Menu::new());
        if mine { menu.append(Some("Invite people…"), Some("win.space-invite")) }
        menu.append(Some("People…"), Some("win.space-people"));
        if mine { menu.append(Some(if about["open"] == true { "Only I can add files" } else { "Everyone can add files" }), Some("win.space-open")) }
        last.append(Some(if mine { "Delete space…" } else { "Leave space…" }), Some("win.space-leave"));
        menu.append_section(None, &last);
        f.spaces.menu.set_menu_model(Some(&menu));
        f.spaces.menu.set_visible(true);
        f.upload.set_visible(f.spaces.takes());
        f.new_folder.set_visible(f.spaces.takes());
        self.title();
    }
    /// The name of the place, and what's above it.
    pub(super) fn space_title(&self, p: &Place) -> (String, String) {
        let s = &self.files.spaces;
        let id = p.space().unwrap_or_default();
        let now = s.now.borrow();
        let here = now["id"] == id;
        let name = if here { text(&now, "title") } else { s.name(id).unwrap_or_else(|| "Shared space".into()) };
        match p.folder.trim_start_matches("/space:").strip_prefix(id).unwrap_or_default().trim_matches('/') {
            "" => (name, if here { text(&now, "words") } else { String::new() }),
            inner => {
                let (up, last) = inner.rsplit_once('/').unwrap_or(("", inner));
                (last.into(), if up.is_empty() { name } else { format!("{name}/{up}") })
            }
        }
    }

    fn show_invite(self: &Rc<Self>, fresh: bool) {
        let (ui, id, title) = (self.clone(), self.files.spaces.id(), text(&self.files.spaces.now.borrow(), "title"));
        glib::spawn_future_local(async move {
            let a = match ask(json!({ "call": "spaceLink", "id": id, "fresh": fresh })).await {
                Ok(a) => a,
                Err(p) => return ui.trouble(p),
            };
            let link = text(&a, "link");
            let part = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).build();
            let shown = gtk::Entry::builder().text(&link).editable(false).build();
            shown.update_property(&[gtk::accessible::Property::Label("Invite link")]);
            let new = gtk::Button::builder().label("Make another link").tooltip_text("The one before goes on working").halign(gtk::Align::Start).css_classes(["flat", "caption"]).build();
            part.append(&shown);
            part.append(&new);
            let d = ui.sure(&format!("Invite people to “{title}”"), &text(&a, "words"), "Copy link", false, Some(part.upcast_ref()), move |ui| {
                ui.window.clipboard().set_text(&link);
                ui.files.toast("Link copied");
            });
            let (ui, d) = (Rc::downgrade(&ui), d.downgrade());
            new.connect_clicked(move |_| if let (Some(ui), Some(d)) = (ui.upgrade(), d.upgrade()) {
                d.close();
                ui.show_invite(true);
            });
        });
    }
    fn show_space_people(self: &Rc<Self>) {
        let (ui, id) = (self.clone(), self.files.spaces.id());
        glib::spawn_future_local(async move {
            let a = match ask(json!({ "call": "spacePeople", "id": id })).await {
                Ok(a) => a.as_array().cloned().unwrap_or_default(),
                Err(p) => return ui.trouble(p),
            };
            let l = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::None).css_classes(["boxed-list"]).margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).valign(gtk::Align::Start).build();
            for p in &a {
                let r = adw::ActionRow::builder().title(text(p, "name")).use_markup(false).build();
                if p["owner"] == true { r.set_subtitle("Owner") }
                r.add_prefix(&adw::Avatar::new(32, Some(&text(p, "name")), true));
                l.append(&r);
            }
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&l).build()).build();
            view.add_top_bar(&adw::HeaderBar::builder().title_widget(&adw::WindowTitle::new("People", &format!("{} in this space", a.len()))).build());
            adw::Dialog::builder().title("People").content_width(380).child(&view).build().present(Some(&ui.window));
        });
    }
    fn ask_leave_space(self: &Rc<Self>) {
        let now = self.files.spaces.now.borrow().clone();
        let (id, title, mine) = (text(&now, "id"), text(&now, "title"), now["mine"] == true);
        let (ask, about, words) = if mine {
            (format!("Delete “{title}”?"), "The space and all its files are deleted for everyone in it. Files people copied to their own Nimbus stay there.", "Delete space")
        } else {
            (format!("Leave “{title}”?"), "You won't see its files any more. You can join again with an invite link.", "Leave space")
        };
        self.sure(&ask, about, words, true, None, move |ui| {
            let done = if mine { format!("“{title}” deleted") } else { format!("You left “{title}”") };
            let at = id.clone();
            ui.change(if mine { "Deleting" } else { "Leaving" }, json!({ "call": "spaceLeave", "id": id, "delete": mine }), move |ui, _| {
                let f = &ui.files;
                f.spaces.list.take();
                f.spaces.read.borrow_mut().remove(&at);
                let there = |p: &Place| p.space() == Some(&at);
                if there(&f.place.borrow().clone()) { f.place.replace(Place::view("spaces")); }
                f.before.borrow_mut().retain(|p| !there(p));
                ui.title();
                Some(changes::Done::said(done))
            });
        });
    }

    // ---- its files --------------------------------------------------------------------------------

    pub(super) fn ask_remove_shared(self: &Rc<Self>, files: Vec<Shared>) {
        if files.is_empty() || files.iter().any(|f| !f.can_remove) {
            return;
        }
        let others: Vec<&Shared> = files.iter().filter(|f| !f.mine).collect();
        let about = match &others[..] {
            [] => "It's removed from the space for everyone.".to_string(),
            [f] if files.len() == 1 => format!("It's removed from the space for everyone. {} added it; as the space's owner you can remove it.", f.by),
            _ => "They're removed from the space for everyone. Other people added some of them; as the space's owner you can remove them.".into(),
        };
        let about = if files.len() > 1 { about.replace("It's removed", "They're removed") } else { about };
        self.sure(&format!("Delete {}?", of(&files)), &about, "Delete", true, None, move |ui| {
            let words = format!("{} deleted", of(&files));
            ui.change("Deleting", json!({ "call": "deleteForever", "keys": keys(&files) }), Self::said(words));
        });
    }
    pub(super) fn rename_shared(self: &Rc<Self>, files: Vec<Shared>) {
        if let [f] = &files[..] { if f.mine { self.ask_rename(vec![f.clone()]) } }
    }
    pub(super) fn move_shared(self: &Rc<Self>, files: Vec<Shared>) {
        if !files.is_empty() && files.iter().all(|f| f.mine) { self.ask_place(files, false) }
    }

    /// The person's own files, into one of the spaces.
    pub(super) fn ask_add_to_space(self: &Rc<Self>, files: Vec<Shared>) {
        let files: Vec<Shared> = files.into_iter().filter(|f| !f.is_folder).collect();
        if files.is_empty() {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let all: Vec<Value> = match simple("spaces").await {
                Ok(a) => a.as_array().into_iter().flatten().filter(|s| s["add"] == true).cloned().collect(),
                Err(p) => return ui.trouble(p),
            };
            if all.is_empty() {
                ui.sure("No shared spaces yet", "A shared space is a folder you keep together with other people. Make one first, or join one with its invite link.", "Shared spaces", false, None, |ui| ui.go(Place::view("spaces")));
                return;
            }
            let l = gtk::ListBox::builder().selection_mode(gtk::SelectionMode::Browse).css_classes(["navigation-sidebar"]).build();
            for s in &all {
                let r = adw::ActionRow::builder().title(text(s, "title")).subtitle(text(s, "words")).use_markup(false).activatable(true).build();
                r.add_prefix(&gtk::Image::from_icon_name("folder-publicshare-symbolic"));
                l.append(&r);
            }
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&l).build()).build();
            view.add_top_bar(&adw::HeaderBar::builder().title_widget(&adw::WindowTitle::new("Add to a space", &of(&files))).build());
            let d = adw::Dialog::builder().title("Add to a space").content_width(400).child(&view).build();
            l.select_row(l.row_at_index(0).as_ref());
            d.set_focus(l.row_at_index(0).as_ref());
            d.present(Some(&ui.window));
            let (ui, d) = (Rc::downgrade(&ui), d.downgrade());
            l.connect_row_activated(move |_, r| {
                let (Some(ui), Some(s)) = (ui.upgrade(), all.get(r.index() as usize)) else { return };
                if let Some(d) = d.upgrade() { d.close(); }
                let read = text(s, "id");
                ui.change("Adding to the space", json!({ "call": "copy", "keys": keys(&files), "folder": s["path"] }), move |ui, a| {
                    ui.files.spaces.read.borrow_mut().remove(&read);
                    Some(changes::Done::said(text(a, "words")))
                });
            });
        });
    }
}

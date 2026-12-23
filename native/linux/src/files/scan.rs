//! Scanning paper: photos of pages, their edges checked by the person, become one PDF. The engine does the drawing.
use super::photo::{read, Canvas, ObjectSubclassIsExt};
use super::*;

pub type Quad = [[f64; 2]; 4];
const WHOLE: Quad = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
const LOOKS: [(&str, &str); 4] = [("color", "Color"), ("gray", "Grayscale"), ("bw", "Black & white"), ("photo", "As photographed")];

fn quad(v: &Value) -> Quad {
    std::array::from_fn(|i| std::array::from_fn(|j| v[i][j].as_f64().unwrap_or(WHOLE[i][j])))
}

/// One photo of a page, and the finished page once it's made.
#[derive(Clone)]
struct Sheet {
    id: String,
    photo: String,
    corners: Quad,
    look: String,
    made: Option<Value>,
}
impl Sheet {
    fn of(a: &Value) -> Sheet {
        Sheet { id: text(a, "id"), photo: text(a, "photo"), corners: quad(&a["corners"]), look: text(a, "look"), made: None }
    }
}

pub struct Scanner {
    pub all: adw::ToolbarView,
    acts: gio::SimpleActionGroup,
    stack: gtk::Stack,
    title: adw::WindowTitle,
    close: gtk::Button,
    done: gtk::Button,
    canvas: Canvas,
    looks: Vec<gtk::ToggleButton>,
    list: gtk::FlowBox,
    name: adw::EntryRow,
    waiting: gtk::Label,
    stop: gtk::Button,
    pages: RefCell<Vec<Sheet>>,
    /// Photos still to be checked.
    queue: RefCell<Vec<Sheet>>,
    /// The one on screen, and its place among the pages when it was there already.
    now: RefCell<Option<Sheet>>,
    editing: Cell<Option<usize>>,
    folder: RefCell<String>,
    saving: RefCell<Option<String>>,
    /// Goes up when the scanner closes: answers that come later are for nobody.
    turn: Cell<u64>,
}
impl Scanner {
    pub fn new() -> Scanner {
        let title = adw::WindowTitle::new("Scan a document", "");
        let close = icon_button("go-previous-symbolic", "Back (Escape)");
        let done = gtk::Button::builder().css_classes(["suggested-action"]).build();
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        bar.pack_start(&close);
        bar.pack_end(&done);

        let start = adw::StatusPage::builder().icon_name("scanner-symbolic").title("Scan a document")
            .description("Choose a photo of each page. The edges are found and straightened, and the pages become one PDF. It all happens on this computer.")
            .child(&gtk::Button::builder().label("Choose photos…").css_classes(["pill", "suggested-action"]).halign(gtk::Align::Center).action_name("scan.add").build()).build();

        let canvas = Canvas::new();
        canvas.imp().quad.set(Some((WHOLE, None)));
        canvas.update_property(&[gtk::accessible::Property::Label("The page's corners. Tab picks a corner, the arrows move it.")]);
        let row = gtk::Box::builder().css_classes(["linked"]).halign(gtk::Align::Center).build();
        let mut looks: Vec<gtk::ToggleButton> = vec![];
        for (_, words) in LOOKS {
            let b = gtk::ToggleButton::builder().label(words).build();
            b.set_group(looks.first());
            row.append(&b);
            looks.push(b);
        }
        let tools = gtk::Box::builder().spacing(12).halign(gtk::Align::Center).margin_top(12).margin_bottom(12).build();
        tools.append(&gtk::Button::builder().icon_name("object-rotate-right-symbolic").tooltip_text("Turn (R)").action_name("scan.turn").build());
        tools.append(&row);
        tools.append(&gtk::Button::builder().icon_name("view-fullscreen-symbolic").tooltip_text("Use the whole photo").action_name("scan.whole").build());
        let edges = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
        edges.append(&canvas);
        edges.append(&tools);

        let list = gtk::FlowBox::builder().selection_mode(gtk::SelectionMode::None).homogeneous(true).max_children_per_line(6).min_children_per_line(2).column_spacing(12).row_spacing(12).valign(gtk::Align::Start).margin_top(12).margin_bottom(12).margin_start(18).margin_end(18).build();
        let name = adw::EntryRow::builder().title("Name").build();
        let group = adw::PreferencesGroup::new();
        group.add(&name);
        let foot = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(12).margin_top(12).margin_bottom(18).margin_start(18).margin_end(18).build();
        foot.append(&group);
        foot.append(&gtk::Button::builder().label("Add photos…").halign(gtk::Align::Center).action_name("scan.add").build());
        let pages = gtk::Box::builder().orientation(gtk::Orientation::Vertical).build();
        pages.append(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).vexpand(true).child(&list).build());
        pages.append(&adw::Clamp::builder().maximum_size(560).child(&foot).build());

        let wait = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(18).halign(gtk::Align::Center).valign(gtk::Align::Center).build();
        let waiting = gtk::Label::new(None);
        let stop = gtk::Button::builder().label("Cancel").halign(gtk::Align::Center).build();
        wait.append(&spinner());
        wait.append(&waiting);
        wait.append(&stop);

        let stack = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).transition_duration(150).vexpand(true).build();
        stack.add_named(&start, Some("start"));
        stack.add_named(&edges, Some("edges"));
        stack.add_named(&pages, Some("pages"));
        stack.add_named(&wait, Some("wait"));
        let all = adw::ToolbarView::builder().content(&stack).build();
        all.add_top_bar(&bar);
        let acts = gio::SimpleActionGroup::new();
        all.insert_action_group("scan", Some(&acts));
        Scanner { all, acts, stack, title, close, done, canvas, looks, list, name, waiting, stop, pages: RefCell::default(), queue: RefCell::default(), now: RefCell::default(), editing: Cell::new(None), folder: RefCell::default(), saving: RefCell::default(), turn: Cell::new(0) }
    }
    /// Nothing of the last scan stays.
    pub fn forget(&self) {
        self.turn.set(self.turn.get() + 1);
        self.pages.take();
        self.queue.take();
        self.now.take();
        self.editing.set(None);
        self.list.remove_all();
        self.canvas.show(None, 0);
        self.name.set_text("");
    }
    fn draw_corners(&self, chosen: Option<usize>) {
        if let Some(s) = &*self.now.borrow() {
            self.canvas.imp().quad.set(Some((s.corners, chosen)));
            self.canvas.queue_draw();
        }
    }
    fn chosen(&self) -> Option<usize> {
        self.canvas.imp().quad.get().and_then(|q| q.1)
    }
    fn put_corner(&self, from: Quad, i: usize, to: [f64; 2]) {
        if let (Ok(c), Some(s)) = (crate::engine::now(json!({ "call": "scanCorner", "corners": from, "at": i, "to": to })), &mut *self.now.borrow_mut()) {
            s.corners = quad(&c);
        }
        self.draw_corners(Some(i));
    }
    fn wait(&self, words: &str) {
        self.waiting.set_label(words);
        self.stop.set_visible(self.saving.borrow().is_some());
        self.done.set_visible(false);
        self.stack.set_visible_child_name("wait");
    }
}

impl Ui {
    pub(super) fn scanning(&self) -> bool {
        self.files.over.visible_child_name().as_deref() == Some("scan")
    }
    pub(super) fn connect_scanner(self: &Rc<Self>) {
        let s = &self.files.scanner;
        self.action("scan", |ui| if ui.showing_files() && ui.files.loaded.get() && !ui.files.in_trash() { if ui.files.in_vault() { ui.files.toast("Scans can't go straight into the vault. Save it somewhere else first.") } else { ui.open_scanner() } });
        for (name, act) in [("add", Ui::pick_pages as fn(&Rc<Ui>)), ("turn", Ui::turn_page), ("whole", Ui::whole_page)] {
            let a = gio::SimpleAction::new(name, None);
            let ui = Rc::downgrade(self);
            a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() { act(&ui) });
            s.acts.add_action(&a);
        }
        self.on(&s.close, |ui| ui.back_in_scanner());
        self.on(&s.done, |ui| if ui.files.scanner.now.borrow().is_some() { ui.keep_page() } else { ui.save_scan() });
        self.on(&s.stop, |ui| if let Some(op) = ui.files.scanner.saving.borrow().clone() { glib::spawn_future_local(ask(json!({ "call": "cancel", "op": op }))); });
        for (b, (id, _)) in s.looks.iter().zip(LOOKS) {
            let ui = Rc::downgrade(self);
            b.connect_toggled(move |b| if let (Some(ui), true) = (ui.upgrade(), b.is_active()) {
                if let Some(p) = &mut *ui.files.scanner.now.borrow_mut() { p.look = id.into() }
            });
        }
        let press = gtk::EventControllerKey::new();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, _| match ui.upgrade() {
            Some(ui) if key == gdk::Key::Escape => { ui.back_in_scanner(); glib::Propagation::Stop }
            _ => glib::Propagation::Proceed,
        });
        s.all.add_controller(press);

        // Corners by mouse or finger, and by keyboard.
        let drag = gtk::GestureDrag::new();
        let from: Rc<Cell<Option<(Quad, usize)>>> = Rc::default();
        let (ui, f) = (Rc::downgrade(self), from.clone());
        drag.connect_drag_begin(move |_, x, y| {
            f.set(None);
            let Some(ui) = ui.upgrade() else { return };
            let s = &ui.files.scanner;
            s.canvas.grab_focus();
            let (Some(b), Some(q)) = (s.canvas.bounds_of_picture(), s.now.borrow().as_ref().map(|p| p.corners)) else { return };
            let near = q.iter().map(|c| (b.0 + c[0] * b.2 - x).hypot(b.1 + c[1] * b.3 - y)).enumerate().min_by(|a, b| a.1.total_cmp(&b.1));
            if let Some((i, away)) = near.filter(|n| n.1 < 40.0) {
                f.set(Some((q, i)));
                let _ = away;
                s.draw_corners(Some(i));
            }
        });
        let ui = Rc::downgrade(self);
        drag.connect_drag_update(move |_, dx, dy| {
            let (Some(ui), Some((q, i))) = (ui.upgrade(), from.get()) else { return };
            let s = &ui.files.scanner;
            // From where the last allowed place is, so it follows as far as it can.
            let now = s.now.borrow().as_ref().map_or(q, |p| p.corners);
            if let Some(b) = s.canvas.bounds_of_picture() { s.put_corner(now, i, [q[i][0] + dx / b.2, q[i][1] + dy / b.3]) }
        });
        s.canvas.add_controller(drag);
        let press = gtk::EventControllerKey::new();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, held| {
            let Some(ui) = ui.upgrade() else { return glib::Propagation::Proceed };
            let s = &ui.files.scanner;
            let at = s.chosen();
            let by = match key {
                gdk::Key::Left => [-0.005, 0.0],
                gdk::Key::Right => [0.005, 0.0],
                gdk::Key::Up => [0.0, -0.005],
                gdk::Key::Down => [0.0, 0.005],
                gdk::Key::r => { ui.turn_page(); return glib::Propagation::Stop }
                gdk::Key::Return | gdk::Key::KP_Enter => { ui.keep_page(); return glib::Propagation::Stop }
                gdk::Key::Tab if held.is_empty() && at.is_none_or(|i| i < 3) => { s.draw_corners(Some(at.map_or(0, |i| i + 1))); return glib::Propagation::Stop }
                _ => { s.draw_corners(None); return glib::Propagation::Proceed }
            };
            let q = s.now.borrow().as_ref().map(|p| p.corners);
            if let (Some(i), Some(q)) = (at, q) { s.put_corner(q, i, [q[i][0] + by[0], q[i][1] + by[1]]) }
            glib::Propagation::Stop
        });
        s.canvas.add_controller(press);
    }

    fn open_scanner(self: &Rc<Self>) {
        let s = &self.files.scanner;
        s.forget();
        *s.folder.borrow_mut() = self.files.place.borrow().folder.clone();
        self.files.over.set_visible_child_name("scan");
        self.show_scan();
    }
    fn close_scanner(self: &Rc<Self>) {
        self.files.scanner.forget();
        glib::spawn_future_local(simple("scanClose"));
        self.files.over.set_visible_child_name("files");
        self.title();
        self.focus_files();
    }
    pub(super) fn back_in_scanner(self: &Rc<Self>) {
        let s = &self.files.scanner;
        if s.stack.visible_child_name().as_deref() == Some("wait") {
            return;
        }
        if s.now.take().is_some() {
            // This photo isn't used; a page that was opened again stays as it was.
            s.editing.set(None);
            return self.show_scan();
        }
        if s.pages.borrow().is_empty() {
            return self.close_scanner();
        }
        self.sure("Leave the scanner?", "The pages you scanned haven't been saved.", "Leave", true, None, |ui| ui.close_scanner());
    }

    /// The next photo to check, the pages, or the start.
    fn show_scan(self: &Rc<Self>) {
        let s = &self.files.scanner;
        if s.now.borrow().is_none() && !s.queue.borrow().is_empty() {
            let next = s.queue.borrow_mut().remove(0);
            *s.now.borrow_mut() = Some(next);
        }
        let now = s.now.borrow().clone();
        let (n, left) = (s.pages.borrow().len(), s.queue.borrow().len());
        let (title, page) = match &now {
            Some(_) if s.editing.get().is_some() => ("Edit page".into(), "edges"),
            Some(_) if left > 0 => (format!("Check the edges ({} to go)", left + 1), "edges"),
            Some(_) => ("Check the edges".into(), "edges"),
            None if n > 0 => ("Scan a document".into(), "pages"),
            None => ("Scan a document".into(), "start"),
        };
        s.title.set_title(&title);
        self.window.set_title(Some(&title));
        s.stop.set_visible(false);
        s.done.set_label(if now.is_some() { "Done" } else { "Save" });
        s.done.set_visible(now.is_some() || n > 0);
        s.stack.set_visible_child_name(page);
        match now {
            Some(p) => {
                if let Some(b) = LOOKS.iter().position(|l| l.0 == p.look).and_then(|i| s.looks.get(i)) { b.set_active(true) }
                s.canvas.show(None, 0);
                s.draw_corners(None);
                s.canvas.grab_focus();
                let ui = self.clone();
                glib::spawn_future_local(async move {
                    let t = read(p.photo).await;
                    let s = &ui.files.scanner;
                    if s.now.borrow().as_ref().is_some_and(|x| x.id == p.id) { s.canvas.show(t, 0) }
                });
            }
            None if n > 0 => self.list_pages(),
            None => {}
        }
    }
    fn list_pages(self: &Rc<Self>) {
        let s = &self.files.scanner;
        s.list.remove_all();
        let n = s.pages.borrow().len();
        for (i, p) in s.pages.borrow().iter().enumerate() {
            let picture = gtk::Picture::builder().content_fit(gtk::ContentFit::Contain).height_request(210).build();
            let at = p.made.as_ref().map(|m| text(m, "path")).unwrap_or_default();
            let w = picture.downgrade();
            glib::spawn_future_local(async move { let t = read(at).await; if let Some(p) = w.upgrade() { p.set_paintable(t.as_ref()) } });
            let open = gtk::Button::builder().child(&adw::Clamp::builder().maximum_size(150).child(&picture).build()).css_classes(["flat", "card"]).halign(gtk::Align::Center).tooltip_text("Change this page").build();
            open.update_property(&[gtk::accessible::Property::Label(&format!("Change page {}", i + 1))]);
            let row = gtk::CenterBox::new();
            let button = |icon: &str, tip: &str, on: bool, act: fn(&Rc<Ui>, usize)| {
                let b = gtk::Button::builder().icon_name(icon).tooltip_text(tip).sensitive(on).css_classes(["flat", "circular"]).build();
                let ui = Rc::downgrade(self);
                b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() { act(&ui, i) });
                b
            };
            let ends = gtk::Box::new(gtk::Orientation::Horizontal, 0);
            ends.append(&button("go-next-symbolic", "Move later", i + 1 < n, |ui, i| { ui.files.scanner.pages.borrow_mut().swap(i, i + 1); ui.show_scan() }));
            ends.append(&button("user-trash-symbolic", "Remove", true, |ui, i| { ui.files.scanner.pages.borrow_mut().remove(i); ui.show_scan() }));
            row.set_start_widget(Some(&button("go-previous-symbolic", "Move earlier", i > 0, |ui, i| { ui.files.scanner.pages.borrow_mut().swap(i, i - 1); ui.show_scan() })));
            row.set_center_widget(Some(&gtk::Label::new(Some(&(i + 1).to_string()))));
            row.set_end_widget(Some(&ends));
            let ui = Rc::downgrade(self);
            open.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                let s = &ui.files.scanner;
                let p = s.pages.borrow().get(i).cloned();
                *s.now.borrow_mut() = p;
                s.editing.set(Some(i));
                ui.show_scan();
            });
            row.set_width_request(170);
            row.set_halign(gtk::Align::Center);
            let one = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(4).build();
            one.append(&open);
            one.append(&row);
            s.list.append(&one);
        }
    }

    fn pick_pages(self: &Rc<Self>) {
        let (ui, turn) = (self.clone(), self.files.scanner.turn.get());
        glib::spawn_future_local(async move {
            let kinds = gtk::FileFilter::new();
            kinds.set_name(Some("Photos"));
            kinds.add_mime_type("image/*");
            let d = gtk::FileDialog::builder().title("Choose photos").accept_label("Choose").default_filter(&kinds).build();
            let Ok(files) = d.open_multiple_future(Some(&ui.window)).await else { return };
            let s = &ui.files.scanner;
            s.wait("Opening…");
            for at in files.iter::<gio::File>().flatten().filter_map(|f| f.path()) {
                let r = match ask(json!({ "call": "scanAdd", "path": at })).await {
                    // The system knows more kinds, like HEIC.
                    Err(p) if p.code == "SCAN_PICTURE" => match drawn(at.clone()).await {
                        Some(to) => { let r = ask(json!({ "call": "scanAdd", "path": to })).await; let _ = std::fs::remove_file(to); r }
                        None => Err(Problem::new(&format!("{} can't be opened as a picture here.", at.file_name().unwrap_or_default().to_string_lossy()), &p.code)),
                    },
                    r => r,
                };
                if s.turn.get() != turn {
                    return;
                }
                match r {
                    Ok(a) => {
                        if s.name.text().is_empty() { s.name.set_text(&text(&a, "name")) }
                        s.queue.borrow_mut().push(Sheet::of(&a));
                    }
                    Err(p) => ui.trouble(p),
                }
            }
            ui.show_scan();
        });
    }
    fn whole_page(self: &Rc<Self>) {
        let s = &self.files.scanner;
        if let Some(p) = &mut *s.now.borrow_mut() { p.corners = WHOLE }
        s.draw_corners(None);
    }
    /// Does something with the page on screen while a spinner turns.
    fn on_page(self: &Rc<Self>, words: &str, request: impl FnOnce(&Sheet) -> Value, then: fn(&Rc<Ui>, Sheet, Value)) {
        let s = &self.files.scanner;
        let Some(p) = s.now.borrow().clone().filter(|_| s.stack.visible_child_name().as_deref() == Some("edges")) else { return };
        s.wait(words);
        let (ui, turn, request) = (self.clone(), s.turn.get(), request(&p));
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            if ui.files.scanner.turn.get() != turn {
                return;
            }
            match r {
                Ok(a) => then(&ui, p, a),
                Err(p) => ui.trouble(p),
            }
            if ui.scanning() { ui.show_scan() }
        });
    }
    fn turn_page(self: &Rc<Self>) {
        self.on_page("Turning…", |p| json!({ "call": "scanTurn", "id": p.id, "corners": p.corners }), |ui, p, a| {
            *ui.files.scanner.now.borrow_mut() = Some(Sheet { look: p.look, ..Sheet::of(&a) });
        });
    }
    fn keep_page(self: &Rc<Self>) {
        self.on_page("Making the page…", |p| json!({ "call": "scanPage", "id": p.id, "corners": p.corners, "look": p.look }), |ui, p, a| {
            let s = &ui.files.scanner;
            let page = Sheet { made: Some(a), ..p };
            s.now.take();
            // The next ones look the same, until another look is picked.
            s.queue.borrow_mut().iter_mut().for_each(|q| q.look = page.look.clone());
            let mut pages = s.pages.borrow_mut();
            match s.editing.take().filter(|i| *i < pages.len()) {
                Some(i) => pages[i] = page,
                None => pages.push(page),
            }
        });
    }
    fn save_scan(self: &Rc<Self>) {
        let s = &self.files.scanner;
        let made: Vec<Value> = s.pages.borrow().iter().filter_map(|p| p.made.clone()).collect();
        if made.is_empty() {
            return;
        }
        let n = self.files.next_job.get() + 1;
        self.files.next_job.set(n);
        let (op, turn) = (format!("job{n}"), s.turn.get());
        *s.saving.borrow_mut() = Some(op.clone());
        s.wait("Saving…");
        let (ui, request) = (self.clone(), json!({ "call": "scanSave", "pages": made, "name": s.name.text().as_str(), "folder": *s.folder.borrow(), "op": op }));
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            let s = &ui.files.scanner;
            s.saving.take();
            if s.turn.get() != turn {
                return;
            }
            match r {
                Ok(_) => {
                    ui.close_scanner();
                    ui.files.toast("The scan is saved");
                    ui.show(false);
                }
                // The pages are still there for another try.
                Err(p) => {
                    if p.code != "CANCELLED" { ui.trouble(p) }
                    if ui.scanning() { ui.show_scan() }
                }
            }
        });
    }
}

/// A photo as the system reads it, written where the engine can read it.
async fn drawn(from: std::path::PathBuf) -> Option<std::path::PathBuf> {
    gio::spawn_blocking(move || {
        let p = gtk::gdk_pixbuf::Pixbuf::from_file(from).ok()?;
        let p = p.apply_embedded_orientation().unwrap_or(p);
        let to = crate::engine::cache().join(format!("scan-{}.jpg", glib::uuid_string_random()));
        p.savev(&to, "jpeg", &[("quality", "95")]).ok()?;
        Some(to)
    }).await.ok().flatten()
}

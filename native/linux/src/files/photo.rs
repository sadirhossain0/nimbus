//! Photos, one at a time over everything: looking closer, turning, a slideshow, and editing.
use super::*;
use crate::flight;
pub(super) use gtk::subclass::prelude::*;

/// What the engine calls a crop: parts of the picture.
type Crop = [f64; 4];
const WHOLE: Crop = [0.0, 0.0, 1.0, 1.0];

mod canvas {
    use super::*;

    #[derive(Default)]
    pub struct Canvas {
        pub picture: RefCell<Option<gdk::Texture>>,
        /// The one before, going away behind the new one.
        pub before: RefCell<Option<(gdk::Texture, i64)>>,
        pub fade: Cell<f64>,
        pub turn: Cell<i64>,
        /// How much closer than fitting the window, and how far moved from the middle.
        pub zoom: Cell<f64>,
        pub moved: Cell<(f64, f64)>,
        pub crop: Cell<Option<Crop>>,
        /// The picture is on its way here, or on its way back: it isn't drawn here.
        pub away: Cell<bool>,
        /// The corners of a page being scanned, and the one that's chosen.
        pub quad: Cell<Option<(super::super::scan::Quad, Option<usize>)>>,
    }
    #[glib::object_subclass]
    impl ObjectSubclass for Canvas {
        const NAME: &'static str = "NimbusCanvas";
        type Type = super::Canvas;
        type ParentType = gtk::Widget;
    }
    impl ObjectImpl for Canvas {}
    impl WidgetImpl for Canvas {
        fn snapshot(&self, s: &gtk::Snapshot) {
            let me = self.obj();
            let (w, h) = (f64::from(me.width()), f64::from(me.height()));
            let draw = |t: &gdk::Texture, turn: i64, zoom: f64, moved: (f64, f64)| {
                let k = me.fits(t, turn) * zoom;
                let (tw, th) = (f64::from(t.width()), f64::from(t.height()));
                s.save();
                s.translate(&gtk::graphene::Point::new((w / 2.0 + moved.0) as f32, (h / 2.0 + moved.1) as f32));
                s.rotate(turn as f32);
                let r = gtk::graphene::Rect::new((-tw * k / 2.0) as f32, (-th * k / 2.0) as f32, (tw * k) as f32, (th * k) as f32);
                s.append_scaled_texture(t, gtk::gsk::ScalingFilter::Trilinear, &r);
                s.restore();
            };
            s.push_clip(&gtk::graphene::Rect::new(0.0, 0.0, w as f32, h as f32));
            let fade = self.fade.get();
            if let (Some((t, turn)), true) = (&*self.before.borrow(), fade > 0.0) {
                draw(t, *turn, 1.0, (0.0, 0.0));
            }
            if let (Some(t), false) = (&*self.picture.borrow(), self.away.get()) {
                s.push_opacity(1.0 - fade);
                draw(t, self.turn.get(), self.zoom.get().max(1.0), self.moved.get());
                s.pop();
            }
            if let (Some(c), Some(b)) = (self.crop.get(), me.bounds_of_picture()) {
                let rect = |x: f64, y: f64, w: f64, h: f64, c: &gdk::RGBA| s.append_color(c, &gtk::graphene::Rect::new(x as f32, y as f32, w.max(0.0) as f32, h.max(0.0) as f32));
                let (x, y, cw, ch) = (b.0 + c[0] * b.2, b.1 + c[1] * b.3, c[2] * b.2, c[3] * b.3);
                let (dark, line, white) = (gdk::RGBA::new(0.0, 0.0, 0.0, 0.6), gdk::RGBA::new(1.0, 1.0, 1.0, 0.45), gdk::RGBA::WHITE);
                rect(b.0, b.1, b.2, y - b.1, &dark);
                rect(b.0, y + ch, b.2, b.1 + b.3 - y - ch, &dark);
                rect(b.0, y, x - b.0, ch, &dark);
                rect(x + cw, y, b.0 + b.2 - x - cw, ch, &dark);
                for i in [1.0, 2.0] {
                    rect(x + cw * i / 3.0, y, 1.0, ch, &line);
                    rect(x, y + ch * i / 3.0, cw, 1.0, &line);
                }
                for (x, y, w, h) in [(x, y, cw, 1.0), (x, y + ch - 1.0, cw, 1.0), (x, y, 1.0, ch), (x + cw - 1.0, y, 1.0, ch)] {
                    rect(x, y, w, h, &white);
                }
                for (right, bottom) in [(false, false), (true, false), (false, true), (true, true)] {
                    let (cx, cy) = (if right { x + cw - 19.0 } else { x - 3.0 }, if bottom { y + ch - 1.0 } else { y - 3.0 });
                    rect(cx, cy, 22.0, 4.0, &white);
                    let (cx, cy) = (if right { x + cw - 1.0 } else { x - 3.0 }, if bottom { y + ch - 19.0 } else { y - 3.0 });
                    rect(cx, cy, 4.0, 22.0, &white);
                }
            }
            if let (Some((q, chosen)), Some(b), true) = (self.quad.get(), me.bounds_of_picture(), self.picture.borrow().is_some()) {
                let c = s.append_cairo(&gtk::graphene::Rect::new(0.0, 0.0, w as f32, h as f32));
                let p = q.map(|p| (b.0 + p[0] * b.2, b.1 + p[1] * b.3));
                let around = || { c.move_to(p[0].0, p[0].1); p[1..].iter().for_each(|p| c.line_to(p.0, p.1)); c.close_path() };
                c.set_fill_rule(gtk::cairo::FillRule::EvenOdd);
                c.rectangle(b.0, b.1, b.2, b.3);
                around();
                c.set_source_rgba(0.0, 0.0, 0.0, 0.5);
                let _ = c.fill();
                c.set_source_rgb(0.36, 0.62, 1.0);
                c.set_line_width(2.0);
                around();
                let _ = c.stroke();
                for (i, (x, y)) in p.into_iter().enumerate() {
                    c.arc(x, y, if chosen == Some(i) { 12.0 } else { 9.0 }, 0.0, std::f64::consts::TAU);
                    c.set_source_rgb(1.0, 1.0, 1.0);
                    let _ = c.fill_preserve();
                    c.set_source_rgb(0.18, 0.44, 0.88);
                    c.set_line_width(3.0);
                    let _ = c.stroke();
                }
            }
            s.pop();
        }
    }
}
glib::wrapper! {
    pub struct Canvas(ObjectSubclass<canvas::Canvas>) @extends gtk::Widget, @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}
impl Canvas {
    pub(super) fn new() -> Canvas {
        let c: Canvas = glib::Object::builder().property("focusable", true).property("hexpand", true).property("vexpand", true).property("overflow", gtk::Overflow::Hidden).build();
        c.imp().zoom.set(1.0);
        c
    }
    /// How large one of its dots is when the whole picture just fits.
    fn fits(&self, t: &gdk::Texture, turn: i64) -> f64 {
        let edge = if self.imp().crop.get().is_some() || self.imp().quad.get().is_some() { 24.0 } else { 0.0 };
        let (tw, th) = if turn % 180 == 0 { (t.width(), t.height()) } else { (t.height(), t.width()) };
        ((f64::from(self.width()) - 2.0 * edge) / f64::from(tw)).min((f64::from(self.height()) - 2.0 * edge) / f64::from(th)).max(0.001)
    }
    /// Its size when it just fits.
    fn size_of_picture(&self) -> Option<(f64, f64)> {
        let (p, turn) = (self.imp().picture.borrow(), self.imp().turn.get());
        let t = p.as_ref()?;
        let k = self.fits(t, turn);
        let (w, h) = (f64::from(t.width()) * k, f64::from(t.height()) * k);
        Some(if turn % 180 == 0 { (w, h) } else { (h, w) })
    }
    pub(super) fn bounds_of_picture(&self) -> Option<(f64, f64, f64, f64)> {
        let (w, h) = self.size_of_picture()?;
        Some(((f64::from(self.width()) - w) / 2.0, (f64::from(self.height()) - h) / 2.0, w, h))
    }
    /// Where a picture this size fits in here, in there. None: it isn't laid out yet.
    fn place_of(&self, (tw, th): (i32, i32), all: &impl IsA<gtk::Widget>) -> Option<gtk::graphene::Rect> {
        let b = self.compute_bounds(all).filter(|b| b.width() > 1.0 && b.height() > 1.0)?;
        let k = (b.width() / tw as f32).min(b.height() / th as f32);
        let (w, h) = (tw as f32 * k, th as f32 * k);
        Some(gtk::graphene::Rect::new(b.x() + (b.width() - w) / 2.0, b.y() + (b.height() - h) / 2.0, w, h))
    }
    pub(super) fn show(&self, t: Option<gdk::Texture>, turn: i64) {
        self.imp().turn.set(turn);
        *self.imp().picture.borrow_mut() = t;
        self.queue_draw();
    }
    fn whole(&self) {
        self.imp().zoom.set(1.0);
        self.imp().moved.set((0.0, 0.0));
        self.queue_draw();
    }
    /// Closer by this much, with what's under this point staying there.
    fn closer(&self, by: f64, at: (f64, f64)) {
        let i = self.imp();
        let (from, m) = (i.zoom.get(), i.moved.get());
        let to = (from * by).clamp(1.0, 8.0);
        let (x, y) = (at.0 - f64::from(self.width()) / 2.0, at.1 - f64::from(self.height()) / 2.0);
        i.zoom.set(to);
        self.move_to((x - (x - m.0) * to / from, y - (y - m.1) * to / from));
    }
    /// Never further than its edges.
    fn move_to(&self, to: (f64, f64)) {
        let Some((w, h)) = self.size_of_picture() else { return };
        let z = self.imp().zoom.get();
        let most = (((w * z - f64::from(self.width())) / 2.0).max(0.0), ((h * z - f64::from(self.height())) / 2.0).max(0.0));
        self.imp().moved.set((to.0.clamp(-most.0, most.0), to.1.clamp(-most.1, most.1)));
        self.queue_draw();
    }
}

/// The right way up, off the thread that draws.
pub(super) async fn read(path: String) -> Option<gdk::Texture> {
    gio::spawn_blocking(move || {
        let p = gtk::gdk_pixbuf::Pixbuf::from_file(path).ok()?;
        Some(gdk::Texture::for_pixbuf(&p.apply_embedded_orientation().unwrap_or(p)))
    }).await.ok().flatten()
}

pub struct Viewer {
    pub all: adw::ToolbarView,
    acts: gio::SimpleActionGroup,
    canvas: Canvas,
    title: adw::WindowTitle,
    star: gtk::Button,
    more: gtk::MenuButton,
    before: gtk::Button,
    after: gtk::Button,
    wait: gtk::Spinner,
    sorry: gtk::Label,
    list: RefCell<Vec<Shared>>,
    at: Cell<usize>,
    /// The photo on its way: moving on stops it.
    job: RefCell<Option<String>>,
    /// Which photo was asked for last.
    turn: Cell<u64>,
    /// The slideshow stops when this goes up.
    show: Cell<u64>,
    showing: Cell<bool>,
    /// When it started.
    since: Cell<std::time::Instant>,
    /// Turns on their way to Telegram: shown already.
    turns: Cell<u32>,
    pub desk: Desk,
}
/// Files in the vault stay there, and have no trash.
fn photo_menu(e: Option<&Entry>) -> gio::Menu {
    let (vault, chat) = (e.is_some_and(|e| e.vault), e.is_some_and(|e| e.chat));
    let last: &[(&str, &str)] = if chat { &[("Copy to Nimbus…", "take")] } else if vault { &[("Tags and note…", "tags"), ("Delete for good…", "trash")] } else { &[("Tags and note…", "tags"), ("Move to…", "move"), ("Send to a chat…", "send"), ("Move to trash", "trash")] };
    let menu = gio::Menu::new();
    for part in [&[("Slideshow", "slideshow"), ("Fullscreen", "fullscreen")][..], &[("Save a copy…", "save"), ("Open in another app", "outside"), ("Details", "details")][..if chat { 2 } else { 3 }], last] {
        let m = gio::Menu::new();
        for (words, name) in part {
            m.append(Some(words), Some(&format!("photo.{name}")));
        }
        menu.append_section(None, &m);
    }
    menu
}

impl Viewer {
    pub fn new() -> Viewer {
        let canvas = Canvas::new();
        let title = adw::WindowTitle::new("", "");
        let act = |icon: &str, tip: &str, name: &str| gtk::Button::builder().icon_name(icon).tooltip_text(tip).action_name(format!("photo.{name}")).build();
        let bar = adw::HeaderBar::builder().title_widget(&title).build();
        bar.pack_start(&act("go-previous-symbolic", "Back (Escape)", "close"));
        let more = gtk::MenuButton::builder().icon_name("view-more-symbolic").tooltip_text("More (F10)").menu_model(&photo_menu(None)).build();
        bar.pack_end(&more);
        let star = act("non-starred-symbolic", "Add to favorites", "favorite");
        bar.pack_end(&act("document-edit-symbolic", "Edit (E)", "edit"));
        bar.pack_end(&act("object-rotate-right-symbolic", "Turn (R)", "turn"));
        bar.pack_end(&star);
        let go = |icon: &str, tip: &str, name: &str, side: gtk::Align| {
            let b = act(icon, tip, name);
            b.set_css_classes(&["circular", "go"]);
            b.set_halign(side);
            b.set_valign(gtk::Align::Center);
            b.set_margin_start(12);
            b.set_margin_end(12);
            b.set_focusable(false);
            b
        };
        let (before, after) = (go("go-previous-symbolic", "Previous (Left)", "before", gtk::Align::Start), go("go-next-symbolic", "Next (Right)", "after", gtk::Align::End));
        let wait = spinner();
        let sorry = gtk::Label::builder().visible(false).wrap(true).justify(gtk::Justification::Center).halign(gtk::Align::Center).valign(gtk::Align::Center).margin_start(48).margin_end(48).build();
        let over = gtk::Overlay::builder().child(&canvas).build();
        for w in [wait.upcast_ref::<gtk::Widget>(), sorry.upcast_ref(), before.upcast_ref(), after.upcast_ref()] {
            over.add_overlay(w);
        }
        let all = adw::ToolbarView::builder().content(&over).css_classes(["photo-page"]).build();
        all.add_top_bar(&bar);
        let acts = gio::SimpleActionGroup::new();
        all.insert_action_group("photo", Some(&acts));
        Viewer { all, acts, canvas, title, star, more, before, after, wait, sorry, list: RefCell::default(), at: Cell::new(0), job: RefCell::default(), turn: Cell::new(0), show: Cell::new(0), showing: Cell::new(false), since: Cell::new(std::time::Instant::now()), turns: Cell::new(0), desk: Desk::new() }
    }
    pub(super) fn now(&self) -> Option<Shared> {
        self.list.borrow().get(self.at.get()).cloned()
    }
    /// Nothing of the last account stays.
    pub fn forget(&self) {
        self.list.take();
        self.turn.set(self.turn.get() + 1);
        self.show.set(self.show.get() + 1);
        self.canvas.show(None, 0);
        self.canvas.imp().before.take();
        self.desk.canvas.show(None, 0);
    }
}

impl Ui {
    pub(super) fn connect_photos(self: &Rc<Self>) {
        let v = &self.files.photo;
        let group = &v.acts;
        let add = |name: &str, act: fn(&Rc<Ui>, Shared)| {
            let a = gio::SimpleAction::new(name, None);
            let ui = Rc::downgrade(self);
            a.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() {
                ui.stop_slideshow();
                if let Some(e) = ui.files.photo.now() { act(&ui, e) }
            });
            group.add_action(&a);
        };
        add("close", |ui, _| ui.close_photo());
        add("before", |ui, _| ui.next_photo(-1));
        add("after", |ui, _| ui.next_photo(1));
        add("favorite", |ui, e| ui.favorite(vec![e]));
        add("turn", |ui, e| ui.turn_photo(&e, 90));
        add("edit", |ui, e| ui.edit_photo(&e));
        add("save", |ui, e| ui.save_copy(&e));
        add("outside", |ui, e| ui.open_outside(&e));
        add("details", |ui, e| ui.show_details(&e.id));
        add("tags", |ui, e| ui.ask_tags(vec![e]));
        add("move", |ui, e| ui.ask_place(vec![e], false));
        add("send", |ui, e| ui.ask_send(vec![e]));
        add("take", |ui, e| ui.ask_take(vec![e]));
        add("trash", |ui, e| ui.trash(vec![e]));
        add("slideshow", |ui, _| ui.slideshow());
        add("fullscreen", |ui, _| ui.window.set_fullscreened(!ui.window.is_fullscreen()));

        let press = gtk::EventControllerKey::builder().propagation_phase(gtk::PropagationPhase::Capture).build();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, held| {
            let Some(ui) = ui.upgrade() else { return glib::Propagation::Proceed };
            if gtk::prelude::RootExt::focus(&ui.window).is_some_and(|w| w.ancestor(gtk::Popover::static_type()).is_some()) || held.intersects(gdk::ModifierType::CONTROL_MASK | gdk::ModifierType::ALT_MASK) {
                return glib::Propagation::Proceed;
            }
            let v = &ui.files.photo;
            if ui.stop_slideshow() {
                return glib::Propagation::Stop;
            }
            let middle = (f64::from(v.canvas.width()) / 2.0, f64::from(v.canvas.height()) / 2.0);
            let name = match key {
                gdk::Key::Left | gdk::Key::Page_Up => "before",
                gdk::Key::Right | gdk::Key::Page_Down => "after",
                gdk::Key::Escape if ui.window.is_fullscreen() => "fullscreen",
                gdk::Key::Escape => "close",
                gdk::Key::Delete => "trash",
                gdk::Key::F5 => "slideshow",
                gdk::Key::F11 | gdk::Key::f => "fullscreen",
                gdk::Key::r => "turn",
                gdk::Key::e => "edit",
                gdk::Key::s => "favorite",
                gdk::Key::F10 | gdk::Key::Menu => { v.more.popup(); return glib::Propagation::Stop }
                gdk::Key::plus | gdk::Key::equal | gdk::Key::KP_Add => { v.canvas.closer(1.4, middle); return glib::Propagation::Stop }
                gdk::Key::minus | gdk::Key::KP_Subtract => { v.canvas.closer(1.0 / 1.4, middle); return glib::Propagation::Stop }
                gdk::Key::_0 => { v.canvas.whole(); return glib::Propagation::Stop }
                _ => return glib::Propagation::Proceed,
            };
            let _ = v.all.activate_action(&format!("photo.{name}"), None);
            glib::Propagation::Stop
        });
        v.all.add_controller(press);

        // Closer with the wheel, two fingers or a double click; dragging moves it, or goes to the next one.
        let c = &v.canvas;
        let place = Rc::new(Cell::new((0.0, 0.0)));
        let motion = gtk::EventControllerMotion::new();
        let p = place.clone();
        let ui = Rc::downgrade(self);
        motion.connect_motion(move |_, x, y| {
            let was = p.replace((x, y));
            // Moving the mouse brings the pointer and bars back in a slideshow.
            if (was.0 - x).abs() + (was.1 - y).abs() > 8.0 {
                // Not at its start: when the bars go, a mouse that lies still is somewhere else in the photo.
                if let Some(ui) = ui.upgrade().filter(|ui| ui.files.photo.since.get().elapsed() > Duration::from_millis(1200)) { ui.stop_slideshow(); }
            }
        });
        c.add_controller(motion);
        let wheel = gtk::EventControllerScroll::new(gtk::EventControllerScrollFlags::VERTICAL);
        let (w, p) = (c.downgrade(), place.clone());
        wheel.connect_scroll(move |_, _, dy| {
            if let Some(c) = w.upgrade() { c.closer(1.15f64.powf(-dy), p.get()) }
            glib::Propagation::Stop
        });
        c.add_controller(wheel);
        let pinch = gtk::GestureZoom::new();
        let (w, before) = (c.downgrade(), Cell::new(1.0));
        pinch.connect_scale_changed(move |g, scale| if let (Some(c), Some(at)) = (w.upgrade(), g.bounding_box_center()) {
            let was = if scale == 1.0 { 1.0 } else { before.get() };
            before.set(scale);
            c.closer(scale / was, at);
        });
        c.add_controller(pinch);
        let twice = gtk::GestureClick::new();
        let w = c.downgrade();
        twice.connect_pressed(move |_, n, x, y| if let Some(c) = w.upgrade() {
            c.grab_focus();
            if n == 2 {
                if c.imp().zoom.get() > 1.0 { c.whole() } else { c.closer(2.5, (x, y)) }
            }
        });
        c.add_controller(twice);
        let drag = gtk::GestureDrag::new();
        let from = Rc::new(Cell::new((0.0, 0.0)));
        let (w, f) = (c.downgrade(), from.clone());
        drag.connect_drag_begin(move |_, _, _| if let Some(c) = w.upgrade() { f.set(c.imp().moved.get()) });
        let (w, f) = (c.downgrade(), from.clone());
        drag.connect_drag_update(move |_, dx, dy| if let Some(c) = w.upgrade() {
            if c.imp().zoom.get() > 1.0 { c.move_to((f.get().0 + dx, f.get().1 + dy)) }
        });
        let ui = Rc::downgrade(self);
        drag.connect_drag_end(move |_, dx, dy| if let Some(ui) = ui.upgrade() {
            if ui.files.photo.canvas.imp().zoom.get() <= 1.0 && dx.abs() > 70.0 && dx.abs() > 2.0 * dy.abs() { ui.next_photo(if dx < 0.0 { 1 } else { -1 }) }
        });
        c.add_controller(drag);
        self.connect_desk();
    }

    /// With the others from where it was opened to go on to.
    pub(super) fn open_photo(self: &Rc<Self>, e: &Shared) {
        let f = &self.files;
        self.open_photos(e, f.around());
    }
    pub(super) fn open_photos(self: &Rc<Self>, e: &Shared, all: Vec<Shared>) {
        let v = &self.files.photo;
        let mut list: Vec<Shared> = all.into_iter().filter(|x| !x.is_folder && x.is_photo() && x.complete).collect();
        if !list.iter().any(|x| x.id == e.id) {
            list = vec![e.clone()];
        }
        v.at.set(list.iter().position(|x| x.id == e.id).unwrap_or(0));
        *v.list.borrow_mut() = list;
        v.canvas.show(None, 0);
        // It grows out of its place among the others.
        let f = &self.files;
        f.flight.land();
        let focus = gtk::prelude::GtkWindowExt::focus(&self.window);
        let from = items::place(e, focus.as_ref()).and_then(|w| flight::place_in(&w, &f.over)).zip(items::seen(e)).filter(|_| self.showing_files());
        // As it was drawn last: a change now would leave nothing to show.
        let from = from.map(|(r, t)| (r, t, flight::picture_of(&f.over)));
        // The page fades in under the picture: without a fade GTK stops drawing the window here.
        self.files.over.set_visible_child_name("photo");
        self.show_photo();
        v.canvas.grab_focus();
        if let Some((r, t, under)) = from {
            v.canvas.imp().away.set(true);
            let (canvas, over, size, landed) = (v.canvas.clone(), f.over.clone(), (t.width(), t.height()), v.canvas.clone());
            f.flight.go(flight::Under::Picture(under), flight::Melts::No, t, r, (12.0, 0.0), move || canvas.place_of(size, &over), move || { landed.imp().away.set(false); landed.queue_draw() });
        }
    }
    pub(super) fn close_photo(self: &Rc<Self>) {
        let v = &self.files.photo;
        self.stop_slideshow();
        self.stop_loading();
        let f = &self.files;
        f.flight.land();
        // It goes back into its place, if that's on screen. From a whole screen everything moves already.
        let whole = v.canvas.imp().turn.get() == 0 && v.canvas.imp().zoom.get() <= 1.0;
        let back = v.now().filter(|_| !self.window.is_fullscreen()).and_then(|e| {
            let t = v.canvas.imp().picture.borrow().clone().filter(|_| whole).or_else(|| items::seen(&e))?;
            let r = v.canvas.place_of((t.width(), t.height()), &f.over)?;
            Some((e, t, r))
        });
        self.window.set_fullscreened(false);
        self.files.over.set_visible_child_name("files");
        v.list.take();
        self.title();
        self.focus_files();
        if let Some((e, t, r)) = back {
            let focus = gtk::prelude::GtkWindowExt::focus(&self.window);
            let Some(w) = items::place(&e, focus.as_ref()).filter(|w| flight::place_in(w, &f.over).is_some()) else { return };
            w.set_opacity(0.0);
            // It's in the air: the page it left fades without it.
            v.canvas.imp().away.set(true);
            v.canvas.queue_draw();
            let (over, place, canvas) = (f.over.clone(), w.clone(), v.canvas.clone());
            f.flight.go(flight::Under::Black, flight::Melts::No, t, r, (0.0, 12.0), move || flight::place_in(&place, &over), move || { w.set_opacity(1.0); canvas.imp().away.set(false) });
        }
    }
    fn stop_loading(&self) {
        let v = &self.files.photo;
        v.turn.set(v.turn.get() + 1);
        if let Some(op) = v.job.take() {
            glib::spawn_future_local(ask(json!({ "call": "cancel", "op": op })));
        }
    }

    fn next_photo(self: &Rc<Self>, by: i64) {
        let v = &self.files.photo;
        let to = v.at.get() as i64 + by;
        if to >= 0 && (to as usize) < v.list.borrow().len() {
            v.at.set(to as usize);
            self.show_photo();
        }
    }
    /// What the bar says about the one on screen.
    fn name_photo(&self) {
        let v = &self.files.photo;
        let Some(e) = v.now() else { return };
        let n = v.list.borrow().len();
        v.title.set_title(&e.name);
        v.title.set_subtitle(&if n > 1 { format!("{} of {n}", v.at.get() + 1) } else { String::new() });
        self.window.set_title(Some(&e.name));
        v.star.set_icon_name(if e.favorite { "starred-symbolic" } else { "non-starred-symbolic" });
        v.star.set_tooltip_text(Some(if e.favorite { "Remove from favorites (S)" } else { "Add to favorites (S)" }));
        v.more.set_menu_model(Some(&photo_menu(Some(&e))));
        for name in ["favorite", "turn", "tags", "details", "trash"] {
            if let Some(a) = v.acts.lookup_action(name).and_downcast::<gio::SimpleAction>() { a.set_enabled(!e.chat) }
        }
        for name in ["edit", "move"] {
            if let Some(a) = v.acts.lookup_action(name).and_downcast::<gio::SimpleAction>() { a.set_enabled(!e.vault && !e.chat) }
        }
        let quiet = v.showing.get();
        v.before.set_visible(n > 1 && !quiet);
        v.after.set_visible(n > 1 && !quiet);
        v.before.set_sensitive(v.at.get() > 0);
        v.after.set_sensitive(v.at.get() + 1 < n);
        v.canvas.update_property(&[gtk::accessible::Property::Label(&e.name)]);
    }
    fn show_photo(self: &Rc<Self>) {
        let v = &self.files.photo;
        let Some(e) = v.now() else { return self.close_photo() };
        self.stop_loading();
        let turn = v.turn.get();
        let op = format!("photo{turn}");
        *v.job.borrow_mut() = Some(op.clone());
        self.name_photo();
        v.sorry.set_visible(false);
        v.wait.set_visible(!v.showing.get());
        // The small one at once, the whole one as soon as it's there. In a slideshow the one before stays till then.
        if !v.showing.get() {
            v.canvas.whole();
            // It's turned already.
            v.canvas.show(items::seen(&e), 0);
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "open", "key": e.id, "op": op })).await;
            let picture = match &r { Ok(a) => read(text(a, "path")).await, Err(_) => None };
            let v = &ui.files.photo;
            if v.turn.get() != turn {
                return;
            }
            v.job.take();
            v.wait.set_visible(false);
            let seen = picture.is_some();
            // In a slideshow the one before is still there: the words are about this one.
            if !seen && v.showing.get() {
                v.canvas.whole();
                v.canvas.show(items::seen(&e), 0);
            }
            match (picture, r) {
                (Some(t), _) => {
                    if v.showing.get() {
                        ui.fade_from_last();
                    }
                    v.canvas.whole();
                    // Turned while it was on its way.
                    v.canvas.show(Some(t), v.now().map_or(0, |e| e.turn));
                }
                (None, Err(p)) if p.signed_out => ui.trouble(p),
                (None, Err(p)) => { v.sorry.set_label(&p.text); v.sorry.set_visible(true) }
                (None, Ok(_)) => { v.sorry.set_label("This photo's format can't be shown here. Try “Open in another app”."); v.sorry.set_visible(true) }
            }
            // The next one is there before it's asked for.
            let next = v.list.borrow().get(v.at.get() + 1).cloned();
            if let Some(n) = next.filter(|_| seen) {
                let op = format!("photo{turn}");
                *v.job.borrow_mut() = Some(op.clone());
                let _ = ask(json!({ "call": "open", "key": n.id, "op": op })).await;
                if ui.files.photo.turn.get() == turn {
                    ui.files.photo.job.take();
                }
            }
        });
    }
    /// After a change: renamed, turned or edited ones stay, ones that are gone go.
    pub(super) fn follow_photos(self: &Rc<Self>) {
        let v = &self.files.photo;
        if v.list.borrow().is_empty() {
            return;
        }
        let (ui, turn) = (self.clone(), v.turn.get());
        let keys: Vec<String> = v.list.borrow().iter().map(|e| e.id.clone()).collect();
        glib::spawn_future_local(async move {
            let Ok(a) = ask(json!({ "call": "look", "keys": keys })).await else { return };
            let v = &ui.files.photo;
            let Some(was) = v.now() else { return };
            let list: Vec<Shared> = a.as_array().map(|l| l.iter().map(Entry::file).collect()).unwrap_or_default();
            let there = list.iter().position(|e| e.id == was.id);
            v.at.set(there.unwrap_or(v.at.get().min(list.len().saturating_sub(1))));
            *v.list.borrow_mut() = list;
            if there.is_none() || v.turn.get() != turn && v.canvas.imp().picture.borrow().is_none() {
                return ui.show_photo();
            }
            ui.name_photo();
            if let Some(e) = v.now().filter(|e| e.turn != v.canvas.imp().turn.get() && !v.wait.is_visible() && v.turns.get() == 0) {
                v.canvas.whole();
                let t = v.canvas.imp().picture.borrow().clone();
                v.canvas.show(t, e.turn);
            }
        });
    }
    fn turn_photo(self: &Rc<Self>, e: &Shared, by: i64) {
        let v = &self.files.photo;
        // On screen at once, if the photo itself is there already.
        if !v.wait.is_visible() {
            v.canvas.whole();
            let (t, turn) = (v.canvas.imp().picture.borrow().clone(), v.canvas.imp().turn.get());
            v.canvas.show(t, (turn + by).rem_euclid(360));
        }
        v.turns.set(v.turns.get() + 1);
        let (ui, request) = (self.clone(), json!({ "call": "turn", "keys": [e.id], "by": by }));
        glib::spawn_future_local(async move {
            let r = ask(request).await;
            let v = &ui.files.photo;
            v.turns.set(v.turns.get() - 1);
            if let Err(p) = r {
                ui.trouble(p);
            }
            if v.turns.get() == 0 {
                ui.show(false);
                ui.follow_photos();
            }
        });
    }

    /// On the first page: this day in earlier years, a card for each.
    pub(super) fn show_memories(self: &Rc<Self>, found: &Value) {
        let years = found["years"].as_array().cloned().unwrap_or_default();
        if years.is_empty() {
            return;
        }
        let home = &self.files.home;
        home.append(&heading(&text(found, "title")));
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
        for y in &years {
            let files: Vec<Shared> = y["files"].as_array().map(|l| l.iter().map(Entry::file).collect()).unwrap_or_default();
            let Some(cover) = files.iter().find(|e| e.is_photo()).or(files.first()).cloned() else { continue };
            let preview = items::Preview::new(230, 140, 44);
            preview.set(&cover);
            let words = gtk::Box::builder().orientation(gtk::Orientation::Vertical).valign(gtk::Align::End).css_classes(["memory"]).build();
            let date = glib::DateTime::from_unix_local(y["date"].as_i64().unwrap_or(0) / 1000).and_then(|d| d.format("%e %B %Y")).unwrap_or_default();
            let about = format!("{} · {}", date.trim(), count(files.len() as u64));
            for (t, c) in [(text(y, "title"), "heading"), (about.clone(), "caption")] {
                words.append(&gtk::Label::builder().label(t).xalign(0.0).ellipsize(gtk::pango::EllipsizeMode::End).css_classes([c]).build());
            }
            preview.all.add_overlay(&words);
            let b = gtk::Button::builder().child(&preview.all).css_classes(["flat", "bare"]).build();
            b.update_property(&[gtk::accessible::Property::Label(&format!("{}, {about}", text(y, "title")))]);
            let ui = Rc::downgrade(self);
            b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                if cover.is_photo() { ui.open_photos(&cover, files.clone()) } else { ui.open(&cover) }
            });
            row.append(&b);
        }
        home.append(&gtk::ScrolledWindow::builder().vscrollbar_policy(gtk::PolicyType::Never).child(&row).build());
    }

    // ---- slideshow -----------------------------------------------------------------------------

    pub(super) fn slideshow(self: &Rc<Self>) {
        let v = &self.files.photo;
        if self.stop_slideshow() || v.list.borrow().len() < 2 {
            return;
        }
        v.showing.set(true);
        v.since.set(std::time::Instant::now());
        v.all.set_reveal_top_bars(false);
        self.window.fullscreen();
        v.canvas.set_cursor_from_name(Some("none"));
        v.canvas.whole();
        self.name_photo();
        let (ui, turn) = (self.clone(), v.show.get());
        glib::spawn_future_local(async move {
            loop {
                glib::timeout_future(Duration::from_secs(4)).await;
                let v = &ui.files.photo;
                if v.show.get() != turn {
                    return;
                }
                // One that takes longer to arrive is waited for.
                if !v.wait.is_visible() {
                    let n = v.list.borrow().len();
                    v.at.set((v.at.get() + 1) % n.max(1));
                    ui.show_photo();
                }
            }
        });
    }
    fn fade_from_last(&self) {
        let c = &self.files.photo.canvas;
        let i = c.imp();
        *i.before.borrow_mut() = i.picture.borrow().clone().map(|t| (t, i.turn.get()));
        i.fade.set(1.0);
        let w = c.downgrade();
        let to = adw::CallbackAnimationTarget::new(move |x| if let Some(c) = w.upgrade() {
            c.imp().fade.set(x);
            if x <= 0.0 {
                c.imp().before.take();
            }
            c.queue_draw();
        });
        adw::TimedAnimation::builder().widget(c).value_from(1.0).value_to(0.0).duration(600).target(&to).build().play();
    }
    /// Whether there was one.
    fn stop_slideshow(&self) -> bool {
        let v = &self.files.photo;
        if !v.showing.replace(false) {
            return false;
        }
        v.show.set(v.show.get() + 1);
        v.all.set_reveal_top_bars(true);
        v.canvas.set_cursor(None);
        self.window.unfullscreen();
        self.name_photo();
        true
    }
}

// ---- editing -----------------------------------------------------------------------------------

const RATIOS: [(&str, f64); 6] = [("Free", 0.0), ("Original", -1.0), ("Square", 1.0), ("4:3", 4.0 / 3.0), ("3:4", 0.75), ("16:9", 16.0 / 9.0)];

pub struct Desk {
    pub all: adw::ToolbarView,
    canvas: Canvas,
    title: adw::WindowTitle,
    save: gtk::Button,
    cancel: gtk::Button,
    reset: gtk::Button,
    tools: gtk::Box,
    wait: gtk::Spinner,
    ratios: Vec<gtk::ToggleButton>,
    /// Straighten, light, contrast, colour.
    sliders: [gtk::Scale; 4],
    crop_page: gtk::ToggleButton,
    photo: RefCell<Option<Shared>>,
    turn: Cell<i64>,
    crop: Cell<Crop>,
    ratio: Cell<f64>,
    /// Being drawn now, and whether something changed since that was asked for.
    drawing: Cell<bool>,
    again: Cell<bool>,
    setting: Cell<bool>,
}
impl Desk {
    fn new() -> Desk {
        let canvas = Canvas::new();
        canvas.imp().crop.set(Some(WHOLE));
        canvas.set_focusable(false);
        let title = adw::WindowTitle::new("", "");
        let bar = adw::HeaderBar::builder().title_widget(&title).show_start_title_buttons(false).show_end_title_buttons(false).build();
        let cancel = gtk::Button::with_label("Cancel");
        let save = gtk::Button::builder().label("Save").css_classes(["suggested-action"]).build();
        let reset = gtk::Button::with_label("Reset");
        bar.pack_start(&cancel);
        bar.pack_end(&save);
        bar.pack_end(&reset);

        let row = gtk::Box::builder().halign(gtk::Align::Center).css_classes(["linked"]).build();
        let mut ratios: Vec<gtk::ToggleButton> = vec![];
        for (words, _) in RATIOS {
            let b = gtk::ToggleButton::builder().label(words).build();
            b.set_group(ratios.first());
            row.append(&b);
            ratios.push(b);
        }
        let slider = |most: f64, step: f64| {
            let s = gtk::Scale::with_range(gtk::Orientation::Horizontal, -most, most, step);
            s.set_hexpand(true);
            s.set_draw_value(true);
            s.set_value_pos(gtk::PositionType::Right);
            s.set_has_origin(false);
            s
        };
        let sliders = [slider(45.0, 0.5), slider(100.0, 1.0), slider(100.0, 1.0), slider(100.0, 1.0)];
        sliders[0].set_format_value_func(|_, v| format!("{v:.1}°"));
        let line = |words: &str, s: &gtk::Scale| {
            let b = gtk::Box::builder().spacing(12).build();
            b.append(&gtk::Label::builder().label(words).xalign(0.0).width_chars(10).build());
            b.append(s);
            s.update_property(&[gtk::accessible::Property::Label(words)]);
            b
        };
        let column = || gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(6).valign(gtk::Align::End).build();
        let (crop, adjust) = (column(), column());
        crop.append(&row);
        let straight = line("Straighten", &sliders[0]);
        straight.prepend(&gtk::Button::builder().icon_name("object-rotate-left-symbolic").tooltip_text("Turn left").action_name("edit.turn").css_classes(["flat"]).build());
        crop.append(&straight);
        for (words, s) in ["Light", "Contrast", "Colour"].iter().zip(&sliders[1..]) {
            adjust.append(&line(words, s));
        }
        let pages = gtk::Stack::builder().vhomogeneous(true).build();
        pages.add_named(&crop, Some("crop"));
        pages.add_named(&adjust, Some("adjust"));
        let crop_page = gtk::ToggleButton::builder().label("Crop").active(true).build();
        let adjust_page = gtk::ToggleButton::builder().label("Adjust").group(&crop_page).build();
        let which = gtk::Box::builder().halign(gtk::Align::Center).css_classes(["linked"]).build();
        which.append(&crop_page);
        which.append(&adjust_page);
        let (p, c) = (pages.clone(), canvas.clone());
        crop_page.connect_toggled(move |b| {
            p.set_visible_child_name(if b.is_active() { "crop" } else { "adjust" });
            c.queue_draw();
        });
        let tools = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(10).margin_start(18).margin_end(18).margin_top(12).margin_bottom(12).build();
        tools.append(&pages);
        tools.append(&which);
        tools.append(&gtk::Label::builder().label("The photo as it is now stays under Details → Earlier versions.").css_classes(["caption", "dim-label"]).build());
        let wait = spinner();
        let over = gtk::Overlay::builder().child(&canvas).build();
        over.add_overlay(&wait);
        let all = adw::ToolbarView::builder().content(&over).build();
        all.add_top_bar(&bar);
        all.add_bottom_bar(&adw::Clamp::builder().maximum_size(640).child(&tools).build());
        Desk { all, canvas, title, save, cancel, reset, tools, wait, ratios, sliders, crop_page, photo: RefCell::default(), turn: Cell::new(0), crop: Cell::new(WHOLE), ratio: Cell::new(0.0), drawing: Cell::new(false), again: Cell::new(false), setting: Cell::new(false) }
    }
    fn edit(&self) -> Value {
        let c = self.crop.get();
        let [straighten, light, contrast, colour] = [0, 1, 2, 3].map(|i| self.sliders[i].value());
        json!({ "turn": self.turn.get(), "straighten": straighten, "crop": { "x": c[0], "y": c[1], "w": c[2], "h": c[3] }, "light": light, "contrast": contrast, "colour": colour })
    }
    fn changed(&self) -> bool {
        self.turn.get() != self.photo.borrow().as_ref().map_or(0, |e| e.turn) || self.crop.get() != WHOLE || self.sliders.iter().any(|s| s.value() != 0.0)
    }
    /// The turned picture's width divided by its height.
    fn shape(&self) -> f64 {
        self.canvas.size_of_picture().map_or(1.0, |(w, h)| w / h)
    }
    fn crop_step(&self, from: Option<Crop>, grip: &str, dx: f64, dy: f64, shape: f64) {
        let ratio = match self.ratio.get() { r if r < 0.0 => Some(shape), r if r > 0.0 => Some(r), _ => None };
        let from = from.map(|c| json!({ "x": c[0], "y": c[1], "w": c[2], "h": c[3] }));
        if let Ok(c) = crate::engine::now(json!({ "call": "crop", "shape": shape, "ratio": ratio, "from": from, "grip": grip, "dx": dx, "dy": dy })) {
            let c = ["x", "y", "w", "h"].map(|k| c[k].as_f64().unwrap_or(0.0));
            self.crop.set(c);
            self.canvas.imp().crop.set(Some(c));
            self.canvas.queue_draw();
            self.reset.set_sensitive(self.changed());
        }
    }
    fn clear(&self) {
        self.setting.set(true);
        for s in &self.sliders {
            s.set_value(0.0);
        }
        self.turn.set(self.photo.borrow().as_ref().map_or(0, |e| e.turn));
        self.ratio.set(0.0);
        self.ratios[0].set_active(true);
        self.crop.set(WHOLE);
        self.canvas.imp().crop.set(Some(WHOLE));
        self.setting.set(false);
    }
    fn busy(&self, on: bool) {
        self.wait.set_visible(on);
        for w in [self.save.upcast_ref::<gtk::Widget>(), self.reset.upcast_ref(), self.tools.upcast_ref(), self.canvas.upcast_ref()] {
            w.set_sensitive(!on);
        }
    }
}

impl Ui {
    fn connect_desk(self: &Rc<Self>) {
        let d = &self.files.photo.desk;
        let group = gio::SimpleActionGroup::new();
        let turn = gio::SimpleAction::new("turn", None);
        let ui = Rc::downgrade(self);
        turn.connect_activate(move |_, _| if let Some(ui) = ui.upgrade() {
            let d = &ui.files.photo.desk;
            let shape = 1.0 / d.shape();
            d.turn.set((d.turn.get() + 270) % 360);
            d.crop_step(None, "inside", 0.0, 0.0, shape);
            ui.draw_edit();
        });
        group.add_action(&turn);
        d.all.insert_action_group("edit", Some(&group));
        self.on(&d.cancel, |ui| ui.leave_desk());
        self.on(&d.reset, |ui| { ui.files.photo.desk.clear(); ui.draw_edit() });
        self.on(&d.save, |ui| ui.save_edit());
        for s in &d.sliders {
            let ui = Rc::downgrade(self);
            s.connect_value_changed(move |_| if let Some(ui) = ui.upgrade() { if !ui.files.photo.desk.setting.get() { ui.draw_edit() } });
        }
        for (b, (_, r)) in d.ratios.iter().zip(RATIOS) {
            let ui = Rc::downgrade(self);
            b.connect_toggled(move |b| if let Some(ui) = ui.upgrade() {
                let d = &ui.files.photo.desk;
                if b.is_active() && !d.setting.get() {
                    d.ratio.set(r);
                    d.crop_step(None, "inside", 0.0, 0.0, d.shape());
                }
            });
        }
        let press = gtk::EventControllerKey::new();
        let ui = Rc::downgrade(self);
        press.connect_key_pressed(move |_, key, _, _| match ui.upgrade() {
            Some(ui) if key == gdk::Key::Escape => { ui.leave_desk(); glib::Propagation::Stop }
            _ => glib::Propagation::Proceed,
        });
        d.all.add_controller(press);
        // A corner is caught from a little around it; anywhere else inside moves the box.
        let drag = gtk::GestureDrag::new();
        let from: Rc<RefCell<Option<(Crop, &'static str)>>> = Rc::default();
        let (ui, f) = (Rc::downgrade(self), from.clone());
        drag.connect_drag_begin(move |_, x, y| {
            f.take();
            let Some(ui) = ui.upgrade() else { return };
            let d = &ui.files.photo.desk;
            let Some(b) = d.canvas.bounds_of_picture().filter(|_| d.crop_page.is_active()) else { return };
            let c = d.crop.get();
            let (l, t, r, m) = (b.0 + c[0] * b.2, b.1 + c[1] * b.3, b.0 + (c[0] + c[2]) * b.2, b.1 + (c[1] + c[3]) * b.3);
            let near = [(l, t, "topLeft"), (r, t, "topRight"), (l, m, "bottomLeft"), (r, m, "bottomRight")].into_iter().map(|(cx, cy, g)| ((cx - x).hypot(cy - y), g)).min_by(|a, b| a.0.total_cmp(&b.0));
            *f.borrow_mut() = match near {
                Some((away, grip)) if away < 32.0 => Some((c, grip)),
                _ if x > l && x < r && y > t && y < m => Some((c, "inside")),
                _ => None,
            };
        });
        let ui = Rc::downgrade(self);
        drag.connect_drag_update(move |_, dx, dy| {
            let (Some(ui), Some((c, grip))) = (ui.upgrade(), *from.borrow()) else { return };
            let d = &ui.files.photo.desk;
            if let Some(b) = d.canvas.bounds_of_picture() { d.crop_step(Some(c), grip, dx / b.2, dy / b.3, d.shape()) }
        });
        d.canvas.add_controller(drag);
    }

    fn edit_photo(self: &Rc<Self>, e: &Shared) {
        let d = &self.files.photo.desk;
        *d.photo.borrow_mut() = Some(e.clone());
        d.clear();
        d.crop_page.set_active(true);
        d.title.set_title(&e.name);
        d.canvas.show(items::seen(e), 0);
        d.busy(true);
        self.files.over.set_visible_child_name("edit");
        self.window.set_title(Some(&format!("Edit {}", e.name)));
        d.cancel.grab_focus();
        self.draw_edit();
    }
    fn leave_desk(self: &Rc<Self>) {
        let d = &self.files.photo.desk;
        if !d.cancel.is_sensitive() {
            return;
        }
        d.photo.take();
        d.canvas.show(None, 0);
        self.files.over.set_visible_child_name("photo");
        self.name_photo();
        self.files.photo.canvas.grab_focus();
    }
    /// The engine draws it. While it does, only the last change is remembered, so it never falls behind.
    fn draw_edit(self: &Rc<Self>) {
        let d = &self.files.photo.desk;
        d.reset.set_sensitive(d.changed());
        d.again.set(true);
        if d.drawing.replace(true) {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let d = &ui.files.photo.desk;
            while d.again.replace(false) {
                let Some(e) = d.photo.borrow().clone() else { break };
                let r = ask(json!({ "call": "preview", "key": e.id, "edit": d.edit() })).await;
                let r = match r { Ok(a) => Ok(read(text(&a, "path")).await), Err(p) => Err(p) };
                if !d.photo.borrow().as_ref().is_some_and(|x| x.id == e.id) {
                    continue;
                }
                match r {
                    Ok(Some(t)) => d.canvas.show(Some(t), 0),
                    Ok(None) => {}
                    Err(p) => {
                        d.again.set(false);
                        ui.leave_desk();
                        ui.trouble(p);
                    }
                }
                if d.wait.is_visible() && d.cancel.is_sensitive() {
                    d.busy(false);
                    d.reset.set_sensitive(d.changed());
                }
            }
            d.drawing.set(false);
        });
    }
    fn save_edit(self: &Rc<Self>) {
        let d = &self.files.photo.desk;
        let Some(e) = d.photo.borrow().clone() else { return };
        if !d.changed() {
            return self.leave_desk();
        }
        d.busy(true);
        d.cancel.set_sensitive(false);
        let (ui, edit, job) = (self.clone(), d.edit(), Job::new(&self.files, &format!("Saving {}", e.name)));
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "saveEdit", "key": e.id, "edit": edit, "op": job.op })).await;
            job.done(&ui.files);
            let v = &ui.files.photo;
            v.desk.busy(false);
            v.desk.cancel.set_sensitive(true);
            match r {
                Ok(a) => {
                    // The new one takes its place among the others.
                    if let Ok(l) = ask(json!({ "call": "look", "keys": [text(&a, "key")] })).await {
                        if let (Some(new), Some(old)) = (l.get(0).map(Entry::file), v.list.borrow_mut().iter_mut().find(|x| x.id == e.id)) {
                            *old = new;
                        }
                    }
                    ui.leave_desk();
                    ui.show_photo();
                    ui.files.toast("Saved. The one before is under Details.");
                    ui.show(false);
                }
                // What was changed stays on the desk to try again.
                Err(p) => ui.trouble(p),
            }
        });
    }
}

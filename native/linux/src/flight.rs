//! A picture on its way between its place among the others and a page of its own, over both. What was there before fades meanwhile.
use adw::prelude::*;
use adw::subclass::prelude::*;
use gtk::{gdk, glib, graphene, gsk};
use std::cell::{Cell, RefCell};

/// What's fading under it.
pub enum Under { Nothing, Black, Picture(gdk::Paintable) }
/// Whether it stays itself, or turns into what's there already, or comes out of it.
#[derive(Clone, Copy, PartialEq)]
pub enum Melts { No, Into, OutOf }
type Where = Box<dyn Fn() -> Option<graphene::Rect>>;
struct Going {
    under: Under,
    melts: Melts,
    picture: gdk::Texture,
    from: graphene::Rect,
    to: Where,
    /// Where that was last: what it goes to may be gone meanwhile.
    last: Cell<Option<graphene::Rect>>,
    /// How round the corners are at each end.
    round: (f32, f32),
}

mod imp {
    use super::*;
    #[derive(Default)]
    pub struct Flight {
        pub(super) going: RefCell<Option<Going>>,
        pub part: Cell<f64>,
        pub turn: Cell<u64>,
        pub moves: RefCell<Option<adw::TimedAnimation>>,
        pub then: RefCell<Option<Box<dyn FnOnce()>>>,
    }
    #[glib::object_subclass]
    impl ObjectSubclass for Flight {
        const NAME: &'static str = "NimbusFlight";
        type Type = super::Flight;
        type ParentType = gtk::Widget;
    }
    impl ObjectImpl for Flight {}
    impl WidgetImpl for Flight {
        fn snapshot(&self, s: &gtk::Snapshot) {
            let going = self.going.borrow();
            let Some(g) = &*going else { return };
            let (w, h, part) = (f64::from(self.obj().width()), f64::from(self.obj().height()), self.part.get());
            s.push_opacity((1.0 - part * 1.4).max(0.0));
            match &g.under {
                Under::Nothing => (),
                Under::Black => s.append_color(&gdk::RGBA::BLACK, &graphene::Rect::new(0.0, 0.0, w as f32, h as f32)),
                Under::Picture(u) => u.snapshot(s, w, h),
            }
            s.pop();
            // Not laid out yet: it's still where it was.
            if let Some(r) = (g.to)() { g.last.set(Some(r)) }
            let to = g.last.get().unwrap_or(g.from);
            let r = g.from.interpolate(&to, part);
            let round = g.round.0 + (g.round.1 - g.round.0) * part as f32;
            let (tw, th) = (g.picture.width() as f32, g.picture.height() as f32);
            let k = (r.width() / tw).max(r.height() / th);
            s.push_opacity(match g.melts { Melts::No => 1.0, Melts::Into => ((1.0 - part) / 0.45).min(1.0), Melts::OutOf => (part / 0.6).min(1.0) });
            s.push_rounded_clip(&gsk::RoundedRect::from_rect(r, round));
            // What doesn't fit its shape is cut off, less and less.
            let all = graphene::Rect::new(r.x() + (r.width() - tw * k) / 2.0, r.y() + (r.height() - th * k) / 2.0, tw * k, th * k);
            s.append_scaled_texture(&g.picture, gsk::ScalingFilter::Linear, &all);
            s.pop();
            s.pop();
        }
    }
}
glib::wrapper! {
    pub struct Flight(ObjectSubclass<imp::Flight>) @extends gtk::Widget, @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}
impl Flight {
    pub fn new() -> Flight {
        glib::Object::builder().property("can-target", false).property("can-focus", false).property("visible", false).build()
    }
    /// `then` runs when it's there, also when something else comes in between.
    pub fn go(&self, under: Under, melts: Melts, picture: gdk::Texture, from: graphene::Rect, round: (f32, f32), to: impl Fn() -> Option<graphene::Rect> + 'static, then: impl FnOnce() + 'static) {
        self.land();
        let i = self.imp();
        let turn = i.turn.get() + 1;
        i.turn.set(turn);
        i.going.replace(Some(Going { under, melts, picture, from, to: Box::new(to), last: Cell::new(None), round }));
        i.then.replace(Some(Box::new(then)));
        i.part.set(0.0);
        self.set_visible(true);
        let me = self.downgrade();
        let target = adw::CallbackAnimationTarget::new(move |p| if let Some(f) = me.upgrade() { f.imp().part.set(p); f.queue_draw() });
        let a = adw::TimedAnimation::builder().widget(self).value_from(0.0).value_to(1.0).duration(340).easing(adw::Easing::EaseOutQuart).target(&target).build();
        let me = self.downgrade();
        // After this frame: what goes in the middle of one can leave the window without a next one.
        a.connect_done(move |_| {
            let me = me.clone();
            glib::idle_add_local_once(move || if let Some(f) = me.upgrade().filter(|f| f.imp().turn.get() == turn) { f.land() });
        });
        i.moves.replace(Some(a.clone()));
        a.play();
    }
    /// It's there at once.
    pub fn land(&self) {
        let i = self.imp();
        i.turn.set(i.turn.get() + 1);
        if let Some(a) = i.moves.take() { a.pause() }
        i.going.take();
        self.set_visible(false);
        let then = i.then.take();
        if let Some(then) = then { then() }
    }
}

/// How a widget looks now.
pub fn picture_of(w: &impl IsA<gtk::Widget>) -> gdk::Paintable {
    gtk::WidgetPaintable::new(Some(w)).current_image()
}
/// Where it is in there. None: mostly scrolled away, or not laid out.
pub fn place_in(w: &impl IsA<gtk::Widget>, all: &impl IsA<gtk::Widget>) -> Option<graphene::Rect> {
    let r = w.compute_bounds(all).filter(|r| r.width() > 1.0 && r.height() > 1.0)?;
    if let Some(around) = w.ancestor(gtk::ScrolledWindow::static_type()) {
        let seen = around.compute_bounds(all)?.intersection(&r)?;
        if seen.width() * seen.height() < r.width() * r.height() * 0.6 { return None }
    }
    Some(r)
}

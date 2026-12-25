//! Small answers to what's pressed or pointed at. The system's own switch for animations turns every one of them off.
use adw::prelude::*;
use gtk::glib;
use std::time::Duration;

pub const CSS: &str = "
/* The mark beside the open place slides over from the one before. The place itself has none until it arrives. */
.places > row:selected { background-image: linear-gradient(@accent_bg_color, @accent_bg_color); background-repeat: no-repeat; background-position: 0 50%; background-size: 3px 55%; }
@keyframes hop-up { from { transform: none; } 45% { transform: translateY(-4px); } to { transform: none; } }
.places.sliding > row:selected { background-color: transparent; background-image: none; }
.mark { color: @accent_bg_color; }
.places.sliding > row:selected image { animation: hop-up 280ms ease-out; }
/* A picture that took a moment comes up over what was there. */
.picture > .comes { animation: comes 180ms ease-out; } @keyframes comes { from { opacity: 0; } }
/* Letters roll over, one after the other. */
.roll label { transition: transform 260ms cubic-bezier(.3,.7,.2,1); } .roll .under { transform: translateY(28px); }
button:hover .roll .over, button:focus-visible .roll .over { transform: translateY(-28px); } button:hover .roll .under, button:focus-visible .roll .under { transform: none; }
/* One arrow leaves, the next one comes. */
.relay image { transition: transform 260ms cubic-bezier(.3,.7,.2,1); } .relay .under { transform: translateX(-24px); }
button:hover .relay .over, button:focus-visible .relay .over, row:hover .relay .over, row:focus-visible .relay .over { transform: translateX(24px); }
button:hover .relay .under, button:focus-visible .relay .under, row:hover .relay .under, row:focus-visible .relay .under { transform: none; }
/* A line is drawn around it. */
.traced { background-image: linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color);
  background-repeat: no-repeat; background-position: 0 0, 100% 0, 100% 100%, 0 100%; background-size: 0 2px, 2px 0, 0 2px, 2px 0; transition: background-size 320ms ease-out, background-color 160ms; }
.traced:hover, .traced:focus-visible { background-size: 100% 2px, 2px 100%, 100% 2px, 2px 100%; }
/* A card comes up, a little aslant. */
button.card { transition: transform 170ms ease-out, background-color 160ms, box-shadow 160ms; } button.card:hover, button.card:focus-visible { transform: translateY(-4px) rotate(-1deg) scale(1.03); }
gridview > child { transition: transform 170ms ease-out, background-color 160ms; } gridview > child:hover { transform: translateY(-3px) rotate(-1deg) scale(1.03); }
/* Corners around the line it's at. */
.files > row { background-image: linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color), linear-gradient(@accent_bg_color,@accent_bg_color);
  background-repeat: no-repeat; background-position: 0 0, 0 0, 100% 0, 100% 0, 0 100%, 0 100%, 100% 100%, 100% 100%; background-size: 0 2px, 2px 0, 0 2px, 2px 0, 0 2px, 2px 0, 0 2px, 2px 0; border-radius: 3px; transition: background-size 170ms ease-out, background-color 160ms; }
.files > row:hover, .files > row:focus-visible { background-size: 11px 2px, 2px 11px, 11px 2px, 2px 11px, 11px 2px, 2px 11px, 11px 2px, 2px 11px; }
/* A line drawn under a name, as with a pen. */
.penned { background-image: linear-gradient(@accent_bg_color,@accent_bg_color); background-repeat: no-repeat; background-position: 0 100%; background-size: 0 2px; padding-bottom: 2px; transition: background-size 260ms ease-out; }
button:hover .penned, button:focus-visible .penned, gridview > child:hover .penned { background-size: 100% 2px; }
/* The plus is a cross while what it opened is there. */
.plus image.turns { transition: transform 220ms cubic-bezier(.3,1.4,.5,1); } .plus:hover image.turns, .plus:focus-visible image.turns { transform: rotate(90deg); } .plus.open image.turns { transform: rotate(135deg); }
/* Sent: the bar has become a tick. */
@keyframes sent { from { transform: translateY(12px) scale(.5); opacity: 0; } 65% { transform: translateY(-2px) scale(1.2); opacity: 1; } to { transform: none; opacity: 1; } } .sent { color: @success_color; animation: sent 420ms ease-out; }
/* A box fills from its middle. */
checkbutton:not(.colour) > check { background-image: linear-gradient(@accent_bg_color,@accent_bg_color); background-repeat: no-repeat; background-position: 50% 50%; background-size: 0 0; transition: background-size 180ms ease-out; }
checkbutton:not(.colour) > check:checked { background-color: transparent; background-size: 100% 100%; }
";
/// Each letter a little after the one before.
pub fn after() -> String {
    (0..16).map(|n| format!(".roll .n{n} {{ transition-delay: {}ms; }}\n", n * 16)).collect()
}

/// An icon and words, whose letters roll over when their button is pointed at.
pub fn rolling(icon: &str, words: &str) -> gtk::Box {
    let all = gtk::Box::builder().spacing(6).halign(gtk::Align::Center).build();
    all.append(&gtk::Image::from_icon_name(icon));
    all.append(&roll(words));
    all
}
pub fn roll(words: &str) -> gtk::Box {
    let b = gtk::Box::builder().css_classes(["roll"]).halign(gtk::Align::Center).build();
    for (n, c) in words.chars().enumerate() {
        let one = |class: &str| {
            let l = gtk::Label::builder().label(if c == ' ' { "\u{a0}".to_string() } else { c.to_string() }).css_classes([class.to_string(), format!("n{}", n.min(15))]).build();
            l.set_accessible_role(gtk::AccessibleRole::Presentation);
            l
        };
        let o = gtk::Overlay::builder().child(&one("over")).overflow(gtk::Overflow::Hidden).build();
        o.add_overlay(&one("under"));
        b.append(&o);
    }
    b
}
/// An arrow that leaves and comes again when what it's in is pointed at.
pub fn relay() -> gtk::Overlay {
    let one = |class: &str| gtk::Image::builder().icon_name("go-next-symbolic").css_classes([class]).build();
    let o = gtk::Overlay::builder().child(&one("over")).css_classes(["relay"]).overflow(gtk::Overflow::Hidden).valign(gtk::Align::Center).build();
    o.add_overlay(&one("under"));
    o
}
/// The plus in it turns, and is a cross while a dialog is open that it asked for.
pub fn plus(w: &impl IsA<gtk::Widget>, icon: &gtk::Image) {
    w.add_css_class("plus");
    icon.add_css_class("turns");
}
/// It's been pressed. What it opens may come a moment later; when nothing does, it turns back.
pub fn pressed(w: &gtk::Widget) {
    let Some(window) = w.root().and_downcast::<adw::ApplicationWindow>() else { return };
    let was = window.visible_dialog();
    w.add_css_class("open");
    let w = w.downgrade();
    glib::spawn_future_local(async move {
        glib::timeout_future(Duration::from_millis(400)).await;
        while window.visible_dialog().is_some_and(|d| Some(&d) != was.as_ref()) {
            glib::timeout_future(Duration::from_millis(100)).await;
        }
        if let Some(w) = w.upgrade() { w.remove_css_class("open") }
    });
}
/// The side list, with room over it for the mark on its way from one place to the next.
pub fn sliding(list: &gtk::ListBox) -> gtk::Overlay {
    let all = gtk::Overlay::builder().child(list).build();
    all.add_overlay(&gtk::DrawingArea::builder().can_target(false).css_classes(["mark"]).build());
    all
}
thread_local!(static LAST: std::cell::RefCell<glib::WeakRef<gtk::ListBoxRow>> = std::cell::RefCell::default());
/// Which place is open in the side list: the mark slides over to it.
pub fn hop(list: &gtk::ListBox, to: Option<&gtk::ListBoxRow>) {
    // A click has chosen it already, so where it was is kept here.
    let from = LAST.with_borrow_mut(|l| { let was = l.upgrade(); l.set(to); was }).filter(|r| r.parent().as_ref() == Some(list.upcast_ref()));
    list.select_row(to);
    if from.as_ref() == to { return }
    let (Some(a), Some(b), Some(over)) = (from, to.cloned(), list.next_sibling().and_downcast::<gtk::DrawingArea>()) else { return };
    let (Some(a), Some(z)) = (a.compute_bounds(&over), b.compute_bounds(&over)) else { return };
    if !list.is_mapped() || !adw::is_animations_enabled(list) { return }
    // Not on the place: those are made again when their counts change.
    list.add_css_class("sliding");
    let far = std::rc::Rc::new(std::cell::Cell::new(0.0f64));
    let at = far.clone();
    let (fg, turns) = (list.color(), format!("mark {}", to.map_or(0, |b| b.index())));
    over.set_widget_name(&turns);
    over.set_draw_func(move |w, c, _, _| {
        let mix = |a: f32, z: f32| a as f64 + (z - a) as f64 * at.get();
        let (x, y, wide, high) = (mix(a.x(), z.x()), mix(a.y(), z.y()), mix(a.width(), z.width()), mix(a.height(), z.height()));
        let (r, turn, mark) = (9.0, std::f64::consts::FRAC_PI_2, w.color());
        c.new_sub_path();
        for (n, (x, y)) in [(x + wide - r, y + r), (x + wide - r, y + high - r), (x + r, y + high - r), (x + r, y + r)].into_iter().enumerate() { c.arc(x, y, r, turn * (n as f64 - 1.0), turn * n as f64) }
        c.close_path();
        c.set_source_rgba(fg.red().into(), fg.green().into(), fg.blue().into(), 0.1);
        let _ = c.fill();
        // Longer while it goes.
        let long = high * (0.5 + 0.35 * (at.get() * std::f64::consts::PI).sin());
        c.rectangle(x, y + (high - long) / 2.0, 3.0, long);
        c.set_source_rgba(mark.red().into(), mark.green().into(), mark.blue().into(), 1.0);
        let _ = c.fill();
    });
    let o = over.clone();
    let go = adw::TimedAnimation::builder().widget(&over).value_from(0.0).value_to(1.0).duration(260).easing(adw::Easing::EaseOutCubic).target(&adw::CallbackAnimationTarget::new(move |v| { far.set(v); o.queue_draw() })).build();
    let list = list.clone();
    go.connect_done(move |_| if over.widget_name() == turns { list.remove_css_class("sliding"); over.set_draw_func(|_, _, _, _| ()) });
    go.play();
}
/// How far something is goes on evenly from where it was.
pub fn fill(bar: &gtk::ProgressBar, to: f64) {
    let from = bar.fraction();
    if to < from || to - from < 0.001 { return bar.set_fraction(to) }
    adw::TimedAnimation::builder().widget(bar).value_from(from).value_to(to).duration(190).easing(adw::Easing::Linear).target(&adw::PropertyAnimationTarget::new(bar, "fraction")).build().play();
}

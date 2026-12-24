//! Small answers to what's pressed or pointed at. The system's own switch for animations turns every one of them off.
use adw::prelude::*;
use gtk::glib;
use std::time::Duration;

pub const CSS: &str = "
/* The mark beside the open place hops over from the one before. */
.places > row:selected { background-image: linear-gradient(@accent_bg_color, @accent_bg_color); background-repeat: no-repeat; background-position: 0 50%; background-size: 3px 55%; }
@keyframes hop-on { from { background-position: 0 0; background-size: 3px 0; } 60% { background-size: 3px 85%; } to { background-position: 0 50%; background-size: 3px 55%; } }
@keyframes hop-back { from { background-position: 0 100%; background-size: 3px 0; } 60% { background-size: 3px 85%; } to { background-position: 0 50%; background-size: 3px 55%; } }
@keyframes hop-up { from { transform: none; } 45% { transform: translateY(-4px); } to { transform: none; } }
.places > row.hop-on:selected { animation: hop-on 280ms ease-out; } .places > row.hop-back:selected { animation: hop-back 280ms ease-out; }
.places > row.hop-on:selected image, .places > row.hop-back:selected image { animation: hop-up 280ms ease-out; }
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
/// Which place is open in the side list, and from which side the mark came.
pub fn hop(list: &gtk::ListBox, to: Option<&gtk::ListBoxRow>) {
    let from = list.selected_row();
    if from.as_ref() == to { return }
    if let (Some(a), Some(b)) = (&from, to) {
        for c in ["hop-on", "hop-back"] { b.remove_css_class(c) }
        b.add_css_class(if a.index() < b.index() { "hop-on" } else { "hop-back" });
    }
    list.select_row(to);
}

//! The first page. The logo waits in the middle; then the rest opens under it, which takes the logo to its place.
//! Between the steps only what differs comes and goes. The system's own switch for animations turns all of it off.
use adw::prelude::*;
use gtk::{gdk, glib};

pub const CSS: &str = "
@keyframes arrive { from { opacity: 0; transform: translateY(26px); } to { opacity: 1; transform: none; } }
.arrive { animation: arrive 460ms cubic-bezier(.2,.8,.2,1) both; }
.arrive.after1 { animation-delay: 70ms; } .arrive.after2 { animation-delay: 140ms; } .arrive.after3 { animation-delay: 210ms; }
.enter { animation: arrive 380ms cubic-bezier(.2,.8,.2,1) both; }
@keyframes wait { from { opacity: 0; } to { opacity: .7; } }
/* The words from before are gone when the new ones come. */
@keyframes leaves { from { opacity: 1; } to { opacity: 0; } } .leaves { animation: leaves 110ms ease-out both; }
@keyframes comes { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } } .comes { animation: comes 260ms 100ms cubic-bezier(.2,.8,.2,1) both; }
.folds { transition: opacity 240ms ease-in; } .folds.shut { opacity: 0; transition: opacity 110ms ease-out; }
button.sends { transition: min-width 300ms cubic-bezier(.2,.8,.2,1), padding 300ms cubic-bezier(.2,.8,.2,1); min-width: 84px; } button.sends.busy { transition-delay: 60ms; min-width: 0; padding-left: 9px; padding-right: 9px; }
.goes { opacity: 0; transform: scale(1.05); transition: opacity 130ms ease-out, transform 200ms ease-out; }
.waits { animation: wait 400ms 1200ms ease-out both; }
";
const LONG: u32 = 460;
const SHORT: u32 = 300;

/// Something that opens and closes downwards.
pub struct Fold(pub gtk::Revealer);
impl Fold {
    pub fn new(child: &impl IsA<gtk::Widget>) -> Fold {
        child.add_css_class("folds");
        Fold(gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideDown).transition_duration(SHORT).child(child).build())
    }
    pub fn open(&self, on: bool) {
        self.0.set_reveal_child(on);
        if let Some(c) = self.0.child() {
            if on { c.remove_css_class("shut") } else { c.add_css_class("shut") }
        }
    }
}

/// The page's main button. While something is on its way it's a small round one, in the same place.
pub struct Send {
    pub button: gtk::Button,
    inside: gtk::Stack,
    words: gtk::Label,
    spinner: gtk::Spinner,
}
impl Send {
    pub fn new() -> Send {
        let (words, spinner) = (gtk::Label::new(None), gtk::Spinner::builder().width_request(18).height_request(18).halign(gtk::Align::Center).valign(gtk::Align::Center).build());
        let inside = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).transition_duration(120).hhomogeneous(false).interpolate_size(true).build();
        inside.add_child(&words);
        inside.add_child(&spinner);
        let button = gtk::Button::builder().css_classes(["suggested-action", "pill", "sends"]).halign(gtk::Align::Center).child(&inside).build();
        Send { button, inside, words, spinner }
    }
    pub fn say(&self, words: &str) {
        self.words.set_label(words);
        self.button.update_property(&[gtk::accessible::Property::Label(words)]);
    }
    pub fn busy(&self, on: bool) {
        self.spinner.set_spinning(on);
        if on { self.button.add_css_class("busy") } else { self.button.remove_css_class("busy") }
        self.inside.set_visible_child(if on { self.spinner.upcast_ref::<gtk::Widget>() } else { self.words.upcast_ref() });
        self.button.update_property(&[gtk::accessible::Property::Label(&if on { "One moment…".into() } else { self.words.label() })]);
    }
}

pub struct Welcome {
    pub all: gtk::ScrolledWindow,
    logo: gtk::Image,
    spinner: gtk::Spinner,
    rest: gtk::Revealer,
    words: gtk::Stack,
    parts: Vec<gtk::Widget>,
}
impl Welcome {
    /// `parts` come after the title and what it says.
    pub fn new(logo: Option<gdk::Texture>, parts: &[&gtk::Widget]) -> Welcome {
        let logo = gtk::Image::builder().pixel_size(112).paintable(&logo.unwrap()).halign(gtk::Align::Center).build();
        // Only when it takes long, and over the page, so nothing makes room for it.
        let spinner = gtk::Spinner::builder().width_request(24).height_request(24).halign(gtk::Align::Center).valign(gtk::Align::Center).margin_top(190).can_target(false).build();
        let words = gtk::Stack::builder().transition_type(gtk::StackTransitionType::Crossfade).transition_duration(SHORT).vhomogeneous(false).build();
        let inside = gtk::Box::builder().orientation(gtk::Orientation::Vertical).margin_top(18).margin_start(12).margin_end(12).margin_bottom(6).build();
        inside.append(&words);
        for p in parts {
            inside.append(*p);
        }
        let rest = gtk::Revealer::builder().transition_type(gtk::RevealerTransitionType::SlideDown).transition_duration(LONG).child(&inside).build();
        let column = gtk::Box::builder().orientation(gtk::Orientation::Vertical).valign(gtk::Align::Center).margin_top(24).margin_bottom(24).build();
        column.append(&logo);
        column.append(&adw::Clamp::builder().maximum_size(444).child(&rest).build());
        let over = gtk::Overlay::builder().child(&column).build();
        over.add_overlay(&spinner);
        let all = gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).child(&over).build();
        let parts = std::iter::once(words.clone().upcast()).chain(parts.iter().map(|p| (*p).clone())).collect();
        Welcome { all, logo, spinner, rest, words, parts }
    }
    pub fn wear(&self, logo: Option<gdk::Texture>) {
        self.logo.set_paintable(logo.as_ref());
    }
    /// Only the logo, and a spinner if it takes a while.
    pub fn wait(&self) {
        self.rest.set_reveal_child(false);
        self.spinner.remove_css_class("waits");
        self.spinner.add_css_class("waits");
        self.spinner.set_visible(true);
        self.spinner.set_spinning(true);
    }
    /// The rest of the page, with this on top of it.
    pub fn say(&self, title: &str, about: &str) {
        let line = |words: &str, class: &str| gtk::Label::builder().label(words).css_classes([class]).wrap(true).max_width_chars(48).justify(gtk::Justification::Center).build();
        let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(8).build();
        page.append(&line(title, "title-1"));
        // Room for two lines, always: what's under it stays where it is.
        let about = line(about, "body");
        about.set_height_request(42);
        about.set_yalign(0.0);
        page.append(&about);
        let before = self.words.visible_child();
        if let (Some(b), true) = (&before, self.rest.reveals_child()) {
            b.remove_css_class("comes");
            b.add_css_class("leaves");
            page.add_css_class("comes");
        }
        self.words.add_child(&page);
        self.words.set_visible_child(&page);
        // The one from before goes once it has faded.
        if let Some(b) = before {
            let words = self.words.downgrade();
            glib::timeout_add_local_once(std::time::Duration::from_millis(u64::from(SHORT) + 100), move || if let Some(w) = words.upgrade() { w.remove(&b) });
        }
        self.spinner.set_visible(false);
        self.spinner.set_spinning(false);
        if self.rest.reveals_child() {
            return;
        }
        for (n, p) in self.parts.iter().enumerate() {
            let class = format!("after{}", n.min(3));
            p.add_css_class("arrive");
            p.add_css_class(&class);
            let p = p.downgrade();
            glib::timeout_add_local_once(std::time::Duration::from_millis(900), move || if let Some(p) = p.upgrade() { p.remove_css_class("arrive"); p.remove_css_class(&class) });
        }
        self.rest.set_reveal_child(true);
    }
}
/// The next page comes up a little, and the one it takes the place of is out of its way.
pub fn enter(page: &impl IsA<gtk::Widget>, from: &impl IsA<gtk::Widget>) {
    for (w, class) in [(page.upcast_ref::<gtk::Widget>(), "enter"), (from.upcast_ref(), "goes")] {
        w.add_css_class(class);
        let w = w.downgrade();
        glib::timeout_add_local_once(std::time::Duration::from_millis(600), move || if let Some(w) = w.upgrade() { w.remove_css_class(class) });
    }
}

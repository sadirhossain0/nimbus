//! What's playing, for the rest of the computer: play keys, headphone buttons, the clock's menu and the lock screen.
//! Linux systems all ask for it the same way (MPRIS).
use super::*;
use gio::DBusConnection;

const AT: &str = "/org/mpris/MediaPlayer2";
const ROOT: &str = "org.mpris.MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
const WORDS: &str = r#"<node>
<interface name="org.mpris.MediaPlayer2">
<method name="Raise"/><method name="Quit"/>
<property name="CanQuit" type="b" access="read"/><property name="CanRaise" type="b" access="read"/><property name="HasTrackList" type="b" access="read"/>
<property name="Identity" type="s" access="read"/><property name="DesktopEntry" type="s" access="read"/>
<property name="SupportedUriSchemes" type="as" access="read"/><property name="SupportedMimeTypes" type="as" access="read"/>
</interface>
<interface name="org.mpris.MediaPlayer2.Player">
<method name="Next"/><method name="Previous"/><method name="Pause"/><method name="PlayPause"/><method name="Stop"/><method name="Play"/>
<method name="Seek"><arg type="x" direction="in"/></method>
<method name="SetPosition"><arg type="o" direction="in"/><arg type="x" direction="in"/></method>
<method name="OpenUri"><arg type="s" direction="in"/></method>
<signal name="Seeked"><arg type="x"/></signal>
<property name="PlaybackStatus" type="s" access="read"/><property name="Rate" type="d" access="read"/><property name="Metadata" type="a{sv}" access="read"/>
<property name="Volume" type="d" access="read"/><property name="Position" type="x" access="read"/>
<property name="MinimumRate" type="d" access="read"/><property name="MaximumRate" type="d" access="read"/>
<property name="CanGoNext" type="b" access="read"/><property name="CanGoPrevious" type="b" access="read"/><property name="CanPlay" type="b" access="read"/>
<property name="CanPause" type="b" access="read"/><property name="CanSeek" type="b" access="read"/><property name="CanControl" type="b" access="read"/>
</interface>
</node>"#;

/// What's playing now.
#[derive(Clone, PartialEq)]
pub(super) struct Now {
    pub key: String,
    pub title: String,
    pub on: bool,
    pub long: f64,
    pub speed: f64,
    pub loud: f64,
    pub before: bool,
    pub after: bool,
}
#[derive(Clone, Copy)]
pub(super) enum Act {
    Play(bool),
    Turn,
    Stop,
    Before,
    After,
    Jump(f64),
}

#[derive(Default)]
pub struct Outside {
    link: RefCell<Option<(DBusConnection, Vec<gio::RegistrationId>, gio::OwnerId)>>,
    told: RefCell<Option<Now>>,
    /// Where it was, and when: a jump is told, going on isn't.
    at: Cell<Option<(f64, std::time::Instant)>>,
    cover: RefCell<Option<(String, std::path::PathBuf)>>,
    looks: Cell<bool>,
}

fn micro(seconds: f64) -> i64 {
    (seconds * 1e6) as i64
}
fn track(n: &Now) -> glib::variant::ObjectPath {
    let id: String = n.key.bytes().map(|b| format!("{b:02x}")).collect();
    format!("/app/nimbus/track/{id}").try_into().unwrap()
}

impl Outside {
    /// Its picture, where only this person's programs can read it, and never on the disk.
    fn picture(&self, n: &Now, seen: Option<gdk::Texture>) -> Option<String> {
        if self.cover.borrow().as_ref().is_none_or(|c| c.0 != n.key) {
            self.forget_picture();
            let to = glib::user_runtime_dir().join(format!("nimbus-playing-{}-{}.png", std::process::id(), glib::monotonic_time()));
            // Without a place like that there's no picture.
            if std::env::var_os("XDG_RUNTIME_DIR").is_none() || seen?.save_to_png(&to).is_err() {
                return None;
            }
            *self.cover.borrow_mut() = Some((n.key.clone(), to));
        }
        self.cover.borrow().as_ref().map(|c| gio::File::for_path(&c.1).uri().into())
    }
    fn forget_picture(&self) {
        if let Some((_, p)) = self.cover.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

impl Ui {
    fn outside_value(&self, name: &str) -> Option<glib::Variant> {
        let now = self.playing();
        Some(match name {
            "CanQuit" | "HasTrackList" => false.to_variant(),
            "CanRaise" | "CanControl" => true.to_variant(),
            "Identity" => "Nimbus".to_variant(),
            "DesktopEntry" => crate::engine::ID.to_variant(),
            "SupportedUriSchemes" | "SupportedMimeTypes" => Vec::<String>::new().to_variant(),
            "PlaybackStatus" => now.map_or("Stopped", |n| if n.on { "Playing" } else { "Paused" }).to_variant(),
            "Rate" => now.map_or(1.0, |n| n.speed).to_variant(),
            "Volume" => now.map_or(1.0, |n| n.loud).to_variant(),
            "Position" => micro(self.playing_at()).to_variant(),
            "MinimumRate" => 0.5.to_variant(),
            "MaximumRate" => 2.0.to_variant(),
            "CanGoNext" => now.is_some_and(|n| n.after).to_variant(),
            "CanGoPrevious" => now.is_some_and(|n| n.before).to_variant(),
            "CanPlay" | "CanPause" => now.is_some().to_variant(),
            "CanSeek" => now.is_some_and(|n| n.long > 0.0).to_variant(),
            "Metadata" => {
                let d = glib::VariantDict::new(None);
                if let Some(n) = now {
                    d.insert_value("mpris:trackid", &track(&n).to_variant());
                    d.insert("xesam:title", &n.title);
                    if n.long > 0.0 { d.insert("mpris:length", micro(n.long)) }
                    if let Some(p) = self.files.outside.picture(&n, self.playing_picture()) { d.insert("mpris:artUrl", p) }
                }
                d.end()
            }
            _ => return None,
        })
    }
    fn outside_asked(self: &Rc<Self>, method: &str, given: &glib::Variant) {
        let jump = |to: f64| self.playing_act(Act::Jump(to));
        match method {
            "Raise" => self.window.present(),
            "Next" => self.playing_act(Act::After),
            "Previous" => self.playing_act(Act::Before),
            "Pause" => self.playing_act(Act::Play(false)),
            "Play" => self.playing_act(Act::Play(true)),
            "PlayPause" => self.playing_act(Act::Turn),
            "Stop" => self.playing_act(Act::Stop),
            "Seek" => if let Some((by,)) = given.get::<(i64,)>() { jump(self.playing_at() + by as f64 / 1e6) },
            // Meant for one that's no longer playing: too late.
            "SetPosition" => if let (Some((of, to)), Some(n)) = (given.get::<(glib::variant::ObjectPath, i64)>(), self.playing()) {
                if of == track(&n) && to >= 0 && to <= micro(n.long) { jump(to as f64 / 1e6) }
            },
            _ => {}
        }
        self.tell_outside();
    }

    /// While something plays, the rest of the computer knows; with nothing playing the app isn't there as a player.
    pub(super) fn watch_playing(self: &Rc<Self>) {
        if self.files.outside.looks.replace(true) {
            return;
        }
        let me = Rc::downgrade(self);
        glib::timeout_add_local(Duration::from_millis(400), move || {
            let Some(ui) = me.upgrade() else { return glib::ControlFlow::Break };
            ui.tell_outside();
            if ui.files.outside.told.borrow().is_some() { return glib::ControlFlow::Continue }
            ui.files.outside.looks.set(false);
            glib::ControlFlow::Break
        });
    }
    fn tell_outside(self: &Rc<Self>) {
        let o = &self.files.outside;
        let (now, was) = (self.playing(), o.told.borrow().clone());
        if now.is_none() {
            o.told.take();
            o.at.set(None);
            o.forget_picture();
            if let Some((bus, all, name)) = o.link.take() {
                gio::bus_unown_name(name);
                for id in all { let _ = bus.unregister_object(id); }
            }
            return;
        }
        *o.told.borrow_mut() = now.clone();
        if o.link.borrow().is_none() {
            let link = self.window.application().and_then(|a| a.dbus_connection()).and_then(|bus| self.offer(&bus).ok().map(|ids| {
                let name = gio::bus_own_name_on_connection(&bus, &format!("{ROOT}.{}", crate::engine::ID), gio::BusNameOwnerFlags::NONE, |_, _| {}, |_, _| {});
                (bus, ids, name)
            }));
            *o.link.borrow_mut() = link;
        }
        let link = o.link.borrow();
        let (Some((bus, ..)), Some(now)) = (&*link, now) else { return };
        let at = self.playing_at();
        let jumped = o.at.replace(Some((at, std::time::Instant::now()))).zip(was.as_ref()).is_some_and(|((then, when), was)| {
            was.key == now.key && (then + if was.on { when.elapsed().as_secs_f64() * was.speed } else { 0.0 } - at).abs() > 1.5
        });
        if jumped {
            let _ = bus.emit_signal(None, AT, PLAYER, "Seeked", Some(&(micro(at),).to_variant()));
        }
        if was.as_ref() == Some(&now) {
            return;
        }
        let d = glib::VariantDict::new(None);
        for name in ["PlaybackStatus", "Metadata", "Rate", "Volume", "CanGoNext", "CanGoPrevious", "CanPlay", "CanPause", "CanSeek"] {
            if let Some(v) = self.outside_value(name) { d.insert_value(name, &v) }
        }
        let words = glib::Variant::tuple_from_iter([PLAYER.to_variant(), d.end(), Vec::<String>::new().to_variant()]);
        let _ = bus.emit_signal(None, AT, "org.freedesktop.DBus.Properties", "PropertiesChanged", Some(&words));
    }
    fn offer(self: &Rc<Self>, bus: &DBusConnection) -> Result<Vec<gio::RegistrationId>, glib::Error> {
        let all = gio::DBusNodeInfo::for_xml(WORDS)?;
        [ROOT, PLAYER].iter().filter_map(|n| all.lookup_interface(n)).map(|i| {
            let (a, b) = (Rc::downgrade(self), Rc::downgrade(self));
            bus.register_object(AT, &i)
                .method_call(move |_, _, _, _, method, given, answer| {
                    answer.return_value(None);
                    let (Some(ui), method) = (a.upgrade(), method.to_string()) else { return };
                    glib::spawn_future_local(async move { ui.outside_asked(&method, &given) });
                })
                .property(move |_, _, _, _, name| b.upgrade().and_then(|ui| ui.outside_value(name)).unwrap_or_else(|| false.to_variant()))
                .build()
        }).collect()
    }
}

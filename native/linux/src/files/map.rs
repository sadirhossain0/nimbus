//! Places: photos on a map by where they were taken, with GNOME's own map widget. The map is OpenFreeMap's.
use super::*;
use shumate::prelude::*;

const ASK_ABOVE: u64 = 40;

pub struct Atlas {
    pub all: gtk::Stack,
    map: shumate::SimpleMap,
    pins: shumate::MarkerLayer,
    note: adw::Banner,
    /// The style on it now: dark or light. Nothing yet: it's still to be loaded.
    dark: Cell<Option<bool>>,
    loading: Cell<bool>,
    fitted: Cell<bool>,
    zoom: Cell<i32>,
    turn: Cell<u64>,
    /// Reading older photos: the name to stop it by.
    finding: RefCell<Option<String>>,
    /// Stopped by the person: it isn't started again by itself.
    stopped: Cell<bool>,
    again: gtk::Button,
}

impl Atlas {
    pub fn new() -> Atlas {
        // The AppImage brings its own reader of certificates, which looks where Ubuntu keeps them. AppRun found where this system does.
        if let Some(d) = std::env::var_os("SSL_CERT_FILE").and_then(|f| gio::TlsFileDatabase::new(f).ok()) {
            gio::TlsBackend::default().set_default_database(Some(&d));
        }
        let map = shumate::SimpleMap::new();
        let viewport = map.viewport().expect("a map without a view");
        viewport.set_max_zoom_level(18);
        viewport.set_min_zoom_level(1);
        let pins = shumate::MarkerLayer::new(&viewport);
        map.add_overlay_layer(&pins);
        map.set_vexpand(true);
        let note = adw::Banner::new("");
        let page = gtk::Box::new(gtk::Orientation::Vertical, 0);
        page.append(&note);
        page.append(&map);
        page.append(&gtk::Label::builder().label("Map from OpenFreeMap, which sees the area you look at, never your photos.").wrap(true).css_classes(["caption", "dim-label"]).margin_top(6).margin_bottom(6).margin_start(12).margin_end(12).build());
        let all = gtk::Stack::new();
        let again = gtk::Button::builder().label("Try again").css_classes(["pill"]).halign(gtk::Align::Center).build();
        all.add_named(&spinner(), Some("loading"));
        all.add_named(&page, Some("map"));
        all.add_named(&adw::StatusPage::builder().icon_name("mark-location-symbolic").title("No photos with a location yet").description("Photos taken with location turned on (most phones do this) show up here.").build(), Some("none"));
        all.add_named(&adw::StatusPage::builder().icon_name("network-offline-symbolic").title("The map needs internet").child(&again).build(), Some("offline"));
        Atlas { all, map, pins, note, dark: Cell::default(), loading: Cell::default(), fitted: Cell::default(), zoom: Cell::new(-1), turn: Cell::default(), finding: RefCell::default(), stopped: Cell::default(), again }
    }

    /// Nothing of this account stays, and reading its photos stops.
    pub fn leave(&self) {
        self.turn.set(self.turn.get() + 1);
        self.stopped.set(false);
        if let Some(op) = self.finding.take() {
            glib::spawn_future_local(ask(json!({ "call": "cancel", "op": op })));
        }
    }
    pub fn forget(&self) {
        self.leave();
        self.pins.remove_all();
        self.fitted.set(false);
        // The map keeps what was looked at, in a folder of its own.
        let kept = std::fs::read_dir(glib::user_cache_dir().join("shumate")).into_iter().flatten().flatten();
        for d in kept.filter(|d| d.file_name().to_string_lossy().starts_with("https___tiles_openfreemap_org")) {
            let _ = std::fs::remove_dir_all(d.path());
        }
    }
    fn view(&self) -> shumate::Viewport {
        self.map.viewport().expect("a map without a view")
    }
    /// So that all of it is on screen: south, west, north, east.
    fn fit(&self, b: &[f64], closest: f64, moving: bool) {
        let &[south, west, north, east] = b else { return };
        let down = |lat: f64| { let r = lat.clamp(-85.0, 85.0).to_radians(); (1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0 };
        let (w, h) = match (self.map.width(), self.map.height()) { (0, _) | (_, 0) => (800, 500), x => x };
        let room = |pixels: i32, part: f64| (f64::from((pixels - 160).max(80)) / 512.0 / part.max(1e-9)).log2();
        let zoom = room(w, (east - west) / 360.0).min(room(h, down(south) - down(north))).clamp(1.0, closest);
        let (lat, lon) = ((south + north) / 2.0, (west + east) / 2.0);
        if let (Some(m), true) = (self.map.map(), moving) {
            m.go_to_full(lat, lon, zoom);
        } else {
            self.view().set_zoom_level(zoom);
            self.view().set_location(lat, lon);
        }
    }
}

/// The style with what this widget doesn't fetch by itself. Blocks.
fn style(dark: bool) -> Option<String> {
    let web = crate::about::web();
    let get = |url: &str| -> Option<Value> { serde_json::from_reader(web.get(url).call().ok()?.into_body().into_reader()).ok() };
    let mut s = get(&format!("https://tiles.openfreemap.org/styles/{}", if dark { "dark" } else { "positron" }))?;
    // Hills far away are pictures, which it can't mix with drawn maps.
    let gone: Vec<String> = s["sources"].as_object()?.iter().filter(|(_, v)| v["type"] != "vector").map(|(k, _)| k.clone()).collect();
    for k in &gone {
        s["sources"].as_object_mut()?.remove(k);
    }
    s["layers"].as_array_mut()?.retain(|l| !l["source"].as_str().is_some_and(|x| gone.iter().any(|g| g == x)));
    for (_, v) in s["sources"].as_object_mut()? {
        if let Some(url) = v["url"].as_str() {
            let about = get(url)?;
            *v = json!({ "type": "vector", "tiles": about["tiles"], "minzoom": about["minzoom"], "maxzoom": about["maxzoom"] });
        }
    }
    plainer(&mut s["layers"]);
    Some(s.to_string())
}
/// `["linear", 1]` in the style is `["linear"]` here: a straight line has no numbers.
fn plainer(v: &mut Value) {
    match v {
        Value::Array(a) => {
            if a.len() > 1 && a[0] == "linear" {
                a.truncate(1);
            }
            a.iter_mut().for_each(plainer);
        }
        Value::Object(o) => o.values_mut().for_each(plainer),
        _ => {}
    }
}

impl Ui {
    pub(super) fn connect_map(self: &Rc<Self>) {
        let a = &self.files.atlas;
        self.on(&a.again, |ui| ui.show_map());
        let ui = Rc::downgrade(self);
        a.view().connect_zoom_level_notify(move |v| if let Some(ui) = ui.upgrade() {
            // Pins are grouped anew for each step closer, once it's reached.
            let near = v.zoom_level().round() as i32;
            if ui.files.atlas.fitted.get() && near != ui.files.atlas.zoom.get() {
                ui.files.atlas.zoom.set(near);
                ui.show_pins();
            }
        });
        let ui = Rc::downgrade(self);
        a.note.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() {
            let a = &ui.files.atlas;
            match a.finding.borrow().clone() {
                Some(op) => {
                    a.stopped.set(true);
                    glib::spawn_future_local(ask(json!({ "call": "cancel", "op": op })));
                }
                None => ui.find_places(),
            }
        });
        let ui = Rc::downgrade(self);
        adw::StyleManager::default().connect_dark_notify(move |_| if let Some(ui) = ui.upgrade() {
            if ui.files.place.borrow().view == "places" { ui.show_map() }
        });
    }

    pub(super) fn show_map(self: &Rc<Self>) {
        let a = &self.files.atlas;
        self.files.content.set_visible_child_name("places");
        self.show_pins();
        let dark = adw::StyleManager::default().is_dark();
        if a.dark.get() == Some(dark) || a.loading.replace(true) {
            return;
        }
        if a.dark.get().is_none() {
            a.all.set_visible_child_name("loading");
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let s = gio::spawn_blocking(move || style(dark)).await.ok().flatten();
            let a = &ui.files.atlas;
            a.loading.set(false);
            let drawn = s.and_then(|s| shumate::VectorRenderer::new(if dark { "dark" } else { "light" }, &s).ok());
            match drawn {
                Some(r) => {
                    r.set_license("© OpenMapTiles © OpenStreetMap contributors");
                    r.set_license_uri("https://www.openstreetmap.org/copyright");
                    a.map.set_map_source(Some(&r));
                    // A new map lies over the pins.
                    a.map.remove_overlay_layer(&a.pins);
                    a.map.add_overlay_layer(&a.pins);
                    a.dark.set(Some(dark));
                    // Changed back meanwhile.
                    if adw::StyleManager::default().is_dark() != dark {
                        return ui.show_map();
                    }
                    ui.show_pins();
                }
                // With the other colours it still works.
                None if a.dark.get().is_some() => {}
                None => a.all.set_visible_child_name("offline"),
            }
        });
    }

    /// The photos as they are now, on the map as it is now.
    fn show_pins(self: &Rc<Self>) {
        let a = &self.files.atlas;
        let turn = a.turn.get() + 1;
        a.turn.set(turn);
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let a = &ui.files.atlas;
            let mut r = ask(json!({ "call": "places", "zoom": a.view().zoom_level().round() })).await;
            // The first time it shows all of them, which is another zoom.
            if let (Ok(p), false) = (&r, a.fitted.get()) {
                let b: Vec<f64> = p["bounds"].as_array().map(|b| b.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
                if b.len() == 4 && a.turn.get() == turn && a.dark.get().is_some() {
                    a.fit(&b, 12.0, false);
                    a.fitted.set(true);
                    let near = a.view().zoom_level().round();
                    a.zoom.set(near as i32);
                    r = ask(json!({ "call": "places", "zoom": near })).await;
                }
            }
            if a.turn.get() != turn {
                return;
            }
            let p = match r {
                Ok(p) => p,
                Err(p) => return ui.trouble(p),
            };
            let none = vec![];
            a.pins.remove_all();
            for pin in p["pins"].as_array().unwrap_or(&none) {
                a.pins.add_marker(&ui.pin(pin));
            }
            let waiting = p["waiting"].as_u64().unwrap_or(0);
            if a.finding.borrow().is_none() {
                a.note.set_revealed(waiting > 0);
                a.note.set_button_label(Some("Find places"));
                a.note.set_title(&format!("{waiting} older photo{} may have a location. Finding it reads the start of each one (about {}).", if waiting == 1 { "" } else { "s" }, size(&p["bytes"])));
                if (1..=ASK_ABOVE).contains(&waiting) && !a.stopped.get() {
                    ui.find_places();
                }
            }
            if a.dark.get().is_some() {
                a.all.set_visible_child_name(if p["count"] == 0 && waiting == 0 { "none" } else { "map" });
            }
        });
    }

    fn pin(self: &Rc<Self>, pin: &Value) -> shumate::Marker {
        let (n, cover) = (pin["count"].as_u64().unwrap_or(1), Entry::file(&pin["cover"]));
        let picture = items::Preview::new(56, 56, 24);
        picture.set(&cover);
        let over = gtk::Overlay::builder().child(&picture.all).build();
        if n > 1 {
            over.add_overlay(&gtk::Label::builder().label(if n > 999 { "999+".into() } else { n.to_string() }).css_classes(["pin-count", "numeric"]).halign(gtk::Align::End).valign(gtk::Align::Start).build());
        }
        let words = if n == 1 { cover.name.clone() } else { format!("{n} photos") };
        let b = gtk::Button::builder().child(&over).css_classes(["pin"]).tooltip_text(&words).cursor(&gdk::Cursor::from_name("pointer", None).expect("no pointer")).build();
        b.update_property(&[gtk::accessible::Property::Label(&words)]);
        let (ui, keys) = (Rc::downgrade(self), pin["keys"].clone());
        let bounds: Vec<f64> = pin["bounds"].as_array().map(|b| b.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
        b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
            if bounds.len() == 4 {
                return ui.files.atlas.fit(&bounds, 17.0, true);
            }
            let keys = keys.clone();
            glib::spawn_future_local(async move {
                match ask(json!({ "call": "look", "keys": keys })).await {
                    Ok(l) => {
                        let all: Vec<Shared> = l.as_array().map(|l| l.iter().map(Entry::file).collect()).unwrap_or_default();
                        if let Some(first) = all.first().cloned() { ui.open_photos(&first, all) }
                    }
                    Err(p) => ui.trouble(p),
                }
            });
        });
        let m = shumate::Marker::builder().child(&b).selectable(false).build();
        m.set_location(pin["lat"].as_f64().unwrap_or(0.0), pin["lon"].as_f64().unwrap_or(0.0));
        m
    }

    fn find_places(self: &Rc<Self>) {
        let a = &self.files.atlas;
        let n = self.files.next_job.get() + 1;
        self.files.next_job.set(n);
        let op = format!("job{n}");
        *a.finding.borrow_mut() = Some(op.clone());
        a.note.set_button_label(Some("Stop"));
        a.note.set_title("Finding places in your photos…");
        a.note.set_revealed(true);
        let (ui, id) = (self.clone(), op.clone());
        let still = move |ui: &Rc<Ui>| ui.files.atlas.finding.borrow().as_deref() == Some(&*id);
        let (me, id, on) = (self.clone(), op.clone(), still.clone());
        glib::spawn_future_local(async move {
            let mut ticks = 0;
            loop {
                glib::timeout_future(Duration::from_millis(400)).await;
                if !on(&me) {
                    return;
                }
                if let Ok(p) = ask(json!({ "call": "progress", "op": id })).await {
                    if let (Some(d), Some(t), true) = (p["done"].as_u64(), p["total"].as_u64().filter(|t| *t > 0), on(&me)) {
                        me.files.atlas.note.set_title(&format!("Finding places in your photos… {d} of {t}"));
                    }
                }
                // Those found so far, now and then.
                ticks += 1;
                if ticks % 12 == 0 && on(&me) {
                    me.show_pins();
                }
            }
        });
        glib::spawn_future_local(async move {
            let r = ask(json!({ "call": "findPlaces", "op": op })).await;
            if !still(&ui) {
                return;
            }
            let a = &ui.files.atlas;
            a.finding.take();
            if let Err(p) = r {
                // Not over and over by itself.
                a.stopped.set(true);
                if p.code != "CANCELLED" { ui.trouble(p) }
            }
            ui.show_pins();
        });
    }
}

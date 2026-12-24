//! Uploading: files, whole folders, what's pasted, and going on with what stopped.
use super::*;
use crate::engine::now;
use std::path::{Path, PathBuf};

fn cancelled(p: &Problem) -> bool {
    p.code == "CANCELLED"
}

/// The vault's own uploads that stopped, while it's open.
async fn private() -> Vec<Value> {
    simple("vault").await.ok().filter(|v| v["state"] == "open").and_then(|v| v["unfinished"].as_array().cloned()).unwrap_or_default()
}

impl Ui {
    pub(super) fn connect_sending(self: &Rc<Self>) {
        self.action("upload-folder", |ui| if ui.showing_files() && ui.files.loaded.get() { ui.pick(true) });
        self.action("paste", |ui| ui.paste());
        let ui = Rc::downgrade(self);
        self.files.left.connect_button_clicked(move |_| if let Some(ui) = ui.upgrade() { ui.show_unfinished() });
    }

    pub(super) fn pick(self: &Rc<Self>, folders: bool) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let d = gtk::FileDialog::builder().title(if folders { "Upload a folder" } else { "Upload files" }).accept_label("Upload").build();
            let r = if folders { d.select_multiple_folders_future(Some(&ui.window)).await } else { d.open_multiple_future(Some(&ui.window)).await };
            // An error here means the person closed the window without choosing.
            if let Ok(files) = r {
                ui.send(files.iter::<gio::File>().flatten().filter_map(|f| f.path()).collect());
            }
        });
    }

    /// Files copied in the file manager, or a picture copied anywhere.
    pub(super) fn paste(self: &Rc<Self>) {
        if !self.showing_files() || !self.files.loaded.get() || self.files.in_trash() {
            return;
        }
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let clipboard = ui.window.clipboard();
            if clipboard.formats().contains_type(gdk::FileList::static_type()) {
                if let Ok(files) = clipboard.read_value_future(gdk::FileList::static_type(), glib::Priority::DEFAULT).await.map(|v| v.get::<gdk::FileList>()) {
                    return ui.send(files.map(|f| f.files().iter().filter_map(|f| f.path()).collect()).unwrap_or_default());
                }
            }
            let Ok(Some(picture)) = clipboard.read_texture_future().await else { return ui.files.toast("There's no file or picture to paste") };
            let name = glib::DateTime::now_local().and_then(|d| d.format("Pasted %Y-%m-%d %H.%M.%S.png")).unwrap_or("Pasted.png".into());
            let at = crate::engine::cache().join("pasted").join(name.as_str());
            let _ = std::fs::create_dir_all(at.parent().unwrap_or(&at));
            if picture.save_to_png(&at).is_err() {
                return ui.trouble(Problem::new("The picture couldn't be written to this computer.", "PASTE"));
            }
            ui.send_all(vec![at.clone()], Some(at)).await;
        });
    }

    pub(super) fn send(self: &Rc<Self>, files: Vec<PathBuf>) {
        if !files.is_empty() {
            let ui = self.clone();
            glib::spawn_future_local(async move { ui.send_all(files, None).await });
        }
    }

    /// Finds the files, asks about names that are taken, and uploads them.
    async fn send_all(self: &Rc<Self>, paths: Vec<PathBuf>, only_for_this: Option<PathBuf>) {
        // Outside a folder they go to the top one.
        let (folder, vault) = (self.files.place.borrow().folder.clone(), self.files.in_vault());
        if vault && !self.files.vault_open() {
            return self.files.toast("Unlock the vault first");
        }
        let mut plan = match ask(json!({ "call": "plan", "paths": paths, "folder": folder, "vault": vault })).await {
            Ok(p) => p.as_array().cloned().unwrap_or_default(),
            Err(p) => return self.trouble(p),
        };
        if plan.is_empty() {
            return self.files.toast("There are no files in it");
        }
        let taken: Vec<&Value> = plan.iter().filter(|p| p["existing"].is_string()).collect();
        if !taken.is_empty() {
            let title = if let [one] = taken[..] { format!("“{}” is already here", text(one, "name")) } else { format!("{} are already here", count(taken.len() as u64)) };
            let d = adw::AlertDialog::builder().heading(title).body("Replacing keeps the ones that are here as earlier versions.").close_response("no").default_response("replace").build();
            d.add_responses(&[("no", "Cancel"), ("both", "Keep both"), ("replace", "Replace")]);
            d.set_response_appearance("replace", adw::ResponseAppearance::Suggested);
            match d.choose_future(&self.window).await.as_str() {
                "replace" => {}
                "both" => plan.iter_mut().for_each(|p| p["existing"] = Value::Null),
                _ => return,
            }
        }
        let done = self.upload_these(plan).await;
        if let Some(p) = only_for_this.filter(|_| done) {
            let _ = std::fs::remove_file(p);
        }
    }

    /// Whether all of it is stored.
    async fn upload_these(self: &Rc<Self>, plan: Vec<Value>) -> bool {
        let f = &self.files;
        f.sending.set(f.sending.get() + 1);
        f.left.set_revealed(false);
        let many = plan.len();
        let job = Job::new(f, "Uploading");
        let bytes = |p: &Value| p["size"].as_u64();
        let whole = plan.iter().map(bytes).sum::<Option<u64>>();
        // As many at once as the settings say. To the person it's one job: the engine adds up what has the same name.
        let at_once = now(json!({ "call": "settings" })).ok().and_then(|s| s["uploads"].as_u64()).unwrap_or(1).clamp(1, 4) as usize;
        let plan = Rc::new(plan);
        let (next, stored, wrong) = (Rc::new(Cell::new(0)), Rc::new(Cell::new((0, 0))), Rc::new(RefCell::new(None)));
        let left = Rc::new(RefCell::new(Vec::new()));
        if whole.is_some() { job.batch.set((0, whole)) }
        let (title, batch) = (job.title.clone(), job.batch.clone());
        let workers: Vec<_> = (0..at_once.min(many)).map(|_| {
            let (ui, plan, next, stored, wrong, title, batch, op) = (self.clone(), plan.clone(), next.clone(), stored.clone(), wrong.clone(), title.clone(), batch.clone(), job.op.clone());
            let left = left.clone();
            glib::spawn_future_local(async move {
                while let Some(p) = plan.get(next.replace(next.get() + 1)).filter(|_| wrong.borrow().is_none()) {
                    // The vault can be locked while it's still going: then its names aren't for everyone.
                    let vault = p["vault"] == true;
                    let name = text(p, "name");
                    let said = if vault { "a private file" } else { &name };
                    title.set_label(&if many > 1 { format!("Uploading {said} ({} of {many})", next.get()) } else { format!("Uploading {said}") });
                    let path = PathBuf::from(text(p, "path"));
                    let film = if gio::content_type_guess(Some(&path), &[]).0.starts_with("video/") { ui.film(&path).await } else { None };
                    let (thumb, video) = film.unzip();
                    let thumb = thumb.flatten();
                    let r = ask(json!({ "call": "upload", "path": path, "name": name, "folder": p["folder"], "replace": p["existing"], "vault": vault, "thumb": thumb, "video": video, "op": op })).await;
                    if let Some(t) = thumb {
                        let _ = std::fs::remove_file(t);
                    }
                    if let Err(p) = r {
                        // Only this one can't go: the others do.
                        if p.code == "APP" {
                            left.borrow_mut().push(json!({ "name": said, "text": p.text }));
                            continue;
                        }
                        wrong.borrow_mut().get_or_insert(p);
                        break;
                    }
                    let (n, b) = stored.get();
                    stored.set((n + 1, b + p["size"].as_u64().unwrap_or(0)));
                    if whole.is_some() { batch.set((stored.get().1, whole)) }
                    ui.show(false);
                }
            })
        }).collect();
        for w in workers {
            let _ = w.await;
        }
        let (sent, left) = (stored.get().0, left.take());
        let said = |v: Value| Problem::new(v.as_str().unwrap_or_default(), "APP");
        let wrong = wrong.take().or_else(|| if left.is_empty() { None } else { now(json!({ "call": "notSent", "of": many, "all": left })).map_or_else(Some, |v| Some(said(v))) });
        if wrong.is_none() && sent > 0 { job.sent(f, &format!("Uploaded {}", count(sent as u64))) } else { job.done(f) }
        f.sending.set(f.sending.get() - 1);
        // The last one said is what's said outside the window: what went wrong, if anything did.
        if let Some(p) = wrong {
            if cancelled(&p) { f.toast("Upload stopped") } else { self.trouble(p) }
        }
        if sent > 0 {
            f.toast(&format!("Uploaded {}", count(sent as u64)));
        }
        self.look_for_unfinished();
        sent == many
    }

    /// A picture of a film, its size and its length, if this computer can play it.
    async fn film(&self, path: &Path) -> Option<(Option<PathBuf>, (i32, i32, f64))> {
        let m = gtk::MediaFile::for_filename(path);
        m.set_muted(true);
        // Reading starts when it's shown somewhere, or played.
        m.play();
        let wait = |ready: fn(&gtk::MediaFile) -> bool| {
            let m = m.clone();
            async move {
                for _ in 0..80 {
                    if m.error().is_some() {
                        return false;
                    }
                    if ready(&m) {
                        return true;
                    }
                    glib::timeout_future(Duration::from_millis(50)).await;
                }
                false
            }
        };
        if !wait(|m| m.is_prepared() && m.intrinsic_width() > 0).await {
            return None;
        }
        let seconds = m.duration() as f64 / 1e6;
        // Films often start black.
        if m.is_seekable() && seconds > 2.0 {
            m.seek((m.duration() / 10).min(5_000_000));
            wait(|m| !m.is_seeking()).await;
        }
        m.pause();
        let (w, h) = (m.intrinsic_width(), m.intrinsic_height());
        let scale = (320.0 / f64::from(w.max(h))).min(1.0);
        let s = gtk::Snapshot::new();
        m.snapshot(&s, f64::from(w) * scale, f64::from(h) * scale);
        let to = crate::engine::cache().join(format!("film-{}.png", glib::uuid_string_random()));
        let small = s.to_node().zip(self.window.renderer()).is_some_and(|(n, r)| r.render_texture(n, None).save_to_png(&to).is_ok()).then_some(to);
        Some((small, (w, h, seconds)))
    }

    // ---- what stopped --------------------------------------------------------------------------

    /// Says so on top of the files. Not while something uploads: that one isn't finished either.
    pub(super) fn look_for_unfinished(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let n = simple("unfinished").await.ok().and_then(|a| a.as_array().map(Vec::len)).unwrap_or(0) + private().await.len();
            let f = &ui.files;
            f.left.set_title(&if n == 1 { "An upload didn't finish.".into() } else { format!("{n} uploads didn't finish.") });
            f.left.set_revealed(n > 0 && f.sending.get() == 0);
        });
    }

    fn show_unfinished(self: &Rc<Self>) {
        let ui = self.clone();
        glib::spawn_future_local(async move {
            let all = simple("unfinished").await.ok().and_then(|a| a.as_array().cloned()).unwrap_or_default();
            let group = adw::PreferencesGroup::builder().margin_start(18).margin_end(18).margin_top(6).margin_bottom(18).valign(gtk::Align::Start).build();
            let view = adw::ToolbarView::builder().content(&gtk::ScrolledWindow::builder().hscrollbar_policy(gtk::PolicyType::Never).propagate_natural_height(true).child(&group).build()).build();
            view.add_top_bar(&adw::HeaderBar::new());
            let d = adw::Dialog::builder().title("Unfinished uploads").content_width(460).child(&view).build();
            for u in private().await {
                let r = adw::ActionRow::builder().title("Private file").subtitle(format!("{} of {} sent. Upload the same file to the vault again to go on.", size(&u["done"]), size(&u["size"]))).build();
                let b = gtk::Button::builder().icon_name("user-trash-symbolic").tooltip_text("Forget the vault's unfinished uploads").valign(gtk::Align::Center).css_classes(["flat"]).build();
                let (ui, d) = (Rc::downgrade(&ui), d.downgrade());
                b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                    if let Some(d) = d.upgrade() { d.close(); }
                    glib::spawn_future_local(async move {
                        if let Err(p) = simple("vaultDropUnfinished").await { ui.trouble(p) }
                        ui.look_for_unfinished();
                    });
                });
                r.add_suffix(&b);
                group.add(&r);
            }
            for u in all {
                let there = u["there"] == true;
                let about = if there { format!("{} of {} sent", size(&u["done"]), size(&u["size"])) } else { "The file changed, or isn't where it was".into() };
                let r = adw::ActionRow::builder().title(glib::markup_escape_text(&text(&u, "name"))).subtitle(about).build();
                let button = |icon: &str, tip: &str, act: Box<dyn Fn(&Rc<Ui>, Value)>| {
                    let b = gtk::Button::builder().icon_name(icon).tooltip_text(tip).valign(gtk::Align::Center).css_classes(["flat"]).build();
                    let (ui, d, u) = (Rc::downgrade(&ui), d.downgrade(), u.clone());
                    b.connect_clicked(move |_| if let Some(ui) = ui.upgrade() {
                        if let Some(d) = d.upgrade() { d.close(); }
                        act(&ui, u.clone());
                    });
                    r.add_suffix(&b);
                };
                if there {
                    button("media-playback-start-symbolic", "Go on", Box::new(|ui, u| { let ui = ui.clone(); glib::spawn_future_local(async move { ui.upload_these(vec![u]).await }); }));
                }
                button("user-trash-symbolic", "Forget it", Box::new(|ui, u| {
                    let ui = ui.clone();
                    glib::spawn_future_local(async move {
                        if let Err(p) = ask(json!({ "call": "dropUnfinished", "name": u["name"], "folder": u["folder"], "changed": u["changed"] })).await {
                            ui.trouble(p);
                        }
                        ui.look_for_unfinished();
                    });
                }));
                group.add(&r);
            }
            d.present(Some(&ui.window));
        });
    }
}

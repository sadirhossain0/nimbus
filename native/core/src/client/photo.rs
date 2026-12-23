//! Turning and editing photos, and the ones from this day in earlier years.
use super::*;
use crate::retouch::{self, Edit};
use chrono::{DateTime, Datelike, Local};
use image::DynamicImage;

/// The photo being edited, small: every step of a slider draws from this.
pub(super) type Easel = Mutex<Option<(String, Arc<DynamicImage>)>>;

fn cant() -> Error {
    other("This photo can't be edited here: it's in a format Nimbus can't draw.")
}
async fn aside<T: Send + 'static>(f: impl FnOnce() -> Option<T> + Send + 'static) -> Res<T> {
    tokio::task::spawn_blocking(f).await.ok().flatten().ok_or_else(cant)
}

impl Client {
    /// Shown turned everywhere; the stored photo stays as it was taken.
    pub async fn turn(&self, keys: &[String], by: i64, op: &Op) -> Res<Value> {
        let _one = self.turning.lock().await;
        let files: Vec<_> = self.any_files(keys)?.into_iter().filter(|f| f.category == Category::Photo).collect();
        self.each(&files, op, |f| {
            let to = retouch::quarter(f.rot.unwrap_or(0) + by);
            vec![("ro", (to != 0).then(|| json!(to)))]
        }).await.map(|()| Value::Null)
    }

    pub fn look(&self, keys: &[String]) -> Value {
        let private = self.vault_files();
        let lib = lock(&self.library);
        let all: HashMap<&str, &CloudFile> = lib.files.iter().chain(&private).filter(|f| f.trashed.is_none()).map(|f| (f.key.as_str(), f)).collect();
        keys.iter().filter_map(|k| all.get(k.as_str()).map(|f| self.shown(f)).or_else(|| self.chat_file(k).map(|f| self.shown(&f)))).collect()
    }

    /// The small picture, turned like its photo.
    pub(super) async fn turned_small(&self, upright: &Path, f: &CloudFile) -> Res<Value> {
        let turn = retouch::quarter(f.rot.unwrap_or(0));
        if turn == 0 {
            return Ok(json!(upright));
        }
        let mut to = upright.to_path_buf().into_os_string();
        to.push(format!("-{turn}"));
        let to = PathBuf::from(to);
        if !to.exists() {
            let from = upright.to_path_buf();
            let drawn = aside(move || {
                let image = retouch::turned(retouch::read(&mut std::fs::File::open(from).ok()?)?, turn);
                retouch::written(image.into_rgba8(), false, 88)
            }).await;
            // Better the wrong way round than none.
            let Ok(bytes) = drawn else { return Ok(json!(upright)) };
            std::fs::write(beside(&to), bytes).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))?;
        }
        self.still_open(f)?;
        Ok(json!(to))
    }

    /// An edited one would be drawn on this device, and stored outside the vault.
    fn not_private(&self, key: &str) -> Res<()> {
        if self.chat_file(key).is_some() { Err(other("This photo is in a chat. Copy it to Nimbus first.")) } else if self.vault_file(key).is_some() { Err(other("Photos in the vault can't be edited.")) } else { Ok(()) }
    }

    async fn photo_file(&self, key: &str, op: &Op) -> Res<PathBuf> {
        let at = self.open(key, op).await?;
        Ok(at["path"].as_str().unwrap_or_default().into())
    }

    /// The whole photo with these changes, small and without the crop, and its shape.
    pub async fn preview(&self, key: &str, edit: Edit, op: &Op) -> Res<Value> {
        self.not_private(key)?;
        let there = lock(&self.easel).as_ref().filter(|(k, _)| k == key).map(|(_, i)| i.clone());
        let image = match there {
            Some(i) => i,
            None => {
                let from = self.photo_file(key, op).await?;
                let i = Arc::new(op.or_cancelled(aside(move || {
                    let i = retouch::read(&mut std::fs::File::open(from).ok()?)?;
                    Some(if i.width().max(i.height()) > retouch::PREVIEW { i.thumbnail(retouch::PREVIEW, retouch::PREVIEW) } else { i })
                })).await?);
                *lock(&self.easel) = Some((key.into(), i.clone()));
                i
            }
        };
        let (bytes, w, h) = aside(move || {
            let out = retouch::draw((*image).clone(), &edit, true);
            let (w, h) = out.dimensions();
            Some((retouch::written(out, false, 88)?, w, h))
        }).await?;
        // Apps keep pictures by their path, so each preview has its own; the ones before go.
        let folder = self.cache.join(EASEL);
        let _ = std::fs::remove_dir_all(&folder);
        let to = folder.join(format!("{}.jpg", hex(&crate::telegram::random::<6>())));
        private_folder(&folder).and_then(|()| std::fs::write(&to, bytes)).map_err(|e| disk(&e))?;
        Ok(json!({ "path": to, "width": w, "height": h }))
    }

    /// Stores the edited photo; the one before stays as an earlier version. Answers with the new `key`.
    pub async fn save_edit(&self, key: &str, edit: Edit, how: impl FnOnce(&mut Upload), op: &Op) -> Res<Value> {
        self.not_private(key)?;
        let f = self.file(key)?;
        let from = self.photo_file(key, op).await?;
        let name = retouch::name_after(&f.name);
        let png = meta::ext_of(&name) == "png";
        let bytes = op.or_cancelled(aside(move || {
            let i = retouch::read(&mut std::fs::File::open(from).ok()?)?;
            retouch::written(retouch::draw(i, &edit, false), png, 92)
        })).await?;
        let folder = self.cache.join(EASEL).join("out");
        let to = folder.join(hex(&crate::telegram::random::<6>()));
        private_folder(&folder).and_then(|()| std::fs::write(&to, bytes)).map_err(|e| disk(&e))?;
        let place = f.geo.as_ref().and_then(|g| Some((g.get(0)?.as_f64()?, g.get(1)?.as_f64()?)));
        let mut u = Upload::of(to.clone(), name, f.folder.clone());
        u.replace = Some(key.into());
        u.taken = Some(crate::picture::Taken { at: f.taken, place });
        how(&mut u);
        let r = self.upload(u, op).await;
        // The drawing is gone after this, so there'd be nothing to go on with.
        self.forget_path(&to).await;
        let _ = std::fs::remove_file(&to);
        *lock(&self.easel) = None;
        r
    }

    /// Photos and videos taken on this day in earlier years, or around it when there are none (src/core/places.ts).
    pub fn memories(&self, today: DateTime<Local>) -> Value {
        let day = |t: &DateTime<Local>| i64::from(t.month0() * 31 + t.day());
        let lib = lock(&self.library);
        let mut old: Vec<(DateTime<Local>, &CloudFile)> = lib.files.iter()
            .filter(|f| f.trashed.is_none() && matches!(f.category, Category::Photo | Category::Video))
            .filter_map(|f| Some((DateTime::from_timestamp_millis(f.taken.filter(|t| *t > 0)?)?.with_timezone(&Local), f)))
            .filter(|(t, _)| t.year() < today.year())
            .collect();
        old.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
        let near = |most: i64| old.iter().filter(|(t, _)| (day(t) - day(&today)).abs() <= most).collect::<Vec<_>>();
        let (exact, mut found) = (near(0), vec![]);
        let week = exact.is_empty();
        for (t, f) in if week { near(3) } else { exact } {
            let ago = today.year() - t.year();
            if found.last().is_none_or(|(a, _, _): &(i32, i64, Vec<Value>)| *a != ago) {
                found.push((ago, t.timestamp_millis(), vec![]));
            }
            if let Some(l) = found.last_mut() {
                l.2.push(self.shown(f));
            }
        }
        json!({
            "title": if week { "This week in earlier years" } else { "On this day" },
            "years": found.into_iter().map(|(ago, date, files)| json!({ "title": if ago == 1 { "1 year ago".into() } else { format!("{ago} years ago") }, "date": date, "files": files })).collect::<Vec<_>>(),
        })
    }
}

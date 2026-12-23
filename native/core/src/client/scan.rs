//! Pages being scanned: their photos wait in this app's folder until they're one PDF.
use super::*;
use chrono::Local;
use crate::{retouch, scan::{self, Look, Quad}};

const FOLDER: &str = "scan";
/// The longest side of a photo that's kept.
const PHOTO: u32 = 3000;

#[derive(Default)]
pub(super) struct Desk {
    pages: Mutex<HashMap<String, (u32, u32)>>,
    /// How the last page looks: the next one starts like it.
    look: Mutex<Look>,
    /// Pictures are kept by their path in the apps, so every new one has its own.
    n: AtomicU64,
}

/// A page as it's saved.
#[derive(Debug, Deserialize)]
pub struct Page {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
}

/// Takes a file the app handed over.
fn opened(path: Option<&Path>, fd: Option<i32>) -> Res<std::fs::File> {
    #[cfg(unix)]
    if let Some(fd) = fd {
        return Ok(unsafe { std::os::fd::FromRawFd::from_raw_fd(fd) });
    }
    let _ = fd;
    std::fs::File::open(path.ok_or_else(|| other("There's no picture."))?).map_err(|e| disk(&e))
}
async fn aside<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tokio::task::spawn_blocking(f).await.unwrap_or_else(|_| Err(broken()))
}
/// The code tells an app to try with the system's own reader: that knows more kinds, like HEIC.
fn unreadable() -> Error {
    Error::Telegram { code: 0, name: "SCAN_PICTURE".into(), value: None }
}
fn broken() -> Error {
    other("This page couldn't be made.")
}
fn write(image: image::RgbImage, to: &Path, quality: u8) -> Res<()> {
    let mut b = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut b, quality).encode_image(&image).map_err(|_| broken())?;
    std::fs::write(to, b).map_err(|e| disk(&e))
}
fn read(at: &Path) -> Res<image::DynamicImage> {
    retouch::read(&mut std::fs::File::open(at).map_err(|e| disk(&e))?).ok_or_else(|| unreadable())
}

impl Client {
    fn scans(&self) -> PathBuf {
        self.cache.join(FOLDER)
    }
    fn next_scan(&self, what: &str) -> PathBuf {
        self.scans().join(format!("{}-{what}.jpg", self.desk.n.fetch_add(1, Relaxed)))
    }
    fn scan_photo(&self, id: &str) -> Res<PathBuf> {
        if lock(&self.desk.pages).contains_key(id) { Ok(self.scans().join(id)) } else { Err(other("This page isn't there any more.")) }
    }

    /// Without a file, on the made-up account: a made-up page.
    pub async fn scan_add(&self, path: Option<PathBuf>, fd: Option<i32>) -> Res<Value> {
        private_folder(&self.scans()).map_err(|e| disk(&e))?;
        #[cfg(feature = "demo")]
        let path = if path.is_none() && fd.is_none() {
            let to = self.next_scan("sample");
            write(scan::sample(900, 1200).0, &to, 92)?;
            Some(to)
        } else {
            path
        };
        let to = self.next_scan("photo");
        let (image, corners) = aside({
            let to = to.clone();
            move || {
                let mut file = opened(path.as_deref(), fd)?;
                let i = retouch::read(&mut file).ok_or_else(|| unreadable())?;
                let i = if i.width().max(i.height()) > PHOTO { i.resize(PHOTO, PHOTO, image::imageops::FilterType::Triangle) } else { i }.into_rgb8();
                let small = image::DynamicImage::from(i.clone());
                let small = if i.width().max(i.height()) > 400 { small.thumbnail(400, 400) } else { small };
                write(i.clone(), &to, 95)?;
                Ok((i, scan::find(&small.into_rgb8())))
            }
        }).await?;
        self.scan_shown(&to, image, corners.unwrap_or(scan::FULL), corners.is_some()).await
    }
    async fn scan_shown(&self, at: &Path, image: image::RgbImage, corners: Quad, found: bool) -> Res<Value> {
        let id = at.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let (width, height) = image.dimensions();
        let shown = self.next_scan("shown");
        aside({
            let shown = shown.clone();
            move || {
                let i = image::DynamicImage::from(image);
                write(if width.max(height) > retouch::PREVIEW { i.thumbnail(retouch::PREVIEW, retouch::PREVIEW) } else { i }.into_rgb8(), &shown, 88)
            }
        }).await?;
        lock(&self.desk.pages).insert(id.clone(), (width, height));
        Ok(json!({
            "id": id, "photo": shown, "width": width, "height": height, "corners": corners, "found": found, "look": *lock(&self.desk.look),
            "name": Local::now().format("Scan %Y-%m-%d %H.%M").to_string(),
        }))
    }
    /// The photo a quarter clockwise, and its corners with it. It's a new page; the old one can be thrown away, or gone back to.
    pub async fn scan_turn(&self, id: &str, corners: Quad) -> Res<Value> {
        let (from, to) = (self.scan_photo(id)?, self.next_scan("photo"));
        let image = aside({
            let to = to.clone();
            move || {
                let i = read(&from)?.rotate90().into_rgb8();
                write(i.clone(), &to, 95)?;
                Ok(i)
            }
        }).await?;
        self.scan_shown(&to, image, scan::turned(&corners), true).await
    }
    pub async fn scan_page(&self, id: &str, corners: Quad, look: Look) -> Res<Value> {
        if !scan::valid(&corners) {
            return Err(other("These corners don't make a page."));
        }
        let (from, to) = (self.scan_photo(id)?, self.next_scan("page"));
        *lock(&self.desk.look) = look;
        let (width, height) = aside({
            let to = to.clone();
            move || {
                let p = scan::page(&read(&from)?.into_rgb8(), &corners, look);
                let size = p.dimensions();
                write(p, &to, 92)?;
                Ok(size)
            }
        }).await?;
        Ok(json!({ "path": to, "width": width, "height": height }))
    }
    /// One PDF of these pages, in this folder. If that fails the pages are still there for another try.
    pub async fn scan_save(&self, pages: Vec<Page>, name: &str, folder: &str, how: impl FnOnce(&mut Upload), op: &Op) -> Res<Value> {
        let ours = self.scans();
        if pages.is_empty() || pages.iter().any(|p| p.path.parent() != Some(&ours)) {
            return Err(other("There are no pages to save."));
        }
        let name = name.trim();
        let name = if name.to_lowercase().ends_with(".pdf") { name[..name.len() - 4].trim() } else { name };
        let name = if name.is_empty() { Local::now().format("Scan %Y-%m-%d %H.%M").to_string() } else { name.replace(['/', '\\'], "-") };
        let to = ours.join(format!("{}.pdf", self.desk.n.fetch_add(1, Relaxed)));
        let first = pages[0].path.clone();
        aside({
            let (to, name) = (to.clone(), name.clone());
            move || {
                let sheets = pages.into_iter().map(|p| Ok(scan::Sheet { jpeg: std::fs::read(&p.path).map_err(|e| disk(&e))?, width: p.width, height: p.height })).collect::<Res<Vec<_>>>()?;
                std::fs::write(&to, scan::pdf(&sheets, &name, &chrono::Utc::now().format("%Y%m%d%H%M%S").to_string())).map_err(|e| disk(&e))
            }
        }).await?;
        let mut u = Upload::of(to.clone(), format!("{name}.pdf"), folder.into());
        u.thumb = Some(first);
        how(&mut u);
        let r = self.upload(u, op).await;
        self.forget_path(&to).await;
        let _ = std::fs::remove_file(&to);
        if r.is_ok() {
            self.scan_close();
        }
        r
    }
    /// The photos of pages don't stay behind.
    pub fn scan_close(&self) {
        lock(&self.desk.pages).clear();
        let _ = std::fs::remove_dir_all(self.scans());
    }
}

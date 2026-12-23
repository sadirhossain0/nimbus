//! Simple photo edits: turn, straighten, crop, light, contrast and colour (src/core/photoEdit.ts). One drawing
//! makes both the preview and what's stored, on every system.
use image::{metadata::Orientation, DynamicImage, ImageDecoder, ImageReader, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Cursor, Seek, SeekFrom};

/// The most pixels of what's stored: enough for any phone's photos without running out of memory.
const MOST: f64 = 50_000_000.0;
/// The longest side of a preview.
pub const PREVIEW: u32 = 1400;
/// The smallest crop, as a part of the picture's side.
const LEAST: f64 = 0.05;

/// Parts of the turned and straightened picture.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
impl Default for Crop {
    fn default() -> Self {
        Crop { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Edit {
    /// Quarter turns clockwise, in degrees.
    pub turn: i64,
    /// Degrees clockwise, -45 to 45.
    pub straighten: f64,
    pub crop: Crop,
    /// -100 to 100; 0 leaves it as it is.
    pub light: f64,
    pub contrast: f64,
    pub colour: f64,
}
impl Edit {
    /// What an app sends can't make this draw outside the picture.
    fn sane(mut self) -> Self {
        let part = |v: f64, least: f64, most: f64| if v.is_finite() { v.clamp(least, most) } else { least };
        self.turn = quarter(self.turn);
        self.straighten = if self.straighten.is_finite() { self.straighten.clamp(-45.0, 45.0) } else { 0.0 };
        for v in [&mut self.light, &mut self.contrast, &mut self.colour] {
            *v = if v.is_finite() { v.clamp(-100.0, 100.0) } else { 0.0 };
        }
        let c = &mut self.crop;
        c.w = part(c.w, 0.001, 1.0);
        c.h = part(c.h, 0.001, 1.0);
        c.x = part(c.x, 0.0, 1.0 - c.w);
        c.y = part(c.y, 0.0, 1.0 - c.h);
        self
    }
}

pub fn quarter(degrees: i64) -> i64 {
    (degrees.rem_euclid(360) + 45) / 90 % 4 * 90
}
pub fn turned(image: DynamicImage, degrees: i64) -> DynamicImage {
    match quarter(degrees) {
        90 => image.rotate90(),
        180 => image.rotate180(),
        270 => image.rotate270(),
        _ => image,
    }
}

/// The right way up, as its camera meant it. None: a kind this can't read.
pub fn read(file: &mut (impl std::io::Read + Seek)) -> Option<DynamicImage> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut decoder = ImageReader::new(BufReader::new(file)).with_guessed_format().ok()?.into_decoder().ok()?;
    let way = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(way);
    Some(image)
}

/// How much a picture straightened by this much must grow to leave no empty corners.
fn grown(w: f64, h: f64, degrees: f64) -> f64 {
    let a = degrees.to_radians().abs();
    (a.cos() + h / w * a.sin()).max(a.cos() + w / h * a.sin())
}

/// `whole`: without the crop, for drawing the crop's box over it.
pub fn draw(image: DynamicImage, edit: &Edit, whole: bool) -> RgbaImage {
    let e = edit.sane();
    let c = if whole { Crop::default() } else { e.crop };
    let image = turned(image, e.turn).into_rgba8();
    let (fw, fh) = (f64::from(image.width()), f64::from(image.height()));
    let (w, h) = (fw * c.w, fh * c.h);
    let k = (MOST / (w * h)).sqrt().min(1.0);
    let mut out = if e.straighten.abs() <= 0.01 {
        let (x, y) = ((c.x * fw).round() as u32, (c.y * fh).round() as u32);
        let size = (((w.round() as u32).max(1)).min(image.width() - x.min(image.width() - 1)), ((h.round() as u32).max(1)).min(image.height() - y.min(image.height() - 1)));
        let all = size == image.dimensions();
        let cut = if all { image } else { image::imageops::crop_imm(&image, x.min(image.width() - 1), y.min(image.height() - 1), size.0, size.1).to_image() };
        if k < 1.0 { image::imageops::thumbnail(&cut, (w * k) as u32, (h * k) as u32) } else { cut }
    } else {
        let z = grown(fw, fh, e.straighten) * k;
        let (sin, cos) = (-e.straighten.to_radians()).sin_cos();
        let (left, top) = (c.x * fw * k - fw * k / 2.0 + 0.5, c.y * fh * k - fh * k / 2.0 + 0.5);
        RgbaImage::from_fn(((w * k).round() as u32).max(1), ((h * k).round() as u32).max(1), |x, y| {
            let (x, y) = (left + f64::from(x), top + f64::from(y));
            between(&image, (x * cos - y * sin) / z + fw / 2.0 - 0.5, (x * sin + y * cos) / z + fh / 2.0 - 0.5)
        })
    };
    tone(&mut out, &e);
    out
}
/// The colour at a place between four pixels.
fn between(i: &RgbaImage, x: f64, y: f64) -> Rgba<u8> {
    let (x, y) = (x.clamp(0.0, f64::from(i.width() - 1)), y.clamp(0.0, f64::from(i.height() - 1)));
    let (x0, y0) = (x as u32, y as u32);
    let (x1, y1) = ((x0 + 1).min(i.width() - 1), (y0 + 1).min(i.height() - 1));
    let (a, b) = ((x.fract() * 256.0) as u32, (y.fract() * 256.0) as u32);
    let p = [i.get_pixel(x0, y0), i.get_pixel(x1, y0), i.get_pixel(x0, y1), i.get_pixel(x1, y1)].map(|p| p.0.map(u32::from));
    Rgba(std::array::from_fn(|n| (((p[0][n] * (256 - a) + p[1][n] * a) * (256 - b) + (p[2][n] * (256 - a) + p[3][n] * a) * b + 32768) >> 16) as u8))
}

fn tone(image: &mut RgbaImage, e: &Edit) {
    if e.light == 0.0 && e.contrast == 0.0 && e.colour == 0.0 {
        return;
    }
    // Light moves the middle more than the ends, so white doesn't burn out at once; contrast turns around
    // middle grey; colour goes towards or away from grey.
    let gamma = 2f64.powf(-e.light / 100.0);
    let c = 1.0 + e.contrast / if e.contrast >= 0.0 { 50.0 } else { 100.0 };
    let more = (1.0 + e.colour / 100.0) as f32;
    let table: [u8; 256] = std::array::from_fn(|i| (((i as f64 / 255.0).powf(gamma) * 255.0 - 128.0) * c + 128.0).round().clamp(0.0, 255.0) as u8);
    for p in image.pixels_mut() {
        let rgb: [u8; 3] = std::array::from_fn(|n| table[usize::from(p.0[n])]);
        let rgb = if more == 1.0 {
            rgb
        } else {
            let grey = 0.299 * f32::from(rgb[0]) + 0.587 * f32::from(rgb[1]) + 0.114 * f32::from(rgb[2]);
            rgb.map(|v| (grey + (f32::from(v) - grey) * more).round().clamp(0.0, 255.0) as u8)
        };
        p.0[..3].copy_from_slice(&rgb);
    }
}

/// What the stored copy is called: PNGs stay PNG, everything else becomes JPEG.
pub fn name_after(name: &str) -> String {
    let ext = crate::meta::ext_of(name);
    if matches!(ext.as_str(), "png" | "jpg" | "jpeg") {
        return name.into();
    }
    let stem = if ext.is_empty() { name } else { &name[..name.len() - ext.len() - 1] };
    format!("{stem}.jpg")
}
pub fn written(image: RgbaImage, png: bool, quality: u8) -> Option<Vec<u8>> {
    let mut out = vec![];
    if png {
        image.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).ok()?;
    } else {
        // See-through places turn white, not black.
        let rgb = image::RgbImage::from_fn(image.width(), image.height(), |x, y| {
            let [r, g, b, a] = image.get_pixel(x, y).0;
            image::Rgb([r, g, b].map(|v| ((u32::from(v) * u32::from(a) + 255 * (255 - u32::from(a))) / 255) as u8))
        });
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(&rgb).ok()?;
    }
    Some(out)
}

/// A step in cropping. `shape`: the turned picture's width divided by its height. `ratio`: what the crop
/// keeps, width by height, or nothing for any.
#[derive(Debug, Deserialize)]
pub struct Drag {
    pub shape: f64,
    pub ratio: Option<f64>,
    /// Where the box was when the drag began, what's dragged, and how far since, in parts of the picture.
    /// Without it: the largest box of this ratio.
    pub from: Option<Crop>,
    #[serde(default)]
    pub grip: Grip,
    #[serde(default)]
    pub dx: f64,
    #[serde(default)]
    pub dy: f64,
}
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Grip {
    #[default]
    Inside,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}
pub fn dragged(d: &Drag) -> Crop {
    let ratio = d.ratio.filter(|r| r.is_finite() && *r > 0.0);
    let shape = if d.shape.is_finite() && d.shape > 0.0 { d.shape } else { 1.0 };
    let Some(c) = d.from else {
        let Some(r) = ratio else { return Crop::default() };
        let (w, h) = if shape / r > 1.0 { (r / shape, 1.0) } else { (1.0, shape / r) };
        return Crop { x: (1.0 - w) / 2.0, y: (1.0 - h) / 2.0, w, h };
    };
    let Crop { mut x, mut y, .. } = c;
    if d.grip == Grip::Inside {
        return Crop { x: (x + d.dx).min(1.0 - c.w).max(0.0), y: (y + d.dy).min(1.0 - c.h).max(0.0), ..c };
    }
    let left = matches!(d.grip, Grip::TopLeft | Grip::BottomLeft);
    let top = matches!(d.grip, Grip::TopLeft | Grip::TopRight);
    let (mut right, mut bottom) = (x + c.w, y + c.h);
    if left { x = (x + d.dx).min(right - LEAST).max(0.0) } else { right = (right + d.dx).max(x + LEAST).min(1.0) }
    if top { y = (y + d.dy).min(bottom - LEAST).max(0.0) } else { bottom = (bottom + d.dy).max(y + LEAST).min(1.0) }
    let (mut w, mut h) = (right - x, bottom - y);
    if let Some(r) = ratio {
        // The height follows the width, inside the picture.
        h = w * shape / r;
        let room = if top { bottom } else { 1.0 - y };
        if h > room {
            h = room;
            w = h * r / shape;
        }
        if top { y = bottom - h }
        if left { x = right - w }
    }
    Crop { x, y, w, h }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: Crop, b: (f64, f64, f64, f64)) {
        assert!([(a.x, b.0), (a.y, b.1), (a.w, b.2), (a.h, b.3)].iter().all(|(a, b)| (a - b).abs() < 1e-9), "{a:?} isn't {b:?}");
    }
    /// Left half red, right half blue, with a green top left corner.
    fn picture() -> DynamicImage {
        RgbaImage::from_fn(80, 40, |x, y| if x < 8 && y < 8 { Rgba([0, 255, 0, 255]) } else if x < 40 { Rgba([200, 40, 40, 255]) } else { Rgba([40, 40, 200, 255]) }).into()
    }

    #[test]
    fn turns_and_crops() {
        assert_eq!([-90, 0, 90, 450, 720].map(quarter), [270, 0, 90, 90, 0]);
        let out = draw(picture(), &Edit { turn: 90, ..Default::default() }, false);
        assert_eq!((out.dimensions(), out.get_pixel(39, 0).0), ((40, 80), [0, 255, 0, 255]), "clockwise: the top left goes to the top right");
        let e = Edit { crop: Crop { x: 0.5, y: 0.0, w: 0.5, h: 0.5 }, ..Default::default() };
        let out = draw(picture(), &e, false);
        assert_eq!((out.dimensions(), out.get_pixel(0, 0).0), ((40, 20), [40, 40, 200, 255]));
        assert_eq!(draw(picture(), &e, true).dimensions(), (80, 40));
        // Nonsense from an app doesn't draw outside the picture.
        let e = Edit { crop: Crop { x: 7.0, y: f64::NAN, w: 9.0, h: -1.0 }, straighten: f64::INFINITY, ..Default::default() };
        assert!(draw(picture(), &e, false).width() > 0);
    }

    #[test]
    fn straightening_leaves_no_empty_corners() {
        let plain: DynamicImage = RgbaImage::from_pixel(90, 50, Rgba([9, 99, 199, 255])).into();
        for angle in [-45.0, -7.5, 3.0, 45.0] {
            let out = draw(plain.clone(), &Edit { straighten: angle, ..Default::default() }, false);
            assert!(out.dimensions() == (90, 50) && out.pixels().all(|p| p.0 == [9, 99, 199, 255]), "{angle}");
        }
        // Clockwise: above the middle, the border between the halves moves to the right.
        let out = draw(picture(), &Edit { straighten: 20.0, ..Default::default() }, false);
        assert!(out.get_pixel(43, 5).0[0] > 150 && out.get_pixel(36, 35).0[2] > 150);
    }

    #[test]
    fn light_contrast_and_colour() {
        let one = |e: Edit| draw(RgbaImage::from_pixel(1, 1, Rgba([100, 150, 200, 255])).into(), &e, false).get_pixel(0, 0).0;
        assert_eq!(one(Edit::default()), [100, 150, 200, 255]);
        // Worked out with the current app's own formula.
        assert_eq!(one(Edit { light: 50.0, ..Default::default() }), [132, 175, 215, 255]);
        assert_eq!(one(Edit { contrast: 50.0, ..Default::default() }), [72, 172, 255, 255]);
        let grey = one(Edit { colour: -100.0, ..Default::default() });
        assert!(grey[0] == grey[1] && grey[1] == grey[2]);
    }

    #[test]
    fn crop_boxes() {
        let drag = |ratio, from: Option<(f64, f64, f64, f64)>, grip, dx, dy| dragged(&Drag { shape: 2.0, ratio, from: from.map(|(x, y, w, h)| Crop { x, y, w, h }), grip, dx, dy });
        close(drag(None, None, Grip::Inside, 0.0, 0.0), (0.0, 0.0, 1.0, 1.0));
        close(drag(Some(1.0), None, Grip::Inside, 0.0, 0.0), (0.25, 0.0, 0.5, 1.0));
        close(drag(Some(4.0), None, Grip::Inside, 0.0, 0.0), (0.0, 0.25, 1.0, 0.5));
        close(drag(None, Some((0.2, 0.2, 0.5, 0.5)), Grip::Inside, 0.9, -0.9), (0.5, 0.0, 0.5, 0.5));
        close(drag(None, Some((0.2, 0.2, 0.5, 0.5)), Grip::TopLeft, 0.1, 0.9), (0.3, 0.65, 0.4, 0.05));
        // A square stays square, and inside.
        for grip in [Grip::TopLeft, Grip::TopRight, Grip::BottomLeft, Grip::BottomRight] {
            for (dx, dy) in [(0.6, 0.6), (-0.6, -0.6), (0.6, -0.6), (-0.1, 0.3)] {
                let c = drag(Some(1.0), Some((0.25, 0.25, 0.25, 0.5)), grip, dx, dy);
                assert!((c.w * 2.0 - c.h).abs() < 1e-9 && c.x > -1e-9 && c.y > -1e-9 && c.x + c.w < 1.0 + 1e-9 && c.y + c.h < 1.0 + 1e-9, "{grip:?} {c:?}");
            }
        }
    }

    #[test]
    fn names() {
        assert_eq!(["a.png", "b.JPG", "c.webp", "d.e.gif", "f"].map(name_after), ["a.png", "b.JPG", "c.jpg", "d.e.jpg", "f.jpg"]);
    }
}

//! Document scanner: finds the sheet of paper in a photo, straightens it, cleans it up, and puts the pages in a
//! PDF (src/core/scan.ts).
use image::RgbImage;
use serde::{Deserialize, Serialize};

pub type Point = [f64; 2];
/// Corners, as parts of the picture: top left, top right, bottom right, bottom left.
pub type Quad = [Point; 4];
pub const FULL: Quad = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
/// The longest side of a finished page.
const PAGE: f64 = 2400.0;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    #[default]
    Color,
    Gray,
    Bw,
    Photo,
}

fn grey(p: &[u8; 3]) -> u8 {
    ((u32::from(p[0]) * 77 + u32::from(p[1]) * 150 + u32::from(p[2]) * 29) >> 8) as u8
}
/// Brightness that best splits the picture in dark and light (Otsu).
fn split(gray: &[u8]) -> u8 {
    let mut hist = [0u64; 256];
    gray.iter().for_each(|g| hist[usize::from(*g)] += 1);
    let all = gray.len() as f64;
    let sum: f64 = hist.iter().enumerate().map(|(i, n)| i as f64 * *n as f64).sum();
    let (mut n, mut s, mut best, mut at) = (0.0, 0.0, 0.0, 128);
    for (i, here) in hist.iter().enumerate() {
        n += *here as f64;
        s += i as f64 * *here as f64;
        if n == 0.0 || n == all {
            continue;
        }
        let d = s / n - (sum - s) / (all - n);
        let v = n * (all - n) * d * d;
        if v > best {
            (best, at) = (v, i as u8);
        }
    }
    at
}
fn area(q: &Quad) -> f64 {
    (0..4).map(|i| { let (p, n) = (q[i], q[(i + 1) % 4]); p[0] * n[1] - n[0] * p[1] }).sum::<f64>().abs() / 2.0
}

/// Where the paper is, in a small copy of the photo (about 400 pixels): the biggest light shape, if it has four
/// sides. None when that isn't clear, and the corners are then set by hand.
pub fn find(p: &RgbImage) -> Option<Quad> {
    let (w, h) = (p.width() as usize, p.height() as usize);
    if w < 8 || h < 8 {
        return None;
    }
    let g: Vec<u8> = p.pixels().map(|p| grey(&p.0)).collect();
    // A light blur, so print and grain don't break the sheet up.
    let mut b = vec![0u8; g.len()];
    for y in 0..h {
        for x in 0..w {
            let (mut s, mut n) = (0u32, 0);
            for j in y.saturating_sub(2)..=(y + 2).min(h - 1) {
                for v in &g[j * w + x.saturating_sub(2)..=j * w + (x + 2).min(w - 1)] {
                    s += u32::from(*v);
                    n += 1;
                }
            }
            b[y * w + x] = (s / n) as u8;
        }
    }
    let t = split(&b);
    let mut seen = vec![false; b.len()];
    let mut stack = vec![];
    let (mut best, mut most) = (None, 0);
    for i in 0..b.len() {
        if seen[i] || b[i] <= t {
            continue;
        }
        stack.push(i);
        seen[i] = true;
        let mut n = 0;
        // Its four corners: the points furthest along each diagonal.
        let (mut c, mut v) = ([i; 4], [i64::MAX, i64::MIN, i64::MIN, i64::MAX]);
        let mut rows = vec![(w, 0); h];
        while let Some(k) = stack.pop() {
            let (x, y) = (k % w, k / w);
            n += 1;
            rows[y] = (rows[y].0.min(x), rows[y].1.max(x));
            let (sum, less) = ((x + y) as i64, x as i64 - y as i64);
            for (j, better, now) in [(0, sum < v[0], sum), (1, less > v[1], less), (2, sum > v[2], sum), (3, less < v[3], less)] {
                if better {
                    (v[j], c[j]) = (now, k);
                }
            }
            for (there, to) in [(x > 0, k.wrapping_sub(1)), (x + 1 < w, k + 1), (y > 0, k.wrapping_sub(w)), (y + 1 < h, k + w)] {
                if there && !seen[to] && b[to] > t {
                    seen[to] = true;
                    stack.push(to);
                }
            }
        }
        if n <= most {
            continue;
        }
        most = n;
        let q = c.map(|k| [(k % w) as f64 / (w - 1) as f64, (k / w) as f64 / (h - 1) as f64]);
        // Filled in (pictures on the page leave holes), it has to be about the shape of its four corners.
        let filled: usize = rows.iter().filter(|r| r.0 <= r.1).map(|r| r.1 - r.0 + 1).sum();
        let all = (w * h) as f64;
        let a = area(&q) * all;
        best = (a > 0.15 * all && a < 0.985 * all && (0.88..1.12).contains(&(filled as f64 / a)) && valid(&q)).then_some(q);
    }
    best
}

/// Whether the corners still make a proper shape (not crossed or folded in).
pub fn valid(q: &Quad) -> bool {
    let inside = q.iter().flatten().all(|v| (0.0..=1.0).contains(v));
    inside && area(q) > 0.01 && (0..4).all(|i| {
        let (a, b, c) = (q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
        (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0.0
    })
}
/// Corner number `i` put somewhere else; where it was, if that wouldn't make a page.
pub fn moved(q: Quad, i: usize, to: Point) -> Quad {
    let mut n = q;
    if let Some(c) = n.get_mut(i) {
        *c = to.map(|v| v.clamp(0.0, 1.0));
    }
    if valid(&n) { n } else { q }
}
/// Turned a quarter clockwise.
pub fn turned(q: &Quad) -> Quad {
    [q[3], q[0], q[1], q[2]].map(|[x, y]| [1.0 - y, x])
}

/// Size of the straightened page in pixels.
fn size_of(q: &Quad, w: u32, h: u32) -> (u32, u32) {
    let d = |a: Point, b: Point| ((a[0] - b[0]) * f64::from(w)).hypot((a[1] - b[1]) * f64::from(h));
    let (pw, ph) = (d(q[0], q[1]).max(d(q[3], q[2])), d(q[0], q[3]).max(d(q[1], q[2])));
    let s = (PAGE / pw.max(ph)).min(1.0);
    (((pw * s).round() as u32).max(1), ((ph * s).round() as u32).max(1))
}

/// The part of the picture between the corners, straightened.
fn straighten(src: &RgbImage, q: &Quad, w: u32, h: u32) -> RgbImage {
    let (right, bottom) = (f64::from(src.width() - 1), f64::from(src.height() - 1));
    let [p0, p1, p2, p3] = q.map(|[x, y]| [x * right, y * bottom]);
    // Perspective: from the unit square to the four corners.
    let (dx1, dx2, sx) = (p1[0] - p2[0], p3[0] - p2[0], p0[0] - p1[0] + p2[0] - p3[0]);
    let (dy1, dy2, sy) = (p1[1] - p2[1], p3[1] - p2[1], p0[1] - p1[1] + p2[1] - p3[1]);
    let den = dx1 * dy2 - dx2 * dy1;
    let (g, k) = ((sx * dy2 - dx2 * sy) / den, (dx1 * sy - sx * dy1) / den);
    let (a, b, c) = (p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + k * p3[0], p0[0]);
    let (d, e, f) = (p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + k * p3[1], p0[1]);
    let part = |at: u32, of: u32| if of > 1 { f64::from(at) / f64::from(of - 1) } else { 0.0 };
    RgbImage::from_fn(w, h, |x, y| {
        let (u, v) = (part(x, w), part(y, h));
        let z = g * u + k * v + 1.0;
        let (x, y) = (((a * u + b * v + c) / z).clamp(0.0, right), ((d * u + e * v + f) / z).clamp(0.0, bottom));
        let (x0, y0) = (x as u32, y as u32);
        let (x1, y1) = ((x0 + 1).min(src.width() - 1), (y0 + 1).min(src.height() - 1));
        let (fx, fy) = (x.fract(), y.fract());
        let p = [src.get_pixel(x0, y0), src.get_pixel(x1, y0), src.get_pixel(x0, y1), src.get_pixel(x1, y1)];
        image::Rgb(std::array::from_fn(|n| {
            let v = p.map(|p| f64::from(p.0[n]));
            ((v[0] * (1.0 - fx) + v[1] * fx) * (1.0 - fy) + (v[2] * (1.0 - fx) + v[3] * fx) * fy).round() as u8
        }))
    })
}

/// For every tile, from the ones up to `r` around it.
fn around(from: &[f32], tw: usize, th: usize, r: usize, f: impl Fn(&mut Vec<f32>) -> f32) -> Vec<f32> {
    let mut near = vec![];
    (0..from.len()).map(|i| {
        let (x, y) = (i % tw, i / tw);
        near.clear();
        for j in y.saturating_sub(r)..=(y + r).min(th - 1) {
            near.extend_from_slice(&from[j * tw + x.saturating_sub(r)..=j * tw + (x + r).min(tw - 1)]);
        }
        f(&mut near)
    }).collect()
}
/// Cleans a page up: shadows go and the paper turns white. `Photo` leaves it as it is.
fn clean(mut p: RgbImage, look: Look) -> RgbImage {
    if look == Look::Photo {
        return p;
    }
    let (w, h) = (p.width() as usize, p.height() as usize);
    // The paper's own brightness across the page: the light end of each tile, smoothed.
    let n = ((w.max(h) as f64 / 40.0).round() as usize).max(8);
    let (tw, th) = (w.div_ceil(n), h.div_ceil(n));
    let mut tile = vec![0f32; tw * th];
    for (i, t) in tile.iter_mut().enumerate() {
        let (tx, ty) = (i % tw, i / tw);
        let (mut hist, mut c) = ([0u32; 256], 0);
        for y in (ty * n..h.min((ty + 1) * n)).step_by(2) {
            for x in (tx * n..w.min((tx + 1) * n)).step_by(2) {
                hist[usize::from(grey(&p.get_pixel(x as u32, y as u32).0))] += 1;
                c += 1;
            }
        }
        let (mut at, mut s) = (255, hist[255]);
        while at > 0 && f64::from(s) < f64::from(c) * 0.15 {
            at -= 1;
            s += hist[at];
        }
        *t = at as f32;
    }
    // (Tiles inside a dark picture or thick print take the paper around them.)
    let tile = around(&tile, tw, th, 2, |v| { v.sort_by(f32::total_cmp); v[(v.len() * 4 / 5).min(v.len() - 1)] });
    let tile = around(&tile, tw, th, 1, |v| v.iter().sum::<f32>() / v.len() as f32);
    let between = |at: u32, most: usize| {
        let t = (at as f32 / n as f32 - 0.5).clamp(0.0, (most - 1) as f32);
        (t as usize, (t as usize + 1).min(most - 1), t.fract())
    };
    for (x, y, p) in p.enumerate_pixels_mut() {
        let ((x0, x1, fx), (y0, y1, fy)) = (between(x, tw), between(y, th));
        let row = |y: usize| tile[y * tw + x0] * (1.0 - fx) + tile[y * tw + x1] * fx;
        let paper = (row(y0) * (1.0 - fy) + row(y1) * fy).max(40.0);
        p.0 = if look == Look::Color {
            p.0.map(|v| tone(f32::from(v) / paper))
        } else {
            let v = f32::from(grey(&p.0)) / paper;
            [if look == Look::Gray { tone(v) } else { ((v - 0.6) * 1000.0 + 128.0).clamp(0.0, 255.0) as u8 }; 3]
        };
    }
    p
}
/// 0…1 of the paper's brightness → a darker print on a white page.
fn tone(v: f32) -> u8 {
    if v >= 0.93 { 255 } else if v <= 0.12 { 0 } else { (255.0 * ((v - 0.12) / 0.81).powf(1.15)).round() as u8 }
}

/// The finished page.
pub fn page(photo: &RgbImage, q: &Quad, look: Look) -> RgbImage {
    let (w, h) = size_of(q, photo.width(), photo.height());
    clean(straighten(photo, q, w, h), look)
}

/// Paper size in points: A4 or Letter when the shape is close to one, else as long as A4.
fn paper(w: u32, h: u32) -> (f64, f64) {
    let (long, short) = (f64::from(w.max(h)), f64::from(w.min(h)));
    let r = long / short;
    let (s, l) = if (r - 1.4142).abs() < 0.06 { (595.28, 841.89) } else if (r - 1.2941).abs() < 0.05 { (612.0, 792.0) } else { (841.89 / r, 841.89) };
    if w > h { (l, s) } else { (s, l) }
}
pub struct Sheet {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}
/// A PDF with one JPEG per page. `made`: as 20260131235959.
pub fn pdf(pages: &[Sheet], title: &str, made: &str) -> Vec<u8> {
    let mut out = b"%PDF-1.4\n%\x80\x81\x82\x83\n".to_vec();
    let mut at = vec![];
    let mut object = |out: &mut Vec<u8>, body: &str, data: Option<&[u8]>| {
        at.push(out.len());
        out.extend(format!("{} 0 obj\n{body}\n", at.len()).bytes());
        if let Some(d) = data {
            out.extend(b"stream\n");
            out.extend(d);
            out.extend(b"\nendstream\n");
        }
        out.extend(b"endobj\n");
    };
    let kids: Vec<String> = (0..pages.len()).map(|i| format!("{} 0 R", 4 + i * 3)).collect();
    object(&mut out, "<< /Type /Catalog /Pages 2 0 R >>", None);
    object(&mut out, &format!("<< /Type /Pages /Count {} /Kids [{}] >>", pages.len(), kids.join(" ")), None);
    let hex: String = title.encode_utf16().map(|c| format!("{c:04x}")).collect();
    object(&mut out, &format!("<< /Title <feff{hex}> /Producer (Nimbus) /CreationDate (D:{made}Z) >>"), None);
    for (i, p) in pages.iter().enumerate() {
        let k = 4 + i * 3;
        let (w, h) = paper(p.width, p.height);
        let draw = format!("q {w:.2} 0 0 {h:.2} 0 0 cm /I Do Q");
        object(&mut out, &format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.2} {h:.2}] /Resources << /XObject << /I {} 0 R >> >> /Contents {} 0 R >>", k + 1, k + 2), None);
        object(&mut out, &format!("<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>", p.width, p.height, p.jpeg.len()), Some(&p.jpeg));
        object(&mut out, &format!("<< /Length {} >>", draw.len()), Some(draw.as_bytes()));
    }
    let list = out.len();
    let rows: String = at.iter().map(|o| format!("{o:010} 00000 n \n")).collect();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n{rows}trailer\n<< /Size {} /Root 1 0 R /Info 3 0 R >>\nstartxref\n{list}\n%%EOF\n", at.len() + 1, at.len() + 1).bytes());
    out
}

/// A sheet with print on a dark table, photographed at an angle: for tests, and for walking through the screens.
#[cfg(any(test, feature = "demo"))]
pub fn sample(w: u32, h: u32) -> (RgbImage, Quad) {
    let q: Quad = [[0.2, 0.12], [0.82, 0.2], [0.76, 0.9], [0.12, 0.8]];
    let inside = |x: f64, y: f64| (0..4).all(|i| { let (a, b) = (q[i], q[(i + 1) % 4]); (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0.0 });
    let photo = RgbImage::from_fn(w, h, |x, y| {
        let (x, y) = (f64::from(x) / f64::from(w - 1), f64::from(y) / f64::from(h - 1));
        let grain = ((x * 9973.0 + y * 7919.0) % 1.0) * 14.0;
        if !inside(x, y) {
            return image::Rgb([75.0, 58.0, 46.0].map(|c| (c + grain) as u8));
        }
        // The lines lean like the sheet does.
        let (u, v) = (x + 0.09 * (y - 0.12), y - 0.13 * (x - 0.2));
        let line = ((v - 0.24) * 36.0).floor();
        let print = (line >= 0.0 && line < 18.0 && line as i64 % 2 == 0 && u > 0.29 && u < 0.72 - 0.05 * (line * 1.7 % 3.0) && (u * 48.0 + line * 2.3) % 5.0 > 0.7) || (v > 0.18 && v < 0.21 && u > 0.29 && u < 0.52);
        let v = (if print { 40.0 } else { 225.0 - x * 60.0 }) + grain;
        image::Rgb([v as u8, v as u8, (v * 0.95) as u8])
    });
    (photo, q)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(p: &RgbImage, x: f64, y: f64) -> u8 {
        p.get_pixel((x * f64::from(p.width() - 1)).round() as u32, (y * f64::from(p.height() - 1)).round() as u32).0[0]
    }

    #[test]
    fn finds_and_cleans_a_sheet() {
        let (photo, q) = sample(300, 400);
        let found = find(&photo).unwrap();
        assert!(found.iter().zip(&q).all(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]) < 0.025), "{found:?}");
        assert_eq!(find(&RgbImage::from_pixel(200, 200, image::Rgb([200; 3]))), None);
        let plate = RgbImage::from_fn(200, 200, |x, y| image::Rgb([if (f64::from(x) - 100.0).hypot(f64::from(y) - 100.0) < 80.0 { 220 } else { 30 }; 3]));
        assert_eq!(find(&plate), None, "a round plate isn't a page");
        for look in [Look::Color, Look::Gray, Look::Bw] {
            let p = page(&photo, &q, look);
            assert!([(0.05, 0.05), (0.95, 0.95), (0.95, 0.05)].iter().all(|(x, y)| at(&p, *x, *y) > 245), "{look:?}: white from corner to corner");
            let dark = p.pixels().filter(|p| p.0[0] < 90).count() as f64 / f64::from(p.width() * p.height());
            assert!((0.05..0.4).contains(&dark), "{look:?}: the print is still there ({dark})");
        }
        let same = page(&photo, &FULL, Look::Photo);
        assert!(same.iter().zip(photo.iter()).all(|(a, b)| a.abs_diff(*b) <= 1));
        let red = clean(RgbImage::from_fn(100, 100, |x, _| image::Rgb(if (40..60).contains(&x) { [200, 30, 30] } else { [210, 200, 180] })), Look::Color);
        assert!(red.get_pixel(50, 50).0[0] > 150 && red.get_pixel(50, 50).0[1] < 60, "a red stamp stays red");
        assert_eq!(size_of(&[[0.0, 0.0], [0.5, 0.0], [0.5, 1.0], [0.0, 1.0]], 4000, 3000), (1600, 2400));
        // Tiny ones and odd shapes don't break it.
        for (w, h) in [(1, 1), (1, 500), (500, 1), (9, 9)] {
            let i = RgbImage::from_pixel(w, h, image::Rgb([90; 3]));
            find(&i);
            page(&i, &FULL, Look::Color);
        }
    }

    #[test]
    fn corners_stay_a_page() {
        let (_, q) = sample(10, 10);
        assert!(valid(&q) && valid(&FULL) && !valid(&[[0.0, 0.0], [1.0, 1.0], [1.0, 0.0], [0.0, 1.0]]));
        assert_eq!(moved(q, 0, [-3.0, 0.1])[0], [0.0, 0.1]);
        assert_eq!(moved(q, 0, [0.9, 0.95]), q, "folded over");
        assert_eq!(moved(q, 9, [0.0, 0.0]), q);
        let around = turned(&turned(&turned(&turned(&q))));
        assert!(valid(&turned(&q)) && around.iter().flatten().zip(q.iter().flatten()).all(|(a, b)| (a - b).abs() < 1e-9));
    }

    #[test]
    fn pages_become_a_pdf() {
        assert_eq!([paper(1000, 1414), paper(1414, 1000), paper(1700, 2200)], [(595.28, 841.89), (841.89, 595.28), (612.0, 792.0)]);
        let sheet = |n: usize, width, height| Sheet { jpeg: vec![7; n], width, height };
        let b = pdf(&[sheet(300, 100, 141), sheet(50, 141, 100)], "Scan é (1)", "20260101000000");
        let find = |what: &[u8]| b.windows(what.len()).rposition(|w| w == what).unwrap();
        let list = find(b"xref\n0 ");
        let rows: Vec<usize> = String::from_utf8_lossy(&b[list..]).lines().filter(|l| l.ends_with(" n ")).map(|l| l[..10].parse().unwrap()).collect();
        assert_eq!(rows.len(), 9);
        assert!(rows.iter().enumerate().all(|(i, o)| b[*o..].starts_with(format!("{} 0 obj", i + 1).as_bytes())));
        assert!(String::from_utf8_lossy(&b).contains("/Title <feff005300630061006e002000e90020002800310029>"));
    }
}

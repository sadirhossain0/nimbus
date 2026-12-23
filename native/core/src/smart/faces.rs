//! Faces in a photo, as 128 numbers each, and which of them are the same person (src/core/faceMath.ts).
//! YuNet finds faces with five points on each; the face is turned so those are where SFace expects them.
use super::{dot, flat, load, seen, unit, Small};
use image::{DynamicImage, Rgb, RgbImage};
use rten::Model;
use std::collections::{HashMap, HashSet};
use std::path::Path;

const DET: usize = 640;
const REC: usize = 112;
/// Smaller ones say too little about who it is.
const LEAST: f32 = 16.0;
const MANY: usize = 20;
/// Where the eyes, nose and corners of the mouth belong.
const TEMPLATE: [(f32, f32); 5] = [(38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366), (41.5493, 92.3655), (70.7299, 92.2041)];

#[derive(Clone, Debug, PartialEq)]
struct Raw {
    at: [f32; 4],
    score: f32,
    pts: [(f32, f32); 5],
}
#[derive(Clone, Debug)]
pub struct Face {
    /// Left, top, width, height, as parts of the picture.
    pub at: [f32; 4],
    pub score: f32,
    /// Its width in pixels.
    pub size: f32,
    pub v: Vec<f32>,
}

fn overlap(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let w = (a[0] + a[2]).min(b[0] + b[2]) - a[0].max(b[0]);
    let h = (a[1] + a[3]).min(b[1] + b[3]) - a[1].max(b[1]);
    let i = w.max(0.0) * h.max(0.0);
    i / (a[2] * a[3] + b[2] * b[3] - i + 1e-9)
}
/// The model's answers for a picture drawn into its square at this scale. `out`: for 8, 16 and 32 pixels, how sure, box and points.
fn decode(out: [[&[f32]; 4]; 3], k: f32) -> Vec<Raw> {
    let mut all = vec![];
    for (s, [cls, obj, bb, kp]) in [8usize, 16, 32].into_iter().zip(out) {
        let (cols, step) = (DET / s, s as f32);
        for i in 0..cls.len() {
            let score = (cls[i].clamp(0.0, 1.0) * obj[i].clamp(0.0, 1.0)).sqrt();
            let (Some(b), Some(p)) = (bb.get(i * 4..i * 4 + 4), kp.get(i * 10..i * 10 + 10)) else { break };
            if score < 0.6 {
                continue;
            }
            let (r, c) = ((i / cols) as f32, (i % cols) as f32);
            let (cx, cy, w, h) = ((c + b[0]) * step, (r + b[1]) * step, b[2].exp() * step, b[3].exp() * step);
            all.push(Raw { at: [(cx - w / 2.0) / k, (cy - h / 2.0) / k, w / k, h / k], score, pts: std::array::from_fn(|n| ((p[n * 2] + c) * step / k, (p[n * 2 + 1] + r) * step / k)) });
        }
    }
    all.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut keep: Vec<Raw> = vec![];
    for f in all {
        if keep.iter().all(|g| overlap(&f.at, &g.at) < 0.3) {
            keep.push(f);
        }
    }
    keep
}
/// How to turn, grow and move these points onto the template: x' = a·x − b·y + tx, y' = b·x + a·y + ty.
fn align(p: &[(f32, f32); 5]) -> (f32, f32, f32, f32) {
    let mid = |q: &[(f32, f32); 5]| q.iter().fold((0.0, 0.0), |m, x| (m.0 + x.0 / 5.0, m.1 + x.1 / 5.0));
    let ((sx, sy), (dx, dy)) = (mid(p), mid(&TEMPLATE));
    let (mut a, mut b, mut n) = (0.0, 0.0, 0.0);
    for (s, d) in p.iter().zip(&TEMPLATE) {
        let (px, py, qx, qy) = (s.0 - sx, s.1 - sy, d.0 - dx, d.1 - dy);
        a += px * qx + py * qy;
        b += px * qy - py * qx;
        n += px * px + py * py;
    }
    let n = if n > 0.0 { n } else { 1.0 };
    let (a, b) = (a / n, b / n);
    (a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy))
}
fn between(p: &RgbImage, x: f32, y: f32) -> [f32; 3] {
    let at = |x: f32, y: f32| if x < 0.0 || y < 0.0 { Rgb([0; 3]) } else { p.get_pixel_checked(x as u32, y as u32).copied().unwrap_or(Rgb([0; 3])) };
    let (l, t) = (x.floor(), y.floor());
    let (u, v) = (x - l, y - t);
    let (a, b, c, d) = (at(l, t), at(l + 1.0, t), at(l, t + 1.0), at(l + 1.0, t + 1.0));
    std::array::from_fn(|i| (f32::from(a[i]) * (1.0 - u) + f32::from(b[i]) * u) * (1.0 - v) + (f32::from(c[i]) * (1.0 - u) + f32::from(d[i]) * u) * v)
}

pub struct Finder {
    find: Model,
    describe: Model,
}
impl Finder {
    pub fn at(find: &Path, describe: &Path) -> Result<Finder, String> {
        Ok(Finder { find: load(find)?, describe: load(describe)? })
    }
    pub fn faces(&self, photo: &DynamicImage) -> Result<Vec<Face>, String> {
        let p = photo.to_rgb8();
        let (w, h) = (p.width() as f32, p.height() as f32);
        let k = DET as f32 / w.max(h).max(1.0);
        let small = image::imageops::resize(&p, ((w * k).round() as u32).max(1), ((h * k).round() as u32).max(1), image::imageops::FilterType::Triangle);
        // Blue, green, red: it was taught that way. Black around the picture.
        let mut data = vec![0f32; 3 * DET * DET];
        for (x, y, c) in small.enumerate_pixels().filter(|(x, y, _)| *x < DET as u32 && *y < DET as u32) {
            for i in 0..3 {
                data[i * DET * DET + y as usize * DET + x as usize] = f32::from(c[2 - i]);
            }
        }
        let out: Vec<Vec<f32>> = seen(&self.find, "input", [1, 3, DET, DET], data)?.iter().map(flat).collect();
        if out.len() != 12 {
            return Err("not a face finder".into());
        }
        let found = decode(std::array::from_fn(|s| std::array::from_fn(|k| out[k * 3 + s].as_slice())), k);
        found.into_iter().take(MANY).filter(|f| f.at[2] >= LEAST).map(|f| {
            let (a, b, tx, ty) = align(&f.pts);
            // Backwards: where each pixel of the small picture comes from.
            let n = a * a + b * b;
            let mut data = vec![0f32; 3 * REC * REC];
            for y in 0..REC {
                for x in 0..REC {
                    let (u, v) = (x as f32 + 0.5 - tx, y as f32 + 0.5 - ty);
                    let c = between(&p, (a * u + b * v) / n - 0.5, (a * v - b * u) / n - 0.5);
                    for i in 0..3 {
                        data[i * REC * REC + y * REC + x] = c[i];
                    }
                }
            }
            let v = seen(&self.describe, "data", [1, 3, REC, REC], data)?.first().map(|t| unit(&flat(t))).ok_or("nothing seen")?;
            Ok(Face { at: [f.at[0] / w, f.at[1] / h, f.at[2] / w, f.at[3] / h], score: f.score, size: f.at[2], v })
        }).collect()
    }
}

/// A square around a face, a bit bigger than it.
pub fn portrait(photo: &DynamicImage, at: &[f32; 4], side: u32) -> RgbImage {
    let (w, h) = (photo.width() as f32, photo.height() as f32);
    let s = ((at[2] * w).max(at[3] * h) * 1.5).clamp(1.0, w.min(h).max(1.0));
    let x = ((at[0] + at[2] / 2.0) * w - s / 2.0).clamp(0.0, w - s);
    let y = ((at[1] + at[3] / 2.0) * h - s / 2.0).clamp(0.0, h - s);
    photo.crop_imm(x as u32, y as u32, s as u32, s as u32).resize_exact(side, side, image::imageops::FilterType::Triangle).to_rgb8()
}

// ---- who's who ----------------------------------------------------------------------------------

/// A face joins the closest person if it's at least this close to their average face.
const JOIN: f32 = 0.5;
/// Two people whose average faces are this close are one.
const SAME: f32 = 0.6;
/// Smaller faces can join a person but don't start one: too blurry to be sure.
const SEED: f32 = 28.0;

pub struct Seen<'a> {
    pub id: &'a str,
    pub v: &'a Small,
    pub size: f32,
    pub score: f32,
}
/// Someone the person using the app said something about: faces that are them, and faces that aren't.
#[derive(Clone, Debug, Default)]
pub struct Known {
    pub id: String,
    pub yes: Vec<String>,
    pub no: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Person {
    pub id: String,
    pub faces: Vec<String>,
}
struct Group {
    id: String,
    known: bool,
    sum: Vec<f32>,
    mid: Vec<f32>,
    faces: Vec<String>,
    no: HashSet<String>,
}
impl Group {
    fn new(id: &str, known: bool) -> Group {
        Group { id: id.into(), known, sum: vec![0.0; 128], mid: vec![0.0; 128], faces: vec![], no: HashSet::new() }
    }
    fn add(&mut self, id: &str, v: &[f32]) {
        self.sum.iter_mut().zip(v).for_each(|(s, x)| *s += x);
        self.faces.push(id.into());
    }
}

/// Known people keep their id; new ones get that of their clearest face.
pub fn people(faces: &[Seen], known: &[Known]) -> Vec<Person> {
    let all: HashMap<&str, Vec<f32>> = faces.iter().map(|f| (f.id, f.v.full())).collect();
    let mut taken: HashSet<&str> = HashSet::new();
    let mut groups: Vec<Group> = vec![];
    for k in known {
        let mut g = Group::new(&k.id, true);
        g.no = k.no.iter().cloned().collect();
        for y in &k.yes {
            if let Some((id, v)) = all.get_key_value(y.as_str()).filter(|(id, _)| !taken.contains(*id)) {
                g.add(id, v);
                taken.insert(id);
            }
        }
        g.mid = unit(&g.sum);
        groups.push(g);
    }
    // The clearest first: they make better averages.
    let mut order: Vec<&Seen> = faces.iter().filter(|f| !taken.contains(f.id)).collect();
    order.sort_by(|a, b| (b.size * b.score).total_cmp(&(a.size * a.score)).then_with(|| a.id.cmp(b.id)));
    for f in order {
        let v = &all[f.id];
        let best = groups.iter().enumerate().filter(|(_, g)| !g.faces.is_empty() && !g.no.contains(f.id)).map(|(i, g)| (i, dot(v, &g.mid))).filter(|x| x.1 >= JOIN).max_by(|a, b| a.1.total_cmp(&b.1));
        let i = match best {
            Some((i, _)) => i,
            None if f.size < SEED => continue,
            None => { groups.push(Group::new(f.id, false)); groups.len() - 1 }
        };
        groups[i].add(f.id, v);
        groups[i].mid = unit(&groups[i].sum);
    }
    // Some turn out to be one person. Never two that are both known: that's for the person using the app to say.
    let mut again = true;
    while std::mem::take(&mut again) {
        for i in 0..groups.len() {
            for j in i + 1..groups.len() {
                let (a, b) = (&groups[i], &groups[j]);
                if a.faces.is_empty() || b.faces.is_empty() || (a.known && b.known) || dot(&a.mid, &b.mid) < SAME {
                    continue;
                }
                let (keep, gone) = if b.known || (!a.known && b.faces.len() > a.faces.len()) { (j, i) } else { (i, j) };
                let (stay, go): (Vec<String>, Vec<String>) = std::mem::take(&mut groups[gone].faces).into_iter().partition(|f| groups[keep].no.contains(f));
                again |= !go.is_empty();
                for f in &go {
                    groups[keep].add(f, &all[f.as_str()]);
                }
                groups[gone].sum = vec![0.0; 128];
                for f in &stay {
                    groups[gone].add(f, &all[f.as_str()]);
                }
                for i in [keep, gone] {
                    groups[i].mid = unit(&groups[i].sum);
                }
            }
        }
    }
    groups.into_iter().filter(|g| !g.faces.is_empty()).map(|g| Person { id: g.id, faces: g.faces }).collect()
}
#[cfg(test)]
mod tests {
    use super::*;

    fn vec_at(a: usize, b: usize, mix: f32) -> Small {
        let mut v = vec![0.0; 128];
        v[a] = 1.0;
        v[b] += mix;
        Small::of(&unit(&v))
    }
    fn faces<'a>(v: &'a [(&'a str, Small, f32)]) -> Vec<Seen<'a>> {
        v.iter().map(|(id, v, size)| Seen { id, v, size: *size, score: 0.9 }).collect()
    }

    #[test]
    fn faces_become_people() {
        let v = [("a#0", vec_at(0, 9, 0.2), 90.0), ("b#0", vec_at(0, 8, 0.2), 60.0), ("c#0", vec_at(1, 9, 0.2), 80.0), ("d#0", vec_at(1, 8, 0.3), 20.0), ("e#0", vec_at(5, 6, 0.1), 20.0)];
        let p = people(&faces(&v), &[]);
        assert_eq!(p.iter().map(|p| (p.id.as_str(), p.faces.len())).collect::<Vec<_>>(), [("a#0", 2), ("c#0", 2)]);
        // Two known ones stay two, and a face that isn't someone starts its own.
        let known = [Known { id: "x".into(), yes: vec!["c#0".into()], no: vec![] }, Known { id: "y".into(), yes: vec!["a#0".into()], no: vec!["b#0".into()] }];
        let p = people(&faces(&v), &known);
        assert_eq!(p.iter().map(|p| (p.id.as_str(), p.faces.join(" "))).collect::<Vec<_>>(), [("x", "c#0 d#0".to_string()), ("y", "a#0".into()), ("b#0", "b#0".into())]);
    }
    #[test]
    fn a_turned_face_is_put_straight() {
        // The template itself, twice as big, turned a quarter and moved.
        let p = TEMPLATE.map(|(x, y)| (300.0 - 2.0 * y, 40.0 + 2.0 * x));
        let (a, b, tx, ty) = align(&p);
        for (s, d) in p.iter().zip(&TEMPLATE) {
            assert!((a * s.0 - b * s.1 + tx - d.0).abs() < 0.01 && (b * s.0 + a * s.1 + ty - d.1).abs() < 0.01);
        }
    }
    #[test]
    fn the_same_face_counts_once() {
        let (mut cls, mut obj, mut bb, mut kp) = (vec![0.0; 6400], vec![0.0; 6400], vec![0.0; 25600], vec![0.0; 64000]);
        for (i, s) in [(81, 0.9), (82, 0.8), (3000, 0.95)] {
            (cls[i], obj[i]) = (s, s);
            (bb[i * 4 + 2], bb[i * 4 + 3]) = (2.0, 2.0);
            kp[i * 10] = 1.0;
        }
        let none: [&[f32]; 4] = [&[], &[], &[], &[]];
        let f = decode([[&cls, &obj, &bb, &kp], none, none], 0.5);
        assert_eq!(f.iter().map(|f| f.score).collect::<Vec<_>>(), [0.95, 0.9]);
        assert_eq!(f[1].pts[0], (32.0, 16.0));
        assert!((f[1].at[2] - 2f32.exp() * 16.0).abs() < 0.01);
    }
}

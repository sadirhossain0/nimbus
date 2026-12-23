//! What's written in a picture (PP-OCRv6, Apache-2.0): one model finds the lines, another reads each. Latin letters with their
//! accents, numbers, Chinese and Japanese.
use super::{flat, load, seen};
use image::{imageops::FilterType, DynamicImage, RgbImage};
use rten::Model;
use std::path::Path;

/// Big enough for a page of text, small enough for a phone.
const SIDE: u32 = 1280;
const TALL: usize = 48;
const WIDEST: usize = 1600;
const LINES: usize = 300;
/// How sure the finder must be of a pixel, and of a whole line.
const PIXEL: f32 = 0.2;
const LINE: f32 = 0.4;
/// Lines found are a bit thinner than the letters.
const GROW: f32 = 1.4;
const SURE: f32 = 0.7;

type P = (f32, f32);

pub struct Reader {
    find: Model,
    read: Model,
    letters: Vec<String>,
}

/// The letters the model knows, out of its description.
fn letters(yml: &str) -> Vec<String> {
    let mut out: Vec<String> = yml.lines().skip_while(|l| l.trim() != "character_dict:").skip(1).map_while(|l| l.trim_start().strip_prefix("- ").or(l.trim_start().strip_prefix('-'))).map(|l| {
        let t = l.trim_matches(' ');
        match (t.strip_prefix('\'').and_then(|t| t.strip_suffix('\'')), t.strip_prefix('"').and_then(|_| serde_json::from_str::<String>(t).ok())) {
            (Some(q), _) => q.replace("''", "'"),
            (_, Some(q)) => q,
            _ => t.to_string(),
        }
    }).collect();
    out.push(" ".into());
    out
}

/// The smallest turned box around these points: a corner, the way along it and down it, and both lengths.
fn boxed(points: &mut Vec<P>) -> Option<(P, P, P, f32, f32)> {
    points.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let half = |it: &mut dyn Iterator<Item = &P>| {
        let mut h: Vec<P> = vec![];
        for p in it {
            while h.len() > 1 && { let (a, b) = (h[h.len() - 2], h[h.len() - 1]); (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0) <= 0.0 } {
                h.pop();
            }
            h.push(*p);
        }
        h.pop();
        h
    };
    let mut hull = half(&mut points.iter());
    hull.extend(half(&mut points.iter().rev()));
    let mut best: Option<(f32, P, P, P, f32, f32)> = None;
    for i in 0..hull.len() {
        let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
        let l = (b.0 - a.0).hypot(b.1 - a.1);
        if l < 0.01 {
            continue;
        }
        let (u, v) = (((b.0 - a.0) / l, (b.1 - a.1) / l), (-(b.1 - a.1) / l, (b.0 - a.0) / l));
        let along = |d: P| hull.iter().map(|p| p.0 * d.0 + p.1 * d.1).fold((f32::MAX, f32::MIN), |m, x| (m.0.min(x), m.1.max(x)));
        let ((u0, u1), (v0, v1)) = (along(u), along(v));
        let (w, h) = (u1 - u0, v1 - v0);
        if best.as_ref().is_none_or(|b| w * h < b.0) {
            best = Some((w * h, (u.0 * u0 + v.0 * v0, u.1 * u0 + v.1 * v0), u, v, w, h));
        }
    }
    let (_, c, u, v, w, h) = best?;
    // Turned so that reading goes right, or down when it's upright.
    let corners = [c, (c.0 + u.0 * w, c.1 + u.1 * w), (c.0 + u.0 * w + v.0 * h, c.1 + u.1 * w + v.1 * h), (c.0 + v.0 * h, c.1 + v.1 * h)];
    let first = (0..4).min_by(|a, b| (corners[*a].0 + corners[*a].1).total_cmp(&(corners[*b].0 + corners[*b].1)))?;
    let (o, r, d) = (corners[first], corners[(first + 1) % 4], corners[(first + 3) % 4]);
    let (a, b) = ((r.0 - o.0, r.1 - o.1), (d.0 - o.0, d.1 - o.1));
    let (la, lb) = (a.0.hypot(a.1), b.0.hypot(b.1));
    let one = |p: P, l: f32| (p.0 / l.max(0.01), p.1 / l.max(0.01));
    Some((o, one(a, la), one(b, lb), la, lb))
}

/// Lines in the finder's map of how likely each pixel is text.
fn lines(map: &[f32], w: usize, h: usize) -> Vec<(P, P, P, f32, f32)> {
    let mut been = vec![false; map.len()];
    let mut out = vec![];
    for start in 0..map.len() {
        if been[start] || map[start] <= PIXEL {
            continue;
        }
        let (mut todo, mut edge, mut sum, mut n) = (vec![start], vec![], 0f32, 0usize);
        been[start] = true;
        while let Some(i) = todo.pop() {
            let (x, y) = (i % w, i / w);
            (sum, n) = (sum + map[i], n + 1);
            let mut inside = true;
            for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                let (nx, ny) = (x as i32 + dx, y as i32 + dy);
                if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 || map[ny as usize * w + nx as usize] <= PIXEL {
                    inside = false;
                } else if !std::mem::replace(&mut been[ny as usize * w + nx as usize], true) {
                    todo.push(ny as usize * w + nx as usize);
                }
            }
            if !inside {
                edge.extend([(x as f32, y as f32), (x as f32 + 1.0, y as f32), (x as f32, y as f32 + 1.0), (x as f32 + 1.0, y as f32 + 1.0)]);
            }
        }
        if n < 12 || sum / (n as f32) < LINE {
            continue;
        }
        let Some((o, u, v, lw, lh)) = boxed(&mut edge) else { continue };
        if lw.min(lh) < 3.0 {
            continue;
        }
        let g = lw * lh * GROW / (2.0 * (lw + lh));
        out.push(((o.0 - (u.0 + v.0) * g, o.1 - (u.1 + v.1) * g), u, v, lw + 2.0 * g, lh + 2.0 * g));
        if out.len() >= LINES {
            break;
        }
    }
    out
}

/// One line put straight, as the reader wants it.
fn strip(p: &RgbImage, (mut o, mut u, mut v, mut w, mut h): (P, P, P, f32, f32)) -> (usize, Vec<f32>) {
    if h > w * 1.5 {
        // Upright, reading down: turned to read right.
        (o, u, v, w, h) = ((o.0 + u.0 * w, o.1 + u.1 * w), v, (-u.0, -u.1), h, w);
    }
    let wide = ((TALL as f32 * w / h.max(1.0)).round() as usize).clamp(16, WIDEST);
    // More than one look per pixel where it gets smaller.
    let n = ((h / TALL as f32).ceil() as usize).clamp(1, 4);
    let mut data = vec![0f32; 3 * TALL * wide];
    let (pw, ph) = (p.width() as f32 - 1.0, p.height() as f32 - 1.0);
    for y in 0..TALL * n {
        for x in 0..wide * n {
            let (a, b) = ((x as f32 + 0.5) / (wide * n) as f32 * w, (y as f32 + 0.5) / (TALL * n) as f32 * h);
            let (sx, sy) = ((o.0 + u.0 * a + v.0 * b - 0.5).clamp(0.0, pw), (o.1 + u.1 * a + v.1 * b - 0.5).clamp(0.0, ph));
            let (l, t) = (sx as u32, sy as u32);
            let (r, d) = ((l + 1).min(p.width() - 1), (t + 1).min(p.height() - 1));
            let (fx, fy) = (sx.fract(), sy.fract());
            let (c00, c10, c01, c11) = (p.get_pixel(l, t), p.get_pixel(r, t), p.get_pixel(l, d), p.get_pixel(r, d));
            for i in 0..3 {
                let c = 2 - i;
                let c = (f32::from(c00[c]) * (1.0 - fx) + f32::from(c10[c]) * fx) * (1.0 - fy) + (f32::from(c01[c]) * (1.0 - fx) + f32::from(c11[c]) * fx) * fy;
                data[i * TALL * wide + y / n * wide + x / n] += (c / 127.5 - 1.0) / (n * n) as f32;
            }
        }
    }
    (wide, data)
}

/// The most likely letter at each step; the same one again, or none (0), isn't a new letter.
fn spelled(out: &[f32], letters: &[String]) -> (String, f32) {
    let (mut text, mut sum, mut n, mut last) = (String::new(), 0.0, 0, 0);
    for step in out.chunks_exact(letters.len() + 1) {
        let (i, p) = step.iter().copied().enumerate().max_by(|a, b| a.1.total_cmp(&b.1)).unwrap_or((0, 0.0));
        if i > 0 && i != last {
            text += &letters[i - 1];
            sum += p;
            n += 1;
        }
        last = i;
    }
    (text, if n > 0 { sum / n as f32 } else { 0.0 })
}

/// Top to bottom; pieces next to each other are one line.
fn in_order(mut all: Vec<(P, f32, String)>) -> String {
    all.sort_by(|a, b| a.0 .1.total_cmp(&b.0 .1));
    let mut rows: Vec<Vec<(P, f32, String)>> = vec![];
    for l in all {
        match rows.last_mut().filter(|r| r.last().is_some_and(|b| l.0 .1 - b.0 .1 < l.1.min(b.1) * 0.5)) {
            Some(r) => r.push(l),
            None => rows.push(vec![l]),
        }
    }
    rows.into_iter().map(|mut r| {
        r.sort_by(|a, b| a.0 .0.total_cmp(&b.0 .0));
        r.into_iter().map(|l| l.2).collect::<Vec<_>>().join(" ")
    }).collect::<Vec<_>>().join("\n")
}

impl Reader {
    pub fn at(find: &Path, read: &Path, about: &Path) -> Result<Reader, String> {
        let letters = letters(&std::fs::read_to_string(about).map_err(|e| e.to_string())?);
        if letters.len() < 100 {
            return Err("no letters".into());
        }
        Ok(Reader { find: load(find)?, read: load(read)?, letters })
    }
    pub fn text(&self, photo: &DynamicImage) -> Result<String, String> {
        // Letters in a small picture are read better a bit bigger.
        let most = photo.width().max(photo.height()).max(1);
        let k = if most > SIDE { f64::from(SIDE) / f64::from(most) } else { (f64::from(SIDE) / f64::from(most)).min(1.5) };
        let to = |n: u32| (((f64::from(n) * k / 32.0).round() as u32) * 32).max(32);
        let (w, h) = (to(photo.width()), to(photo.height()));
        let small = photo.resize_exact(w, h, FilterType::Triangle).to_rgb8();
        let mut data = Vec::with_capacity((3 * w * h) as usize);
        for (i, (m, s)) in [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)].into_iter().enumerate() {
            data.extend(small.pixels().map(|p| (f32::from(p[2 - i]) / 255.0 - m) / s));
        }
        let map = seen(&self.find, "x", [1, 3, h as usize, w as usize], data)?.first().map(flat).unwrap_or_default();
        if map.len() != (w * h) as usize {
            return Err("not a line finder".into());
        }
        // Read from the photo itself, where the letters are sharper.
        let full = photo.to_rgb8();
        let (kx, ky) = (full.width() as f32 / w as f32, full.height() as f32 / h as f32);
        let mut all = vec![];
        for (o, u, v, lw, lh) in lines(&map, w as usize, h as usize) {
            let k = (kx + ky) / 2.0;
            let line = ((o.0 * kx, o.1 * ky), u, v, lw * k, lh * k);
            let middle = (line.0 .0, line.0 .1 + line.4 / 2.0);
            let (wide, data) = strip(&full, line);
            let out = seen(&self.read, "x", [1, 3, TALL, wide], data)?.first().map(flat).unwrap_or_default();
            let (text, sure) = spelled(&out, &self.letters);
            if sure >= SURE && !text.trim().is_empty() {
                all.push((middle, line.4.min(line.3), text.trim().to_string()));
            }
        }
        Ok(in_order(all))
    }
}

/// Without what patterns and noise are taken for: letters and numbers stay, with the marks among them.
pub fn tidy(raw: &str, most: usize) -> String {
    let good = |w: &&str| { let n = w.chars().filter(|c| c.is_alphanumeric()).count(); n > 0 && n * 2 >= w.chars().count() };
    let lines: Vec<String> = raw.lines().map(|l| l.split_whitespace().filter(good).collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect();
    lines.join("\n").chars().take(most).collect()
}

/// Upper or lower case and accents don't matter when looking for words.
pub fn plain(s: &str) -> String {
    use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};
    s.nfkd().filter(|c| !matches!(c, '\u{300}'..='\u{36f}') || !is_combining_mark(*c)).collect::<String>().to_lowercase()
}
/// The line around the first of the words, if all are there: what's before it, the word, and after.
pub fn found(text: &str, words: &[String]) -> Option<[String; 3]> {
    let words: Vec<String> = words.iter().map(|w| plain(w)).filter(|w| w.chars().count() > 1).collect();
    let low = plain(text);
    let first = words.first().filter(|_| words.iter().all(|w| low.contains(w.as_str())))?;
    // Letter by letter, so the place in the plain text is found in the real one.
    let spread: Vec<(String, char)> = text.chars().map(|c| (plain(&c.to_string()), c)).collect();
    let at = low.find(first.as_str())?;
    let (mut n, mut from, mut to) = (0, None, spread.len());
    for (i, (p, _)) in spread.iter().enumerate() {
        if from.is_none() && n + p.len() > at {
            from = Some(i);
        }
        n += p.len();
        if n >= at + first.len() {
            to = i + 1;
            break;
        }
    }
    let from = from?;
    let part = |a: usize, b: usize| spread[a..b].iter().map(|x| x.1).collect::<String>();
    let start = spread[..from].iter().rposition(|x| x.1 == '\n').map_or(0, |i| i + 1).max(from.saturating_sub(18));
    // From the start of a word, when there's one.
    let start = if start > 0 && spread[start - 1].1 != '\n' { spread[start..from].iter().position(|x| x.1 == ' ').map_or(start, |i| start + i + 1) } else { start };
    let end = spread[to..].iter().position(|x| x.1 == '\n').map_or(spread.len(), |i| to + i).min(to + 60);
    let cut = |i: usize| i > 0 && i < spread.len() && spread[i - 1].1 != '\n' && spread[i].1 != '\n';
    Some([format!("{}{}", if cut(start) { "…" } else { "" }, part(start, from)), part(from, to), format!("{}{}", part(to, end), if cut(end) { "…" } else { "" })])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_list_of_letters() {
        let l = letters("a: 1\n  character_dict:\n  - '!'\n  - ''''\n  - \"\\\"\"\n  - $\n  - '0'\n  - é\nmore: 2\n");
        assert_eq!(l, ["!", "'", "\"", "$", "0", "é", " "]);
    }
    #[test]
    fn spells_without_doubles() {
        let l: Vec<String> = ["a", "b"].map(String::from).into();
        let at = |i: usize| { let mut v = [0.1; 3]; v[i] = 0.8; v };
        let (t, p) = spelled(&[at(1), at(1), at(0), at(1), at(2), at(2), at(0)].concat(), &l);
        assert_eq!((t.as_str(), (p * 10.0).round()), ("aab", 8.0));
    }
    #[test]
    fn finds_a_tilted_line() {
        let (w, h) = (200, 120);
        // 100 by 10, turned by about 11 degrees.
        let (c, s) = (0.2f32.cos(), 0.2f32.sin());
        let map: Vec<f32> = (0..w * h).map(|i| {
            let (x, y) = ((i % w) as f32 + 0.5 - 40.0, (i / w) as f32 + 0.5 - 30.0);
            let (a, b) = (x * c + y * s, y * c - x * s);
            if (0.0..100.0).contains(&a) && (0.0..10.0).contains(&b) { 0.9 } else { 0.0 }
        }).collect();
        let all = lines(&map, w, h);
        assert_eq!(all.len(), 1);
        let (_, u, _, lw, lh) = all[0];
        assert!((u.0 - c).abs() < 0.03 && (u.1 - s).abs() < 0.03, "{u:?}");
        assert!((lw - 113.0).abs() < 4.0 && (lh - 23.0).abs() < 4.0, "{lw} {lh}");
    }
    #[test]
    fn shows_the_line_around_a_word() {
        let w = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
        let t = "Corner Café\nTotal to pay 12.50\nThank you";
        assert_eq!(found(t, &w("total 12.50")).unwrap(), ["", "Total", " to pay 12.50"]);
        assert_eq!(found(t, &w("CAFE")).unwrap(), ["Corner ", "Café", ""]);
        assert_eq!(found(t, &w("total 13")), None);
        let long = found(&format!("{} word {}", "x".repeat(90), "y".repeat(90)), &w("word")).unwrap();
        assert!(long[0].starts_with('…') && long[2].ends_with('…'));
        assert_eq!(tidy("Hello ,. ~\n--- ==\nab 7 (x)", 99), "Hello\nab 7");
    }
}

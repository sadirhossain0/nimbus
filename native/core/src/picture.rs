//! Small pictures and what a photo says about itself (src/core/thumbs.ts).
use chrono::{Local, NaiveDate, TimeZone};
use image::{metadata::Orientation, DynamicImage, ImageDecoder, ImageReader};
use std::io::{BufReader, Read, Seek, SeekFrom};

/// The longest side of a small picture.
const SMALL: u32 = 320;

pub struct Small {
    pub jpeg: Vec<u8>,
    /// The photo's own size, the right way up.
    pub size: (i32, i32),
}

/// None: a kind this can't read. Then the file has none, unless the app made one.
pub fn small(file: &mut std::fs::File) -> Option<Small> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let reader = ImageReader::new(BufReader::new(file)).with_guessed_format().ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let turn = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(turn);
    let size = (image.width() as i32, image.height() as i32);
    if image.width().max(image.height()) > SMALL {
        image = image.thumbnail(SMALL, SMALL);
    }
    // See-through places turn white, not black.
    let rgb = if image.color().has_alpha() {
        let mut under = image::RgbImage::from_pixel(image.width(), image.height(), image::Rgb([255; 3]));
        for (to, from) in under.pixels_mut().zip(image.to_rgba8().pixels()) {
            let a = u32::from(from[3]);
            for i in 0..3 {
                to[i] = ((u32::from(from[i]) * a + 255 * (255 - a)) / 255) as u8;
            }
        }
        under
    } else {
        image.to_rgb8()
    };
    let mut jpeg = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80).encode_image(&rgb).ok()?;
    Some(Small { jpeg, size })
}

/// When (milliseconds) and where a JPEG was taken.
#[derive(Debug, Default, PartialEq)]
pub struct Taken {
    pub at: Option<i64>,
    pub place: Option<(f64, f64)>,
}

pub fn taken(file: &mut std::fs::File) -> Taken {
    let mut b = vec![];
    let _ = file.seek(SeekFrom::Start(0)).and_then(|_| file.take(256 * 1024).read_to_end(&mut b));
    exif(&b).and_then(read_exif).unwrap_or_default()
}
fn exif(b: &[u8]) -> Option<&[u8]> {
    if b.get(..2)? != [0xff, 0xd8] {
        return None;
    }
    let mut at = 2;
    loop {
        let h = b.get(at..at + 4)?;
        let len = usize::from(u16::from_be_bytes([h[2], h[3]]));
        if h[0] != 0xff || len < 2 {
            return None;
        }
        let inside = b.get(at + 4..(at + 2 + len).min(b.len()))?;
        if h[1] == 0xe1 && inside.starts_with(b"Exif\0\0") {
            return Some(&inside[6..]);
        }
        at += 2 + len;
    }
}

struct Tiff<'a> {
    b: &'a [u8],
    little: bool,
}
/// Tag, count, and where its value (or the place of it) is.
type Entry = (u16, u32, usize);
impl Tiff<'_> {
    fn u16(&self, at: usize) -> Option<u16> {
        let b = self.b.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if self.little { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    }
    fn u32(&self, at: usize) -> Option<u32> {
        let b = self.b.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if self.little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
    fn list(&self, at: usize) -> Vec<Entry> {
        let n = self.u16(at).unwrap_or(0);
        (0..usize::from(n)).map_while(|i| { let e = at + 2 + i * 12; Some((self.u16(e)?, self.u32(e + 4)?, e + 8)) }).collect()
    }
    fn under(&self, list: &[Entry], tag: u16) -> Vec<Entry> {
        find(list, tag).and_then(|e| self.u32(e.2)).map(|at| self.list(at as usize)).unwrap_or_default()
    }
}
fn find(list: &[Entry], tag: u16) -> Option<Entry> {
    list.iter().find(|e| e.0 == tag).copied()
}

fn read_exif(b: &[u8]) -> Option<Taken> {
    let t = Tiff { b, little: b.get(..2)? == b"II" };
    let main = t.list(t.u32(4)? as usize);
    let more = t.under(&main, 0x8769);
    let date = find(&more, 0x9003).or_else(|| find(&more, 0x9004)).or_else(|| find(&main, 0x0132)).and_then(|e| {
        let at = t.u32(e.2)? as usize;
        let s = std::str::from_utf8(b.get(at..at + 19)?).ok()?;
        let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<u32>().ok();
        let day = NaiveDate::from_ymd_opt(n(0..4)? as i32, n(5..7)?, n(8..10)?)?;
        Local.from_local_datetime(&day.and_hms_opt(n(11..13)?, n(14..16)?, n(17..19)?)?).earliest().map(|d| d.timestamp_millis())
    });
    let gps = t.under(&main, 0x8825);
    let degrees = |tag: u16, minus: (u16, u8)| {
        let at = t.u32(find(&gps, tag).filter(|e| e.1 >= 3)?.2)? as usize;
        let part = |i: usize| { let d = t.u32(at + i * 8 + 4)?; Some(if d == 0 { 0.0 } else { f64::from(t.u32(at + i * 8)?) / f64::from(d) }) };
        let n = part(0)? + part(1)? / 60.0 + part(2)? / 3600.0;
        let back = find(&gps, minus.0).and_then(|e| b.get(e.2)) == Some(&minus.1);
        Some(((if back { -n } else { n }) * 1e5).round() / 1e5)
    };
    // (0, 0) is what cameras write when they didn't know.
    let place = degrees(2, (1, b'S')).zip(degrees(4, (3, b'W'))).filter(|(a, o)| a.abs() <= 90.0 && o.abs() <= 180.0 && (*a != 0.0 || *o != 0.0));
    Some(Taken { at: date.filter(|d| *d > 0), place })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny JPEG start with a date and a place in it.
    fn jpeg() -> Vec<u8> {
        let mut t: Vec<u8> = b"II*\0\x08\0\0\0".to_vec();
        let entry = |tag: u16, kind: u16, count: u32, value: u32| [&tag.to_le_bytes()[..], &kind.to_le_bytes(), &count.to_le_bytes(), &value.to_le_bytes()].concat();
        // At 8: two entries, so the lists after it start at 38.
        t.extend([2, 0]);
        t.extend(entry(0x8769, 4, 1, 38));
        t.extend(entry(0x8825, 4, 1, 56));
        t.extend([0; 4]);
        t.extend([1, 0]);
        t.extend(entry(0x9003, 2, 20, 110));
        t.extend([0; 4]);
        t.extend([4, 0]);
        t.extend(entry(1, 2, 2, u32::from(b'N')));
        t.extend(entry(2, 5, 3, 130));
        t.extend(entry(3, 2, 2, u32::from(b'W')));
        t.extend(entry(4, 5, 3, 154));
        t.extend([0; 4]);
        assert_eq!(t.len(), 110);
        t.extend(b"2025:06:07 08:09:10\0");
        for (n, d) in [(38u32, 1u32), (42, 1), (3600, 100), (9, 1), (8, 1), (0, 0)] {
            t.extend(n.to_le_bytes());
            t.extend(d.to_le_bytes());
        }
        let mut all = vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xe1];
        all.extend(((t.len() + 8) as u16).to_be_bytes());
        all.extend(b"Exif\0\0");
        all.extend(t);
        all
    }

    #[test]
    fn photos_say_when_and_where() {
        let b = jpeg();
        let t = read_exif(exif(&b).unwrap()).unwrap();
        assert_eq!(t.at, Some(Local.with_ymd_and_hms(2025, 6, 7, 8, 9, 10).unwrap().timestamp_millis()));
        assert_eq!(t.place, Some((38.71, -9.13333)));
        // Cut off or damaged anywhere: nothing, or less, but never a crash.
        for i in 0..b.len() {
            let _ = exif(&b[..i]).and_then(read_exif);
            let mut x = b.clone();
            x[i] = 0xff;
            let _ = exif(&x).and_then(read_exif);
        }
    }
}

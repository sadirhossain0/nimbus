//! What a PDF says: the text it carries, and its pages as pictures where it's a scan.
use hayro::hayro_interpret::font::{Glyph, GlyphRun};
use hayro::hayro_interpret::hayro_cmap::BfString;
use hayro::hayro_interpret::util::TransformExt;
use hayro::hayro_interpret::{interpret_page, BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps, InterpreterCache, InterpreterSettings, SoftMask};
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::{BezPath, Rect};
use image::DynamicImage;

const PAGES: usize = 40;
/// Each takes a second or more to read.
const SCANS: usize = 12;
const SIDE: f32 = 1800.0;

#[derive(Default)]
struct Text {
    out: String,
    /// Where the last letter ended, and how big it was.
    last: Option<(f64, f64, f64)>,
}
impl<'a> Device<'a> for Text {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode, _: bool, _: bool) {}
    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        for g in run.glyphs() {
            let t = props.transform * g.transform();
            let c = t.as_coeffs();
            let (x, y, size) = (c[4], c[5], c[2].hypot(c[3]) * 1000.0);
            if let Some((lx, ly, ls)) = self.last {
                let s = ls.max(size).max(0.1);
                if (y - ly).abs() > s * 0.6 {
                    self.out.push('\n');
                } else if (x - lx).abs() > s * 0.17 {
                    self.space();
                }
            }
            match g.as_unicode() {
                Some(BfString::Char(' ' | '\u{a0}')) => self.space(),
                Some(BfString::Char(c)) if !c.is_control() => self.out.push(c),
                Some(BfString::String(s)) => self.out.extend(s.chars().filter(|c| !c.is_control())),
                _ => {}
            }
            let wide = match &**g { Glyph::Outline(o) => o.advance_width(), Glyph::Type3(o) => o.advance_width() };
            self.last = Some((x + f64::from(wide.unwrap_or(500.0)) * c[0], y, size));
        }
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: ImageDrawProps<'a>) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}
impl Text {
    fn space(&mut self) {
        if !self.out.ends_with([' ', '\n']) {
            self.out.push(' ');
        }
    }
}

/// `scan` reads a page that's a picture; None: that can't be done now. Answers with the text, and whether pages were left out for that.
pub fn text(bytes: Vec<u8>, most: usize, mut scan: Option<&mut dyn FnMut(DynamicImage) -> String>) -> Option<(String, bool)> {
    // Broken files can trip the library up; that's a PDF that can't be read, not a reason to stop.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let pdf = Pdf::new(bytes).ok()?;
        let settings = InterpreterSettings::default();
        let (mut out, mut scans, mut left) = (String::new(), 0, false);
        for page in pdf.pages().iter().take(PAGES) {
            if out.len() >= most * 4 {
                break;
            }
            let (w, h) = page.render_dimensions();
            let mut t = Text::default();
            let cache = InterpreterCache::new();
            let mut c = Context::new(page.initial_transform(true).to_kurbo(), Rect::new(0.0, 0.0, w.into(), h.into()), &cache, page.xref(), settings.clone());
            interpret_page(page, &mut c, &mut t);
            if t.out.trim().is_empty() && scans < SCANS {
                match &mut scan {
                    Some(scan) => {
                        scans += 1;
                        t.out = picture(page, &settings).map(&mut *scan).unwrap_or_default();
                    }
                    None => left = true,
                }
            }
            out += &t.out;
            out.push('\n');
        }
        let lines: Vec<String> = out.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect();
        Some((lines.join("\n").chars().take(most).collect(), left))
    })).ok().flatten()
}

fn picture<'a>(page: &'a hayro::hayro_syntax::page::Page<'a>, settings: &InterpreterSettings) -> Option<DynamicImage> {
    let (w, h) = page.render_dimensions();
    let k = (SIDE / w.max(h).max(1.0)).min(4.0);
    let white = hayro::vello_cpu::color::palette::css::WHITE;
    let p = hayro::render(page, &hayro::RenderCache::new(), settings, &hayro::RenderSettings::default(), &hayro::PixmapSettings { x_scale: k, y_scale: k, bg_color: white });
    let (w, h) = (p.width().into(), p.height().into());
    image::RgbaImage::from_raw(w, h, p.data_as_u8_slice().to_vec()).map(|i| DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(i).to_rgb8()))
}

/// One page as a picture, for tests of reading.
#[doc(hidden)]
pub fn page(bytes: Vec<u8>, n: usize) -> Option<DynamicImage> {
    let pdf = Pdf::new(bytes).ok()?;
    let page = pdf.pages().get(n)?;
    picture(page, &InterpreterSettings::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pdf_says_what_it_says() {
        let (t, left) = text(include_bytes!("../../demo/plan.pdf").to_vec(), 20_000, None).unwrap();
        println!("{t}");
        assert!(!t.is_empty() && !left);
        assert!(text(b"%PDF-1.4 nothing".to_vec(), 100, None).is_none_or(|t| t.0.is_empty()));
        // A scan carries no text: its page is handed over as a picture.
        let (photo, _) = crate::scan::sample(300, 400);
        let sheet = crate::scan::Sheet { jpeg: { let mut b = vec![]; image::codecs::jpeg::JpegEncoder::new(&mut b).encode_image(&photo).unwrap(); b }, width: 300, height: 400 };
        let pdf = crate::scan::pdf(&[sheet], "Scan", "20260101000000");
        let mut sizes = vec![];
        let mut read = |i: DynamicImage| { sizes.push(i.width() < i.height()); "Dear Sam".to_string() };
        assert_eq!(text(pdf.clone(), 100, Some(&mut read)), Some(("Dear Sam".into(), false)));
        assert_eq!((sizes, text(pdf, 100, None)), (vec![true], Some((String::new(), true))));
    }
}

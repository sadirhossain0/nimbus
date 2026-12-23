//! Photos and words as 512 numbers each (CLIP ViT-B/32). Close numbers mean "shows that".
use super::{flat, load_small, options, seen, unit};
use image::{imageops::FilterType, DynamicImage};
use rten::Model;
use rten_tensor::NdTensor;
use std::collections::HashMap;
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

const SIDE: u32 = 224;
const MEAN: [f32; 3] = [0.481_454_66, 0.457_827_5, 0.408_210_73];
const STD: [f32; 3] = [0.268_629_54, 0.261_302_6, 0.275_777_1];
const FIRST: i32 = 49_406;
const LAST: i32 = 49_407;
/// The model reads this many pieces of words.
const MOST: usize = 77;

/// Busy pictures are close to everything, so each is measured against how close it is to a neutral phrase.
pub const NEUTRAL: &str = "something";
/// Above this, a photo shows the words.
pub const GAIN: f32 = 0.015;
/// How far below the best match a photo may be and still be shown.
pub const MARGIN: f32 = 0.035;

pub struct Eyes(Model);
impl Eyes {
    pub fn at(model: &Path) -> Result<Eyes, String> {
        load_small(model).map(Eyes)
    }
    pub fn look(&self, photo: &DynamicImage) -> Result<Vec<f32>, String> {
        let (w, h) = (photo.width().max(1), photo.height().max(1));
        let k = f64::from(SIDE) / f64::from(w.min(h));
        let (tw, th) = (((f64::from(w) * k).round() as u32).max(SIDE), ((f64::from(h) * k).round() as u32).max(SIDE));
        let p = photo.resize_exact(tw, th, FilterType::CatmullRom).crop_imm((tw - SIDE) / 2, (th - SIDE) / 2, SIDE, SIDE).to_rgb8();
        let mut data = Vec::with_capacity((3 * SIDE * SIDE) as usize);
        for c in 0..3 {
            data.extend(p.pixels().map(|x| (f32::from(x[c]) / 255.0 - MEAN[c]) / STD[c]));
        }
        let s = SIDE as usize;
        seen(&self.0, "pixel_values", [1, 3, s, s], data)?.first().map(|t| unit(&flat(t))).ok_or_else(|| "nothing seen".into())
    }
}

/// The words' side: how text is cut into the pieces the model knows.
pub struct Pieces {
    vocab: HashMap<String, i32>,
    ranks: HashMap<(String, String), usize>,
}
/// Every byte as a letter that can be shown, the way the model's word list writes them.
fn letter(b: u8) -> char {
    let plain = |b: u8| matches!(b, b'!'..=b'~' | 0xa1..=0xac | 0xae..=0xff);
    if plain(b) { char::from(b) } else { char::from_u32(256 + (0..b).filter(|x| !plain(*x)).count() as u32).unwrap_or(' ') }
}
/// "it's 2 dogs!" is "it", "'s", "2", "dogs", "!".
fn cut(text: &str) -> Vec<String> {
    let c: Vec<char> = text.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < c.len() {
        let end = |kind: fn(char) -> bool| c[i..].iter().position(|x| !kind(*x)).map_or(c.len(), |n| i + n);
        let short = ["'s", "'t", "'re", "'ve", "'m", "'ll", "'d"].iter().find(|s| c[i..].iter().zip(s.chars()).filter(|(a, b)| **a == *b).count() == s.len() && c.len() - i >= s.len());
        let to = match c[i] {
            x if x.is_whitespace() => { i += 1; continue }
            _ if short.is_some() => i + short.map_or(1, |s| s.len()),
            x if x.is_alphabetic() => end(char::is_alphabetic),
            x if x.is_numeric() => i + 1,
            _ => end(|x| !x.is_whitespace() && !x.is_alphabetic() && !x.is_numeric()),
        };
        out.push(c[i..to].iter().collect());
        i = to;
    }
    out
}
impl Pieces {
    /// From the model's tokenizer.json.
    pub fn read(json: &[u8]) -> Option<Pieces> {
        let j: serde_json::Value = serde_json::from_slice(json).ok()?;
        let vocab = j["model"]["vocab"].as_object()?.iter().filter_map(|(k, v)| Some((k.clone(), v.as_i64()? as i32))).collect();
        let pair = |v: &serde_json::Value| match v {
            serde_json::Value::String(s) => s.split_once(' ').map(|(a, b)| (a.to_string(), b.to_string())),
            v => Some((v.get(0)?.as_str()?.into(), v.get(1)?.as_str()?.into())),
        };
        let ranks = j["model"]["merges"].as_array()?.iter().enumerate().filter_map(|(i, v)| Some((pair(v)?, i))).collect();
        Some(Pieces { vocab, ranks })
    }
    pub fn of(&self, text: &str) -> Vec<i32> {
        let mut ids = vec![FIRST];
        for word in cut(&text.nfc().collect::<String>().to_lowercase()) {
            let mut p: Vec<String> = word.bytes().map(|b| letter(b).to_string()).collect();
            if let Some(l) = p.last_mut() {
                *l += "</w>";
            }
            while let Some((_, i)) = (1..p.len()).filter_map(|i| Some((*self.ranks.get(&(p[i - 1].clone(), p[i].clone()))?, i))).min() {
                let second = p.remove(i);
                p[i - 1] += &second;
            }
            ids.extend(p.iter().filter_map(|x| self.vocab.get(x)));
        }
        ids.truncate(MOST - 1);
        ids.push(LAST);
        ids
    }
}

pub fn words(model: &Path, pieces: &Pieces, all: &[&str]) -> Result<Vec<Vec<f32>>, String> {
    let m = load_small(model)?;
    let id = m.node_id("input_ids").map_err(|e| e.to_string())?;
    all.iter().map(|w| {
        let ids = pieces.of(&format!("a photo of {w}"));
        let out = m.run(vec![(id, NdTensor::from_data([1, ids.len()], ids).into())], m.output_ids(), options()).map_err(|e| e.to_string())?;
        let t: rten_tensor::Tensor<f32> = out.into_iter().next().and_then(|v| v.try_into().ok()).ok_or("nothing read")?;
        Ok(unit(&flat(&t)))
    }).collect()
}

/// Which of these (each with how close it is) show the words, best first.
pub fn best<T>(mut all: Vec<(T, f32)>, most: usize) -> Vec<T> {
    all.sort_by(|a, b| b.1.total_cmp(&a.1));
    let top = all.first().map_or(0.0, |x| x.1);
    all.into_iter().filter(|x| x.1 >= GAIN && x.1 >= top - MARGIN).take(most).map(|x| x.0).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_cut_like_the_model_expects() {
        assert_eq!(cut("it's 24 dogs, really!!"), ["it", "'s", "2", "4", "dogs", ",", "really", "!!"]);
        assert_eq!((letter(b'a'), letter(0), letter(b' '), letter(0xad)), ('a', 'Ā', 'Ġ', 'Ń'));
        let j = br#"{"model":{"vocab":{"d":1,"o":2,"g</w>":3,"do":4,"dog</w>":5},"merges":["d o",["do","g</w>"]]}}"#;
        assert_eq!(Pieces::read(j).unwrap().of("Dog dg"), [FIRST, 5, 1, 3, LAST]);
    }
    #[test]
    fn only_close_ones_are_shown() {
        assert_eq!(best(vec![("a", 0.02), ("b", 0.06), ("c", 0.03), ("d", 0.01)], 9), ["b", "c"]);
        assert!(best(vec![("a", 0.01)], 9).is_empty());
    }
}

//! Makes room in a model's small whole numbers. Its weights use all of 8 bits, and Intel and AMD processors without VNNI add two
//! products in 16 bits, where those don't fit: every answer comes out wrong. Weights within ±63 always fit, so they're made
//! narrower while the model is read, and the numbers that turn them back into real ones wider. It's the "reduced range" that
//! models can be made with; these weren't.
use std::collections::HashMap;
use std::ops::Range;

/// 255 × 63 × 2 is within 16 bits.
const MOST: f32 = 63.0;

fn number(b: &[u8], at: &mut usize) -> Option<u64> {
    let mut n = 0;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*at)?;
        *at += 1;
        n |= u64::from(x & 127) << shift;
        if x < 128 {
            return Some(n);
        }
    }
    None
}
enum Field {
    Number(u64),
    Bytes(Range<usize>),
    Other,
}
/// The fields of one message in ONNX's own format (protobuf), and where they are.
fn fields(b: &[u8], of: Range<usize>) -> Option<Vec<(u64, Field)>> {
    let (mut at, mut out) = (of.start, vec![]);
    while at < of.end {
        let key = number(b, &mut at)?;
        let skip = |at: usize, n: usize| at.checked_add(n).filter(|e| *e <= of.end);
        let f = match key & 7 {
            0 => Field::Number(number(b, &mut at)?),
            1 => { at = skip(at, 8)?; Field::Other }
            2 => {
                let n = usize::try_from(number(b, &mut at)?).ok()?;
                let from = at;
                at = skip(at, n)?;
                Field::Bytes(from..at)
            }
            5 => { at = skip(at, 4)?; Field::Other }
            _ => return None,
        };
        out.push((key >> 3, f));
    }
    Some(out)
}

#[derive(Default)]
struct Tensor {
    dims: Vec<usize>,
    kind: u64,
    raw: Range<usize>,
    floats: Range<usize>,
    ints: Range<usize>,
}
const UINT8: u64 = 2;
const INT8: u64 = 3;

fn tensors(b: &[u8]) -> Option<HashMap<String, Tensor>> {
    let mut all = HashMap::new();
    for (_, graph) in fields(b, 0..b.len())?.into_iter().filter(|f| f.0 == 7) {
        let Field::Bytes(graph) = graph else { return None };
        for (_, t) in fields(b, graph)?.into_iter().filter(|f| f.0 == 5) {
            let Field::Bytes(t) = t else { return None };
            let (mut one, mut name) = (Tensor::default(), String::new());
            for f in fields(b, t)? {
                match f {
                    (1, Field::Number(n)) => one.dims.push(n as usize),
                    (1, Field::Bytes(r)) => { let mut at = r.start; while at < r.end { one.dims.push(number(b, &mut at)? as usize) } }
                    (2, Field::Number(n)) => one.kind = n,
                    (4, Field::Bytes(r)) => one.floats = r,
                    (5, Field::Bytes(r)) => one.ints = r,
                    (8, Field::Bytes(r)) => name = String::from_utf8_lossy(&b[r]).into_owned(),
                    (9, Field::Bytes(r)) => one.raw = r,
                    _ => {}
                }
            }
            all.insert(name, one);
        }
    }
    Some(all)
}

/// Every weight that's multiplied as whole numbers: "x_quantized" with its "x_zero_point" and "x_scale", for all or for each
/// column. Changed where they are, so nothing else moves. How many were changed; None: it isn't written the way this expects.
pub fn narrow(b: &mut [u8]) -> Option<usize> {
    let all = tensors(b)?;
    let mut done = 0;
    for (name, w) in &all {
        let Some(base) = name.strip_suffix("_quantized") else { continue };
        let (Some(zero), Some(scale)) = (all.get(&format!("{base}_zero_point")), all.get(&format!("{base}_scale"))) else { continue };
        let columns = scale.floats.len() / 4;
        // One scale for a flat table: words and places looked up, which are never multiplied like this.
        if !matches!(w.kind, UINT8 | INT8) || w.raw.is_empty() || (zero.dims.is_empty() && w.dims.len() < 4) {
            continue;
        }
        let each = columns > 1;
        if columns == 0 || (each && w.dims.last() != Some(&columns)) || w.raw.len() % columns != 0 {
            return None;
        }
        // Where each zero is written, and what it is.
        let (mut at, mut zeros) = (zero.ints.start, vec![]);
        while at < zero.ints.end {
            let from = at;
            let n = number(b, &mut at)?;
            zeros.push((from..at, if w.kind == UINT8 { n as i32 } else { n as i64 as i32 }));
        }
        if zeros.len() != columns {
            return None;
        }
        let real = |x: u8| if w.kind == UINT8 { i32::from(x) } else { i32::from(x as i8) };
        let mut most = vec![0i32; columns];
        for (i, x) in b[w.raw.clone()].iter().enumerate() {
            let c = i % columns;
            most[c] = most[c].max((real(*x) - zeros[c].1).abs());
        }
        // The new zero is the middle, or right next to it where only one byte is written.
        let middle: Vec<i32> = zeros.iter().map(|(at, _)| if w.kind == INT8 { 0 } else if at.len() == 1 { 127 } else { 128 }).collect();
        let by: Vec<f32> = most.iter().map(|m| if *m as f32 > MOST { MOST / *m as f32 } else { 1.0 }).collect();
        for (i, x) in b[w.raw.clone()].iter_mut().enumerate() {
            let c = i % columns;
            *x = (((real(*x) - zeros[c].1) as f32 * by[c]).round() as i32 + middle[c]) as u8;
        }
        for (c, (at, _)) in zeros.iter().enumerate() {
            let last = at.len() - 1;
            for (i, x) in b[at.clone()].iter_mut().enumerate() {
                *x = ((middle[c] >> (7 * i.min(4))) & 127) as u8 | if i < last { 128 } else { 0 };
            }
            let s = &mut b[scale.floats.start + c * 4..][..4];
            let old = f32::from_le_bytes([s[0], s[1], s[2], s[3]]);
            s.copy_from_slice(&(old / by[c]).to_le_bytes());
        }
        done += 1;
    }
    Some(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(n: u8, bytes: &[u8]) -> Vec<u8> {
        [vec![n << 3 | 2, bytes.len() as u8], bytes.to_vec()].concat()
    }
    fn tensor(name: &str, dims: &[u8], kind: u8, data: Vec<u8>) -> Vec<u8> {
        field(5, &[dims.iter().flat_map(|d| [1 << 3, *d]).collect(), vec![2 << 3, kind], data, field(8, name.as_bytes())].concat())
    }

    #[test]
    fn weights_get_room_and_stay_what_they_were() {
        let w = [0u8, 255, 128, 100, 200, 90];
        let floats = [0.5f32, 0.25].iter().flat_map(|f| f.to_le_bytes()).collect::<Vec<_>>();
        let parts = [tensor("a_quantized", &[3, 2], 2, field(9, &w)), tensor("a_zero_point", &[2], 2, field(5, &[0x80, 0x01, 100])), tensor("a_scale", &[2], 1, field(4, &floats))];
        let mut b = field(7, &parts.concat());
        let was = [-64.0, 38.75, 0.0, 0.0, 36.0, -2.5];
        assert_eq!(narrow(&mut b), Some(1));
        let all = tensors(&b).unwrap();
        let raw = &b[all["a_quantized"].raw.clone()];
        let scale: Vec<f32> = b[all["a_scale"].floats.clone()].chunks(4).map(|s| f32::from_le_bytes(s.try_into().unwrap())).collect();
        let zero = [128, 127];
        for (i, x) in raw.iter().enumerate() {
            assert!((i32::from(*x) - 128).abs() <= 64, "{x}");
            assert!(((i32::from(*x) - zero[i % 2]) as f32 * scale[i % 2] - was[i]).abs() <= scale[i % 2] / 2.0 + 1e-3, "{i}");
        }
        assert_eq!(b[all["a_zero_point"].ints.clone()], [0x80, 0x01, 127]);
    }

    #[test]
    fn anything_else_is_left_alone() {
        assert_eq!(narrow(&mut [0xff; 20]), None);
        assert_eq!(narrow(&mut []), Some(0));
    }
}

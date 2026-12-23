//! Where photos were taken, for the map (src/core/places.ts). New uploads have it in their details; for older photos
//! it's read once from the start of the file and remembered on this device only.
use super::*;
use futures_util::stream;

const FOUND: &str = "places.json";
/// Where the place is in a JPEG. Telegram sends a whole piece at least.
const START: usize = 128 * 1024;
/// Photos closer than this on the screen share a marker.
const NEAR: f64 = 70.0;

type At = (f64, f64);
/// Null when the photo doesn't say.
type Found = HashMap<String, Option<At>>;

/// On a map of the world made of 512-pixel tiles.
fn world((lat, lon): At, zoom: i32) -> (i64, i64) {
    let size = 512.0 * f64::from(zoom).exp2();
    let r = lat.clamp(-85.0, 85.0).to_radians();
    let (x, y) = ((lon + 180.0) / 360.0 * size, (1.0 - (r.tan() + 1.0 / r.cos()).ln() / std::f64::consts::PI) / 2.0 * size);
    ((x / NEAR).floor() as i64, (y / NEAR).floor() as i64)
}
/// Metres, well enough for corners of a small area.
fn apart(a: At, b: At) -> f64 {
    let (dy, dx) = ((a.0 - b.0).to_radians(), (a.1 - b.1).to_radians() * ((a.0 + b.0) / 2.0).to_radians().cos());
    dy.hypot(dx) * 6_371_000.0
}
/// South, west, north, east.
fn around<'a>(all: impl Iterator<Item = &'a At>) -> [f64; 4] {
    all.fold([90.0, 180.0, -90.0, -180.0], |b, p| [b[0].min(p.0), b[1].min(p.1), b[2].max(p.0), b[3].max(p.1)])
}
fn stored(f: &CloudFile) -> Option<At> {
    let g = f.geo.as_ref()?;
    Some((g.get(0)?.as_f64()?, g.get(1)?.as_f64()?)).filter(|(a, o)| a.abs() <= 90.0 && o.abs() <= 180.0)
}
fn photo(f: &CloudFile) -> bool {
    f.trashed.is_none() && f.category == Category::Photo
}

impl Client {
    fn found_places(&self) -> Found {
        std::fs::read(self.cache.join(FOUND)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
    fn keep_places(&self, new: &Found) -> Res<()> {
        let mut all = self.found_places();
        all.extend(new.iter().map(|(k, v)| (k.clone(), *v)));
        let to = self.cache.join(FOUND);
        private_folder(&self.cache).and_then(|()| std::fs::write(beside(&to), json!(all).to_string())).and_then(|()| std::fs::rename(beside(&to), &to)).map_err(|e| disk(&e))
    }
    pub(super) fn forget_places(&self) {
        let _ = std::fs::remove_file(self.cache.join(FOUND));
    }
    fn unread(&self, found: &Found) -> Vec<CloudFile> {
        lock(&self.library).files.iter().filter(|f| photo(f) && f.mime == "image/jpeg" && stored(f).is_none() && f.missing.is_empty() && !found.contains_key(&f.key)).cloned().collect()
    }

    /// Markers for a map at this zoom, how many photos have a place, and how many could be read to find out.
    pub fn places(&self, zoom: f64) -> Value {
        let found = self.found_places();
        let waiting = self.unread(&found);
        let lib = lock(&self.library);
        let mut all: Vec<(&CloudFile, At)> = lib.files.iter().filter(|f| photo(f)).filter_map(|f| Some((f, stored(f).or_else(|| found.get(&f.key).copied().flatten())?))).collect();
        all.sort_by_key(|(f, _)| std::cmp::Reverse(when(f)));
        let mut cells: std::collections::BTreeMap<(i64, i64), Vec<(&CloudFile, At)>> = std::collections::BTreeMap::new();
        for (f, at) in &all {
            cells.entry(world(*at, zoom.round().clamp(0.0, 24.0) as i32)).or_default().push((f, *at));
        }
        let pins: Vec<Value> = cells.into_values().map(|c| {
            let n = c.len() as f64;
            let b = around(c.iter().map(|x| &x.1));
            // Worth going closer to; else it opens the photos.
            let closer = c.len() > 1 && zoom < 16.0 && apart((b[0], b[1]), (b[2], b[3])) > 30.0;
            let keys: Vec<&str> = if closer { vec![] } else { c.iter().map(|x| x.0.key.as_str()).collect() };
            json!({ "lat": c.iter().map(|x| x.1 .0).sum::<f64>() / n, "lon": c.iter().map(|x| x.1 .1).sum::<f64>() / n, "count": c.len(), "cover": shown(c[0].0), "bounds": if closer { json!(b) } else { Value::Null }, "keys": keys })
        }).collect();
        json!({ "count": all.len(), "bounds": if all.is_empty() { Value::Null } else { json!(around(all.iter().map(|x| &x.1))) }, "pins": pins, "waiting": waiting.len(), "bytes": waiting.iter().map(|f| f.size.clamp(0, CHUNK as i64)).sum::<i64>() })
    }

    /// Reads the start of photos that don't say yet. Stopped or without internet, the rest waits for the next time.
    pub async fn find_places(&self, op: &Op) -> Res<Value> {
        let todo = self.unread(&self.found_places());
        op.total.store(todo.len() as u64, Relaxed);
        let mut coming = stream::iter(todo).map(|f| async move {
            let (src, id, index, _, _) = play::pieces(&f, 0, START as u64).into_iter().next()?;
            let bytes = self.tg.read_chunk(&src, id, index).await;
            Some((f.key, bytes.map(|b| crate::picture::place(&b))))
        }).buffer_unordered(3);
        let (mut new, mut stop, mut failed) = (Found::new(), Ok(()), 0);
        loop {
            match op.or_cancelled(async { Ok(coming.next().await) }).await {
                Ok(Some(Some((key, Ok(at))))) => { failed = 0; new.insert(key, at); }
                Ok(Some(Some((_, Err(e))))) if e.signed_out() => { stop = Err(e); break; }
                // One that can't be read is left out; several in a row, and there's no connection.
                Ok(Some(Some((_, Err(e))))) => { failed += 1; if failed > 5 { stop = Err(e); break; } }
                Ok(Some(None)) => {}
                Ok(None) => break,
                Err(e) => { stop = Err(e); break; }
            }
            op.done.fetch_add(1, Relaxed);
            if new.len() >= 50 {
                self.keep_places(&new)?;
                new.clear();
            }
        }
        if !new.is_empty() {
            self.keep_places(&new)?;
        }
        stop.map(|()| Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn near_ones_share_a_marker() {
        let (a, b) = ((38.7100, -9.1333), (38.7101, -9.1334));
        assert_eq!(world(a, 5), world(b, 5));
        assert_ne!(world(a, 22), world(b, 22));
        assert!((apart(a, b) - 14.1).abs() < 1.0);
        assert!((apart((0.0, 0.0), (0.0, 1.0)) - 111_195.0).abs() < 10.0);
        assert_eq!(world((0.0, 0.0), 0), (3, 3));
    }
}

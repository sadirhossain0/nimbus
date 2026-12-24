//! Films a system can't play, converted while they play. Needs an ffmpeg: NIMBUS_FFMPEG says which.
//!   NIMBUS_FFMPEG=/usr/bin/ffmpeg cargo test --features demo --test convert -- --ignored
#![cfg(feature = "demo")]
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use std::time::Instant;

fn ok(v: Value) -> Value {
    let a: Value = serde_json::from_str(&nimbus_core::ffi::call(&v.to_string())).unwrap();
    a.get("ok").cloned().unwrap_or_else(|| panic!("{v} said {a}"))
}
fn get(url: &str) -> (String, Vec<u8>) {
    use std::io::{Read, Write};
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut c = std::net::TcpStream::connect(host).unwrap();
    c.set_read_timeout(Some(std::time::Duration::from_secs(70))).unwrap();
    write!(c, "GET /{path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
    let mut all = vec![];
    let (mut b, mut need) = ([0; 65536], None);
    loop {
        if need.is_none() {
            if let Some(at) = all.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&all[..at]).into_owned();
                need = Some((at + 4, head.lines().find_map(|l| l.strip_prefix("Content-Length: ")).unwrap().parse::<usize>().unwrap(), head));
            }
        }
        if let Some((at, long, head)) = &need {
            if all.len() >= at + long { return (head.clone(), all[*at..].to_vec()) }
        }
        let n = c.read(&mut b).unwrap();
        assert!(n > 0, "it hung up");
        all.extend_from_slice(&b[..n]);
    }
}
fn ffmpeg(args: &[&str]) -> String {
    let o = Command::new(std::env::var_os("NIMBUS_FFMPEG").expect("NIMBUS_FFMPEG")).args(["-hide_banner", "-nostdin", "-y"]).args(args).output().unwrap();
    let said = String::from_utf8_lossy(&o.stderr).into_owned();
    assert!(o.status.success(), "{args:?}: {said}");
    said
}
/// The pictures in the pieces, each by when it's shown (in 90,000ths), and whether every piece starts with one that stands alone.
fn pictures(piece: &[u8]) -> (Vec<u64>, bool) {
    assert!(piece.len() % 188 == 0 && piece.chunks(188).all(|p| p[0] == 0x47), "not a whole stream");
    let (mut all, mut first) = (vec![], None);
    for p in piece.chunks(188) {
        let extra = if p[3] & 0x20 != 0 { 1 + p[4] as usize } else { 0 };
        let b = p.get(4 + extra..).unwrap_or_default();
        if p[1] & 0x40 != 0 && b.len() > 14 && b.starts_with(&[0, 0, 1]) && b[3] & 0xf0 == 0xe0 {
            first.get_or_insert(extra > 1 && p[5] & 0x40 != 0);
            all.push(u64::from(b[9] >> 1 & 7) << 30 | u64::from(b[10]) << 22 | u64::from(b[11] >> 1) << 15 | u64::from(b[12]) << 7 | u64::from(b[13] >> 1));
        }
    }
    (all, first == Some(true))
}

#[test]
#[ignore = "needs an ffmpeg"]
fn odd_films_are_converted() {
    let cache = std::env::temp_dir().join(format!("nimbus-convert-{}", std::process::id()));
    std::fs::create_dir_all(&cache).unwrap();
    ok(json!({ "call": "settings", "at": cache.join("settings.json") }));
    ok(json!({ "call": "start", "app": "nimbus", "device": "Test", "saved": null, "cache": cache, "demo": true }));
    ok(json!({ "call": "refresh" }));
    let base = cache.join("all.mp4");
    let base = base.to_str().unwrap();
    // 30 seconds, 25 pictures a second, stored in another order than they're shown, with key frames 1 to 3 seconds apart.
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=30", "-f", "lavfi", "-i", "sine=440:d=30", "-c:v", "libx264", "-preset", "veryfast", "-bf", "2", "-force_key_frames", "expr:gte(t,n_forced*2.6)", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", base]);
    let kinds: [(&str, &[&str], &str, bool); 5] = [
        ("dolby.mkv", &["-c:v", "copy", "-c:a", "ac3"], "H.264 video with Dolby Digital sound in MKV form", false),
        ("two sounds.mkv", &["-map", "0:v", "-map", "0:a", "-map", "0:a", "-c:v", "copy", "-c:a:0", "eac3", "-c:a:1", "ac3", "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=ben"], "H.264 video with Dolby Digital Plus sound in MKV form", false),
        ("old.flv", &["-c:v", "flv1", "-c:a", "mp3", "-ar", "44100"], "Flash video with MP3 sound in FLV form", true),
        ("disc.mpg", &["-c:v", "mpeg2video", "-q:v", "5", "-c:a", "mp2", "-f", "mpeg"], "MPEG-2 video with MP2 sound in MPEG form", true),
        ("ten.mkv", &["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p10le", "-c:a", "aac"], "H.264 video with AAC sound in MKV form", true),
    ];
    for (name, how, why, all) in kinds {
        let made = cache.join(name);
        ffmpeg(&[&["-i", base][..], how, &[made.to_str().unwrap()]].concat());
        let key = ok(json!({ "call": "upload", "path": made, "name": name, "folder": "/Films" }))["key"].clone();
        let began = Instant::now();
        let a = ok(json!({ "call": "convert", "key": key }));
        assert_eq!((a["why"].as_str(), a["all"].as_bool()), (Some(why), Some(all)), "{name}: {a}");
        assert!((a["long"].as_f64().unwrap() - 30.0).abs() < 0.3, "{a}");
        if name == "two sounds.mkv" { assert_eq!(a["sounds"], json!(["ENG · Dolby Digital Plus · mono", "BEN · Dolby Digital · mono"])) }
        let url = a["url"].as_str().unwrap();
        let list = String::from_utf8(get(url).1).unwrap();
        let long: Vec<f64> = list.lines().filter_map(|l| l.strip_prefix("#EXTINF:")?.strip_suffix(',')?.parse().ok()).collect();
        assert!((long.iter().sum::<f64>() - a["long"].as_f64().unwrap()).abs() < 0.1 && long.len() >= 4, "{list}");
        let at = |n: usize| get(&format!("{}/{n}.ts", url.rsplit_once('/').unwrap().0));
        // The end first, as after a jump, then all of it.
        let end = pictures(&at(long.len() - 2).1);
        eprintln!("{name}: {} pieces, the first after {:?}", long.len(), began.elapsed());
        let mut shown = vec![];
        let whole = cache.join("whole.ts");
        let mut out = vec![];
        for (n, l) in long.iter().enumerate() {
            let (head, piece) = at(n);
            assert!(head.starts_with("HTTP/1.1 200") && head.contains("video/mp2t"));
            let (p, alone) = pictures(&piece);
            assert!(alone, "{name}: piece {n} doesn't start by itself");
            if n < long.len() - 1 { assert!((p.len() as f64 - l * 25.0).abs() <= 3.0, "{name}: piece {n} of {l} s has {} pictures, shown from {:?} to {:?}; the one after it from {:?}", p.len(), p.iter().min(), p.iter().max(), pictures(&at(n + 1).1).0.iter().min()) }
            if n == long.len() - 2 {
                // Made from another start, it's the same moment.
                assert!((p[0] as i64 - end.0[0] as i64).abs() < 1000 && p.len().abs_diff(end.0.len()) < 2, "{name}: {} and {}", p[0], end.0[0]);
            }
            shown.extend(p);
            out.extend(piece);
        }
        shown.sort_unstable();
        let gaps = shown.windows(2).map(|w| w[1] - w[0]).fold((u64::MAX, 0), |g, d| (g.0.min(d), g.1.max(d)));
        assert!(shown.len().abs_diff(750) < 3 && gaps.0 > 3000 && gaps.1 < 4300, "{name}: {} pictures, between them {gaps:?}", shown.len());
        std::fs::write(&whole, out).unwrap();
        if std::env::var_os("NIMBUS_FFMPEG_NO_TS").is_none() {
            // Every picture and all of the sound can be read.
            let said = ffmpeg(&["-i", whole.to_str().unwrap(), "-af", "astats=metadata=0", "-f", "null", "-"]);
            assert!(said.contains("Video: h264") && said.contains("Audio: aac"), "{said}");
            let samples: f64 = said.lines().rev().find_map(|l| l.split_once("Number of samples: ")).unwrap().1.trim().parse().unwrap();
            let rate = if said.contains("48000 Hz") { 48_000.0 } else { 44_100.0 };
            assert!((samples / rate - 30.0).abs() < 0.4, "{name}: {} s of sound", samples / rate);
        }
        if name == "two sounds.mkv" {
            ok(json!({ "call": "convertSound", "track": 1 }));
            assert!(pictures(&at(0).1).1);
        }
        // Tried, and it didn't play: then the picture is made anew too, and after that there's nothing left to try.
        let again = ok(json!({ "call": "convert", "key": key, "again": true }));
        if all { assert_eq!(again, Value::Null) } else { assert_eq!(again["all"], true); assert!(pictures(&at(2).1).1) }
        assert_eq!(get(&format!("{}/999.ts", url.rsplit_once('/').unwrap().0)).0.lines().next(), Some("HTTP/1.1 404 Not Found"));
    }
    // One that plays by itself is left alone.
    let film = ok(json!({ "call": "list", "view": "videos" }))["files"].as_array().unwrap().iter().find(|f| f["name"] == "Morning walk.mp4").unwrap()["key"].clone();
    assert_eq!(ok(json!({ "call": "convert", "key": film })), Value::Null);
    // Unless its sound is to be changed: a quiet part comes out louder.
    let loud = |of: &[&str]| {
        let said = ffmpeg(&[of, &["-map", "0:a:0", "-af", "aformat=channel_layouts=stereo,volumedetect", "-f", "null", "-"]].concat());
        said.split("max_volume: ").nth(1).unwrap().split(' ').next().unwrap().parse::<f64>().unwrap()
    };
    let url = ok(json!({ "call": "stream", "key": film }))["url"].as_str().unwrap().to_string();
    // The same seconds as the second piece, in stereo too: each side of a mono sound is 3 dB quieter.
    let was = loud(&["-ss", "4", "-t", "4", "-i", &url]);
    for (mode, more) in [("night", 13.0), ("voices", 8.0)] {
        let a = ok(json!({ "call": "convert", "key": film, "mode": mode }));
        let (_, piece) = get(&a["url"].as_str().expect("it isn't converted").replace("play.m3u8", "1.ts"));
        let at = std::env::temp_dir().join(format!("nimbus-tone-{}.ts", std::process::id()));
        std::fs::write(&at, piece).unwrap();
        let now = loud(&["-i", at.to_str().unwrap()]);
        std::fs::remove_file(&at).unwrap();
        println!("{mode}: {was} dB became {now} dB");
        assert!(was < -40.0 && (now - was - more).abs() < 2.5, "{mode}: {was} dB became {now} dB");
    }
    assert_eq!(ok(json!({ "call": "convert", "key": film })), Value::Null);
    ok(json!({ "call": "convertStop" }));
    assert!(!Path::new("/proc").exists() || !running(), "ffmpeg still runs");
    std::fs::remove_dir_all(cache).unwrap();
}
/// Whether this test left one running.
fn running() -> bool {
    for _ in 0..40 {
        let me = std::process::id().to_string();
        let any = std::fs::read_dir("/proc").unwrap().flatten().any(|p| std::fs::read_to_string(p.path().join("stat")).is_ok_and(|s| s.contains("(ffmpeg)") && !s.contains(") Z ") && s.rsplit(") ").next().is_some_and(|r| r.split(' ').nth(1) == Some(&me))));
        if !any { return false }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    true
}

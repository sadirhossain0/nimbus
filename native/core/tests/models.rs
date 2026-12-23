//! The real models on real pictures. They're big, so this only runs where they've been fetched: `NIMBUS_MODELS=folder cargo test --test models -- --ignored`.
use nimbus_core::smart::{dot, eyes, faces, pdf, words};
use std::path::PathBuf;

fn at(name: &str) -> PathBuf {
    PathBuf::from(std::env::var("NIMBUS_MODELS").expect("NIMBUS_MODELS")).join(name)
}
fn picture(name: &str) -> image::DynamicImage {
    image::open(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("demo").join(name)).unwrap()
}

#[test]
#[ignore]
fn photos_show_what_is_asked_for() {
    let e = eyes::Eyes::at(&at("eyes.onnx")).unwrap();
    let names = ["dawn", "desert", "dusk", "field", "forest", "lake", "night", "snow"];
    let photos: Vec<_> = names.iter().map(|n| (*n, e.look(&picture(&format!("{n}-small.jpg"))).unwrap())).collect();
    let pieces = eyes::Pieces::read(&std::fs::read(at("pieces.json")).unwrap()).unwrap();
    let asked = ["snow", "forest", "night sky", "desert", "invoice"];
    let mut all = asked.to_vec();
    all.push(eyes::NEUTRAL);
    let v = eyes::words(&at("words.onnx"), &pieces, &all).unwrap();
    let plain = v.last().unwrap();
    let mut right = 0;
    for (w, v) in asked.iter().zip(&v) {
        let close: Vec<(&str, f32)> = photos.iter().map(|(n, p)| (*n, dot(p, v) - dot(p, plain))).collect();
        println!("{w}: {close:.3?}");
        let best = eyes::best(close, 9);
        println!("   {best:?}");
        right += usize::from(best.first().is_some_and(|b| w.starts_with(b)));
    }
    assert!(right >= 3, "{right} of 4");
}

#[test]
#[ignore]
fn a_page_is_read_from_its_picture() {
    let r = words::Reader::at(&at("lines.onnx"), &at("letters.onnx"), &at("letters.yml")).unwrap();
    let page = pdf::page(include_bytes!("../demo/plan.pdf").to_vec(), 1).unwrap();
    // Straight, and as a photo taken a bit askew.
    let askew = nimbus_core::retouch::draw(page.clone(), &nimbus_core::retouch::Edit { straighten: 4.0, ..Default::default() }, false);
    for p in [page, image::DynamicImage::ImageRgba8(askew)] {
        let t = std::time::Instant::now();
        let text = words::tidy(&r.text(&p).unwrap(), 4000);
        println!("{:?}\n{text}\n", t.elapsed());
        for w in ["Through the year", "add compost", "lettuce", "Plant out the tomatoes", "Cover the roses"] {
            assert!(text.contains(w), "{w}");
        }
    }
    let nothing = words::tidy(&r.text(&picture("forest.jpg")).unwrap(), 4000);
    assert_eq!(nothing, "");
}

#[test]
#[ignore]
fn hills_have_no_faces() {
    let f = faces::Finder::at(&at("faces.onnx"), &at("people.onnx")).unwrap();
    assert!(f.faces(&picture("lake.jpg")).unwrap().is_empty());
    // A photo of people, where there's one to try with.
    if let Ok(p) = std::env::var("NIMBUS_PEOPLE") {
        let found = f.faces(&image::open(p).unwrap()).unwrap();
        for (i, a) in found.iter().enumerate() {
            println!("{:.2?} {:.2} {:.0} {:.2?}", a.at, a.score, a.size, found[i + 1..].iter().map(|b| dot(&a.v, &b.v)).collect::<Vec<_>>());
        }
    }
}

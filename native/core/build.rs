//! The RAR reader is C++. On Android its library goes into the engine, so the app needs no other file for it.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-lib=c++_static");
        println!("cargo:rustc-link-lib=c++abi");
        // It asks for a threads library too, which is part of Android's C library: an empty one will do.
        let to = std::env::var("OUT_DIR").expect("no folder to build in");
        std::fs::write(format!("{to}/libpthread.a"), "!<arch>\n").expect("couldn't write the empty library");
        println!("cargo:rustc-link-search=native={to}");
    }
}

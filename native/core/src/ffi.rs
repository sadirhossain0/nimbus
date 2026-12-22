//! The C interface every app calls: JSON text in, JSON text out. One pair of functions means Kotlin,
//! Swift and C# need no generated code, and a new call needs no change in the bridge.
//!
//! Answers are {"ok": …} or {"error": "…"}. See include/nimbus_core.h.
use crate::{config::App, meta, session};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};

#[derive(Deserialize)]
#[serde(tag = "call", rename_all = "camelCase")]
enum Call {
    Version,
    ParseCaption { caption: String },
    BuildCaption { app: App, name: String, meta: meta::Meta },
    Assemble { items: Vec<meta::RawItem> },
    /// Whether the saved sign-in can be used. Never returns the key.
    CheckSession { session: String },
}

fn run(c: Call) -> Result<Value, String> {
    Ok(match c {
        Call::Version => json!(env!("CARGO_PKG_VERSION")),
        Call::ParseCaption { caption } => json!(meta::parse_caption(&caption)),
        Call::BuildCaption { app, name, meta } => json!(meta::build_caption(app, &name, &meta)),
        Call::Assemble { items } => json!(meta::assemble(&items)),
        Call::CheckSession { session } => json!({ "server": session::import(&session)?.home_dc }),
    })
}

/// Answers one call; also what the Linux app, which is Rust itself, can use.
pub fn call(request: &str) -> String {
    // The request can hold private text, so the error doesn't quote it.
    let answer = match serde_json::from_str::<Call>(request) {
        // A bug here must not take the whole app down, and unwinding into another language isn't allowed.
        Ok(c) => std::panic::catch_unwind(|| run(c)).unwrap_or_else(|_| Err("Something went wrong inside Nimbus.".into())),
        Err(e) => Err(format!("Unknown or malformed call (column {}).", e.column())),
    };
    match answer {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "error": e }),
    }
    .to_string()
}

/// # Safety
/// `request` must be null or a zero-terminated string that stays valid during the call.
/// Free the result with `nimbus_free`.
#[no_mangle]
pub unsafe extern "C" fn nimbus_call(request: *const c_char) -> *mut c_char {
    let text = if request.is_null() { None } else { CStr::from_ptr(request).to_str().ok() };
    let out = text.map_or_else(|| json!({ "error": "The call isn't valid text." }).to_string(), call);
    // JSON writes a zero character as \u0000, so there's never a real one inside.
    CString::new(out).unwrap_or_default().into_raw()
}

/// # Safety
/// `s` must be null or a result of `nimbus_call` that hasn't been freed yet.
#[no_mangle]
pub unsafe extern "C" fn nimbus_free(s: *mut c_char) {
    if !s.is_null() {
        drop(CString::from_raw(s));
    }
}

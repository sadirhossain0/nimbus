//! Asking other servers than Telegram's something over HTTPS.
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[allow(deprecated)] // like in smart.rs
pub fn agent() -> &'static ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| {
        let tls = TlsConfig::builder().provider(TlsProvider::Rustls).root_certs(RootCerts::WebPki).unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider())).build();
        // A bot's answer to "anything new?" may take 25 seconds.
        ureq::Agent::config_builder().tls_config(tls).http_status_as_error(false).timeout_connect(Some(Duration::from_secs(20))).timeout_global(Some(Duration::from_secs(60))).user_agent("Nimbus").build().new_agent()
    })
}

/// The answer's status and text. None: there's no connection.
pub fn ask(method: &str, url: &str, headers: &[(&str, &str)], body: Option<&str>) -> Option<(u16, String)> {
    let mut r = ureq::http::Request::builder().method(method).uri(url);
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    let mut got = match body {
        Some(b) => agent().run(r.body(b.to_string()).ok()?),
        None => agent().run(r.body(()).ok()?),
    }.ok()?;
    Some((got.status().as_u16(), got.body_mut().with_config().limit(20_000_000).read_to_string().ok()?))
}

/// A picture or another small file (up to 30 MB). None: there's no connection, or no such file.
pub fn fetch(url: &str) -> Option<Vec<u8>> {
    let mut got = agent().get(url).call().ok()?;
    if got.status().as_u16() != 200 {
        return None;
    }
    got.body_mut().with_config().limit(30_000_000).read_to_vec().ok()
}

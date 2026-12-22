//! The same names and sizes as src/config.ts. Files already in Telegram depend on them.
use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum App {
    Nimbus,
    Tv,
}

impl App {
    pub fn name(self) -> &'static str {
        match self {
            App::Nimbus => "Nimbus",
            App::Tv => "Nimbus TV",
        }
    }
}

/// Starts the details line in every caption.
pub const META_TAG: &str = "nimbus:";
/// One upload or download request.
pub const CHUNK: usize = 512 * 1024;

//! Takes over the Telegram sign-in the current apps saved, so moving to a native app doesn't sign anyone out.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use grammers_session::SessionData;

/// Reads the saved text: "1", then base64 of server number, address, port and the 256-byte key.
/// The address is a web one that native connections don't use; the server number is enough.
/// Errors never contain any of it: this text gives full access to the account.
pub fn import(saved: &str) -> Result<SessionData, &'static str> {
    const BAD: &str = "The saved sign-in isn't readable.";
    let bytes = B64.decode(saved.strip_prefix('1').ok_or(BAD)?).map_err(|_| BAD)?;
    let dc = i32::from(*bytes.first().ok_or(BAD)?);
    let addr = u16::from_be_bytes([*bytes.get(1).ok_or(BAD)?, *bytes.get(2).ok_or(BAD)?]) as usize;
    let key: [u8; 256] = bytes.get(3 + addr + 2..).ok_or(BAD)?.try_into().map_err(|_| BAD)?;
    let mut data = SessionData::default();
    data.dc_options.get_mut(&dc).ok_or(BAD)?.auth_key = Some(key);
    data.home_dc = dc;
    Ok(data)
}

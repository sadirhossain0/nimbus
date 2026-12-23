//! Takes over the Telegram sign-in the current apps saved, so moving to a native app doesn't sign anyone
//! out. Native apps save it in the same form, so going back works too.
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

/// The same text as the current apps save. They connect through Telegram's web addresses.
pub fn export(server: i32, key: &[u8; 256]) -> Option<String> {
    let name = ["pluto", "venus", "aurora", "vesta", "flora"].get(usize::try_from(server).ok()?.checked_sub(1)?)?;
    let addr = format!("{name}.web.telegram.org");
    let mut b = vec![server as u8, 0, addr.len() as u8];
    b.extend_from_slice(addr.as_bytes());
    b.extend_from_slice(&443u16.to_be_bytes());
    b.extend_from_slice(key);
    Some(format!("1{}", B64.encode(b)))
}

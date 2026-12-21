//! Finding tuners with the HDHomeRun discovery protocol (UDP port 65001),
//! the way Plex, Jellyfin and Emby find them. SurfArr answers it, and so does
//! a real HDHomeRun.
//!
//! A packet is: type (u16 BE), payload length (u16 BE), the payload as
//! tag/length/value items, then a CRC-32 of all of that (u32 LE).

use std::collections::HashSet;
use std::net::{SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

pub const PORT: u16 = 65001;
const TYPE_DISCOVER_REQUEST: u16 = 0x0002;
const TYPE_DISCOVER_REPLY: u16 = 0x0003;
const TAG_DEVICE_TYPE: u8 = 0x01;
const TAG_DEVICE_ID: u8 = 0x02;
const TAG_TUNER_COUNT: u8 = 0x10;
const TAG_LINEUP_URL: u8 = 0x27;
const TAG_BASE_URL: u8 = 0x2a;
const WILDCARD: u32 = 0xffff_ffff;

/// A tuner that answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tuner {
    /// Eight hex digits, as shown in the tuner's own pages.
    pub device_id: String,
    /// Where its pages and streams are, e.g. `http://192.168.1.50:5004`.
    pub base_url: String,
    pub lineup_url: String,
    pub tuner_count: u8,
    /// The address the answer came from.
    pub address: String,
}

/// CRC-32 as used by Ethernet and zlib.
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn push_item(out: &mut Vec<u8>, tag: u8, value: &[u8]) {
    out.push(tag);
    if value.len() < 128 {
        out.push(value.len() as u8);
    } else {
        out.push(0x80 | (value.len() & 0x7f) as u8);
        out.push((value.len() >> 7) as u8);
    }
    out.extend_from_slice(value);
}

fn packet(kind: u16, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 8);
    out.extend_from_slice(&kind.to_be_bytes());
    out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    out.extend_from_slice(payload);
    let crc = crc32(&out);
    out.extend_from_slice(&crc.to_le_bytes());
    out
}

/// "Any tuner out there?"
pub fn discover_request() -> Vec<u8> {
    let mut payload = Vec::new();
    push_item(&mut payload, TAG_DEVICE_TYPE, &WILDCARD.to_be_bytes());
    push_item(&mut payload, TAG_DEVICE_ID, &WILDCARD.to_be_bytes());
    packet(TYPE_DISCOVER_REQUEST, &payload)
}

/// A reply as a tuner sends it. Used by the tests, and handy for a stand-in tuner.
pub fn discover_reply(device_id: u32, base_url: &str, lineup_url: &str, tuner_count: u8) -> Vec<u8> {
    let mut payload = Vec::new();
    push_item(&mut payload, TAG_DEVICE_TYPE, &1u32.to_be_bytes());
    push_item(&mut payload, TAG_DEVICE_ID, &device_id.to_be_bytes());
    push_item(&mut payload, TAG_TUNER_COUNT, &[tuner_count]);
    push_item(&mut payload, TAG_BASE_URL, base_url.as_bytes());
    push_item(&mut payload, TAG_LINEUP_URL, lineup_url.as_bytes());
    packet(TYPE_DISCOVER_REPLY, &payload)
}

/// The items of a packet of the given type, or `None` when it is cut short,
/// of another type, or its CRC is wrong.
fn items(datagram: &[u8], kind: u16) -> Option<Vec<(u8, &[u8])>> {
    if datagram.len() < 8 {
        return None;
    }
    let got_kind = u16::from_be_bytes([datagram[0], datagram[1]]);
    let length = u16::from_be_bytes([datagram[2], datagram[3]]) as usize;
    if got_kind != kind || datagram.len() < 4 + length + 4 {
        return None;
    }
    let end = 4 + length;
    let crc = u32::from_le_bytes([datagram[end], datagram[end + 1], datagram[end + 2], datagram[end + 3]]);
    if crc32(&datagram[..end]) != crc {
        return None;
    }
    let mut out = Vec::new();
    let mut i = 4;
    while i < end {
        let tag = datagram[i];
        i += 1;
        if i >= end {
            break;
        }
        let mut len = datagram[i] as usize;
        i += 1;
        if len & 0x80 != 0 {
            if i >= end {
                break;
            }
            len = (len & 0x7f) | ((datagram[i] as usize) << 7);
            i += 1;
        }
        if i + len > end {
            break;
        }
        out.push((tag, &datagram[i..i + len]));
        i += len;
    }
    Some(out)
}

/// Is this a discover request? (What a stand-in tuner needs to know.)
pub fn is_discover_request(datagram: &[u8]) -> bool {
    items(datagram, TYPE_DISCOVER_REQUEST).is_some()
}

/// Reads a tuner's answer. `None` for anything that is not a sound answer
/// with an http address in it.
pub fn parse_reply(datagram: &[u8], from: &str) -> Option<Tuner> {
    let mut tuner = Tuner { device_id: String::new(), base_url: String::new(), lineup_url: String::new(), tuner_count: 0, address: from.to_string() };
    for (tag, value) in items(datagram, TYPE_DISCOVER_REPLY)? {
        match tag {
            TAG_DEVICE_ID if value.len() == 4 => {
                tuner.device_id = format!("{:08X}", u32::from_be_bytes([value[0], value[1], value[2], value[3]]));
            }
            TAG_TUNER_COUNT if value.len() == 1 => tuner.tuner_count = value[0],
            TAG_BASE_URL => tuner.base_url = text(value)?,
            TAG_LINEUP_URL => tuner.lineup_url = text(value)?,
            _ => {}
        }
    }
    if !tuner.base_url.starts_with("http://") || crate::addr::parse_base(&tuner.base_url).is_none() {
        return None;
    }
    Some(tuner)
}

// A URL out of a packet: printable text only, nothing that could break a page
fn text(value: &[u8]) -> Option<String> {
    let s = std::str::from_utf8(value).ok()?;
    if s.len() > 300 || s.chars().any(|c| c.is_control() || c == '<' || c == '>' || c == '"') {
        return None;
    }
    Some(s.trim_end_matches('/').to_string())
}

/// Asks the network for tuners and collects the answers that arrive within
/// `wait`. The question goes to the broadcast address and to every address
/// in `also` (for a tuner on another subnet, or a test).
pub fn discover(wait: Duration, also: &[SocketAddr]) -> Vec<Tuner> {
    let socket = match UdpSocket::bind("0.0.0.0:0") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let _ = socket.set_broadcast(true);
    let request = discover_request();
    let broadcast: SocketAddr = ([255, 255, 255, 255], PORT).into();
    let mut sent = false;
    for target in std::iter::once(&broadcast).chain(also.iter()) {
        sent |= socket.send_to(&request, target).is_ok();
    }
    if !sent {
        return Vec::new();
    }

    let deadline = Instant::now() + wait;
    let mut seen = HashSet::new();
    let mut tuners = Vec::new();
    let mut buf = [0u8; 2048];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || socket.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match socket.recv_from(&mut buf) {
            Ok((n, from)) => {
                if let Some(tuner) = parse_reply(&buf[..n], &from.ip().to_string()) {
                    if seen.insert(tuner.base_url.clone()) {
                        tuners.push(tuner);
                    }
                }
            }
            Err(_) => break, // the wait is over
        }
    }
    tuners.sort_by(|a, b| a.base_url.cmp(&b.base_url));
    tuners
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn crc_matches_the_standard() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn the_request_is_byte_for_byte_what_tuners_expect() {
        // type 2, length 12, device type = any, device id = any, CRC (little endian)
        let want = [0x00, 0x02, 0x00, 0x0c, 0x01, 0x04, 0xff, 0xff, 0xff, 0xff, 0x02, 0x04, 0xff, 0xff, 0xff, 0xff, 0x73, 0xcc, 0x7d, 0x8f];
        assert_eq!(discover_request(), want);
        assert!(is_discover_request(&want));
        assert!(!is_discover_request(&discover_reply(1, "http://a:5004", "http://a:5004/lineup.json", 2)));
    }

    // The exact bytes SurfArr's own responder (server/src/hdhr/discovery.js)
    // sends for this tuner. If the two ever disagree, the player stops
    // finding the server.
    #[test]
    fn surfarrs_own_reply_is_understood() {
        let hex = "0003004f01040000000102041234abcd1001042a18687474703a2f2f3139322e3136382e312e35303a353030342724687474703a2f2f3139322e3136382e312e35303a353030342f6c696e6575702e6a736f6e8bcc7a4b";
        let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        let tuner = parse_reply(&bytes, "192.168.1.50").unwrap();
        assert_eq!((tuner.device_id.as_str(), tuner.base_url.as_str(), tuner.tuner_count), ("1234ABCD", "http://192.168.1.50:5004", 4));
        assert_eq!(tuner.lineup_url, "http://192.168.1.50:5004/lineup.json");
        assert_eq!(discover_reply(0x1234_abcd, "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 4), bytes, "and built the same way");
    }

    #[test]
    fn a_reply_is_read_back() {
        let datagram = discover_reply(0x1234_abcd, "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 4);
        let tuner = parse_reply(&datagram, "192.168.1.50").unwrap();
        assert_eq!(tuner, Tuner {
            device_id: "1234ABCD".into(),
            base_url: "http://192.168.1.50:5004".into(),
            lineup_url: "http://192.168.1.50:5004/lineup.json".into(),
            tuner_count: 4,
            address: "192.168.1.50".into(),
        });
        // A long address uses the two-byte length
        let long = format!("http://{}.local:5004", "a".repeat(150));
        assert_eq!(parse_reply(&discover_reply(1, &long, "", 1), "x").unwrap().base_url, long);
    }

    #[test]
    fn junk_is_not_a_tuner() {
        let good = discover_reply(7, "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 2);
        let mut flipped = good.clone();
        flipped[10] ^= 0x01;
        assert_eq!(parse_reply(&flipped, "x"), None, "one bit off fails the CRC");
        assert_eq!(parse_reply(&good[..good.len() - 3], "x"), None, "cut short");
        assert_eq!(parse_reply(&[], "x"), None);
        assert_eq!(parse_reply(&[0u8; 7], "x"), None);
        assert_eq!(parse_reply(&discover_request(), "x"), None, "a request is not an answer");
        for bad in ["https://192.168.1.50:5004", "javascript:alert(1)", "http://<script>", "", "http://host\r\nX: y"] {
            assert_eq!(parse_reply(&discover_reply(7, bad, "", 2), "x"), None, "{bad:?}");
        }
        // Lengths that point past the end of the packet
        let mut payload = vec![TAG_BASE_URL, 0xff, 0x7f];
        payload.extend_from_slice(b"http://a");
        assert_eq!(parse_reply(&packet(TYPE_DISCOVER_REPLY, &payload), "x"), None);
    }

    #[test]
    fn a_tuner_on_the_network_is_found() {
        // A stand-in tuner: answers the request the way SurfArr does
        let tuner = UdpSocket::bind("127.0.0.1:0").unwrap();
        tuner.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let at = tuner.local_addr().unwrap();
        let answering = thread::spawn(move || {
            let mut buf = [0u8; 512];
            let mut asked = 0;
            while let Ok((n, from)) = tuner.recv_from(&mut buf) {
                if is_discover_request(&buf[..n]) {
                    asked += 1;
                    let reply = discover_reply(0xfeed_0001, "http://127.0.0.1:5004/", "http://127.0.0.1:5004/lineup.json", 4);
                    tuner.send_to(&reply, from).unwrap();
                    tuner.send_to(&reply, from).unwrap(); // tuners often answer twice
                    tuner.send_to(b"not a packet at all", from).unwrap();
                    break;
                }
            }
            asked
        });
        let found = discover(Duration::from_millis(700), &[at]);
        assert_eq!(answering.join().unwrap(), 1);
        assert_eq!(found.len(), 1, "the same tuner twice is one tuner");
        assert_eq!(found[0].device_id, "FEED0001");
        assert_eq!(found[0].base_url, "http://127.0.0.1:5004");
        assert_eq!(found[0].address, "127.0.0.1");
    }

    #[test]
    fn nobody_home_is_an_empty_list_not_a_hang() {
        let started = Instant::now();
        let quiet = UdpSocket::bind("127.0.0.1:0").unwrap();
        assert!(discover(Duration::from_millis(250), &[quiet.local_addr().unwrap()]).is_empty());
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}

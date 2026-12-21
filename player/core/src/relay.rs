//! A relay on this computer between the player window and the tuner.
//!
//! The window is a web view. A web view may only read a stream from another
//! machine if that machine says so (CORS), and a real HDHomeRun doesn't. So
//! the window asks this relay on 127.0.0.1 instead, and the relay fetches
//! from the tuner and passes it on as it arrives.
//!
//! It is not an open door: it listens on this computer only, forwards to the
//! one tuner the app is connected to, and only for requests that carry the
//! token made when the app started.

use crate::addr::Base;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const MAX_HEAD: usize = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
/// A stream that sends nothing for this long is let go; the player tunes again.
const STALL_TIMEOUT: Duration = Duration::from_secs(45);

pub struct Relay {
    port: u16,
    token: String,
    target: Arc<Mutex<Option<Base>>>,
}

impl Relay {
    /// Starts listening on a free port of this computer.
    pub fn start() -> io::Result<Relay> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        let token = random_token();
        let target: Arc<Mutex<Option<Base>>> = Arc::new(Mutex::new(None));
        let (shared_target, shared_token) = (Arc::clone(&target), token.clone());
        thread::Builder::new().name("relay".into()).spawn(move || {
            for client in listener.incoming().flatten() {
                let (target, token) = (Arc::clone(&shared_target), shared_token.clone());
                let _ = thread::Builder::new().name("relay-stream".into()).spawn(move || {
                    let _ = serve(client, &target, &token);
                });
            }
        })?;
        Ok(Relay { port, token, target })
    }

    /// The tuner to forward to from now on.
    pub fn set_target(&self, base: Base) {
        *self.target.lock().unwrap_or_else(|e| e.into_inner()) = Some(base);
    }

    /// What the window puts in front of a tuner path:
    /// `<base_url>/lineup.json` is the tuner's `/lineup.json`.
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}/{}", self.port, self.token)
    }
}

fn random_token() -> String {
    // Each RandomState is seeded from the system's random source
    let mut out = String::with_capacity(32);
    for _ in 0..2 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(0x5375_7266_4172_7221);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out
}

// Reads up to the blank line that ends an HTTP head. Returns the bytes read
// and where the head ends (the index just past the blank line).
fn read_head(stream: &mut TcpStream) -> io::Result<(Vec<u8>, usize)> {
    let mut data = Vec::with_capacity(2048);
    let mut buf = [0u8; 2048];
    loop {
        if let Some(at) = find(&data, b"\r\n\r\n") {
            return Ok((data, at + 4));
        }
        if data.len() > MAX_HEAD {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "head too long"));
        }
        let n = stream.read(&mut buf)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "closed before the head ended"));
        }
        data.extend_from_slice(&buf[..n]);
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn reply(client: &mut TcpStream, status: &str, body: &str) -> io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    client.write_all(head.as_bytes())?;
    client.write_all(body.as_bytes())
}

/// The tuner path a request line asks for, if it carries the token.
/// `GET /<token>/lineup.json HTTP/1.1` → `("GET", "/lineup.json")`.
pub fn requested_path<'a>(request_line: &'a str, token: &str) -> Option<(&'a str, &'a str)> {
    let mut parts = request_line.split(' ');
    let (method, target, version) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return None;
    }
    let rest = target.strip_prefix('/')?.strip_prefix(token)?;
    if !rest.starts_with('/') || rest.chars().any(|c| c.is_control() || c == ' ') {
        return None;
    }
    Some((method, rest))
}

fn serve(mut client: TcpStream, target: &Mutex<Option<Base>>, token: &str) -> io::Result<()> {
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    let _ = client.set_nodelay(true);
    let (head, _) = read_head(&mut client)?;
    let head = String::from_utf8_lossy(&head);
    let request_line = head.lines().next().unwrap_or("");
    let Some((method, path)) = requested_path(request_line, token) else {
        return reply(&mut client, "404 Not Found", "Not found");
    };
    match method {
        "OPTIONS" => return reply(&mut client, "204 No Content", ""),
        "GET" | "HEAD" => {}
        _ => return reply(&mut client, "405 Method Not Allowed", "Only GET"),
    }
    let base = target.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some(base) = base else {
        return reply(&mut client, "503 Service Unavailable", "Not connected to a tuner yet");
    };

    let mut upstream = match connect(&base) {
        Ok(s) => s,
        Err(e) => return reply(&mut client, "502 Bad Gateway", &format!("Could not reach the tuner at {}: {e}", base.url())),
    };
    upstream.set_read_timeout(Some(STALL_TIMEOUT))?;
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nUser-Agent: SurfArrPlayer/{}\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        base.authority(),
        env!("CARGO_PKG_VERSION")
    );
    upstream.write_all(request.as_bytes())?;

    let (data, head_end) = match read_head(&mut upstream) {
        Ok(found) => found,
        Err(e) => return reply(&mut client, "502 Bad Gateway", &format!("The tuner did not answer properly: {e}")),
    };
    client.write_all(rewrite_head(&String::from_utf8_lossy(&data[..head_end])).as_bytes())?;
    client.write_all(&data[head_end..])?;

    // From here on it is the stream itself: pass it along as it comes. When
    // the window stops reading (channel change, app closed) the write fails,
    // the tuner connection is dropped, and the tuner is free again.
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match upstream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if client.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
        }
    }
    let _ = upstream.shutdown(Shutdown::Both);
    let _ = client.shutdown(Shutdown::Both);
    Ok(())
}

fn connect(base: &Base) -> io::Result<TcpStream> {
    let mut last = io::Error::new(io::ErrorKind::NotFound, "no address found for that name");
    for addr in (base.host.as_str(), base.port).to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(stream) => {
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// The tuner's response head, made readable by the window: its own
/// permission line added, the tuner's (if any) and hop-by-hop lines dropped.
/// The body is passed on untouched, so its length and encoding lines stay.
pub fn rewrite_head(head: &str) -> String {
    let mut out = String::with_capacity(head.len() + 96);
    for (i, line) in head.split("\r\n").enumerate() {
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if i > 0 && (lower.starts_with("access-control-") || lower.starts_with("connection:") || lower.starts_with("keep-alive:")) {
            continue;
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out.push_str("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::addr::parse_base;

    #[test]
    fn only_requests_with_the_token_get_through() {
        let t = "abc123";
        assert_eq!(requested_path("GET /abc123/lineup.json HTTP/1.1", t), Some(("GET", "/lineup.json")));
        assert_eq!(requested_path("GET /abc123/auto/v12?x=1 HTTP/1.1", t), Some(("GET", "/auto/v12?x=1")));
        assert_eq!(requested_path("OPTIONS /abc123/ HTTP/1.1", t), Some(("OPTIONS", "/")));
        for bad in [
            "GET /lineup.json HTTP/1.1", "GET /wrong/lineup.json HTTP/1.1", "GET /abc123 HTTP/1.1", "GET /abc123x/y HTTP/1.1",
            "GET http://evil.example/abc123/x HTTP/1.1", "GET /abc123/x", "GET /abc123/x HTTP/2", "GET /abc123/a b HTTP/1.1", "",
        ] {
            assert_eq!(requested_path(bad, t), None, "{bad:?}");
        }
    }

    #[test]
    fn the_head_is_made_readable_and_the_body_lines_are_kept() {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nTransfer-Encoding: chunked\r\nAccess-Control-Allow-Origin: http://other\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\nX-Tuner: 1\r\n\r\n";
        assert_eq!(
            rewrite_head(head),
            "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nTransfer-Encoding: chunked\r\nX-Tuner: 1\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
        );
    }

    #[test]
    fn tokens_are_long_and_differ() {
        let (a, b) = (random_token(), random_token());
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    // A stand-in tuner: answers one request per connection
    fn tuner(respond: impl Fn(&str, &mut TcpStream) + Send + 'static) -> Base {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                if let Ok((head, _)) = read_head(&mut stream) {
                    let head = String::from_utf8_lossy(&head).to_string();
                    respond(&head, &mut stream);
                }
            }
        });
        Base { host: "127.0.0.1".into(), port }
    }

    fn get(url_base: &str, path: &str) -> String {
        let rest = url_base.strip_prefix("http://").unwrap();
        let (authority, prefix) = rest.split_once('/').unwrap();
        let mut stream = TcpStream::connect(authority).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write!(stream, "GET /{prefix}{path} HTTP/1.1\r\nHost: {authority}\r\n\r\n").unwrap();
        let mut out = String::new();
        let _ = stream.read_to_string(&mut out);
        out
    }

    #[test]
    fn a_page_comes_through_the_relay() {
        let base = tuner(|head, stream| {
            let line = head.lines().next().unwrap().to_string();
            let agent_ok = head.contains("User-Agent: SurfArrPlayer/") && head.contains("Connection: close");
            let body = format!("{{\"asked\":\"{line}\",\"agent\":{agent_ok}}}");
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        });
        let relay = Relay::start().unwrap();
        assert!(get(&relay.base_url(), "/lineup.json").starts_with("HTTP/1.1 503"), "nothing to forward to yet");
        relay.set_target(base);
        let answer = get(&relay.base_url(), "/lineup.json?show=found");
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
        assert!(answer.contains("Access-Control-Allow-Origin: *\r\n"));
        assert!(answer.ends_with("{\"asked\":\"GET /lineup.json?show=found HTTP/1.1\",\"agent\":true}"), "{answer}");
        // Without the token there is nothing here
        let no_token = format!("http://127.0.0.1:{}/nope", relay.port);
        assert!(get(&no_token, "/lineup.json").starts_with("HTTP/1.1 404"));
    }

    #[test]
    fn a_stream_is_passed_on_as_it_arrives_and_dropped_when_the_viewer_leaves() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let gone = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&gone);
        let base = tuner(move |_, stream| {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nTransfer-Encoding: chunked\r\n\r\n").unwrap();
            // A channel that never ends: a chunk every few milliseconds
            for _ in 0..2000 {
                if write!(stream, "bc\r\n{}\r\n", "G".repeat(188)).is_err() {
                    flag.store(true, Ordering::SeqCst);
                    return;
                }
                thread::sleep(Duration::from_millis(5));
            }
        });
        let relay = Relay::start().unwrap();
        relay.set_target(base);
        let url = relay.base_url();
        let rest = url.strip_prefix("http://").unwrap();
        let (authority, prefix) = rest.split_once('/').unwrap();
        let mut viewer = TcpStream::connect(authority).unwrap();
        viewer.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write!(viewer, "GET /{prefix}/auto/v12 HTTP/1.1\r\nHost: {authority}\r\n\r\n").unwrap();
        let mut got = Vec::new();
        let mut buf = [0u8; 4096];
        while got.len() < 20_000 {
            let n = viewer.read(&mut buf).unwrap();
            assert!(n > 0, "the stream ended early");
            got.extend_from_slice(&buf[..n]);
        }
        let text = String::from_utf8_lossy(&got);
        assert!(text.starts_with("HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nTransfer-Encoding: chunked\r\nAccess-Control-Allow-Origin: *"), "{}", &text[..120]);
        assert!(text.contains(&"G".repeat(188)));
        // Changing channel: the viewer hangs up, and the tuner must be let go
        drop(viewer);
        for _ in 0..200 {
            if gone.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(gone.load(Ordering::SeqCst), "the tuner connection was left open");
    }

    #[test]
    fn a_tuner_that_is_not_there_is_a_clear_answer() {
        // A port nothing listens on
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let relay = Relay::start().unwrap();
        relay.set_target(parse_base(&format!("127.0.0.1:{free}")).unwrap());
        let answer = get(&relay.base_url(), "/discover.json");
        assert!(answer.starts_with("HTTP/1.1 502"), "{answer}");
        assert!(answer.contains("Could not reach the tuner at http://127.0.0.1:"));
        assert!(answer.contains("Access-Control-Allow-Origin: *"), "the window can read why");
    }
}

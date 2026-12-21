//! Turning what someone typed into a tuner's base address.

/// The port SurfArr listens on unless told otherwise.
pub const DEFAULT_PORT: u16 = 8888;

/// A tuner's address, split into what the relay needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    pub host: String,
    pub port: u16,
}

impl Base {
    /// `http://host:port`, with brackets round an IPv6 address.
    pub fn url(&self) -> String {
        if self.host.contains(':') {
            format!("http://[{}]:{}", self.host, self.port)
        } else {
            format!("http://{}:{}", self.host, self.port)
        }
    }

    /// `host:port` as a socket address string.
    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

/// Reads `192.168.1.50`, `nas.local:8888`, `http://192.168.1.50:8888/` and
/// the like. Only plain http: a tuner on the home network. `None` when it is
/// not an address.
pub fn parse_base(input: &str) -> Option<Base> {
    let mut s = input.trim();
    if s.is_empty() || s.len() > 255 {
        return None;
    }
    if let Some(rest) = strip_prefix_ci(s, "http://") {
        s = rest;
    } else if s.contains("://") {
        return None; // https, rtsp, file…: not a tuner
    }
    // Anything after the host is dropped: a pasted lineup.json link works too
    let end = s.find(|c| c == '/' || c == '?' || c == '#').unwrap_or(s.len());
    let authority = &s[..end];
    if authority.is_empty() || authority.contains('@') {
        return None;
    }

    let (host, port) = if let Some(rest) = authority.strip_prefix('[') {
        // [ipv6]:port
        let close = rest.find(']')?;
        let host = &rest[..close];
        let after = &rest[close + 1..];
        let port = match after.strip_prefix(':') {
            Some(p) => parse_port(p)?,
            None if after.is_empty() => DEFAULT_PORT,
            None => return None,
        };
        (host, port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) if !h.contains(':') => (h, parse_port(p)?),
            Some(_) => return None, // a bare IPv6 address needs its brackets
            None => (authority, DEFAULT_PORT),
        }
    };

    let ok = !host.is_empty()
        && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':' || c == '_')
        && !host.starts_with('-')
        && !host.starts_with('.');
    if !ok {
        return None;
    }
    Some(Base { host: host.to_ascii_lowercase(), port })
}

fn parse_port(p: &str) -> Option<u16> {
    if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    match p.parse::<u32>() {
        Ok(n) if (1..=65535).contains(&n) => Some(n as u16),
        _ => None,
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s.is_char_boundary(prefix.len()) && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(host: &str, port: u16) -> Option<Base> {
        Some(Base { host: host.to_string(), port })
    }

    #[test]
    fn every_way_an_address_gets_typed() {
        assert_eq!(parse_base("192.168.1.50"), base("192.168.1.50", 8888));
        assert_eq!(parse_base("  192.168.1.50:5004 "), base("192.168.1.50", 5004));
        assert_eq!(parse_base("http://192.168.1.50:8080"), base("192.168.1.50", 8080));
        assert_eq!(parse_base("HTTP://NAS.local:5004/"), base("nas.local", 5004));
        assert_eq!(parse_base("http://192.168.50.223:5004/lineup.json?x=1"), base("192.168.50.223", 5004));
        assert_eq!(parse_base("surfarr"), base("surfarr", 8888));
        assert_eq!(parse_base("[fe80::1]:5004"), base("fe80::1", 5004));
        assert_eq!(parse_base("http://[::1]"), base("::1", 8888));
        assert_eq!(parse_base("192.168.1.20:80"), base("192.168.1.20", 80), "a real HDHomeRun");
    }

    #[test]
    fn what_is_not_an_address() {
        for bad in [
            "", "   ", "https://192.168.1.50:5004", "file:///etc/passwd", "rtsp://cam/1", "http://",
            "http://user:pass@192.168.1.50", "192.168.1.50:0", "192.168.1.50:99999", "192.168.1.50:port",
            "fe80::1", "host name", "-host", ".host", "ho<st", "192.168.1.50:", "[::1", "[::1]x",
        ] {
            assert_eq!(parse_base(bad), None, "{bad:?}");
        }
        assert_eq!(parse_base(&"a".repeat(300)), None);
    }

    #[test]
    fn written_back_out() {
        let b = parse_base("192.168.1.50").unwrap();
        assert_eq!(b.url(), "http://192.168.1.50:8888");
        assert_eq!(b.authority(), "192.168.1.50:8888");
        let v6 = parse_base("[fe80::1]:6000").unwrap();
        assert_eq!(v6.url(), "http://[fe80::1]:6000");
        assert_eq!(v6.authority(), "[fe80::1]:6000");
    }
}

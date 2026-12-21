import Foundation

/// A tuner's address.
public struct Base: Equatable, Sendable {
    public let host: String
    public let port: Int

    public init(host: String, port: Int) {
        self.host = host
        self.port = port
    }

    /// `http://host:port`, with brackets round an IPv6 address.
    public var url: String {
        host.contains(":") ? "http://[\(host)]:\(port)" : "http://\(host):\(port)"
    }
}

/// Turning what someone typed into a tuner's base address.
public enum Addr {
    /// The port SurfArr listens on unless told otherwise.
    public static let defaultPort = 8888

    static func parsePort(_ text: Substring) -> Int? {
        guard !text.isEmpty, text.count <= 5, text.allSatisfy({ $0 >= "0" && $0 <= "9" }),
              let port = Int(text), (1...65535).contains(port) else { return nil }
        return port
    }

    /// Reads `192.168.1.50`, `nas.local:8888`, `http://192.168.1.50:8888/`
    /// and the like. Only plain http: a tuner on the home network. Nil when it
    /// is not an address.
    public static func parseBase(_ input: String) -> Base? {
        var s = Substring(input.trimmingCharacters(in: .whitespacesAndNewlines))
        if s.isEmpty || s.count > 255 { return nil }
        if s.lowercased().hasPrefix("http://") {
            s = s.dropFirst(7)
        } else if s.contains("://") {
            return nil // https, rtsp, file…: not a tuner
        }
        // Anything after the host is dropped: a pasted lineup.json link works too
        let end = s.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? s.endIndex
        let authority = s[s.startIndex..<end]
        if authority.isEmpty || authority.contains("@") { return nil }

        let host: Substring
        let port: Int
        if authority.hasPrefix("[") {
            // [ipv6]:port
            guard let close = authority.firstIndex(of: "]") else { return nil }
            host = authority[authority.index(after: authority.startIndex)..<close]
            let after = authority[authority.index(after: close)...]
            if after.isEmpty {
                port = defaultPort
            } else if after.hasPrefix(":"), let p = parsePort(after.dropFirst()) {
                port = p
            } else {
                return nil
            }
        } else if let colon = authority.lastIndex(of: ":") {
            host = authority[authority.startIndex..<colon]
            if host.contains(":") { return nil } // a bare IPv6 address needs its brackets
            guard let p = parsePort(authority[authority.index(after: colon)...]) else { return nil }
            port = p
        } else {
            host = authority
            port = defaultPort
        }

        let allowed = host.allSatisfy { c in
            c.isASCII && (c.isLetter || c.isNumber || c == "." || c == "-" || c == ":" || c == "_")
        }
        guard !host.isEmpty, allowed, !host.hasPrefix("-"), !host.hasPrefix(".") else { return nil }
        return Base(host: host.lowercased(), port: port)
    }
}

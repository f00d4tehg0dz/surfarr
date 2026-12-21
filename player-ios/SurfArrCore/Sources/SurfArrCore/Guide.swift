import Foundation

// Reading a tuner's lineup and guide, working out what is on now and next,
// and moving between channels.

public struct Channel: Equatable, Identifiable, Sendable {
    public let number: String
    public let name: String
    /// The stream's path on the tuner, e.g. `/stream/ch-80s-shows`.
    public let path: String
    /// The stream at the address we connected to.
    public let url: String
    public var id: String { number }

    public init(number: String, name: String, path: String, url: String) {
        self.number = number
        self.name = name
        self.path = path
        self.url = url
    }
}

public struct Programme: Equatable, Sendable {
    public let start: Date
    public let stop: Date
    public let title: String
    public let desc: String
}

public struct Xmltv: Sendable {
    /// Guide channel id → its display names
    public let channels: [(id: String, names: [String])]
    /// Guide channel id → programmes in time order
    public let programmes: [String: [Programme]]
}

public struct NowNext: Equatable, Sendable {
    public let now: Programme?
    public let next: Programme?
    /// How far through `now` it is, 0 to 1
    public let progress: Double
}

private func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
    // The patterns are fixed and tested
    try! NSRegularExpression(pattern: pattern, options: options)
}

extension NSRegularExpression {
    /// Every match's groups (nil for a group that took no part).
    func all(in text: String) -> [[String?]] {
        let ns = text as NSString
        return matches(in: text, range: NSRange(location: 0, length: ns.length)).map { m in
            (0..<m.numberOfRanges).map { i in
                let r = m.range(at: i)
                return r.location == NSNotFound ? nil : ns.substring(with: r)
            }
        }
    }

    func first(in text: String) -> [String?]? {
        let ns = text as NSString
        guard let m = firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<m.numberOfRanges).map { i in
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
    }
}

public enum Guide {
    private static let entity = regex("&(lt|gt|quot|apos|amp|#[0-9]+|#[xX][0-9a-fA-F]+);")
    private static let time = regex("^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})?\\s*(?:([+-])([0-9]{2})([0-9]{2}))?")
    private static let urlPath = regex("^https?://[^/?#]+(/[^#]*)?", [.caseInsensitive])
    private static let channelTag = regex("<channel\\b[^>]*\\bid=\"([^\"]*)\"[^>]*>([\\s\\S]*?)</channel>")
    private static let displayName = regex("<display-name\\b[^>]*>([\\s\\S]*?)</display-name>")
    private static let programmeTag = regex("<programme\\b([^>]*)>([\\s\\S]*?)</programme>")
    private static let startAttr = regex("\\bstart=\"([^\"]*)\"")
    private static let stopAttr = regex("\\bstop=\"([^\"]*)\"")
    private static let channelAttr = regex("\\bchannel=\"([^\"]*)\"")
    private static let titleTag = regex("<title\\b[^>]*>([\\s\\S]*?)</title>")
    private static let descTag = regex("<desc\\b[^>]*>([\\s\\S]*?)</desc>")

    public static func unescapeXml(_ text: String) -> String {
        let ns = text as NSString
        var out = ""
        var at = 0
        for m in entity.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: at, length: m.range.location - at))
            let name = ns.substring(with: m.range(at: 1))
            switch name {
            case "lt": out += "<"
            case "gt": out += ">"
            case "quot": out += "\""
            case "apos": out += "'"
            case "amp": out += "&"
            default:
                let hex = name.hasPrefix("#x") || name.hasPrefix("#X")
                let digits = name.dropFirst(hex ? 2 : 1)
                if let code = UInt32(digits, radix: hex ? 16 : 10), let scalar = Unicode.Scalar(code) {
                    out += String(Character(scalar))
                } else {
                    out += ns.substring(with: m.range)
                }
            }
            at = m.range.location + m.range.length
        }
        out += ns.substring(from: at)
        return out
    }

    /// "20261220203000 +0000" → a date. Nil when it is not a guide time.
    public static func parseTime(_ text: String?) -> Date? {
        guard let text, let g = time.first(in: text.trimmingCharacters(in: .whitespaces)) else { return nil }
        var parts = DateComponents()
        parts.year = Int(g[1] ?? "")
        parts.month = Int(g[2] ?? "")
        parts.day = Int(g[3] ?? "")
        parts.hour = Int(g[4] ?? "")
        parts.minute = Int(g[5] ?? "")
        parts.second = Int(g[6] ?? "0") ?? 0
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        guard let utc = calendar.date(from: parts) else { return nil }
        var offset = 0
        if let sign = g[7], let h = Int(g[8] ?? ""), let m = Int(g[9] ?? "") {
            offset = (sign == "-" ? -1 : 1) * (h * 60 + m) * 60
        }
        return utc.addingTimeInterval(TimeInterval(-offset))
    }

    /// A tuner's lineup.json → channels in number order. The address in the
    /// file is the tuner's own idea of itself; only the path is kept, and the
    /// stream is asked for at the address we connected to.
    public static func parseLineup(_ data: Data, baseUrl: String) -> [Channel] {
        guard let lineup = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return [] }
        var out: [Channel] = []
        for item in lineup {
            guard let entry = item as? [String: Any], let url = entry["URL"] as? String else { continue }
            let rawNumber: String
            if let s = entry["GuideNumber"] as? String {
                rawNumber = s
            } else if let n = entry["GuideNumber"] as? NSNumber {
                rawNumber = n.stringValue
            } else {
                rawNumber = ""
            }
            let number = rawNumber.trimmingCharacters(in: .whitespaces)
            guard !number.isEmpty, let match = urlPath.first(in: url.trimmingCharacters(in: .whitespaces)),
                  let path = match[1], !path.isEmpty, path != "/" else { continue }
            var name = ((entry["GuideName"] as? String) ?? "").trimmingCharacters(in: .whitespaces)
            if name.isEmpty { name = "Channel \(number)" }
            out.append(Channel(number: number, name: String(name.prefix(80)), path: path, url: baseUrl + path))
        }
        func n(_ c: Channel) -> Double {
            if let v = Double(c.number), v.isFinite { return v }
            return .infinity
        }
        return out.sorted { a, b in n(a) != n(b) ? n(a) < n(b) : a.number < b.number }
    }

    /// XMLTV text → the guide's channels and programmes.
    public static func parseXmltv(_ xml: String) -> Xmltv {
        var channels: [(id: String, names: [String])] = []
        var programmes: [String: [Programme]] = [:]
        for m in channelTag.all(in: xml) {
            let names = displayName.all(in: m[2] ?? "").compactMap { $0[1] }.map { unescapeXml($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            channels.append((id: unescapeXml(m[1] ?? ""), names: names))
        }
        for m in programmeTag.all(in: xml) {
            let attrs = m[1] ?? ""
            let body = m[2] ?? ""
            guard let start = parseTime(startAttr.first(in: attrs)?[1] ?? nil),
                  let stop = parseTime(stopAttr.first(in: attrs)?[1] ?? nil),
                  let id = channelAttr.first(in: attrs)?[1] ?? nil,
                  !id.isEmpty, stop > start else { continue }
            var title = unescapeXml((titleTag.first(in: body)?[1] ?? nil) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if title.isEmpty { title = "No information" }
            let desc = unescapeXml((descTag.first(in: body)?[1] ?? nil) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            programmes[unescapeXml(id), default: []].append(Programme(start: start, stop: stop, title: title, desc: desc))
        }
        for key in programmes.keys { programmes[key]?.sort { $0.start < $1.start } }
        return Xmltv(channels: channels, programmes: programmes)
    }

    /// Which guide entry belongs to which channel of the lineup: by the
    /// guide's channel id ("ch12" or "12" for channel 12), or by a display name
    /// that is the channel's number or its name. Keyed by channel number.
    public static func matchGuide(_ lineup: [Channel], _ guide: Xmltv?) -> [String: [Programme]] {
        var byNumber: [String: [Programme]] = [:]
        guard let guide else { return byNumber }
        func norm(_ s: String) -> String { s.trimmingCharacters(in: .whitespaces).lowercased() }
        for ch in lineup {
            let number = norm(ch.number)
            let name = norm(ch.name)
            var found: String?
            for (id, names) in guide.channels {
                let lowered = names.map(norm)
                if norm(id) == "ch\(number)" || norm(id) == number || lowered.contains(number) || lowered.contains(name) {
                    found = id
                    break
                }
            }
            if found == nil, guide.programmes["ch\(ch.number)"] != nil { found = "ch\(ch.number)" }
            if let found, let list = guide.programmes[found] { byNumber[ch.number] = list }
        }
        return byNumber
    }

    /// What is on at `time`, what follows, and how far through it is.
    public static func nowNext(_ programmes: [Programme]?, at time: Date) -> NowNext {
        let list = programmes ?? []
        guard let i = list.firstIndex(where: { $0.start <= time && time < $0.stop }) else {
            return NowNext(now: nil, next: list.first { $0.start > time }, progress: 0)
        }
        let now = list[i]
        let progress = time.timeIntervalSince(now.start) / now.stop.timeIntervalSince(now.start)
        return NowNext(now: now, next: i + 1 < list.count ? list[i + 1] : nil, progress: min(1, max(0, progress)))
    }

    /// Channel up / down, going round at the ends.
    public static func step(count: Int, index: Int, delta: Int) -> Int {
        guard count > 0 else { return -1 }
        return ((index + delta) % count + count) % count
    }

    /// The channel someone means by the digits they typed: that exact number,
    /// else the first one that starts with them. Nil: no such channel.
    public static func findByNumber(_ lineup: [Channel], _ typed: String) -> Int? {
        let want = typed.trimmingCharacters(in: .whitespaces)
        guard !want.isEmpty else { return nil }
        return lineup.firstIndex { $0.number == want } ?? lineup.firstIndex { $0.number.hasPrefix(want) }
    }

    /// Where an iPhone can play a channel: SurfArr serves each of its own
    /// channels (/stream/<id>) as HLS at /hls/<id>.m3u8. A real HDHomeRun's
    /// streams are MPEG-TS only, which iOS can't play. Nil for those.
    public static func hlsUrl(for channel: Channel, base: String) -> String? {
        guard channel.path.hasPrefix("/stream/") else { return nil }
        let id = channel.path.dropFirst("/stream/".count).prefix { $0 != "?" && $0 != "/" }
        guard !id.isEmpty else { return nil }
        return "\(base)/hls/\(id).m3u8"
    }

    /// The viewing a master playlist from /hls/<id>.m3u8 points at:
    /// `s/<session>/live.m3u8` → `<session>`.
    public static func hlsSession(inMaster text: String) -> String? {
        regex("^s/([0-9a-f]{24})/live\\.m3u8$", [.anchorsMatchLines]).first(in: text)?[1] ?? nil
    }
}

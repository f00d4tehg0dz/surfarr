import Foundation

/// Finding a tuner without the HDHomeRun discovery broadcast, which iOS only
/// allows apps Apple has given a special permission: ask every address on
/// the local network for /discover.json instead.
public enum Scan {
    /// The ports to ask on: SurfArr's, then a real HDHomeRun's.
    public static let ports = [8888, 80]

    /// The addresses on the same network as `address`, nearest first, without
    /// the network's own address, its broadcast address or `address` itself.
    /// A network bigger than `limit` addresses is cut to the /24 around it.
    public static func hosts(address: UInt32, netmask: UInt32, limit: Int = 1022) -> [UInt32] {
        var mask = netmask
        if mask == 0 || ~mask > UInt32(limit + 1) { mask = 0xffff_ff00 }
        let network = address & mask
        let broadcast = network | ~mask
        guard broadcast > network + 1 else { return [] }
        var out: [UInt32] = []
        var host = network + 1
        while host < broadcast {
            if host != address { out.append(host) }
            host += 1
        }
        func distance(_ h: UInt32) -> UInt32 { h > address ? h - address : address - h }
        return out.sorted { distance($0) != distance($1) ? distance($0) < distance($1) : $0 < $1 }
    }

    public static func dotted(_ ip: UInt32) -> String {
        "\(ip >> 24 & 0xff).\(ip >> 16 & 0xff).\(ip >> 8 & 0xff).\(ip & 0xff)"
    }

    public static func parseDotted(_ text: String) -> UInt32? {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var ip: UInt32 = 0
        for part in parts {
            guard let byte = UInt8(part) else { return nil }
            ip = ip << 8 | UInt32(byte)
        }
        return ip
    }

    /// What a tuner says about itself in /discover.json.
    public struct Found: Equatable, Sendable {
        public let baseUrl: String
        public let name: String
        public let deviceId: String
        public let tunerCount: Int
    }

    /// Reads /discover.json from `baseUrl`. Nil when it is not a tuner's.
    public static func readDiscover(_ data: Data, baseUrl: String) -> Found? {
        guard let info = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let deviceId = info["DeviceID"] as? String, !deviceId.isEmpty,
              info["LineupURL"] != nil || info["BaseURL"] != nil else { return nil }
        let name = ((info["FriendlyName"] as? String) ?? "").trimmingCharacters(in: .whitespaces)
        return Found(
            baseUrl: baseUrl,
            name: String((name.isEmpty ? "SurfArr" : name).prefix(60)),
            deviceId: String(deviceId.prefix(16)),
            tunerCount: (info["TunerCount"] as? NSNumber)?.intValue ?? 0
        )
    }
}

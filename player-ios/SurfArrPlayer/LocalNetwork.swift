import Foundation
import SurfArrCore

/// The phone's own address on the Wi-Fi (or wired) network, and its netmask.
func localNetwork() -> (address: UInt32, netmask: UInt32)? {
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0, let first = list else { return nil }
    defer { freeifaddrs(list) }
    var fallback: (UInt32, UInt32)?
    var cursor: UnsafeMutablePointer<ifaddrs>? = first
    while let entry = cursor {
        defer { cursor = entry.pointee.ifa_next }
        let flags = entry.pointee.ifa_flags
        guard (flags & UInt32(IFF_UP)) != 0, (flags & UInt32(IFF_LOOPBACK)) == 0,
              let addr = entry.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
              let mask = entry.pointee.ifa_netmask else { continue }
        let ip = addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
        let netmask = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
        let name = String(cString: entry.pointee.ifa_name)
        // en0 is the Wi-Fi; a wired adapter or a Mac's network is en-something too.
        // A cellular (pdp_ip) address has no tuner behind it.
        if name == "en0" { return (ip, netmask) }
        if name.hasPrefix("en"), fallback == nil { fallback = (ip, netmask) }
    }
    return fallback
}

/// Asks every address on the local network for /discover.json, a few dozen at
/// a time, and returns the tuners that answered.
func scanForTuners() async -> [Scan.Found] {
    guard let net = localNetwork() else { return [] }
    let hosts = Scan.hosts(address: net.address, netmask: net.netmask)
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 1.5
    config.timeoutIntervalForResource = 3
    config.waitsForConnectivity = false
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }

    var found: [Scan.Found] = []
    for port in Scan.ports {
        let urls = hosts.map { "http://\(Scan.dotted($0)):\(port)" }
        await withTaskGroup(of: Scan.Found?.self) { group in
            var next = 0
            while next < urls.count && next < 48 {
                let base = urls[next]
                next += 1
                group.addTask { await askForDiscover(base, session: session) }
            }
            while let result = await group.next() {
                if let result { found.append(result) }
                if next < urls.count {
                    let base = urls[next]
                    next += 1
                    group.addTask { await askForDiscover(base, session: session) }
                }
            }
        }
        // SurfArr found on its own port: no need to look for a real HDHomeRun as well
        if !found.isEmpty { break }
    }
    return found
}

private func askForDiscover(_ base: String, session: URLSession) async -> Scan.Found? {
    guard let url = URL(string: "\(base)/discover.json"),
          let answer = try? await session.data(from: url),
          (answer.1 as? HTTPURLResponse)?.statusCode == 200 else { return nil }
    return Scan.readDiscover(answer.0, baseUrl: base)
}

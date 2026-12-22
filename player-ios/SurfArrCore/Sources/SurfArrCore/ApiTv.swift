import Foundation

/// "No server": the SurfArr channels straight from the public API, played by
/// the watch page in app mode (watch.html?app=ios).
public enum ApiTv {
    public static let url = URL(string: "https://www.surfarr.tv/watch.html?app=ios")!

    /// The page may only move to its own site; YouTube and archive.org play inside it
    public static func isOwnPage(_ host: String?) -> Bool {
        guard let host = host?.lowercased() else { return false }
        return host == "surfarr.tv" || host == "www.surfarr.tv"
    }
}

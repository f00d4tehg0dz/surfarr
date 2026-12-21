import XCTest
@testable import SurfArrCore

final class AddrTests: XCTestCase {
    func testEveryWayAnAddressGetsTyped() {
        XCTAssertEqual(Addr.parseBase("192.168.1.50"), Base(host: "192.168.1.50", port: 8888))
        XCTAssertEqual(Addr.parseBase("  192.168.1.50:5004 "), Base(host: "192.168.1.50", port: 5004))
        XCTAssertEqual(Addr.parseBase("http://192.168.1.50:8080"), Base(host: "192.168.1.50", port: 8080))
        XCTAssertEqual(Addr.parseBase("HTTP://NAS.local:8888/"), Base(host: "nas.local", port: 8888))
        XCTAssertEqual(Addr.parseBase("http://192.168.50.223:8888/lineup.json?x=1"), Base(host: "192.168.50.223", port: 8888))
        XCTAssertEqual(Addr.parseBase("surfarr"), Base(host: "surfarr", port: 8888))
        XCTAssertEqual(Addr.parseBase("192.168.1.20:80"), Base(host: "192.168.1.20", port: 80), "a real HDHomeRun")
        XCTAssertEqual(Addr.parseBase("[fe80::1]:5004"), Base(host: "fe80::1", port: 5004))
        XCTAssertEqual(Addr.parseBase("http://[::1]"), Base(host: "::1", port: 8888))
    }

    func testWhatIsNotAnAddress() {
        for bad in [
            "", "   ", "https://192.168.1.50:8888", "file:///etc/passwd", "rtsp://cam/1", "http://",
            "http://user:pass@192.168.1.50", "192.168.1.50:0", "192.168.1.50:99999", "192.168.1.50:port",
            "fe80::1", "host name", "-host", ".host", "ho<st", "192.168.1.50:", "[::1", "[::1]x", "ĥost",
        ] {
            XCTAssertNil(Addr.parseBase(bad), bad)
        }
        XCTAssertNil(Addr.parseBase(String(repeating: "a", count: 300)))
    }

    func testWrittenBackOut() {
        XCTAssertEqual(Addr.parseBase("192.168.1.50")?.url, "http://192.168.1.50:8888")
        XCTAssertEqual(Addr.parseBase("[fe80::1]:6000")?.url, "http://[fe80::1]:6000")
    }
}

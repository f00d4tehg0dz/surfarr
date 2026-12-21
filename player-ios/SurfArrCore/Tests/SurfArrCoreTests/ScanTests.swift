import XCTest
@testable import SurfArrCore

final class ScanTests: XCTestCase {
    func testTheAddressesToAsk() {
        let me = Scan.parseDotted("192.168.1.50")!
        let hosts = Scan.hosts(address: me, netmask: Scan.parseDotted("255.255.255.0")!)
        XCTAssertEqual(hosts.count, 253, "254 addresses on a /24, less this one")
        XCTAssertFalse(hosts.contains(me))
        XCTAssertFalse(hosts.contains(Scan.parseDotted("192.168.1.0")!))
        XCTAssertFalse(hosts.contains(Scan.parseDotted("192.168.1.255")!))
        XCTAssertEqual(hosts.prefix(4).map(Scan.dotted), ["192.168.1.49", "192.168.1.51", "192.168.1.48", "192.168.1.52"], "nearest first")

        // A big network is cut down to the /24 around the phone
        let big = Scan.hosts(address: Scan.parseDotted("10.1.2.3")!, netmask: Scan.parseDotted("255.0.0.0")!)
        XCTAssertEqual(big.count, 253)
        XCTAssertTrue(big.allSatisfy { Scan.dotted($0).hasPrefix("10.1.2.") })
        // A /22 is small enough to ask all of
        XCTAssertEqual(Scan.hosts(address: Scan.parseDotted("10.0.1.9")!, netmask: Scan.parseDotted("255.255.252.0")!).count, 1021)
        // No room on a point-to-point link
        XCTAssertTrue(Scan.hosts(address: me, netmask: 0xffff_fffe).isEmpty)
    }

    func testDottedAddresses() {
        XCTAssertEqual(Scan.parseDotted("10.0.0.1"), 0x0a00_0001)
        XCTAssertEqual(Scan.dotted(0xc0a8_0132), "192.168.1.50")
        for bad in ["", "1.2.3", "1.2.3.4.5", "1.2.3.256", "a.b.c.d", "1..2.3"] {
            XCTAssertNil(Scan.parseDotted(bad), bad)
        }
    }

    func testATunerDescribesItself() {
        let surfarr = Data(#"{"FriendlyName":"Den TV","Manufacturer":"Silicondust","DeviceID":"1234ABCD","TunerCount":3,"BaseURL":"http://x:8888","LineupURL":"http://x:8888/lineup.json"}"#.utf8)
        XCTAssertEqual(Scan.readDiscover(surfarr, baseUrl: "http://192.168.1.9:8888"),
                       Scan.Found(baseUrl: "http://192.168.1.9:8888", name: "Den TV", deviceId: "1234ABCD", tunerCount: 3))
        XCTAssertNil(Scan.readDiscover(Data(#"{"hello":"world"}"#.utf8), baseUrl: "x"), "some other web server")
        XCTAssertNil(Scan.readDiscover(Data("<html>".utf8), baseUrl: "x"))
        XCTAssertEqual(Scan.readDiscover(Data(#"{"DeviceID":"1","LineupURL":"x"}"#.utf8), baseUrl: "b")?.name, "SurfArr")
    }
}

import XCTest
@testable import SurfArrCore

final class ApiTvTests: XCTestCase {
    func testOpensTheWatchPageInAppMode() {
        XCTAssertEqual(ApiTv.url.host, "www.surfarr.tv")
        XCTAssertEqual(ApiTv.url.path, "/watch.html")
        XCTAssertEqual(ApiTv.url.query, "app=ios")
    }

    func testStaysOnItsOwnSite() {
        XCTAssertTrue(ApiTv.isOwnPage("www.surfarr.tv"))
        XCTAssertTrue(ApiTv.isOwnPage("SurfArr.tv"))
        XCTAssertFalse(ApiTv.isOwnPage("example.com"))
        XCTAssertFalse(ApiTv.isOwnPage("surfarr.tv.example.com"))
        XCTAssertFalse(ApiTv.isOwnPage(nil))
    }
}

import XCTest
@testable import SurfArrCore

final class GuideTests: XCTestCase {
    let base = "http://192.168.1.50:8888"

    func date(_ text: String) -> Date { Guide.parseTime(text)! }

    func testGuideTimes() {
        let want = Date(timeIntervalSince1970: 1_797_798_600)
        XCTAssertEqual(Guide.parseTime("20261220203000 +0000"), want)
        XCTAssertEqual(Guide.parseTime("20261220153000 -0500"), want)
        XCTAssertEqual(Guide.parseTime("20261221020000 +0530"), want)
        XCTAssertEqual(Guide.parseTime("202612202030"), want)
        XCTAssertNil(Guide.parseTime("tomorrow"))
        XCTAssertNil(Guide.parseTime(""))
        XCTAssertNil(Guide.parseTime(nil))
    }

    func testALineupBecomesChannelsInNumberOrder() {
        let json = """
        [
          {"GuideNumber":"12","GuideName":"80s Shows","URL":"http://10.0.0.9:8888/stream/80s-shows"},
          {"GuideNumber":"2","GuideName":"60s Cartoons","URL":"http://10.0.0.9:8888/stream/60s-cartoons"},
          {"GuideNumber":10.1,"GuideName":"Sub","URL":"http://10.0.0.9:5004/auto/v10.1?x=1"},
          {"GuideNumber":"5","URL":"http://10.0.0.9:8888/stream/five"},
          {"GuideNumber":"7","GuideName":"No stream","URL":"http://10.0.0.9:8888/"},
          {"GuideNumber":"","GuideName":"No number","URL":"http://10.0.0.9:8888/stream/x"},
          {"GuideNumber":"8","GuideName":"Not http","URL":"rtsp://10.0.0.9/stream/x"},
          {"GuideName":"No url"}, 7, null
        ]
        """
        let channels = Guide.parseLineup(Data(json.utf8), baseUrl: base)
        XCTAssertEqual(channels.map(\.number), ["2", "5", "10.1", "12"])
        XCTAssertEqual(channels[0].name, "60s Cartoons")
        XCTAssertEqual(channels[1].name, "Channel 5")
        // The tuner's idea of its own address is dropped
        XCTAssertEqual(channels[0].url, "\(base)/stream/60s-cartoons")
        XCTAssertEqual(channels[2].url, "\(base)/auto/v10.1?x=1")
        XCTAssertTrue(Guide.parseLineup(Data("not json".utf8), baseUrl: base).isEmpty)
        XCTAssertTrue(Guide.parseLineup(Data("{}".utf8), baseUrl: base).isEmpty)
    }

    let xml = """
    <?xml version="1.0" encoding="UTF-8"?>
    <tv generator-info-name="SurfArr">
      <channel id="ch12"><display-name>80s Shows</display-name><display-name>12</display-name></channel>
      <channel id="toons"><display-name>60s Cartoons</display-name></channel>
      <programme start="20261220203000 +0000" stop="20261220210000 +0000" channel="ch12"><title lang="en">Knight &amp; Day &#8211; Pilot</title><desc>Tom &lt;3 cars</desc></programme>
      <programme start="20261220200000 +0000" stop="20261220203000 +0000" channel="ch12"><title>Earlier</title></programme>
      <programme start="20261220210000 +0000" stop="20261220213000 +0000" channel="ch12"><title></title></programme>
      <programme start="20261220200000 +0000" stop="20261220210000 +0000" channel="toons"><title>Toon Hour</title></programme>
      <programme start="20261220210000 +0000" stop="20261220200000 +0000" channel="toons"><title>Backwards</title></programme>
      <programme start="soon" stop="later" channel="toons"><title>No times</title></programme>
    </tv>
    """

    func testAGuideIsReadAndMatchedToTheLineup() {
        let guide = Guide.parseXmltv(xml)
        XCTAssertEqual(guide.channels.first?.id, "ch12")
        XCTAssertEqual(guide.channels.first?.names, ["80s Shows", "12"])
        let twelve = guide.programmes["ch12"]!
        XCTAssertEqual(twelve.map(\.title), ["Earlier", "Knight & Day \u{2013} Pilot", "No information"])
        XCTAssertEqual(twelve[1].desc, "Tom <3 cars")
        XCTAssertEqual(guide.programmes["toons"]?.count, 1)

        let lineup = Guide.parseLineup(Data("""
        [{"GuideNumber":"12","GuideName":"80s Shows","URL":"http://a:8888/stream/a"},
         {"GuideNumber":"2","GuideName":"60s cartoons","URL":"http://a:8888/stream/b"},
         {"GuideNumber":"9","GuideName":"Nothing listed","URL":"http://a:8888/stream/c"}]
        """.utf8), baseUrl: base)
        let matched = Guide.matchGuide(lineup, guide)
        XCTAssertEqual(matched["12"]?.count, 3) // by id
        XCTAssertEqual(matched["2"]?.first?.title, "Toon Hour") // by name, whatever the capitals
        XCTAssertNil(matched["9"])
        XCTAssertTrue(Guide.matchGuide(lineup, nil).isEmpty)
    }

    func testNowAndNext() {
        let list = Guide.parseXmltv(xml).programmes["ch12"]!
        let on = Guide.nowNext(list, at: date("20261220204500 +0000"))
        XCTAssertEqual(on.now?.title, "Knight & Day \u{2013} Pilot")
        XCTAssertEqual(on.next?.title, "No information")
        XCTAssertEqual(on.progress, 0.5, accuracy: 0.001)
        let before = Guide.nowNext(list, at: date("20261220190000 +0000"))
        XCTAssertNil(before.now)
        XCTAssertEqual(before.next?.title, "Earlier")
        XCTAssertEqual(Guide.nowNext(list, at: date("20261221000000 +0000")), NowNext(now: nil, next: nil, progress: 0))
        XCTAssertEqual(Guide.nowNext(nil, at: date("20261221000000 +0000")), NowNext(now: nil, next: nil, progress: 0))
        // A programme's last instant belongs to the next one
        XCTAssertEqual(Guide.nowNext(list, at: date("20261220210000 +0000")).now?.title, "No information")
    }

    func testMovingBetweenChannels() {
        XCTAssertEqual(Guide.step(count: 3, index: 2, delta: 1), 0)
        XCTAssertEqual(Guide.step(count: 3, index: 0, delta: -1), 2)
        XCTAssertEqual(Guide.step(count: 0, index: 0, delta: 1), -1)
        let lineup = Guide.parseLineup(Data("""
        [{"GuideNumber":"1","URL":"http://a/s/1"},{"GuideNumber":"12","URL":"http://a/s/12"},
         {"GuideNumber":"120","URL":"http://a/s/120"},{"GuideNumber":"5.1","URL":"http://a/s/51"}]
        """.utf8), baseUrl: base)
        XCTAssertEqual(lineup.map(\.number), ["1", "5.1", "12", "120"])
        XCTAssertEqual(Guide.findByNumber(lineup, "12"), 2)
        XCTAssertEqual(Guide.findByNumber(lineup, "120"), 3)
        XCTAssertEqual(Guide.findByNumber(lineup, "5"), 1)
        XCTAssertNil(Guide.findByNumber(lineup, "9"))
        XCTAssertNil(Guide.findByNumber(lineup, "  "))
    }

    func testXmlEntities() {
        XCTAssertEqual(Guide.unescapeXml("a &amp; b &lt; c &gt; d &quot; e &apos; f"), "a & b < c > d \" e ' f")
        XCTAssertEqual(Guide.unescapeXml("&#233;&#x2013;"), "\u{e9}\u{2013}")
        XCTAssertEqual(Guide.unescapeXml("&amp;lt;"), "&lt;")
        XCTAssertEqual(Guide.unescapeXml("&nope; &#99999999999;"), "&nope; &#99999999999;")
    }

    func testWhereAnIphoneCanPlayAChannel() {
        let surfarr = Channel(number: "12", name: "80s", path: "/stream/ch-80s-shows", url: "")
        XCTAssertEqual(Guide.hlsUrl(for: surfarr, base: base), "\(base)/hls/ch-80s-shows.m3u8")
        let withQuery = Channel(number: "13", name: "x", path: "/stream/ch-x?format=mp4", url: "")
        XCTAssertEqual(Guide.hlsUrl(for: withQuery, base: base), "\(base)/hls/ch-x.m3u8")
        let hdhomerun = Channel(number: "5", name: "HD", path: "/auto/v5", url: "")
        XCTAssertNil(Guide.hlsUrl(for: hdhomerun, base: base))
        XCTAssertNil(Guide.hlsUrl(for: Channel(number: "1", name: "", path: "/stream/", url: ""), base: base))

        // The master playlist /hls/<id>.m3u8 answers with
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\ns/0123456789abcdef01234567/live.m3u8\n"
        XCTAssertEqual(Guide.hlsSession(inMaster: master), "0123456789abcdef01234567")
        XCTAssertNil(Guide.hlsSession(inMaster: "#EXTM3U\n"))
        XCTAssertNil(Guide.hlsSession(inMaster: "s/../../etc/live.m3u8"))
    }
}

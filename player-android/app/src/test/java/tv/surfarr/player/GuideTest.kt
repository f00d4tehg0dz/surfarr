package tv.surfarr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GuideTest {
    private val base = "http://192.168.1.50:5004"

    @Test
    fun guideTimes() {
        assertEquals(1797798600000L, Guide.parseTime("20261220203000 +0000"))
        assertEquals(1797798600000L, Guide.parseTime("20261220153000 -0500"))
        assertEquals(1797798600000L, Guide.parseTime("20261221020000 +0530"))
        assertEquals(1797798600000L, Guide.parseTime("202612202030"))
        assertNull(Guide.parseTime("tomorrow"))
        assertNull(Guide.parseTime(""))
        assertNull(Guide.parseTime(null))
    }

    @Test
    fun aLineupBecomesChannelsInNumberOrder() {
        val json = """[
            {"GuideNumber":"12","GuideName":"80s Shows","URL":"http://10.0.0.9:5004/stream/80s-shows"},
            {"GuideNumber":"2","GuideName":"60s Cartoons","URL":"http://10.0.0.9:5004/stream/60s-cartoons"},
            {"GuideNumber":10.1,"GuideName":"Sub","URL":"http://10.0.0.9:5004/auto/v10.1?x=1"},
            {"GuideNumber":"5","URL":"http://10.0.0.9:5004/stream/five"},
            {"GuideNumber":"7","GuideName":"No stream","URL":"http://10.0.0.9:5004/"},
            {"GuideNumber":"","GuideName":"No number","URL":"http://10.0.0.9:5004/stream/x"},
            {"GuideNumber":"8","GuideName":"Not http","URL":"rtsp://10.0.0.9/stream/x"},
            {"GuideName":"No url"}, 7, null
        ]"""
        val channels = Guide.parseLineup(json, base)
        assertEquals(listOf("2", "5", "10.1", "12"), channels.map { it.number })
        assertEquals("60s Cartoons", channels[0].name)
        assertEquals("Channel 5", channels[1].name)
        // The tuner's idea of its own address is dropped: the stream is asked for where we connected
        assertEquals("$base/stream/60s-cartoons", channels[0].url)
        assertEquals("$base/auto/v10.1?x=1", channels[2].url)
        assertTrue(Guide.parseLineup("not json", base).isEmpty())
        assertTrue(Guide.parseLineup("{}", base).isEmpty())
    }

    private val xml = """<?xml version="1.0" encoding="UTF-8"?>
<tv generator-info-name="SurfArr">
  <channel id="ch12"><display-name>80s Shows</display-name><display-name>12</display-name></channel>
  <channel id="toons"><display-name>60s Cartoons</display-name></channel>
  <programme start="20261220203000 +0000" stop="20261220210000 +0000" channel="ch12"><title lang="en">Knight &amp; Day &#8211; Pilot</title><desc>Tom &lt;3 cars</desc></programme>
  <programme start="20261220200000 +0000" stop="20261220203000 +0000" channel="ch12"><title>Earlier</title></programme>
  <programme start="20261220210000 +0000" stop="20261220213000 +0000" channel="ch12"><title></title></programme>
  <programme start="20261220200000 +0000" stop="20261220210000 +0000" channel="toons"><title>Toon Hour</title></programme>
  <programme start="20261220210000 +0000" stop="20261220200000 +0000" channel="toons"><title>Backwards</title></programme>
  <programme start="soon" stop="later" channel="toons"><title>No times</title></programme>
</tv>"""

    @Test
    fun aGuideIsReadAndMatchedToTheLineup() {
        val guide = Guide.parseXmltv(xml)
        assertEquals(listOf("80s Shows", "12"), guide.channels["ch12"])
        val twelve = guide.programmes["ch12"]!!
        assertEquals(listOf("Earlier", "Knight & Day \u2013 Pilot", "No information"), twelve.map { it.title })
        assertEquals("Tom <3 cars", twelve[1].desc)
        assertEquals(1, guide.programmes["toons"]!!.size)

        val lineup = Guide.parseLineup(
            """[{"GuideNumber":"12","GuideName":"80s Shows","URL":"http://a:5004/stream/a"},
                {"GuideNumber":"2","GuideName":"60s cartoons","URL":"http://a:5004/stream/b"},
                {"GuideNumber":"9","GuideName":"Nothing listed","URL":"http://a:5004/stream/c"}]""", base,
        )
        val matched = Guide.matchGuide(lineup, guide)
        assertEquals(3, matched["12"]!!.size) // by id
        assertEquals("Toon Hour", matched["2"]!![0].title) // by name, whatever the capitals
        assertNull(matched["9"])
        assertTrue(Guide.matchGuide(lineup, null).isEmpty())
    }

    @Test
    fun nowAndNext() {
        val list = Guide.parseXmltv(xml).programmes["ch12"]!!
        val at = Guide.parseTime("20261220204500 +0000")!!
        val on = Guide.nowNext(list, at)
        assertEquals("Knight & Day \u2013 Pilot", on.now!!.title)
        assertEquals("No information", on.next!!.title)
        assertEquals(0.5f, on.progress, 0.001f)
        // Before the guide starts: nothing on, the first one is next
        val before = Guide.nowNext(list, Guide.parseTime("20261220190000 +0000")!!)
        assertNull(before.now)
        assertEquals("Earlier", before.next!!.title)
        // After it ends, and with no guide at all
        assertEquals(NowNext(null, null, 0f), Guide.nowNext(list, Guide.parseTime("20261221000000 +0000")!!))
        assertEquals(NowNext(null, null, 0f), Guide.nowNext(null, at))
        // A programme's last instant belongs to the next one
        assertEquals("No information", Guide.nowNext(list, Guide.parseTime("20261220210000 +0000")!!).now!!.title)
    }

    @Test
    fun movingBetweenChannels() {
        assertEquals(0, Guide.step(3, 2, 1))
        assertEquals(2, Guide.step(3, 0, -1))
        assertEquals(1, Guide.step(3, 0, 1))
        assertEquals(-1, Guide.step(0, 0, 1))
        val lineup = Guide.parseLineup(
            """[{"GuideNumber":"1","URL":"http://a/s/1"},{"GuideNumber":"12","URL":"http://a/s/12"},
                {"GuideNumber":"120","URL":"http://a/s/120"},{"GuideNumber":"5.1","URL":"http://a/s/51"}]""", base,
        )
        assertEquals(listOf("1", "5.1", "12", "120"), lineup.map { it.number })
        assertEquals(2, Guide.findByNumber(lineup, "12")) // exactly 12, not 120
        assertEquals(3, Guide.findByNumber(lineup, "120"))
        assertEquals(1, Guide.findByNumber(lineup, "5")) // starts with
        assertEquals(-1, Guide.findByNumber(lineup, "9"))
        assertEquals(-1, Guide.findByNumber(lineup, "  "))
    }

    @Test
    fun xmlEntities() {
        assertEquals("a & b < c > d \" e ' f", Guide.unescapeXml("a &amp; b &lt; c &gt; d &quot; e &apos; f"))
        assertEquals("\u00e9\u2013", Guide.unescapeXml("&#233;&#x2013;"))
        assertEquals("&lt;", Guide.unescapeXml("&amp;lt;")) // once, not twice
        assertEquals("&nope; &#99999999999;", Guide.unescapeXml("&nope; &#99999999999;"))
    }
}

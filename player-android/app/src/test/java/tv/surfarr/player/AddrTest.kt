package tv.surfarr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddrTest {
    @Test
    fun everyWayAnAddressGetsTyped() {
        assertEquals(Base("192.168.1.50", 8888), Addr.parseBase("192.168.1.50"))
        assertEquals(Base("192.168.1.50", 5004), Addr.parseBase("  192.168.1.50:5004 "))
        assertEquals(Base("192.168.1.50", 8080), Addr.parseBase("http://192.168.1.50:8080"))
        assertEquals(Base("nas.local", 5004), Addr.parseBase("HTTP://NAS.local:5004/"))
        assertEquals(Base("192.168.50.223", 5004), Addr.parseBase("http://192.168.50.223:5004/lineup.json?x=1"))
        assertEquals(Base("surfarr", 8888), Addr.parseBase("surfarr"))
        assertEquals(Base("fe80::1", 5004), Addr.parseBase("[fe80::1]:5004"))
        assertEquals(Base("::1", 8888), Addr.parseBase("http://[::1]"))
        assertEquals("a real HDHomeRun", Base("192.168.1.20", 80), Addr.parseBase("192.168.1.20:80"))
    }

    @Test
    fun whatIsNotAnAddress() {
        for (bad in listOf(
            "", "   ", "https://192.168.1.50:5004", "file:///etc/passwd", "rtsp://cam/1", "http://",
            "http://user:pass@192.168.1.50", "192.168.1.50:0", "192.168.1.50:99999", "192.168.1.50:port",
            "fe80::1", "host name", "-host", ".host", "ho<st", "192.168.1.50:", "[::1", "[::1]x",
        )) {
            assertNull(bad, Addr.parseBase(bad))
        }
        assertNull(Addr.parseBase("a".repeat(300)))
    }

    @Test
    fun writtenBackOut() {
        assertEquals("http://192.168.1.50:8888", Addr.parseBase("192.168.1.50")!!.url)
        assertEquals("http://[fe80::1]:6000", Addr.parseBase("[fe80::1]:6000")!!.url)
    }
}

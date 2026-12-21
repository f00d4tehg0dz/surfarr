package tv.surfarr.player

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import kotlin.concurrent.thread

class HdhrTest {
    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    @Test
    fun crcMatchesTheStandard() {
        assertEquals(0xcbf43926L, Hdhr.crc32("123456789".toByteArray()))
        assertEquals(0L, Hdhr.crc32(ByteArray(0)))
    }

    @Test
    fun theRequestIsByteForByteWhatTunersExpect() {
        // type 2, length 12, device type = any, device id = any, CRC (little endian)
        val want = hex("0002000c0104ffffffff0204ffffffff73cc7d8f")
        assertArrayEquals(want, Hdhr.discoverRequest())
        assertTrue(Hdhr.isDiscoverRequest(want))
        assertFalse(Hdhr.isDiscoverRequest(Hdhr.discoverReply(1, "http://a:5004", "http://a:5004/lineup.json", 2)))
    }

    // The exact bytes SurfArr's own responder (server/src/hdhr/discovery.js)
    // sends for this tuner. If the two ever disagree, the app stops finding
    // the server.
    @Test
    fun surfarrsOwnReplyIsUnderstood() {
        val bytes = hex("0003004f01040000000102041234abcd1001042a18687474703a2f2f3139322e3136382e312e35303a353030342724687474703a2f2f3139322e3136382e312e35303a353030342f6c696e6575702e6a736f6e8bcc7a4b")
        val tuner = Hdhr.parseReply(bytes, "192.168.1.50")!!
        assertEquals(Tuner("1234ABCD", "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 4, "192.168.1.50"), tuner)
        assertArrayEquals("and built the same way", bytes, Hdhr.discoverReply(0x1234abcdL, "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 4))
    }

    @Test
    fun aLongAddressUsesTheTwoByteLength() {
        val long = "http://${"a".repeat(150)}.local:5004"
        assertEquals(long, Hdhr.parseReply(Hdhr.discoverReply(1, long, "", 1), "x")!!.baseUrl)
    }

    @Test
    fun junkIsNotATuner() {
        val good = Hdhr.discoverReply(7, "http://192.168.1.50:5004", "http://192.168.1.50:5004/lineup.json", 2)
        val flipped = good.copyOf().also { it[10] = (it[10].toInt() xor 1).toByte() }
        assertNull("one bit off fails the CRC", Hdhr.parseReply(flipped, "x"))
        assertNull("cut short", Hdhr.parseReply(good.copyOf(good.size - 3), "x"))
        assertNull(Hdhr.parseReply(ByteArray(0), "x"))
        assertNull(Hdhr.parseReply(ByteArray(7), "x"))
        assertNull("a request is not an answer", Hdhr.parseReply(Hdhr.discoverRequest(), "x"))
        for (bad in listOf("https://192.168.1.50:5004", "javascript:alert(1)", "http://<script>", "", "http://host\r\nX: y")) {
            assertNull(bad, Hdhr.parseReply(Hdhr.discoverReply(7, bad, "", 2), "x"))
        }
        // Only the bytes that arrived count, not the rest of the buffer
        val padded = good.copyOf(2048)
        assertEquals("http://192.168.1.50:5004", Hdhr.parseReply(padded, "x", good.size)!!.baseUrl)
    }

    @Test
    fun aTunerOnTheNetworkIsFound() {
        // A stand-in tuner: answers the request the way SurfArr does
        val tuner = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))
        tuner.soTimeout = 5000
        val answering = thread {
            val buf = ByteArray(512)
            try {
                while (true) {
                    val got = DatagramPacket(buf, buf.size)
                    tuner.receive(got)
                    if (!Hdhr.isDiscoverRequest(buf, got.length)) continue
                    val reply = Hdhr.discoverReply(0x1234abcdL, "http://127.0.0.1:5004", "http://127.0.0.1:5004/lineup.json", 4)
                    // Twice: the same tuner must be listed once
                    repeat(2) { tuner.send(DatagramPacket(reply, reply.size, got.socketAddress)) }
                }
            } catch (e: Exception) {
                // closed, or nobody asked in time
            }
        }
        val found = Hdhr.discover(1500, listOf(InetSocketAddress("127.0.0.1", tuner.localPort)), broadcast = false)
        tuner.close()
        answering.join(2000)
        assertEquals(1, found.size)
        assertEquals("1234ABCD", found[0].deviceId)
        assertEquals("http://127.0.0.1:5004", found[0].baseUrl)
        assertEquals(4, found[0].tunerCount)
    }

    @Test
    fun nobodyAnsweringIsAnEmptyList() {
        val silent = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))
        val started = System.nanoTime()
        assertTrue(Hdhr.discover(300, listOf(InetSocketAddress("127.0.0.1", silent.localPort)), broadcast = false).isEmpty())
        silent.close()
        assertTrue("it waits, but not for long", (System.nanoTime() - started) / 1_000_000 in 250..3000)
    }
}

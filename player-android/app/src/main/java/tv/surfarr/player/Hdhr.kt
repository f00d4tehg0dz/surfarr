package tv.surfarr.player

import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface

// Finding tuners with the HDHomeRun discovery protocol (UDP port 65001), the
// way Plex, Jellyfin and Emby find them. SurfArr answers it, and so does a
// real HDHomeRun.
//
// A packet is: type (u16 BE), payload length (u16 BE), the payload as
// tag/length/value items, then a CRC-32 of all of that (u32 LE).

/** A tuner that answered. */
data class Tuner(
    /** Eight hex digits, as shown in the tuner's own pages. */
    val deviceId: String,
    /** Where its pages and streams are, e.g. `http://192.168.1.50:5004`. */
    val baseUrl: String,
    val lineupUrl: String,
    val tunerCount: Int,
    /** The address the answer came from. */
    val address: String,
)

object Hdhr {
    const val PORT = 65001
    private const val TYPE_DISCOVER_REQUEST = 0x0002
    private const val TYPE_DISCOVER_REPLY = 0x0003
    private const val TAG_DEVICE_TYPE = 0x01
    private const val TAG_DEVICE_ID = 0x02
    private const val TAG_TUNER_COUNT = 0x10
    private const val TAG_LINEUP_URL = 0x27
    private const val TAG_BASE_URL = 0x2a

    /** CRC-32 as used by Ethernet and zlib. */
    fun crc32(data: ByteArray, length: Int = data.size): Long {
        var crc = 0xffffffffL
        for (i in 0 until length) {
            crc = crc xor (data[i].toLong() and 0xff)
            repeat(8) { crc = if (crc and 1L == 1L) (crc ushr 1) xor 0xedb88320L else crc ushr 1 }
        }
        return crc.inv() and 0xffffffffL
    }

    private fun be32(value: Long) = byteArrayOf((value ushr 24).toByte(), (value ushr 16).toByte(), (value ushr 8).toByte(), value.toByte())

    private fun ByteArrayOutputStream.item(tag: Int, value: ByteArray) {
        write(tag)
        if (value.size < 128) write(value.size)
        else {
            write(0x80 or (value.size and 0x7f))
            write(value.size ushr 7)
        }
        write(value, 0, value.size)
    }

    private fun packet(kind: Int, payload: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(payload.size + 8)
        out.write(kind ushr 8); out.write(kind and 0xff)
        out.write(payload.size ushr 8); out.write(payload.size and 0xff)
        out.write(payload, 0, payload.size)
        val crc = crc32(out.toByteArray())
        out.write((crc and 0xff).toInt()); out.write(((crc ushr 8) and 0xff).toInt())
        out.write(((crc ushr 16) and 0xff).toInt()); out.write(((crc ushr 24) and 0xff).toInt())
        return out.toByteArray()
    }

    /** "Any tuner out there?" */
    fun discoverRequest(): ByteArray {
        val payload = ByteArrayOutputStream()
        payload.item(TAG_DEVICE_TYPE, be32(0xffffffffL))
        payload.item(TAG_DEVICE_ID, be32(0xffffffffL))
        return packet(TYPE_DISCOVER_REQUEST, payload.toByteArray())
    }

    /** A reply as a tuner sends it. Used by the tests. */
    fun discoverReply(deviceId: Long, baseUrl: String, lineupUrl: String, tunerCount: Int): ByteArray {
        val payload = ByteArrayOutputStream()
        payload.item(TAG_DEVICE_TYPE, be32(1))
        payload.item(TAG_DEVICE_ID, be32(deviceId))
        payload.item(TAG_TUNER_COUNT, byteArrayOf(tunerCount.toByte()))
        payload.item(TAG_BASE_URL, baseUrl.toByteArray(Charsets.UTF_8))
        payload.item(TAG_LINEUP_URL, lineupUrl.toByteArray(Charsets.UTF_8))
        return packet(TYPE_DISCOVER_REPLY, payload.toByteArray())
    }

    private fun u8(data: ByteArray, at: Int) = data[at].toInt() and 0xff

    /**
     * The items of a packet of the given type, or null when it is cut short,
     * of another type, or its CRC is wrong.
     */
    private fun items(datagram: ByteArray, size: Int, kind: Int): List<Pair<Int, ByteArray>>? {
        if (size < 8) return null
        val gotKind = (u8(datagram, 0) shl 8) or u8(datagram, 1)
        val length = (u8(datagram, 2) shl 8) or u8(datagram, 3)
        if (gotKind != kind || size < 4 + length + 4) return null
        val end = 4 + length
        val crc = u8(datagram, end).toLong() or (u8(datagram, end + 1).toLong() shl 8) or
            (u8(datagram, end + 2).toLong() shl 16) or (u8(datagram, end + 3).toLong() shl 24)
        if (crc32(datagram, end) != crc) return null
        val out = ArrayList<Pair<Int, ByteArray>>()
        var i = 4
        while (i < end) {
            val tag = u8(datagram, i)
            i++
            if (i >= end) break
            var len = u8(datagram, i)
            i++
            if (len and 0x80 != 0) {
                if (i >= end) break
                len = (len and 0x7f) or (u8(datagram, i) shl 7)
                i++
            }
            if (i + len > end) break
            out.add(tag to datagram.copyOfRange(i, i + len))
            i += len
        }
        return out
    }

    fun isDiscoverRequest(datagram: ByteArray, size: Int = datagram.size) = items(datagram, size, TYPE_DISCOVER_REQUEST) != null

    // A URL out of a packet: printable text only, nothing that could break a screen
    private fun text(value: ByteArray): String? {
        val s = try {
            Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(value)).toString()
        } catch (e: java.nio.charset.CharacterCodingException) {
            return null
        }
        if (s.length > 300 || s.any { it.isISOControl() || it == '<' || it == '>' || it == '"' }) return null
        return s.trimEnd('/')
    }

    /**
     * Reads a tuner's answer. Null for anything that is not a sound answer
     * with an http address in it.
     */
    fun parseReply(datagram: ByteArray, from: String, size: Int = datagram.size): Tuner? {
        var deviceId = ""
        var baseUrl = ""
        var lineupUrl = ""
        var tunerCount = 0
        for ((tag, value) in items(datagram, size, TYPE_DISCOVER_REPLY) ?: return null) {
            when {
                tag == TAG_DEVICE_ID && value.size == 4 ->
                    deviceId = "%02X%02X%02X%02X".format(u8(value, 0), u8(value, 1), u8(value, 2), u8(value, 3))
                tag == TAG_TUNER_COUNT && value.size == 1 -> tunerCount = u8(value, 0)
                tag == TAG_BASE_URL -> baseUrl = text(value) ?: return null
                tag == TAG_LINEUP_URL -> lineupUrl = text(value) ?: return null
            }
        }
        if (!baseUrl.startsWith("http://") || Addr.parseBase(baseUrl) == null) return null
        return Tuner(deviceId, baseUrl, lineupUrl, tunerCount, from)
    }

    /** Every address a question to "everyone on this network" should go to. */
    private fun broadcastTargets(): List<InetSocketAddress> {
        val out = LinkedHashSet<InetSocketAddress>()
        out.add(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(-1, -1, -1, -1)), PORT))
        try {
            for (nic in NetworkInterface.getNetworkInterfaces()) {
                if (!nic.isUp || nic.isLoopback) continue
                for (a in nic.interfaceAddresses) a.broadcast?.let { out.add(InetSocketAddress(it, PORT)) }
            }
        } catch (e: Exception) {
            // the plain broadcast address is still asked
        }
        return out.toList()
    }

    /**
     * Asks the network for tuners and collects the answers that arrive within
     * [waitMs]. The question goes to the broadcast addresses and to every
     * address in [also] (for a tuner on another subnet, or a test).
     */
    fun discover(waitMs: Long, also: List<InetSocketAddress> = emptyList(), broadcast: Boolean = true): List<Tuner> {
        val tuners = ArrayList<Tuner>()
        val socket = try { DatagramSocket() } catch (e: Exception) { return tuners }
        try {
            socket.broadcast = true
            val request = discoverRequest()
            var sent = false
            for (target in (if (broadcast) broadcastTargets() else emptyList()) + also) {
                try {
                    socket.send(DatagramPacket(request, request.size, target))
                    sent = true
                } catch (e: Exception) {
                    // that network doesn't take broadcasts; the others may
                }
            }
            if (!sent) return tuners
            val deadline = System.nanoTime() + waitMs * 1_000_000
            val seen = HashSet<String>()
            val buf = ByteArray(2048)
            while (true) {
                val left = (deadline - System.nanoTime()) / 1_000_000
                if (left <= 0) break
                socket.soTimeout = left.toInt().coerceAtLeast(1)
                val got = DatagramPacket(buf, buf.size)
                try { socket.receive(got) } catch (e: Exception) { break } // the wait is over
                val tuner = parseReply(buf, got.address?.hostAddress ?: "", got.length) ?: continue
                if (seen.add(tuner.baseUrl)) tuners.add(tuner)
            }
        } finally {
            socket.close()
        }
        return tuners
    }
}

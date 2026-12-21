package tv.surfarr.player

import org.json.JSONArray
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone

// The thinking behind the player, kept apart from the screen so it can be
// tested without one: reading a tuner's lineup and guide, working out what
// is on now and next, and moving between channels.

data class Channel(val number: String, val name: String, val path: String, val url: String)

data class Programme(val start: Long, val stop: Long, val title: String, val desc: String)

class Xmltv(val channels: Map<String, List<String>>, val programmes: Map<String, List<Programme>>)

data class NowNext(val now: Programme?, val next: Programme?, val progress: Float)

object Guide {
    private val entity = Regex("&(lt|gt|quot|apos|amp|#\\d+|#[xX][0-9a-fA-F]+);")

    fun unescapeXml(s: String): String = entity.replace(s) { m ->
        val name = m.groupValues[1]
        when {
            name == "lt" -> "<"
            name == "gt" -> ">"
            name == "quot" -> "\""
            name == "apos" -> "'"
            name == "amp" -> "&"
            else -> {
                val code = if (name[1] == 'x' || name[1] == 'X') name.substring(2).toIntOrNull(16) else name.substring(1).toIntOrNull()
                if (code != null && Character.isValidCodePoint(code)) String(Character.toChars(code)) else m.value
            }
        }
    }

    private val time = Regex("^(\\d{4})(\\d{2})(\\d{2})(\\d{2})(\\d{2})(\\d{2})?\\s*(?:([+-])(\\d{2})(\\d{2}))?")

    /** "20261220203000 +0000" → Unix ms. Null when it is not a guide time. */
    fun parseTime(text: String?): Long? {
        val m = time.find((text ?: "").trim()) ?: return null
        val g = m.groupValues
        val cal = GregorianCalendar(TimeZone.getTimeZone("UTC"))
        cal.clear()
        cal.set(g[1].toInt(), g[2].toInt() - 1, g[3].toInt(), g[4].toInt(), g[5].toInt(), if (g[6].isEmpty()) 0 else g[6].toInt())
        cal.set(Calendar.MILLISECOND, 0)
        val offset = if (g[7].isEmpty()) 0L else (if (g[7] == "-") -1 else 1) * (g[8].toInt() * 60 + g[9].toInt()) * 60000L
        return cal.timeInMillis - offset
    }

    private val urlPath = Regex("^https?://[^/?#]+(/[^#]*)?", RegexOption.IGNORE_CASE)

    /**
     * A tuner's lineup.json → channels in number order, each with the path its
     * stream is at. The address in the file is the tuner's own idea of itself;
     * only the path is kept, and it is asked for at the address we connected to.
     */
    fun parseLineup(json: String, baseUrl: String): List<Channel> {
        val out = ArrayList<Channel>()
        val lineup = try { JSONArray(json) } catch (e: Exception) { return out }
        for (i in 0 until lineup.length()) {
            val entry = lineup.optJSONObject(i) ?: continue
            val url = entry.opt("URL") as? String ?: continue
            val number = (if (entry.isNull("GuideNumber")) "" else entry.opt("GuideNumber")?.toString() ?: "").trim()
            val path = urlPath.find(url.trim())?.groupValues?.get(1) ?: continue
            if (number.isEmpty() || path.isEmpty() || path == "/") continue
            val name = (if (entry.isNull("GuideName")) "" else entry.optString("GuideName", "")).ifBlank { "Channel $number" }.trim().take(80)
            out.add(Channel(number, name, path, baseUrl + path))
        }
        fun n(c: Channel) = c.number.toDoubleOrNull()?.takeIf { it.isFinite() } ?: Double.POSITIVE_INFINITY
        return out.sortedWith(compareBy<Channel> { n(it) }.thenBy { it.number })
    }

    private val channelTag = Regex("<channel\\b[^>]*\\bid=\"([^\"]*)\"[^>]*>([\\s\\S]*?)</channel>")
    private val displayName = Regex("<display-name\\b[^>]*>([\\s\\S]*?)</display-name>")
    private val programmeTag = Regex("<programme\\b([^>]*)>([\\s\\S]*?)</programme>")
    private val startAttr = Regex("\\bstart=\"([^\"]*)\"")
    private val stopAttr = Regex("\\bstop=\"([^\"]*)\"")
    private val channelAttr = Regex("\\bchannel=\"([^\"]*)\"")
    private val titleTag = Regex("<title\\b[^>]*>([\\s\\S]*?)</title>")
    private val descTag = Regex("<desc\\b[^>]*>([\\s\\S]*?)</desc>")

    /** XMLTV text → the guide's channels (id → names) and programmes (id → list, in time order). */
    fun parseXmltv(xml: String): Xmltv {
        val channels = LinkedHashMap<String, List<String>>()
        val programmes = LinkedHashMap<String, MutableList<Programme>>()
        for (m in channelTag.findAll(xml)) {
            channels[unescapeXml(m.groupValues[1])] =
                displayName.findAll(m.groupValues[2]).map { unescapeXml(it.groupValues[1]).trim() }.filter { it.isNotEmpty() }.toList()
        }
        for (m in programmeTag.findAll(xml)) {
            val attrs = m.groupValues[1]
            val start = parseTime(startAttr.find(attrs)?.groupValues?.get(1)) ?: continue
            val stop = parseTime(stopAttr.find(attrs)?.groupValues?.get(1)) ?: continue
            val id = channelAttr.find(attrs)?.groupValues?.get(1) ?: continue
            if (id.isEmpty() || stop <= start) continue
            val body = m.groupValues[2]
            val title = titleTag.find(body)?.let { unescapeXml(it.groupValues[1]).trim() }.orEmpty().ifEmpty { "No information" }
            val desc = descTag.find(body)?.let { unescapeXml(it.groupValues[1]).trim() }.orEmpty()
            programmes.getOrPut(unescapeXml(id)) { ArrayList() }.add(Programme(start, stop, title, desc))
        }
        for (list in programmes.values) list.sortBy { it.start }
        return Xmltv(channels, programmes)
    }

    /**
     * Which guide entry belongs to which channel of the lineup: by the guide's
     * channel id ("ch12" or "12" for channel 12), or by a display name that is
     * the channel's number or its name. The result is keyed by channel number.
     */
    fun matchGuide(lineup: List<Channel>, guide: Xmltv?): Map<String, List<Programme>> {
        val byNumber = HashMap<String, List<Programme>>()
        if (guide == null) return byNumber
        fun norm(s: String) = s.trim().lowercase()
        for (ch in lineup) {
            val number = norm(ch.number)
            val name = norm(ch.name)
            var found: String? = null
            for ((id, names) in guide.channels) {
                val lowered = names.map { norm(it) }
                if (norm(id) == "ch$number" || norm(id) == number || lowered.contains(number) || lowered.contains(name)) {
                    found = id
                    break
                }
            }
            if (found == null && guide.programmes.containsKey("ch${ch.number}")) found = "ch${ch.number}"
            if (found != null) guide.programmes[found]?.let { byNumber[ch.number] = it }
        }
        return byNumber
    }

    /** What is on at [time], what follows, and how far through it is (0 to 1). */
    fun nowNext(programmes: List<Programme>?, time: Long): NowNext {
        val list = programmes ?: emptyList()
        val i = list.indexOfFirst { it.start <= time && time < it.stop }
        if (i == -1) return NowNext(null, list.firstOrNull { it.start > time }, 0f)
        val now = list[i]
        return NowNext(now, list.getOrNull(i + 1), ((time - now.start).toFloat() / (now.stop - now.start)).coerceIn(0f, 1f))
    }

    /** Channel up / down, going round at the ends. */
    fun step(count: Int, index: Int, delta: Int): Int = if (count <= 0) -1 else ((index + delta) % count + count) % count

    /**
     * The channel someone means by the digits they typed: that exact number,
     * else the first one that starts with them. -1: no such channel.
     */
    fun findByNumber(lineup: List<Channel>, typed: String): Int {
        val want = typed.trim()
        if (want.isEmpty()) return -1
        val exact = lineup.indexOfFirst { it.number == want }
        return if (exact != -1) exact else lineup.indexOfFirst { it.number.startsWith(want) }
    }
}

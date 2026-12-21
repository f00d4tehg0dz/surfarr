package tv.surfarr.player

// Turning what someone typed into a tuner's base address.

/** A tuner's address. */
data class Base(val host: String, val port: Int) {
    /** `http://host:port`, with brackets round an IPv6 address. */
    val url: String get() = if (host.contains(':')) "http://[$host]:$port" else "http://$host:$port"
}

object Addr {
    /** The port SurfArr listens on unless told otherwise. */
    const val DEFAULT_PORT = 5004

    private fun parsePort(text: String): Int? {
        if (text.isEmpty() || text.length > 5 || !text.all { it in '0'..'9' }) return null
        val port = text.toInt()
        return if (port in 1..65535) port else null
    }

    /**
     * Reads `192.168.1.50`, `nas.local:5004`, `http://192.168.1.50:5004/` and
     * the like. Only plain http: a tuner on the home network. Null when it is
     * not an address.
     */
    fun parseBase(input: String): Base? {
        var s = input.trim()
        if (s.isEmpty() || s.length > 255) return null
        if (s.startsWith("http://", ignoreCase = true)) s = s.substring(7)
        else if (s.contains("://")) return null // https, rtsp, file…: not a tuner
        // Anything after the host is dropped: a pasted lineup.json link works too
        val end = s.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it == -1) s.length else it }
        val authority = s.substring(0, end)
        if (authority.isEmpty() || authority.contains('@')) return null

        val host: String
        val port: Int
        if (authority.startsWith('[')) {
            // [ipv6]:port
            val close = authority.indexOf(']')
            if (close == -1) return null
            host = authority.substring(1, close)
            val after = authority.substring(close + 1)
            port = when {
                after.isEmpty() -> DEFAULT_PORT
                after.startsWith(':') -> parsePort(after.substring(1)) ?: return null
                else -> return null
            }
        } else {
            val colon = authority.lastIndexOf(':')
            if (colon == -1) {
                host = authority
                port = DEFAULT_PORT
            } else {
                host = authority.substring(0, colon)
                if (host.contains(':')) return null // a bare IPv6 address needs its brackets
                port = parsePort(authority.substring(colon + 1)) ?: return null
            }
        }

        val ok = host.isNotEmpty() &&
            host.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '.' || it == '-' || it == ':' || it == '_' } &&
            !host.startsWith('-') && !host.startsWith('.')
        return if (ok) Base(host.lowercase(), port) else null
    }
}

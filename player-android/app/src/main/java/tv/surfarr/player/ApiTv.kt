package tv.surfarr.player

import android.view.KeyEvent

// "No server": the SurfArr channels straight from the public API, played by
// the watch page in app mode. Kept apart from the activity so it can be tested.
object ApiTv {
    const val URL = "https://www.surfarr.tv/watch.html?app=android"

    // The page may only move to its own site; YouTube and archive.org play inside it
    private val OWN_HOSTS = setOf("surfarr.tv", "www.surfarr.tv")
    fun isOwnPage(host: String?): Boolean = host != null && host.lowercase() in OWN_HOSTS

    // Remote buttons a web page never sees as keys, handed over as the key name the page reads
    fun pageKey(keyCode: Int): String? = when (keyCode) {
        KeyEvent.KEYCODE_CHANNEL_UP -> "ChannelUp"
        KeyEvent.KEYCODE_CHANNEL_DOWN -> "ChannelDown"
        KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_MENU -> "Guide"
        KeyEvent.KEYCODE_INFO -> "Info"
        KeyEvent.KEYCODE_MUTE, KeyEvent.KEYCODE_VOLUME_MUTE -> "AudioVolumeMute"
        else -> null
    }

    // JavaScript that presses that key on the page
    fun pressScript(key: String): String =
        "document.dispatchEvent(new KeyboardEvent('keydown',{key:'" + key.replace("'", "") + "',bubbles:true}))"
}

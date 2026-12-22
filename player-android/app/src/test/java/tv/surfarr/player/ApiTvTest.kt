package tv.surfarr.player

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiTvTest {
    @Test
    fun opensTheWatchPageInAppMode() {
        assertTrue(ApiTv.URL.startsWith("https://www.surfarr.tv/watch.html"))
        assertTrue(ApiTv.URL.contains("app=android"))
    }

    @Test
    fun staysOnItsOwnSite() {
        assertTrue(ApiTv.isOwnPage("www.surfarr.tv"))
        assertTrue(ApiTv.isOwnPage("SurfArr.tv"))
        assertFalse(ApiTv.isOwnPage("example.com"))
        assertFalse(ApiTv.isOwnPage("surfarr.tv.example.com"))
        assertFalse(ApiTv.isOwnPage(null))
    }

    @Test
    fun remoteButtonsBecomePageKeys() {
        assertEquals("ChannelUp", ApiTv.pageKey(KeyEvent.KEYCODE_CHANNEL_UP))
        assertEquals("ChannelDown", ApiTv.pageKey(KeyEvent.KEYCODE_CHANNEL_DOWN))
        assertEquals("Guide", ApiTv.pageKey(KeyEvent.KEYCODE_GUIDE))
        assertEquals("Info", ApiTv.pageKey(KeyEvent.KEYCODE_INFO))
        // The D-pad and OK reach the page on their own
        assertNull(ApiTv.pageKey(KeyEvent.KEYCODE_DPAD_UP))
        assertNull(ApiTv.pageKey(KeyEvent.KEYCODE_DPAD_CENTER))
    }

    @Test
    fun pressingAKeyOnThePage() {
        assertEquals("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ChannelUp',bubbles:true}))", ApiTv.pressScript("ChannelUp"))
        assertFalse("no quotes get through", ApiTv.pressScript("a'b").contains("a'b"))
    }
}

package tv.surfarr.player

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

// Permissions the code needs at run time. A missing one isn't caught when
// the app is built, only when it crashes on someone's phone.
class ManifestTest {
    private val manifest = File("src/main/AndroidManifest.xml").readText()
    private val activity = File("src/main/java/tv/surfarr/player/MainActivity.kt").readText()

    private fun hasPermission(name: String) = manifest.contains("android:name=\"android.permission.$name\"")

    @Test
    fun theNetwork() {
        assertTrue(hasPermission("INTERNET"))
        assertTrue("a tuner at home speaks plain http", manifest.contains("android:usesCleartextTraffic=\"true\""))
    }

    @Test
    fun keepingAwakeWhilePlaying() {
        // ExoPlayer's wake mode takes a wake lock, and acquiring one without
        // this permission throws: the app crashed the moment it tuned (1.0.0)
        if (activity.contains("setWakeMode")) assertTrue("setWakeMode needs WAKE_LOCK", hasPermission("WAKE_LOCK"))
    }

    @Test
    fun theNoServerScreen() {
        // An activity that isn't declared crashes the app when it opens
        assertTrue("WebTvActivity must be in the manifest", manifest.contains("android:name=\".WebTvActivity\""))
    }
}

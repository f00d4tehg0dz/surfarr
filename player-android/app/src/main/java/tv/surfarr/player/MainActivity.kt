package tv.surfarr.player

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.ui.PlayerView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.net.HttpURLConnection
import java.net.URL
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors
import kotlin.math.abs

// SurfArr Player for Android phones, tablets and Android TV. Finds a tuner,
// loads its channels and guide, and plays a channel. The thinking that can be
// tested without a screen lives in Guide.kt, Hdhr.kt and Addr.kt.
class MainActivity : AppCompatActivity() {
    private val ui = Handler(Looper.getMainLooper())
    private val work = Executors.newFixedThreadPool(2)
    private val prefs by lazy { getSharedPreferences("surfarr", Context.MODE_PRIVATE) }

    private lateinit var video: PlayerView
    private lateinit var banner: View
    private lateinit var bannerNumber: TextView
    private lateinit var bannerName: TextView
    private lateinit var bannerNow: TextView
    private lateinit var bannerProgress: ProgressBar
    private lateinit var bannerNext: TextView
    private lateinit var controls: View
    private lateinit var entry: TextView
    private lateinit var status: View
    private lateinit var statusTitle: TextView
    private lateinit var statusDetail: TextView
    private lateinit var statusAction: Button
    private lateinit var list: View
    private lateinit var listTitle: TextView
    private lateinit var listItems: RecyclerView
    private lateinit var setup: View
    private lateinit var setupMessage: TextView
    private lateinit var setupFound: LinearLayout
    private lateinit var setupAddress: EditText
    private lateinit var setupError: TextView

    private var player: ExoPlayer? = null
    private var base = ""
    private var serverName = "SurfArr"
    private var channels: List<Channel> = emptyList()
    private var guide: Map<String, List<Programme>> = emptyMap()
    private var current = -1
    private var attempts = 0
    private var tunedAt = 0L
    private var lastPosition = -1L
    private var lastMoved = 0L
    private var typed = ""
    private var searching = false
    private val adapter = ChannelAdapter()

    private companion object {
        const val TAG = "SurfArrPlayer"
        const val FIRST_PICTURE_MS = 60_000L // a channel may be waiting for its video or a keyframe
        const val STALL_MS = 30_000L // between videos the stream pauses while the next one is found
        const val MAX_ATTEMPTS = 4
        const val IDLE_MS = 4_500L
        const val GUIDE_EVERY_MS = 10 * 60_000L
    }

    // --- start --------------------------------------------------------------------------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        video = findViewById(R.id.video)
        banner = findViewById(R.id.banner)
        bannerNumber = findViewById(R.id.banner_number)
        bannerName = findViewById(R.id.banner_name)
        bannerNow = findViewById(R.id.banner_now)
        bannerProgress = findViewById(R.id.banner_progress)
        bannerNext = findViewById(R.id.banner_next)
        controls = findViewById(R.id.controls)
        entry = findViewById(R.id.entry)
        status = findViewById(R.id.status)
        statusTitle = findViewById(R.id.status_title)
        statusDetail = findViewById(R.id.status_detail)
        statusAction = findViewById(R.id.status_action)
        list = findViewById(R.id.list)
        listTitle = findViewById(R.id.list_title)
        listItems = findViewById(R.id.list_items)
        setup = findViewById(R.id.setup)
        setupMessage = findViewById(R.id.setup_message)
        setupFound = findViewById(R.id.setup_found)
        setupAddress = findViewById(R.id.setup_address)
        setupError = findViewById(R.id.setup_error)

        listItems.layoutManager = LinearLayoutManager(this)
        listItems.adapter = adapter

        findViewById<Button>(R.id.btn_list).setOnClickListener { toggleList(true) }
        findViewById<Button>(R.id.btn_up).setOnClickListener { change(1) }
        findViewById<Button>(R.id.btn_down).setOnClickListener { change(-1) }
        findViewById<Button>(R.id.btn_tuner).setOnClickListener { showSetup(null); search() }
        findViewById<Button>(R.id.setup_connect).setOnClickListener { connectTyped() }
        findViewById<Button>(R.id.setup_again).setOnClickListener { search() }
        findViewById<Button>(R.id.setup_api).setOnClickListener { watchWithoutServer() }
        setupAddress.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_GO || action == EditorInfo.IME_ACTION_DONE) { connectTyped(); true } else false
        }
        setupTouch()
        setupBack()
        immersive()

        // A server handed over when the app is opened (adb, a launcher shortcut):
        //   am start -n tv.surfarr.player/.MainActivity --es tuner 192.168.1.50:8888
        val given = intent?.getStringExtra("tuner").orEmpty()
        val saved = given.ifEmpty { prefs.getString("tuner", "").orEmpty() }
        when {
            // "Use my server" from the no-server screen: show the server picker
            intent?.getBooleanExtra("pickServer", false) == true -> { showSetup(null); search() }
            given.isEmpty() && prefs.getString("mode", "") == "api" -> watchWithoutServer()
            saved.isNotEmpty() -> connect(saved)
            else -> { showSetup(null); search(autoConnect = true) }
        }
    }

    // No server: the SurfArr channels straight from the internet (WebTvActivity)
    private fun watchWithoutServer() {
        stop()
        prefs.edit().putString("mode", "api").apply()
        startActivity(Intent(this, WebTvActivity::class.java))
        finish()
    }

    override fun onStart() {
        super.onStart()
        ui.post(watchdog)
        ui.post(clock)
        if (current != -1 && player == null) tune(current)
    }

    override fun onStop() {
        super.onStop()
        // Nobody is watching: let go of the tuner
        ui.removeCallbacks(watchdog)
        ui.removeCallbacks(clock)
        stop()
    }

    override fun onDestroy() {
        super.onDestroy()
        ui.removeCallbacksAndMessages(null)
        work.shutdownNow()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive()
    }

    private fun immersive() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    // --- finding and connecting ---------------------------------------------------------

    private fun search(autoConnect: Boolean = false) {
        if (searching) return
        searching = true
        setupMessage.setText(R.string.searching)
        setupFound.removeAllViews()
        work.execute {
            val tuners = try { Hdhr.discover(2500) } catch (e: Exception) { emptyList() }
            ui.post {
                searching = false
                if (setup.visibility != View.VISIBLE) return@post
                setupMessage.setText(if (tuners.isEmpty()) R.string.none_found else R.string.pick_server)
                for (t in tuners) {
                    val button = Button(this).apply {
                        isAllCaps = false
                        text = "${t.baseUrl.removePrefix("http://")}\nTuner ${t.deviceId}, ${t.tunerCount} ${if (t.tunerCount == 1) "stream" else "streams"} at a time"
                        setOnClickListener { connect(t.baseUrl) }
                    }
                    setupFound.addView(button, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                }
                if (tuners.size == 1 && autoConnect) connect(tuners[0].baseUrl)
                else setupFound.getChildAt(0)?.requestFocus()
            }
        }
    }

    private fun connectTyped() {
        val typedAddress = setupAddress.text.toString().trim()
        if (typedAddress.isNotEmpty()) connect(typedAddress)
    }

    private fun fetch(url: String, timeoutMs: Int = 15_000): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 5_000
        conn.readTimeout = timeoutMs
        conn.setRequestProperty("Cache-Control", "no-cache")
        try {
            val code = conn.responseCode
            val body = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) throw IllegalStateException(body.take(200).ifBlank { "The server answered $code" })
            return body
        } finally {
            conn.disconnect()
        }
    }

    private fun connect(address: String) {
        val parsed = Addr.parseBase(address)
        if (parsed == null) {
            showSetup("That isn't an address: $address")
            return
        }
        setupError.visibility = View.GONE
        setupMessage.text = "Connecting to ${parsed.url.removePrefix("http://")}…"
        work.execute {
            try {
                val info = try { org.json.JSONObject(fetch("${parsed.url}/discover.json")) } catch (e: Exception) { null }
                val found = Guide.parseLineup(fetch("${parsed.url}/lineup.json"), parsed.url)
                if (found.isEmpty()) throw IllegalStateException("That server has no channels switched on yet.")
                ui.post {
                    base = parsed.url
                    serverName = info?.optString("FriendlyName", "")?.ifBlank { null }?.take(60) ?: "SurfArr"
                    channels = found
                    guide = emptyMap()
                    prefs.edit().putString("tuner", base).apply()
                    listTitle.text = "$serverName · ${channels.size} channels"
                    setup.visibility = View.GONE
                    adapter.notifyDataSetChanged()
                    loadGuide()
                    val last = Guide.findByNumber(channels, prefs.getString("channel", "").orEmpty())
                    tune(if (last == -1) 0 else last)
                }
            } catch (e: Exception) {
                Log.w(TAG, "Could not connect to ${parsed.url}", e)
                ui.post { showSetup("Could not connect to ${parsed.url.removePrefix("http://")}: ${e.message ?: e.javaClass.simpleName}") }
            }
        }
    }

    private fun showSetup(error: String?) {
        stop()
        current = -1
        setup.visibility = View.VISIBLE
        setupError.text = error.orEmpty()
        setupError.visibility = if (error.isNullOrEmpty()) View.GONE else View.VISIBLE
        setupAddress.setText(prefs.getString("tuner", "").orEmpty().removePrefix("http://"))
        for (part in listOf(banner, controls, list, status, entry)) part.visibility = View.GONE
    }

    private val guideTimer = Runnable { loadGuide() }

    private fun loadGuide() {
        ui.removeCallbacks(guideTimer)
        ui.postDelayed(guideTimer, GUIDE_EVERY_MS)
        val from = base
        val lineup = channels
        work.execute {
            try {
                val matched = Guide.matchGuide(lineup, Guide.parseXmltv(fetch("$from/epg.xml", 30_000)))
                ui.post {
                    if (from != base) return@post
                    guide = matched
                    paintBanner()
                    adapter.notifyDataSetChanged()
                }
            } catch (e: Exception) {
                // The channels still play without a guide
            }
        }
    }

    // --- playing --------------------------------------------------------------------------

    // SurfArr's own streams (/stream/…) can keep their clock running across
    // the joins between videos, which a player reading the stream itself
    // needs. A real HDHomeRun's streams (/auto/…) are left as they are.
    private fun streamUrl(ch: Channel): String =
        if (ch.path.startsWith("/stream/") && !ch.path.contains('?')) "${ch.url}?timeline=continuous" else ch.url

    @OptIn(UnstableApi::class)
    private fun newPlayer(): ExoPlayer {
        val http = DefaultHttpDataSource.Factory()
            .setConnectTimeoutMs(10_000)
            .setReadTimeoutMs(45_000) // the stream goes quiet while the next video is found
            .setUserAgent("SurfArrPlayer/Android")
        val extractors = DefaultExtractorsFactory().setTsExtractorFlags(
            DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES or DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS,
        )
        return ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(http, extractors))
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
    }

    private fun stop() {
        player?.let {
            it.stop()
            it.release()
        }
        player = null
        video.player = null
    }

    private fun tune(index: Int, keepAttempts: Boolean = false) {
        if (index < 0 || index >= channels.size) return
        stop()
        val ch = channels[index]
        current = index
        if (!keepAttempts) attempts = 0
        tunedAt = System.currentTimeMillis()
        lastPosition = -1
        lastMoved = tunedAt
        prefs.edit().putString("channel", ch.number).apply()
        paintBanner()
        wake()
        adapter.notifyDataSetChanged()
        say(getString(R.string.tuning), "${ch.number} ${ch.name}")

        val p = newPlayer()
        player = p
        video.player = p
        p.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                if (player === p) retry(error.errorCodeName)
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (player !== p) return
                if (state == Player.STATE_ENDED) retry("The stream ended.")
            }
        })
        p.setMediaItem(MediaItem.fromUri(streamUrl(ch)))
        p.playWhenReady = true
        p.prepare()
    }

    private fun retry(why: String) {
        if (current == -1) return
        Log.w(TAG, "Tuning again: $why")
        stop()
        attempts++
        val ch = channels[current]
        if (attempts > MAX_ATTEMPTS) {
            say(getString(R.string.not_answering), "${ch.number} ${ch.name}. $why", getString(R.string.try_again)) { tune(current) }
            return
        }
        say(getString(R.string.tuning), "${ch.number} ${ch.name}")
        val at = current
        ui.postDelayed({ if (current == at && player == null) tune(at, keepAttempts = true) }, 1500L * attempts)
    }

    // Is the picture moving? If not for a while, tune again: on a SurfArr
    // channel that lands back where the guide is.
    private val watchdog: Runnable = object : Runnable {
        override fun run() {
            ui.postDelayed(this, 2000)
            val p = player ?: return
            val now = System.currentTimeMillis()
            val position = p.currentPosition
            if (p.playbackState == Player.STATE_READY && position > lastPosition + 200) {
                if (lastPosition < 0 || position / 5000 != lastPosition / 5000) {
                    Log.i(TAG, "Playing ${channels.getOrNull(current)?.number} at ${position} ms")
                }
                lastPosition = position
                lastMoved = now
                attempts = 0
                if (status.visibility == View.VISIBLE && statusAction.visibility != View.VISIBLE) say(null, null)
                return
            }
            val started = lastPosition >= 0
            if (if (started) now - lastMoved > STALL_MS else now - tunedAt > FIRST_PICTURE_MS) retry("The stream stopped.")
        }
    }

    // --- what is on -------------------------------------------------------------------------

    private val clock: Runnable = object : Runnable {
        override fun run() {
            ui.postDelayed(this, 20_000)
            paintBanner()
        }
    }

    private fun time(ms: Long): String = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ms))

    private fun paintBanner() {
        val ch = channels.getOrNull(current) ?: return
        val on = Guide.nowNext(guide[ch.number], System.currentTimeMillis())
        bannerNumber.text = ch.number
        bannerName.text = ch.name
        bannerNow.text = on.now?.title ?: ch.name
        bannerProgress.progress = (on.progress * 1000).toInt()
        bannerProgress.visibility = if (on.now != null) View.VISIBLE else View.GONE
        bannerNext.text = when {
            on.now != null -> "${time(on.now.start)} to ${time(on.now.stop)}" + (on.next?.let { " · Next: ${it.title}" } ?: "")
            on.next != null -> "Next at ${time(on.next.start)}: ${on.next.title}"
            else -> ""
        }
    }

    private fun say(title: String?, detail: String?, action: String? = null, run: (() -> Unit)? = null) {
        if (title == null) {
            status.visibility = View.GONE
            return
        }
        statusTitle.text = title
        statusDetail.text = detail.orEmpty()
        statusDetail.visibility = if (detail.isNullOrEmpty()) View.GONE else View.VISIBLE
        if (action != null && run != null) {
            statusAction.text = action
            statusAction.visibility = View.VISIBLE
            statusAction.setOnClickListener { run() }
            statusAction.requestFocus()
        } else {
            statusAction.visibility = View.GONE
        }
        status.visibility = View.VISIBLE
    }

    // --- the channel list -------------------------------------------------------------------

    private inner class ChannelHolder(view: View) : RecyclerView.ViewHolder(view) {
        val number: TextView = view.findViewById(R.id.row_number)
        val name: TextView = view.findViewById(R.id.row_name)
        val now: TextView = view.findViewById(R.id.row_now)
    }

    private inner class ChannelAdapter : RecyclerView.Adapter<ChannelHolder>() {
        override fun getItemCount() = channels.size
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            ChannelHolder(LayoutInflater.from(parent.context).inflate(R.layout.row_channel, parent, false))

        override fun onBindViewHolder(holder: ChannelHolder, position: Int) {
            val ch = channels[position]
            holder.number.text = ch.number
            holder.name.text = ch.name
            holder.now.text = Guide.nowNext(guide[ch.number], System.currentTimeMillis()).now?.title.orEmpty()
            holder.itemView.isActivated = position == current
            holder.itemView.setOnClickListener {
                tune(holder.bindingAdapterPosition)
                toggleList(false)
            }
        }
    }

    private fun toggleList(show: Boolean = list.visibility != View.VISIBLE) {
        if (setup.visibility == View.VISIBLE) return
        list.visibility = if (show) View.VISIBLE else View.GONE
        if (show) {
            banner.visibility = View.GONE
            controls.visibility = View.GONE
            adapter.notifyDataSetChanged()
            val at = current.coerceAtLeast(0)
            (listItems.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(at, 120)
            listItems.post { listItems.findViewHolderForAdapterPosition(at)?.itemView?.requestFocus() }
        } else {
            wake()
        }
    }

    // --- controls ---------------------------------------------------------------------------

    private val hide = Runnable {
        if (list.visibility == View.VISIBLE) return@Runnable
        banner.visibility = View.GONE
        controls.visibility = View.GONE
    }

    // The banner and the buttons show on any touch or key and go away again
    private fun wake() {
        if (setup.visibility == View.VISIBLE || list.visibility == View.VISIBLE) return
        banner.visibility = View.VISIBLE
        controls.visibility = if (isTv()) View.GONE else View.VISIBLE
        ui.removeCallbacks(hide)
        ui.postDelayed(hide, IDLE_MS)
    }

    private fun isTv() = packageManager.hasSystemFeature("android.software.leanback")

    private fun change(delta: Int) {
        if (channels.isEmpty()) return
        tune(Guide.step(channels.size, current, delta))
    }

    private val commitTyped = Runnable { commitTyped() }

    private fun typeDigit(d: Char) {
        typed = (typed + d).take(5)
        entry.text = typed
        entry.visibility = View.VISIBLE
        ui.removeCallbacks(commitTyped)
        ui.postDelayed(commitTyped, 1600)
    }

    private fun commitTyped() {
        ui.removeCallbacks(commitTyped)
        val index = Guide.findByNumber(channels, typed)
        typed = ""
        entry.visibility = View.GONE
        if (index != -1) tune(index)
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupTouch() {
        val gestures = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent) = true

            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (list.visibility == View.VISIBLE) toggleList(false)
                else if (banner.visibility == View.VISIBLE) hide.run()
                else wake()
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                toggleList(true)
                return true
            }

            // Swipe up for the next channel, down for the one before
            override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
                val start = e1 ?: return false
                val dy = e2.y - start.y
                val dx = e2.x - start.x
                if (abs(dy) > abs(dx) && abs(dy) > 120) {
                    change(if (dy < 0) 1 else -1)
                    return true
                }
                if (dx > 160 && abs(dx) > abs(dy)) {
                    toggleList(true)
                    return true
                }
                return false
            }
        })
        findViewById<View>(R.id.touch).setOnTouchListener { _, event -> gestures.onTouchEvent(event) }
    }

    // A TV remote, a game pad or a keyboard
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (setup.visibility == View.VISIBLE) return super.onKeyDown(keyCode, event)
        val listOpen = list.visibility == View.VISIBLE
        val digit = event.unicodeChar.toChar()
        if (digit in '0'..'9' && !listOpen) {
            typeDigit(digit)
            return true
        }
        if (status.visibility == View.VISIBLE && statusAction.visibility == View.VISIBLE &&
            (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER)
        ) return super.onKeyDown(keyCode, event)
        when (keyCode) {
            KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> change(1)
            KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> change(-1)
            KeyEvent.KEYCODE_DPAD_UP -> if (listOpen) return super.onKeyDown(keyCode, event) else change(1)
            KeyEvent.KEYCODE_DPAD_DOWN -> if (listOpen) return super.onKeyDown(keyCode, event) else change(-1)
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                if (typed.isNotEmpty()) commitTyped()
                else if (listOpen) return super.onKeyDown(keyCode, event)
                else toggleList(true)
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> if (!listOpen) toggleList(true) else return super.onKeyDown(keyCode, event)
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (listOpen) toggleList(false) else wake()
            KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_TV_INPUT -> toggleList()
            KeyEvent.KEYCODE_INFO -> wake()
            KeyEvent.KEYCODE_LAST_CHANNEL -> change(-1)
            else -> return super.onKeyDown(keyCode, event)
        }
        return true
    }

    // Back closes what is open before it leaves the app
    private fun setupBack() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    typed.isNotEmpty() -> {
                        typed = ""
                        entry.visibility = View.GONE
                        ui.removeCallbacks(commitTyped)
                    }
                    list.visibility == View.VISIBLE -> toggleList(false)
                    setup.visibility == View.VISIBLE && channels.isNotEmpty() && base.isNotEmpty() -> {
                        setup.visibility = View.GONE
                        tune(Guide.findByNumber(channels, prefs.getString("channel", "").orEmpty()).coerceAtLeast(0))
                    }
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })
    }
}

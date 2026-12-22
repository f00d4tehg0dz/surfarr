package tv.surfarr.player

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

// "No server": the public SurfArr channels in a full-screen web view. The
// remote, keyboard and touch are handled by the page (watch.html?app=android).
class WebTvActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private lateinit var offline: View
    private val prefs by lazy { getSharedPreferences("surfarr", Context.MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        web = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            // Channels start playing on their own, with sound, like a TV
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.isForMainFrame && !ApiTv.isOwnPage(request.url.host)

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) offline.visibility = View.VISIBLE
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    view.requestFocus()
                }
            }
            isFocusable = true
            isFocusableInTouchMode = true
        }
        offline = offlineView()
        setContentView(FrameLayout(this).apply {
            addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(offline, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        })
        immersive()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // The page closes its channel list or buttons first; otherwise ask what to do
                web.evaluateJavascript("window.surfarrBack ? window.surfarrBack() : false") { handled ->
                    if (handled != "true") askLeave()
                }
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(ApiTv.URL)
        web.requestFocus()
    }

    // Channel +/-, Guide, Info and Mute on a remote never reach a web page as keys
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val key = ApiTv.pageKey(event.keyCode)
        if (key != null) {
            if (event.action == KeyEvent.ACTION_DOWN) web.evaluateJavascript(ApiTv.pressScript(key), null)
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun askLeave() {
        AlertDialog.Builder(this)
            .setTitle(R.string.app_name)
            .setItems(arrayOf(getString(R.string.use_my_server), getString(R.string.exit_app))) { _, which ->
                if (which == 0) {
                    prefs.edit().putString("mode", "server").apply()
                    startActivity(Intent(this, MainActivity::class.java).putExtra("pickServer", true))
                }
                finish()
            }
            .setNegativeButton(R.string.keep_watching, null)
            .show()
    }

    private fun offlineView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(Color.BLACK)
        visibility = View.GONE
        addView(TextView(context).apply {
            setText(R.string.api_offline)
            setTextColor(Color.WHITE)
            textSize = 18f
            gravity = Gravity.CENTER
            setPadding(48, 0, 48, 24)
        })
        addView(Button(context).apply {
            setText(R.string.try_again)
            setOnClickListener {
                offline.visibility = View.GONE
                web.loadUrl(ApiTv.URL)
            }
        })
    }

    private fun immersive() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        web.onPause()
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}

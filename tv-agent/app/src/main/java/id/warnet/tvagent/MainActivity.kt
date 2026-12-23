package id.warnet.tvagent

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.Toast

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("warnet_tv", Context.MODE_PRIVATE) }
    private val defaultDash = "https://premiumgaming.vercel.app"
    private val defaultApi = "https://dgmltfhweiisxadmvhpm.supabase.co/functions/v1/portal-api"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_FULLSCREEN or
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
        )
        hideSystemUi()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            addJavascriptInterface(TvBridge(), "WarnetTvBridge")
            webViewClient = WebViewClient()
        }
        setContentView(webView)
        startForegroundService(Intent(this, TvAgentService::class.java))

        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }

        val url = prefs.getString("server_url", "") ?: ""
        if (url.isEmpty()) {
            prefs.edit().putString("server_url", defaultDash).putString("api_base", defaultApi).apply()
            webView.loadUrl("$defaultDash/tv")
        } else {
            if ((prefs.getString("api_base", "") ?: "").isEmpty()) {
                val inferred = if (url.contains("vercel.app")) defaultApi else url
                prefs.edit().putString("api_base", inferred).apply()
            }
            webView.loadUrl("${url.trimEnd('/')}/tv")
        }
        applyLockState(prefs.getBoolean("tv_locked", true))
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (prefs.getBoolean("tv_locked", true)) {
            hideSystemUi()
            applyLockState(true)
            val base = (prefs.getString("server_url", defaultDash) ?: defaultDash).trimEnd('/')
            val tok = prefs.getString("tv_token", "") ?: ""
            val target = if (tok.isNotEmpty()) "$base/tv/$tok" else "$base/tv"
            if (webView.url != target) webView.loadUrl(target)
        }
    }

    override fun onResume() {
        super.onResume()
        hideSystemUi()
        if (prefs.getBoolean("tv_locked", true)) {
            applyLockState(true)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUi()
    }

    // Block BACK/HOME/MENU/APP_SWITCH inside the activity while locked
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        val locked = prefs.getBoolean("tv_locked", true)
        if (locked && keyCode !in setOf(
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE
            )
        ) {
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (!prefs.getBoolean("tv_locked", true)) super.onBackPressed()
    }

    private fun hideSystemUi() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            )
    }

    private fun applyLockState(locked: Boolean) {
        runCatching {
            val dpm = getSystemService(DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(this, AdminReceiver::class.java)
            if (dpm.isDeviceOwnerApp(packageName)) {
                dpm.setLockTaskPackages(admin, arrayOf(packageName))
                if (locked) startLockTask() else stopLockTask()
            } else if (locked) {
                val am = getSystemService(ACTIVITY_SERVICE) as ActivityManager
                if (am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) startLockTask()
            } else {
                stopLockTask()
            }
        }
    }

    private fun askServerUrl() {
        val input = EditText(this).apply {
            hint = defaultDash
            setText(defaultDash)
        }
        AlertDialog.Builder(this)
            .setTitle("Alamat Server ArenaOS / TV")
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Simpan") { _, _ ->
                val url = input.text.toString().trim().trimEnd('/')
                if (url.startsWith("http")) {
                    val api = if (url.contains("vercel.app")) defaultApi else url
                    prefs.edit().putString("server_url", url).putString("api_base", api).apply()
                    webView.loadUrl("$url/tv")
                } else {
                    Toast.makeText(this, "Harus diawali http:// atau https://", Toast.LENGTH_SHORT).show()
                    askServerUrl()
                }
            }
            .show()
    }

    inner class TvBridge {
        @JavascriptInterface
        fun setToken(token: String) {
            prefs.edit().putString("tv_token", token.trim()).apply()
        }
    }
}

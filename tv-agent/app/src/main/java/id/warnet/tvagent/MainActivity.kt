package id.warnet.tvagent

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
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
    companion object {
        const val ACTION_UNLOCK_HIDE = "id.warnet.tvagent.ACTION_UNLOCK_HIDE"
        const val ACTION_LOCK_SHOW = "id.warnet.tvagent.ACTION_LOCK_SHOW"
        const val ACTION_WAKE_SCREEN = "id.warnet.tvagent.ACTION_WAKE_SCREEN"
    }

    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("warnet_tv", Context.MODE_PRIVATE) }
    private val defaultDash = TvRemoteConfig.DEFAULT_SERVER_URL
    private val defaultApi = TvRemoteConfig.DEFAULT_API_BASE

    private val stateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                ACTION_UNLOCK_HIDE -> {
                    applyLockState(false)
                    // Move big QR/timer screen to background so PS4/PS5 HDMI input shows full-screen.
                    moveTaskToBack(true)
                }
                ACTION_LOCK_SHOW -> {
                    hideSystemUi()
                    applyLockState(true)
                    loadUnitUrl(force = false)
                }
                ACTION_WAKE_SCREEN -> {
                    if (Build.VERSION.SDK_INT >= 27) {
                        setShowWhenLocked(true)
                        setTurnScreenOn(true)
                    }
                    @Suppress("DEPRECATION")
                    window.addFlags(
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                            WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
                            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    )
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "UnspecifiedRegisterReceiverFlag")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        window.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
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

        val filter = IntentFilter().apply {
            addAction(ACTION_UNLOCK_HIDE)
            addAction(ACTION_LOCK_SHOW)
            addAction(ACTION_WAKE_SCREEN)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(stateReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(stateReceiver, filter)
        }

        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }

        val url = prefs.getString("server_url", "") ?: ""
        val oldApi = prefs.getString("api_base", "") ?: ""
        if (oldApi.contains(TvRemoteConfig.LEGACY_SUPA_HOST)) {
            prefs.edit().putString("api_base", oldApi.replace(TvRemoteConfig.LEGACY_SUPA_HOST, TvRemoteConfig.NEW_SUPA_HOST)).apply()
        }
        if (url.isEmpty()) {
            prefs.edit().putString("server_url", defaultDash).putString("api_base", defaultApi).apply()
        } else if ((prefs.getString("api_base", "") ?: "").isEmpty()) {
            val inferred = if (url.contains("vercel.app")) defaultApi else url
            prefs.edit().putString("api_base", inferred).apply()
        }

        // If session is already active (berjalan), immediately stay out of the way of HDMI.
        if (TvSessionState.shouldStayUnlocked(prefs)) {
            moveTaskToBack(true)
        } else {
            loadUnitUrl(force = true)
            applyLockState(true)
        }
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(stateReceiver) }
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (prefs.getBoolean("tv_locked", true)) {
            hideSystemUi()
            applyLockState(true)
            loadUnitUrl(force = false)
        } else {
            moveTaskToBack(true)
        }
    }

    override fun onResume() {
        super.onResume()
        if (!prefs.getBoolean("tv_locked", true)) {
            moveTaskToBack(true)
            return
        }
        hideSystemUi()
        applyLockState(true)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && prefs.getBoolean("tv_locked", true)) hideSystemUi()
    }

    private fun loadUnitUrl(force: Boolean) {
        val base = TvRemoteConfig.serverUrl(prefs)
        val tok = prefs.getString("tv_token", "") ?: ""
        val target = if (tok.isNotEmpty()) "$base/tv/$tok" else "$base/tv"
        if (force || webView.url != target) webView.loadUrl(target)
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
            } else {
                // Only use LockTask when Device Owner so we never trigger annoying Pinning prompts
                if (!locked) stopLockTask()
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
                    loadUnitUrl(force = true)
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

        @JavascriptInterface
        fun onStatusUpdate(layar: String, sisaDetik: Long) {
            val i = Intent(TvAgentService.ACTION_STATUS_SYNC).apply {
                setPackage(packageName)
                putExtra(TvAgentService.EXTRA_LAYAR, layar.trim())
                putExtra(TvAgentService.EXTRA_SISA, sisaDetik)
            }
            sendBroadcast(i)
        }

        @JavascriptInterface
        fun onStatusUpdateV2(layar: String, sisaDetik: Long, isPaused: Boolean) {
            val i = Intent(TvAgentService.ACTION_STATUS_SYNC).apply {
                setPackage(packageName)
                putExtra(TvAgentService.EXTRA_LAYAR, layar.trim())
                putExtra(TvAgentService.EXTRA_SISA, sisaDetik)
                putExtra(TvAgentService.EXTRA_PAUSED, isPaused)
            }
            sendBroadcast(i)
        }

        @JavascriptInterface
        fun unlockByStaff() {
            runOnUiThread {
                prefs.edit().putBoolean("tv_locked", false).apply()
                applyLockState(false)
                moveTaskToBack(true)
            }
        }
    }
}

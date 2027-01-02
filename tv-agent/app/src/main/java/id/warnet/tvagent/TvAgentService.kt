package id.warnet.tvagent

import android.app.*
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.tv.TvContract
import android.media.tv.TvInputInfo
import android.media.tv.TvInputManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class TvAgentService : Service() {
    companion object {
        const val ACTION_STATUS_SYNC = "id.warnet.tvagent.ACTION_STATUS_SYNC"
        const val EXTRA_LAYAR = "layar"
        const val EXTRA_SISA = "sisa_detik"
        private const val POLL_ACTIVE_MS = 60_000L
        private const val POLL_IDLE_BRIDGE_MS = 300_000L
        private const val BACKOFF_MIN_MS = 60_000L
        private const val BACKOFF_MAX_MS = 600_000L
        private const val BRIDGE_FRESH_MS = 120_000L
    }

    private val pool = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    private var wm: WindowManager? = null
    private var overlayView: TextView? = null
    private var remainingSec = 0L
    private var screenState = "siaga"
    private var lastBridgeSyncAt = 0L
    private var lastHttpPollAt = 0L
    private var preExpireCheckDone = false
    private var backoffMs = 0L

    private val syncReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != ACTION_STATUS_SYNC) return
            val newState = intent.getStringExtra(EXTRA_LAYAR) ?: return
            val sisa = intent.getLongExtra(EXTRA_SISA, 0L).coerceAtLeast(0L)
            lastBridgeSyncAt = System.currentTimeMillis()
            applyServerState(newState, sisa)
        }
    }

    private fun applyServerState(newState: String, sisa: Long) {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        prefs.edit().putBoolean("tv_locked", newState != "berjalan").apply()
        val prevState = screenState
        screenState = newState
        remainingSec = sisa
        if (newState != "berjalan" || sisa > 20L) preExpireCheckDone = false
        updateOverlay()
        if (newState == "berjalan" && prevState != "berjalan") {
            wakeAndSwitchToHdmi()
        } else if (newState != "berjalan" && prevState == "berjalan") {
            lockTvScreen()
        }
    }

    private fun nextPollDelayMs(): Long {
        if (backoffMs > 0L) return backoffMs
        val bridgeFresh = (System.currentTimeMillis() - lastBridgeSyncAt) < BRIDGE_FRESH_MS
        return if (screenState != "berjalan" && bridgeFresh) POLL_IDLE_BRIDGE_MS else POLL_ACTIVE_MS
    }

    private val ticker = object : Runnable {
        override fun run() {
            if (screenState == "berjalan" && remainingSec > 0) {
                remainingSec--
                updateOverlay()
                // One safety check near expiry so cashier extensions wake up before lock.
                if (remainingSec == 15L && !preExpireCheckDone && backoffMs == 0L) {
                    preExpireCheckDone = true
                    pool.execute { pollServer() }
                }
                if (remainingSec <= 0) {
                    screenState = "habis"
                    getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
                        .edit().putBoolean("tv_locked", true).apply()
                    lockTvScreen()
                }
            }
            ui.postDelayed(this, 1000)
        }
    }

    private val poller = object : Runnable {
        override fun run() {
            pool.execute { pollServer() }
            ui.postDelayed(this, nextPollDelayMs())
        }
    }

    @Suppress("UnspecifiedRegisterReceiverFlag")
    override fun onCreate() {
        super.onCreate()
        startForegroundCompat()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val filter = IntentFilter(ACTION_STATUS_SYNC)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(syncReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(syncReceiver, filter)
        }
        ui.post(ticker)
        ui.postDelayed(poller, 8_000L)
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(syncReceiver) }
        ui.removeCallbacks(ticker)
        ui.removeCallbacks(poller)
        removeOverlay()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startForegroundCompat() {
        val chId = "warnet_tv_agent"
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(chId, "Warnet TV Agent", NotificationManager.IMPORTANCE_LOW)
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(ch)
        }
        val notif = Notification.Builder(this, chId)
            .setContentTitle("Premium Gaming TV")
            .setContentText("Memantau sesi, auto-HDMI PS & timer overlay")
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .build()
        startForeground(101, notif)
    }

    private fun pollServer() {
        val now = System.currentTimeMillis()
        if (now - lastHttpPollAt < 5_000L) return
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val base = (prefs.getString("api_base", "") ?: prefs.getString("server_url", "") ?: "").trimEnd('/')
        val token = prefs.getString("tv_token", "") ?: ""
        if (base.isEmpty() || token.isEmpty()) return
        lastHttpPollAt = now

        var conn: HttpURLConnection? = null
        runCatching {
            conn = (URL("$base/api/tv/$token/status").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 5000
            }
            val code = conn!!.responseCode
            if (code == 200) {
                backoffMs = 0L
                val json = JSONObject(conn!!.inputStream.bufferedReader().readText())
                val newState = json.optString("layar", "siaga")
                val sisa = json.optLong("sisa_detik", 0L)
                ui.post { applyServerState(newState, sisa) }
            } else if (code == 402 || code == 429) {
                // Stop hammering Supabase on quota block / rate limit.
                backoffMs = if (backoffMs == 0L) BACKOFF_MIN_MS else (backoffMs * 2L).coerceAtMost(BACKOFF_MAX_MS)
                ui.post {
                    ui.removeCallbacks(poller)
                    ui.postDelayed(poller, backoffMs)
                }
            }
        }.onFailure {
            backoffMs = if (backoffMs == 0L) BACKOFF_MIN_MS else (backoffMs * 2L).coerceAtMost(BACKOFF_MAX_MS)
        }
        runCatching { conn?.disconnect() }
    }

    @Suppress("DEPRECATION")
    private fun wakeAndSwitchToHdmi() {
        // Wake TV screen if it was put to sleep when the previous session expired.
        runCatching {
            val pm = getSystemService(POWER_SERVICE) as PowerManager
            if (!pm.isInteractive) {
                val wl = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                    "warnet_tv:wake"
                )
                wl.acquire(3000L)
            }
        }

        // First unlock and hide the QR/timer web screen
        sendBroadcast(Intent(MainActivity.ACTION_UNLOCK_HIDE).setPackage(packageName))

        // Auto-switch straight into the connected PS5/PS4 HDMI input
        val switched = openBestHdmiInput()
        if (!switched) {
            // Fallback already handled by ACTION_UNLOCK_HIDE (moveTaskToBack)
            return
        }
    }

    private fun openBestHdmiInput(): Boolean {
        return runCatching {
            val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
            val savedId = (prefs.getString("hdmi_input_id", "") ?: "").trim()
            val targetId = if (savedId.isNotEmpty()) savedId else findBestHdmiInputId()
            if (targetId.isNullOrEmpty()) return false

            val uri = TvContract.buildChannelUriForPassthroughInput(targetId)
            val explicit = Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                setPackage("com.google.android.tv.inputplayer")
            }
            try {
                startActivity(explicit)
                true
            } catch (_: Exception) {
                val fallback = Intent(Intent.ACTION_VIEW, uri).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
                startActivity(fallback)
                true
            }
        }.getOrDefault(false)
    }

    private fun findBestHdmiInputId(): String? {
        val tim = getSystemService(TV_INPUT_SERVICE) as? TvInputManager ?: return null
        val list = tim.tvInputList ?: return null
        val hdmiInputs = list.filter { info ->
            info.type == TvInputInfo.TYPE_HDMI || info.id.contains("HDMIInputService", ignoreCase = true)
        }
        if (hdmiInputs.isEmpty()) return null

        // Priority 1: connected HDMI CEC child device (e.g. HDMI200004 = PlayStation 5/4)
        val cecConnected = hdmiInputs.firstOrNull { info ->
            val st = runCatching { tim.getInputState(info.id) }.getOrDefault(TvInputManager.INPUT_STATE_DISCONNECTED)
            st == TvInputManager.INPUT_STATE_CONNECTED && info.id.contains("/HDMI", ignoreCase = true)
        }
        if (cecConnected != null) return cecConnected.id

        // Priority 2: any connected physical HDMI port (e.g. HW6 / HW5)
        val hwConnected = hdmiInputs.firstOrNull { info ->
            val st = runCatching { tim.getInputState(info.id) }.getOrDefault(TvInputManager.INPUT_STATE_DISCONNECTED)
            st == TvInputManager.INPUT_STATE_CONNECTED
        }
        if (hwConnected != null) return hwConnected.id

        // Priority 3: first HDMI port in list
        return hdmiInputs.first().id
    }

    private fun lockTvScreen() {
        removeOverlay()
        sendBroadcast(Intent(MainActivity.ACTION_LOCK_SHOW).setPackage(packageName))
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        }
        startActivity(i)
        // Put TV to sleep/standby automatically when session ends (no Sonoff/Tasmota needed!)
        runCatching {
            val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
            if (prefs.getBoolean("sleep_on_expire", true)) {
                val dpm = getSystemService(DEVICE_POLICY_SERVICE) as DevicePolicyManager
                val admin = ComponentName(this, AdminReceiver::class.java)
                if (dpm.isAdminActive(admin)) dpm.lockNow()
            }
        }
    }

    private fun updateOverlay() {
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) return
        if (screenState != "berjalan") {
            removeOverlay()
            return
        }
        if (overlayView == null) {
            val bg = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 24f
                setColor(Color.argb(195, 9, 12, 22))
                setStroke(2, Color.argb(170, 14, 165, 233))
            }
            overlayView = TextView(this).apply {
                setTextColor(Color.parseColor("#38bdf8"))
                textSize = 18f
                typeface = Typeface.MONOSPACE
                setPadding(24, 10, 24, 10)
                background = bg
            }
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = 24
                y = 20
            }
            runCatching { wm?.addView(overlayView, params) }
        }
        val h = remainingSec / 3600
        val m = (remainingSec % 3600) / 60
        val s = remainingSec % 60
        val txt = if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
        overlayView?.apply {
            text = txt
            setTextColor(
                when {
                    remainingSec <= 60 -> Color.parseColor("#f472b6")
                    remainingSec <= 300 -> Color.parseColor("#fbbf24")
                    else -> Color.parseColor("#38bdf8")
                }
            )
        }
    }

    private fun removeOverlay() {
        overlayView?.let { runCatching { wm?.removeView(it) } }
        overlayView = null
    }
}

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
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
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
        const val EXTRA_PAUSED = "is_paused"
        const val EXTRA_AFTER_UPDATE = "after_update"
        private const val UPDATE_PAUSE_MAX_MS = 15_000L
        private const val CHECKPOINT_NORMAL_SEC = 10L
        private const val CHECKPOINT_LOW_SEC = 5L
    }

    private val pool = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    private var wm: WindowManager? = null
    private var overlayView: TextView? = null
    private var remainingSec = 0L
    private var screenState = "siaga"
    private var isServerPaused = false
    private var isUpdatePaused = false
    private var updatePauseUntilElapsed = 0L
    private var restoredFromActive = false
    private var lastCheckpointSec = -1L
    private var lastBridgeSyncAt = 0L
    private var lastHttpPollAt = 0L
    private var preExpireCheckDone = false
    private var backoffMs = 0L
    private var rtWakeScheduled = false
    private var networkCb: ConnectivityManager.NetworkCallback? = null
    private var lastSavedLayar = ""
    private var lastSavedServerPaused = false
    private var lastSavedUpdatePaused = false
    private val rtRng = java.util.Random()
    private val rtClient = TvRealtimeClient(
        onInvalidate = { target ->
            if (target == "pcs") {
                ui.post {
                    if (rtWakeScheduled || backoffMs > 0L) return@post
                    rtWakeScheduled = true
                    // Short random jitter (200-600ms) keeps 5 TVs instant (<1s) without a spike.
                    val jitter = 200L + rtRng.nextInt(400).toLong()
                    ui.postDelayed({
                        rtWakeScheduled = false
                        pool.execute { pollServer(fromRealtime = true) }
                    }, jitter)
                }
            }
        },
        onStateChange = { /* poll delay automatically reads rtClient.isConnected() */ }
    )

    private val syncReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != ACTION_STATUS_SYNC) return
            val newState = intent.getStringExtra(EXTRA_LAYAR) ?: return
            val sisa = intent.getLongExtra(EXTRA_SISA, 0L).coerceAtLeast(0L)
            val paused = if (intent.hasExtra(EXTRA_PAUSED)) intent.getBooleanExtra(EXTRA_PAUSED, false) else isServerPaused
            lastBridgeSyncAt = System.currentTimeMillis()
            applyServerState(newState, sisa, paused, fromServer = true)
        }
    }

    private fun saveCheckpoint(pausedForUpdate: Boolean) {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        TvSessionState.saveSync(this, prefs, screenState, remainingSec, isServerPaused, pausedForUpdate)
        lastCheckpointSec = remainingSec
        lastSavedLayar = screenState
        lastSavedServerPaused = isServerPaused
        lastSavedUpdatePaused = pausedForUpdate
    }

    private fun applyServerState(newState: String, sisa: Long, paused: Boolean, fromServer: Boolean) {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val prevState = screenState
        val wasRestoredActive = restoredFromActive
        val cleanSisa = sisa.coerceAtLeast(0L)
        screenState = newState
        remainingSec = cleanSisa
        isServerPaused = paused
        if (fromServer) {
            isUpdatePaused = false
            updatePauseUntilElapsed = 0L
            restoredFromActive = false
            if (lastSavedUpdatePaused || prefs.getBoolean("ss_paused_for_update", false)) {
                TvSessionState.clearUpdatePauseSync(this, prefs)
            }
        }
        val stateChanged = (screenState != lastSavedLayar) || (isServerPaused != lastSavedServerPaused) || (isUpdatePaused != lastSavedUpdatePaused)
        if (stateChanged || kotlin.math.abs(lastCheckpointSec - cleanSisa) >= 5L) {
            saveCheckpoint(pausedForUpdate = isUpdatePaused)
        }
        refreshNotifStatus()
        if (newState != "berjalan" || cleanSisa > 20L) preExpireCheckDone = false
        updateOverlay()
        if (newState == "berjalan" && prevState != "berjalan" && !wasRestoredActive) {
            wakeAndSwitchToHdmi()
        } else if (newState != "berjalan" && prevState == "berjalan") {
            lockTvScreen()
        }
    }

    private fun nextPollDelayMs(): Long {
        if (backoffMs > 0L) return backoffMs
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val bridgeFresh = (System.currentTimeMillis() - lastBridgeSyncAt) < TvRemoteConfig.bridgeFreshMs(prefs)
        return when {
            screenState != "berjalan" && bridgeFresh -> TvRemoteConfig.pollIdleBridgeMs(prefs)
            rtClient.isConnected() -> TvRemoteConfig.pollActiveWsMs(prefs)
            else -> TvRemoteConfig.pollActiveMs(prefs)
        }
    }

    private fun syncRealtimeClient() {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        rtClient.configureAndStart(
            apiBase = TvRemoteConfig.apiBase(prefs),
            topic = TvRemoteConfig.realtimeTopic(prefs),
            apiKey = TvRemoteConfig.realtimeApiKey(prefs),
            enabled = TvRemoteConfig.realtimeEnabled(prefs)
        )
    }

    private val ticker = object : Runnable {
        override fun run() {
            if (isUpdatePaused && SystemClock.elapsedRealtime() >= updatePauseUntilElapsed) {
                isUpdatePaused = false
                updatePauseUntilElapsed = 0L
                saveCheckpoint(pausedForUpdate = false)
                updateOverlay()
            }
            if (screenState == "berjalan" && remainingSec > 0 && !isServerPaused && !isUpdatePaused) {
                remainingSec--
                val step = if (remainingSec <= 60L) CHECKPOINT_LOW_SEC else CHECKPOINT_NORMAL_SEC
                if (lastCheckpointSec < 0L || (lastCheckpointSec - remainingSec) >= step || remainingSec == 0L) {
                    saveCheckpoint(pausedForUpdate = false)
                }
                updateOverlay()
                // One safety check near expiry so cashier extensions wake up before lock.
                if (remainingSec == 15L && !preExpireCheckDone && backoffMs == 0L) {
                    preExpireCheckDone = true
                    pool.execute { pollServer() }
                }
                if (remainingSec <= 0) {
                    screenState = "habis"
                    isServerPaused = false
                    saveCheckpoint(pausedForUpdate = false)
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
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val snap = TvSessionState.restore(this, prefs, afterUpdateExtra = false)
        if (snap.hasSavedState) {
            screenState = snap.layar
            remainingSec = snap.remainingSec
            isServerPaused = snap.serverPaused
            isUpdatePaused = snap.pausedForUpdate
            restoredFromActive = (snap.layar == "berjalan" && snap.remainingSec > 0L)
            if (isUpdatePaused) {
                updatePauseUntilElapsed = SystemClock.elapsedRealtime() + UPDATE_PAUSE_MAX_MS
            }
            lastCheckpointSec = remainingSec
            updateOverlay()
        }

        syncRealtimeClient()
        registerNetworkWatcher()
        ui.post(ticker)
        ui.postDelayed({ pool.execute { maybeRefreshConfig(forceOnError = false) } }, 2_000L)
        val firstPollDelay = if (restoredFromActive || snap.wasUpdated || snap.pausedForUpdate) 1_500L else 8_000L
        ui.postDelayed(poller, firstPollDelay)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getBooleanExtra(EXTRA_AFTER_UPDATE, false) == true) {
            val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
            val snap = TvSessionState.restore(this, prefs, afterUpdateExtra = true)
            if (snap.layar == "berjalan" && snap.remainingSec > 0L) {
                screenState = snap.layar
                remainingSec = snap.remainingSec
                isServerPaused = snap.serverPaused
                isUpdatePaused = true
                restoredFromActive = true
                updatePauseUntilElapsed = SystemClock.elapsedRealtime() + UPDATE_PAUSE_MAX_MS
                lastCheckpointSec = remainingSec
                updateOverlay()
            }
            ui.removeCallbacks(poller)
            ui.postDelayed(poller, 1_500L)
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        saveCheckpoint(pausedForUpdate = (screenState == "berjalan" && remainingSec > 0L))
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        saveCheckpoint(pausedForUpdate = (screenState == "berjalan" && remainingSec > 0L))
        unregisterNetworkWatcher()
        rtClient.stop()
        runCatching { unregisterReceiver(syncReceiver) }
        ui.removeCallbacks(ticker)
        ui.removeCallbacks(poller)
        removeOverlay()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun isKunciRemoteEnabled(): Boolean = runCatching {
        val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
        enabled.contains("KunciRemote", ignoreCase = true) && enabled.contains(packageName)
    }.getOrDefault(false)

    private var lastNotifWarn = false
    private fun refreshNotifStatus() {
        val warn = !isKunciRemoteEnabled()
        if (warn == lastNotifWarn) return
        lastNotifWarn = warn
        runCatching {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val text = if (warn) {
                "PERINGATAN: KunciRemote nonaktif — aktifkan di Aksesibilitas"
            } else {
                "Memantau sesi, auto-HDMI PS & timer overlay"
            }
            val notif = Notification.Builder(this, "warnet_tv_agent")
                .setContentTitle("Premium Gaming TV")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .build()
            nm.notify(101, notif)
        }
    }

    private fun registerNetworkWatcher() {
        runCatching {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    rtClient.onNetworkAvailable()
                    if (backoffMs == 0L) {
                        ui.postDelayed({ pool.execute { pollServer(fromRealtime = true) } }, 1_200L)
                    }
                }
            }
            networkCb = cb
            cm.registerDefaultNetworkCallback(cb)
        }
    }

    private fun unregisterNetworkWatcher() {
        val cb = networkCb ?: return
        networkCb = null
        runCatching {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager
            cm?.unregisterNetworkCallback(cb)
        }
    }

    private fun startForegroundCompat() {
        val chId = "warnet_tv_agent"
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(chId, "Warnet TV Agent", NotificationManager.IMPORTANCE_LOW)
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(ch)
        }
        val warn = !isKunciRemoteEnabled()
        lastNotifWarn = warn
        val text = if (warn) {
            "PERINGATAN: KunciRemote nonaktif — aktifkan di Aksesibilitas"
        } else {
            "Memantau sesi, auto-HDMI PS & timer overlay"
        }
        val notif = Notification.Builder(this, chId)
            .setContentTitle("Premium Gaming TV")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .build()
        startForeground(101, notif)
    }

    private fun maybeRefreshConfig(forceOnError: Boolean): Boolean {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val res = TvRemoteConfig.refreshIfDue(prefs, forceOnError)
        if (res.applied) {
            syncRealtimeClient()
        }
        if (res.serverUrlChanged) {
            ui.post {
                if (screenState != "berjalan") {
                    sendBroadcast(Intent(MainActivity.ACTION_LOCK_SHOW).setPackage(packageName))
                }
            }
        }
        if (res.apiBaseChanged) {
            backoffMs = 0L
            lastHttpPollAt = 0L
            ui.post {
                ui.removeCallbacks(poller)
                ui.postDelayed(poller, 2_000L)
            }
            return true
        }
        return false
    }

    private fun bumpBackoff(prefs: android.content.SharedPreferences): Long {
        val min = TvRemoteConfig.backoffMinMs(prefs)
        val max = TvRemoteConfig.backoffMaxMs(prefs)
        backoffMs = if (backoffMs == 0L) min else (backoffMs * 2L).coerceAtMost(max)
        return backoffMs
    }

    private fun pollServer(fromRealtime: Boolean = false) {
        val now = System.currentTimeMillis()
        val minGap = if (fromRealtime) 700L else 5_000L
        if (now - lastHttpPollAt < minGap) return
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        if (!fromRealtime && maybeRefreshConfig(forceOnError = false)) return
        val base = TvRemoteConfig.apiBase(prefs)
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
                val paused = json.optBoolean("is_paused", false)
                ui.post { applyServerState(newState, sisa, paused, fromServer = true) }
            } else if (code == 402 || code == 429 || code == 404) {
                // Stop hammering Supabase on quota block / rate limit and check remote config for failover.
                if (!maybeRefreshConfig(forceOnError = true)) {
                    val waitMs = bumpBackoff(prefs)
                    rtClient.pauseFor(waitMs)
                    ui.post {
                        ui.removeCallbacks(poller)
                        ui.postDelayed(poller, waitMs)
                    }
                }
            }
        }.onFailure {
            if (!maybeRefreshConfig(forceOnError = true)) {
                bumpBackoff(prefs)
            }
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
        val timeTxt = if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
        val pausedNow = isUpdatePaused || isServerPaused
        val txt = if (pausedNow) "|| $timeTxt" else timeTxt
        overlayView?.apply {
            text = txt
            setTextColor(
                when {
                    pausedNow -> Color.parseColor("#fbbf24")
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

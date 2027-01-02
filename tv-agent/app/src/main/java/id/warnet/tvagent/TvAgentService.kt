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
import android.media.AudioManager
import android.media.tv.TvContract
import android.media.tv.TvInputInfo
import android.media.tv.TvInputManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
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
    private var netRetryMs = 0L
    private var rtWakeScheduled = false
    private var cmdFetchScheduled = false
    private var lastCmdFetchAt = 0L
    private var hasConnectedWsOnce = false
    private var idleSinceElapsedMs = 0L
    private var idleSleepIssued = false
    private var wifiLock: WifiManager.WifiLock? = null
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
            } else if (target == "tv") {
                ui.post {
                    if (cmdFetchScheduled || backoffMs > 0L) return@post
                    cmdFetchScheduled = true
                    val jitter = 150L + rtRng.nextInt(350).toLong()
                    ui.postDelayed({
                        cmdFetchScheduled = false
                        pool.execute { fetchAndRunTvCommands(fromRealtime = true) }
                    }, jitter)
                }
            }
        },
        onStateChange = { connected ->
            if (connected) {
                ui.post {
                    val isReconnect = hasConnectedWsOnce
                    hasConnectedWsOnce = true
                    // Catch-up sync immediately after WS reconnect so missed extend/start/end never stay stale.
                    if (isReconnect && backoffMs == 0L && !rtWakeScheduled) {
                        rtWakeScheduled = true
                        val jitter = 800L + rtRng.nextInt(1200).toLong()
                        ui.postDelayed({
                            rtWakeScheduled = false
                            pool.execute { pollServer(fromRealtime = true) }
                        }, jitter)
                    }
                }
            }
        }
    )

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_ON -> {
                    idleSinceElapsedMs = SystemClock.elapsedRealtime()
                    idleSleepIssued = false
                }
                Intent.ACTION_SCREEN_OFF -> {
                    idleSinceElapsedMs = 0L
                    idleSleepIssued = true
                }
            }
        }
    }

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
        if (newState == "berjalan" || newState == "dibersihkan") {
            idleSinceElapsedMs = 0L
            idleSleepIssued = false
        } else if (prevState == "berjalan" && (newState == "siaga" || newState == "habis")) {
            idleSinceElapsedMs = SystemClock.elapsedRealtime()
            idleSleepIssued = false
        }
        refreshNotifStatus()
        if (newState != "berjalan" || cleanSisa > 20L) preExpireCheckDone = false
        updateOverlay()
        if (newState == "berjalan" && prevState != "berjalan" && !wasRestoredActive) {
            wakeAndSwitchToHdmi()
        } else if (newState != "berjalan" && prevState == "berjalan" && !wasRestoredActive) {
            // Avoid spurious sleep when transitioning straight from stale state on boot/reconnect.
            lockTvScreen(allowSleep = (lastCheckpointSec > 0L || newState == "habis"))
        }
    }

    private fun nextPollDelayMs(): Long {
        if (backoffMs > 0L) return backoffMs
        if (netRetryMs > 0L) return netRetryMs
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
            } else if (screenState == "siaga" || screenState == "habis") {
                checkIdleAutoSleep()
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

        val screenFilter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
        }
        registerReceiver(screenReceiver, screenFilter)
        acquireWifiLock()

        syncRealtimeClient()
        registerNetworkWatcher()
        ui.post(ticker)
        ui.postDelayed({ pool.execute { maybeRefreshConfig(forceOnError = false) } }, 2_000L)
        ui.postDelayed({ pool.execute { fetchAndRunTvCommands(fromRealtime = false) } }, 4_500L)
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
        releaseWifiLock()
        rtClient.stop()
        runCatching { unregisterReceiver(screenReceiver) }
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
                netRetryMs = 0L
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
            } else {
                netRetryMs = if (netRetryMs == 0L) 10_000L else (netRetryMs * 2L).coerceAtMost(60_000L)
            }
        }.onFailure {
            // Keep Realtime pushes active on transient Wi-Fi/socket glitches; only 402/429/404 pause WS.
            if (!maybeRefreshConfig(forceOnError = true)) {
                netRetryMs = if (netRetryMs == 0L) 10_000L else (netRetryMs * 2L).coerceAtMost(60_000L)
            }
        }
        runCatching { conn?.disconnect() }
    }

    @Suppress("DEPRECATION")
    private fun wakeAndSwitchToHdmi() {
        // Reset idle auto-sleep state immediately so nothing races the session start.
        idleSinceElapsedMs = 0L
        idleSleepIssued = false
        // Wake TV panel reliably: both Activity turn-screen-on and WakeLock fallback.
        sendBroadcast(Intent(MainActivity.ACTION_WAKE_SCREEN).setPackage(packageName))
        runCatching {
            val pm = getSystemService(POWER_SERVICE) as PowerManager
            if (!pm.isInteractive) {
                val wl = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                    "warnet_tv:wake"
                )
                wl.acquire(4000L)
            }
        }

        // First unlock and hide the QR/timer web screen, then wait briefly so stopLockTask finishes before HDMI launch.
        sendBroadcast(Intent(MainActivity.ACTION_UNLOCK_HIDE).setPackage(packageName))
        ui.postDelayed({
            if (screenState == "berjalan") {
                openBestHdmiInput()
            }
        }, 180L)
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

    private fun lockTvScreen(allowSleep: Boolean = true) {
        removeOverlay()
        sendBroadcast(Intent(MainActivity.ACTION_LOCK_SHOW).setPackage(packageName))
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        }
        startActivity(i)
        // Only sleep via dpm.lockNow() when explicitly enabled by remote config (default off until TV wakeup is verified).
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        if (allowSleep && TvRemoteConfig.sleepOnExpire(prefs)) {
            sleepTvScreen()
        } else {
            idleSinceElapsedMs = SystemClock.elapsedRealtime()
            idleSleepIssued = false
        }
    }

    private fun sleepTvScreen(): Boolean {
        return runCatching {
            idleSleepIssued = true
            idleSinceElapsedMs = 0L
            val dpm = getSystemService(DEVICE_POLICY_SERVICE) as DevicePolicyManager
            val admin = ComponentName(this, AdminReceiver::class.java)
            if (dpm.isAdminActive(admin)) {
                dpm.lockNow()
                true
            } else {
                false
            }
        }.getOrDefault(false)
    }

    @Suppress("DEPRECATION")
    private fun wakeScreenOnly() {
        sendBroadcast(Intent(MainActivity.ACTION_WAKE_SCREEN).setPackage(packageName))
        runCatching {
            val pm = getSystemService(POWER_SERVICE) as PowerManager
            if (!pm.isInteractive) {
                val wl = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                    "warnet_tv:wake"
                )
                wl.acquire(4000L)
            }
            idleSinceElapsedMs = SystemClock.elapsedRealtime()
            idleSleepIssued = false
        }
    }

    private fun checkIdleAutoSleep() {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val idleLimitMs = TvRemoteConfig.idleSleepMs(prefs)
        if (idleLimitMs <= 0L || idleSleepIssued) return
        // Never race with an active session transition or recent server sync.
        if (screenState == "berjalan" || rtWakeScheduled) return
        val pm = getSystemService(POWER_SERVICE) as? PowerManager ?: return
        if (!pm.isInteractive) {
            idleSleepIssued = true
            idleSinceElapsedMs = 0L
            return
        }
        val nowElapsed = SystemClock.elapsedRealtime()
        if (idleSinceElapsedMs == 0L) {
            idleSinceElapsedMs = nowElapsed
            return
        }
        if ((nowElapsed - idleSinceElapsedMs) >= idleLimitMs) {
            sleepTvScreen()
        }
    }

    @Suppress("DEPRECATION")
    private fun acquireWifiLock() {
        runCatching {
            if (wifiLock?.isHeld == true) return
            val wm = applicationContext.getSystemService(WIFI_SERVICE) as? WifiManager ?: return
            val mode = if (Build.VERSION.SDK_INT >= 29) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm.createWifiLock(mode, "warnet_tv:rt").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun releaseWifiLock() {
        runCatching { if (wifiLock?.isHeld == true) wifiLock?.release() }
        wifiLock = null
    }

    private fun readVolumeState(): Pair<Int, Boolean> {
        return runCatching {
            val am = getSystemService(AUDIO_SERVICE) as AudioManager
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, max)
            val pct = Math.round((cur * 100.0) / max).toInt().coerceIn(0, 100)
            val muted = if (Build.VERSION.SDK_INT >= 23) am.isStreamMute(AudioManager.STREAM_MUSIC) else cur == 0
            pct to muted
        }.getOrDefault(0 to false)
    }

    private fun applyVolumeCommand(cmd: String, payload: JSONObject): Pair<Boolean, String> {
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val cur = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, max)
        runCatching {
            when (cmd) {
                "volume_set" -> {
                    val level = payload.optInt("level", 50).coerceIn(0, 100)
                    val targetIdx = Math.round((level / 100.0) * max).toInt().coerceIn(0, max)
                    if (level > 0) {
                        runCatching { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0) }
                        prefs.edit().putInt("last_nonzero_vol_idx", targetIdx).apply()
                    }
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, targetIdx, 0)
                }
                "volume_up" -> {
                    val stepPct = payload.optInt("step", 10).coerceIn(1, 50)
                    val curPct = Math.round((cur * 100.0) / max).toInt()
                    val nextPct = (curPct + stepPct).coerceAtMost(100)
                    val targetIdx = Math.round((nextPct / 100.0) * max).toInt().coerceIn(if (cur < max) cur + 1 else max, max)
                    runCatching { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0) }
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, targetIdx, 0)
                    prefs.edit().putInt("last_nonzero_vol_idx", targetIdx).apply()
                }
                "volume_down" -> {
                    val stepPct = payload.optInt("step", 10).coerceIn(1, 50)
                    val curPct = Math.round((cur * 100.0) / max).toInt()
                    val nextPct = (curPct - stepPct).coerceAtLeast(0)
                    val targetIdx = Math.round((nextPct / 100.0) * max).toInt().coerceIn(0, if (cur > 0) cur - 1 else 0)
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, targetIdx, 0)
                    if (targetIdx > 0) prefs.edit().putInt("last_nonzero_vol_idx", targetIdx).apply()
                }
                "volume_mute" -> {
                    val isMutedNow = if (Build.VERSION.SDK_INT >= 23) am.isStreamMute(AudioManager.STREAM_MUSIC) else cur == 0
                    val wantMute = if (payload.has("muted")) payload.optBoolean("muted") else !isMutedNow
                    if (wantMute) {
                        if (cur > 0) prefs.edit().putInt("last_nonzero_vol_idx", cur).apply()
                        val didAdj = runCatching {
                            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0)
                            true
                        }.getOrDefault(false)
                        if (!didAdj || (Build.VERSION.SDK_INT >= 23 && !am.isStreamMute(AudioManager.STREAM_MUSIC))) {
                            am.setStreamVolume(AudioManager.STREAM_MUSIC, 0, 0)
                        }
                    } else {
                        runCatching { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0) }
                        if (am.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) {
                            val restoreIdx = prefs.getInt("last_nonzero_vol_idx", Math.max(1, max / 2)).coerceIn(1, max)
                            am.setStreamVolume(AudioManager.STREAM_MUSIC, restoreIdx, 0)
                        }
                    }
                }
            }
        }.onFailure {
            return false to "audio_err"
        }
        val (pct, muted) = readVolumeState()
        return true to "vol=$pct%,muted=${if (muted) 1 else 0}"
    }

    private fun fetchAndRunTvCommands(fromRealtime: Boolean) {
        val now = System.currentTimeMillis()
        if (now - lastCmdFetchAt < (if (fromRealtime) 700L else 5_000L)) return
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val arenaBase = TvRemoteConfig.arenaApiBase(prefs)
        val token = prefs.getString("tv_token", "") ?: ""
        if (arenaBase.isEmpty() || token.isEmpty()) return
        lastCmdFetchAt = now
        val (volPct, isMuted) = readVolumeState()
        val pm = getSystemService(POWER_SERVICE) as? PowerManager
        val awake = pm?.isInteractive ?: true
        val stateTag = "${screenState}|vol=$volPct|m=${if (isMuted) 1 else 0}|scr=${if (awake) "on" else "off"}|rem=$remainingSec|ws=${if (rtClient.isConnected()) 1 else 0}|bo=${backoffMs / 1000}"
        val bodyStr = JSONObject()
            .put("agent_version", TvSessionState.appVersionCode(this).let { "vc$it" })
            .put("screen_state", stateTag)
            .put("agent_locked", screenState != "berjalan")
            .put("volume_pct", volPct)
            .put("is_muted", isMuted)
            .toString()

        var conn: HttpURLConnection? = null
        val pending = mutableListOf<Triple<Int, String, JSONObject>>()
        runCatching {
            conn = (URL("$arenaBase/api/tv/$token/heartbeat").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 5000
                setRequestProperty("Content-Type", "application/json")
            }
            conn!!.outputStream.use { it.write(bodyStr.toByteArray(Charsets.UTF_8)) }
            if (conn!!.responseCode == 200) {
                val res = JSONObject(conn!!.inputStream.bufferedReader().readText())
                val arr = res.optJSONArray("commands")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val o = arr.optJSONObject(i) ?: continue
                        val cid = o.optInt("id", 0)
                        val cmd = o.optString("command", "").lowercase()
                        val pl = o.optJSONObject("payload") ?: JSONObject()
                        if (cid > 0 && cmd.isNotEmpty()) pending.add(Triple(cid, cmd, pl))
                    }
                }
            }
        }
        runCatching { conn?.disconnect() }

        for ((cid, cmd, pl) in pending) {
            var ok = true
            var note = ""
            when (cmd) {
                "volume_set", "volume_up", "volume_down", "volume_mute" -> {
                    val (vOk, vNote) = applyVolumeCommand(cmd, pl)
                    ok = vOk; note = vNote
                }
                "wake_screen" -> {
                    ui.post { wakeScreenOnly() }
                    val (vp, mt) = readVolumeState()
                    note = "scr=on,vol=$vp%,muted=${if (mt) 1 else 0}"
                }
                "sleep_screen" -> {
                    ok = sleepTvScreen()
                    note = if (ok) "scr=off" else "admin_inactive"
                }
                "force_lock" -> {
                    ui.post { lockTvScreen() }
                    note = "locked"
                }
                "hdmi_switch" -> {
                    ok = openBestHdmiInput()
                    note = if (ok) "hdmi_ok" else "hdmi_none"
                }
                "restart_app" -> {
                    ui.post {
                        val i = Intent(this, MainActivity::class.java).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                        }
                        runCatching { startActivity(i) }
                    }
                    note = "restarted"
                }
                "ping" -> {
                    val (vp, mt) = readVolumeState()
                    val onNow = (getSystemService(POWER_SERVICE) as? PowerManager)?.isInteractive ?: true
                    note = "vol=$vp%,muted=${if (mt) 1 else 0},scr=${if (onNow) "on" else "off"},kunci=${if (isKunciRemoteEnabled()) 1 else 0},do=${if (TvOtaUpdater.isDeviceOwner(this)) 1 else 0},layar=$screenState,rem=$remainingSec,ws=${if (rtClient.isConnected()) 1 else 0},bo=${backoffMs / 1000}"
                }
                "update_apk" -> {
                    val otaUrl = pl.optString("url", "").trim().ifEmpty { null }
                    val otaSha = pl.optString("sha256", "").trim().ifEmpty { null }
                    val res = TvOtaUpdater.startUpdate(this, otaUrl, otaSha, cid, arenaBase, token)
                    ok = res.ok
                    note = res.note
                }
                else -> {
                    ok = false; note = "unsupported"
                }
            }
            sendCommandAck(arenaBase, token, cid, ok, note)
        }
    }

    private fun sendCommandAck(arenaBase: String, token: String, commandId: Int, ok: Boolean, note: String) {
        var conn: HttpURLConnection? = null
        runCatching {
            val payload = JSONObject()
                .put("command_id", commandId)
                .put("ok", ok)
                .put("note", note.take(180))
                .toString()
            conn = (URL("$arenaBase/api/tv/$token/command-ack").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 5000
                readTimeout = 5000
                setRequestProperty("Content-Type", "application/json")
            }
            conn!!.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            conn!!.responseCode
        }
        runCatching { conn?.disconnect() }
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

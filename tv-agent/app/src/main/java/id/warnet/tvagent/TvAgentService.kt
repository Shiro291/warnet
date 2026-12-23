package id.warnet.tvagent

import android.app.*
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class TvAgentService : Service() {
    private val pool = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    private var wm: WindowManager? = null
    private var overlayView: TextView? = null
    private var remainingSec = 0L
    private var screenState = "siaga"

    private val ticker = object : Runnable {
        override fun run() {
            if (screenState == "berjalan" && remainingSec > 0) {
                remainingSec--
                updateOverlay()
                if (remainingSec <= 0) {
                    screenState = "habis"
                    lockTvScreen()
                }
            }
            ui.postDelayed(this, 1000)
        }
    }

    private val poller = object : Runnable {
        override fun run() {
            pool.execute { pollServer() }
            ui.postDelayed(this, 5000)
        }
    }

    override fun onCreate() {
        super.onCreate()
        startForegroundCompat()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        ui.post(ticker)
        ui.post(poller)
    }

    override fun onDestroy() {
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
            .setContentText("Memantau status sesi & timer overlay")
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .build()
        startForeground(101, notif)
    }

    private fun pollServer() {
        val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        val base = (prefs.getString("api_base", "") ?: prefs.getString("server_url", "") ?: "").trimEnd('/')
        val token = prefs.getString("tv_token", "") ?: ""
        if (base.isEmpty() || token.isEmpty()) return

        runCatching {
            val conn = (URL("$base/api/tv/$token/status").openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000
                readTimeout = 4000
            }
            if (conn.responseCode == 200) {
                val json = JSONObject(conn.inputStream.bufferedReader().readText())
                val newState = json.optString("layar", "siaga")
                val sisa = json.optLong("sisa_detik", 0L)
                prefs.edit().putBoolean("tv_locked", newState != "berjalan").apply()
                ui.post {
                    val wasLocked = screenState != "berjalan"
                    screenState = newState
                    remainingSec = sisa
                    updateOverlay()
                    if (newState != "berjalan" && !wasLocked) lockTvScreen()
                }
            }
            conn.disconnect()
        }
    }

    private fun lockTvScreen() {
        // Optional smart-plug/TV-sleep off via Device Admin when configured
        runCatching {
            val prefs = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
            if (prefs.getBoolean("sleep_on_expire", false)) {
                val dpm = getSystemService(DEVICE_POLICY_SERVICE) as android.app.admin.DevicePolicyManager
                val admin = android.content.ComponentName(this, AdminReceiver::class.java)
                if (dpm.isAdminActive(admin)) dpm.lockNow()
            }
        }
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        }
        startActivity(i)
    }

    private fun updateOverlay() {
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) return
        if (screenState != "berjalan") {
            removeOverlay()
            return
        }
        if (overlayView == null) {
            overlayView = TextView(this).apply {
                setTextColor(Color.WHITE)
                textSize = 18f
                setPadding(22, 10, 22, 10)
                setBackgroundColor(Color.argb(210, 5, 8, 18))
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
                y = 24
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
                    remainingSec <= 60 -> Color.parseColor("#ff1fb3")
                    remainingSec <= 300 -> Color.parseColor("#fbbf24")
                    else -> Color.parseColor("#00d4ff")
                }
            )
        }
    }

    private fun removeOverlay() {
        overlayView?.let { runCatching { wm?.removeView(it) } }
        overlayView = null
    }
}

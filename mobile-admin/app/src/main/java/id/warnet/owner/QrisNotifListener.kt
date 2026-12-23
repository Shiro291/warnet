package id.warnet.owner

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class QrisNotifListener : NotificationListenerService() {
    private val pool = Executors.newSingleThreadExecutor()
    private val recentKeys = LinkedHashMap<String, Long>(64)

    private val allowedPackages = setOf(
        "com.gojek.gopaymerchant",
        "com.gojek.app",
        "id.dana.business",
        "id.dana",
        "com.bca",
        "id.co.bri.brimo",
        "com.shopee.id",
        "com.shopee.merchant",
        "com.ovo.merchant",
        "ovo.id",
        "id.co.bankmandiri.livin",
        "id.co.bni.mobile",
        "com.bni.wondr",
        "com.qris.merchant"
    )

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName?.lowercase() ?: return
        if (pkg !in allowedPackages) return

        val prefs = getSharedPreferences("warnet_owner", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("notif_enabled", false)) return
        val apiBase = (prefs.getString("api_base", "") ?: "").trimEnd('/')
        val secret = prefs.getString("webhook_secret", "") ?: ""
        if (apiBase.isEmpty() || secret.isEmpty()) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: ""
        if (title.isBlank() && text.isBlank()) return

        // Client-side 60s dedup so updated/re-posted notifications don't spam the webhook.
        val now = System.currentTimeMillis()
        val dedupKey = "$pkg|${sbn.id}|$title|$text"
        synchronized(recentKeys) {
            val prev = recentKeys[dedupKey]
            if (prev != null && now - prev < 60_000L) return
            recentKeys[dedupKey] = now
            val it = recentKeys.entries.iterator()
            while (it.hasNext() && recentKeys.size > 100) {
                it.next()
                it.remove()
            }
        }

        pool.execute {
            runCatching {
                val url = URL("$apiBase/api/public/qris-webhook")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 5000
                    readTimeout = 5000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("X-Webhook-Secret", secret)
                }
                val body = JSONObject()
                    .put("package_name", pkg)
                    .put("title", title)
                    .put("text", text)
                    .put("notif_id", sbn.id)
                    .put("post_time", sbn.postTime)
                    .toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
                conn.responseCode
                conn.disconnect()
            }
        }
    }
}

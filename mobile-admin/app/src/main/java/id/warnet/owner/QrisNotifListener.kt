package id.warnet.owner

import android.app.Notification
import android.content.Context
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.tts.TextToSpeech
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

class QrisNotifListener : NotificationListenerService() {
    private val pool = Executors.newFixedThreadPool(2)

    companion object {
        const val DEFAULT_API_BASE = "https://nnnsffafzfjgmzjimzul.supabase.co/functions/v1/ops-api"
        private const val OLD_DEAD_HOST = "dgmltfhweiisxadmvhpm.supabase.co"
        private const val PREFS_NAME = "warnet_owner"
        private const val KEY_LOG = "notif_log_json"
        private const val KEY_DEDUP = "notif_dedup_json"
        private const val MAX_LOG = 15
        private const val MAX_DEDUP = 120
        private const val TX_TTL_MS = 24L * 60L * 60L * 1000L
        private const val FALLBACK_TTL_MS = 2L * 60L * 1000L

        // Includes exact Indonesian ShopeePay ("com.beeasy.airpay") and Shopee Merchant/Partner ("com.shopeepay.merchant.id").
        private val allowedPackages = setOf(
            "com.beeasy.airpay",
            "com.shopeepay.merchant.id",
            "com.shopeepay.id",
            "com.shopee.id",
            "com.shopee.merchant",
            "com.shopee.merchant.id",
            "com.shopee.partner",
            "com.gojek.gopaymerchant",
            "com.gojek.app",
            "id.dana.business",
            "id.dana",
            "com.bca",
            "id.co.bri.brimo",
            "com.ovo.merchant",
            "ovo.id",
            "id.co.bankmandiri.livin",
            "id.co.bni.mobile",
            "com.bni.wondr",
            "com.qris.merchant"
        )

        private val amountRegex = Regex(
            """(?:rp\.?\s*|idr\s*)(\d{1,3}(?:[.,]\d{3})+|\d{3,9})(?:[.,]00)?\b""",
            RegexOption.IGNORE_CASE
        )
        private val txIdRegex = Regex(
            """(?:transaksi|trx|ref|referensi|invoice)\s*[:#]?\s*(\d{8,24})""",
            RegexOption.IGNORE_CASE
        )
        private val strongIncomingRegex = Regex(
            """\b(diterima|uang\s+masuk|dana\s+masuk|pembayaran\s+masuk|saldo\s+masuk|kredit\s+masuk|qris\s+masuk|payment\s+received|received)\b""",
            RegexOption.IGNORE_CASE
        )
        private val genericSuccessRegex = Regex(
            """\b(pembayaran\s+berhasil|transaksi\s+berhasil|berhasil\s+dibayarkan)\b""",
            RegexOption.IGNORE_CASE
        )
        private val hardNoiseRegex = Regex(
            """\b(cashback|gratis\s+ongkir|voucher|kupon|spaylater|dibatalkan|gagal\s+diterima|ditolak|kedaluwarsa|kadaluwarsa|menunggu\s+pembayaran|koin\s+shopee)\b""",
            RegexOption.IGNORE_CASE
        )
        private val outgoingNoiseRegex = Regex(
            """\b(promo|diskon|tagihan|cicilan|bayar\s+ke|transfer\s+ke|mengirim|dikirim|pembayaran\s+ke|berhasil\s+dibayar|tarik\s+dana|withdrawal|top\s*up\s+berhasil)\b""",
            RegexOption.IGNORE_CASE
        )

        private val recentKeys = LinkedHashMap<String, Long>(128)
        @Volatile private var dedupLoaded = false
        @Volatile private var tts: TextToSpeech? = null
        @Volatile private var ttsReady = false

        fun isPaymentPackage(pkgRaw: String): Boolean {
            val pkg = pkgRaw.lowercase(Locale.ROOT)
            if (pkg in allowedPackages) return true
            return pkg.contains("shopeepay") ||
                pkg.contains("airpay") ||
                pkg.contains("gopaymerchant") ||
                pkg.contains("dana.business") ||
                pkg.contains("qris")
        }

        fun extractAmountRp(text: String): Int? {
            val m = amountRegex.find(text.replace('\u00A0', ' ')) ?: return null
            val raw = m.groupValues[1].replace(".", "").replace(",", "")
            val n = raw.toIntOrNull() ?: return null
            return if (n in 100..100_000_000) n else null
        }

        fun extractTxId(text: String): String? {
            val m = txIdRegex.find(text) ?: return null
            return m.groupValues[1].takeIf { it.length >= 8 }
        }

        fun isIncomingPayment(combined: String): Boolean {
            if (combined.isBlank()) return false
            if (hardNoiseRegex.containsMatchIn(combined)) return false
            if (strongIncomingRegex.containsMatchIn(combined)) return true
            if (genericSuccessRegex.containsMatchIn(combined) && !outgoingNoiseRegex.containsMatchIn(combined)) return true
            return false
        }

        fun migrateApiBase(ctx: Context): String {
            val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            var apiBase = (prefs.getString("api_base", "") ?: "").trim().trimEnd('/')
            if (apiBase.isEmpty() || apiBase.contains(OLD_DEAD_HOST)) {
                apiBase = DEFAULT_API_BASE
                prefs.edit().putString("api_base", apiBase).apply()
            }
            return apiBase
        }

        private fun loadDedupIfNeeded(ctx: Context) {
            if (dedupLoaded) return
            synchronized(recentKeys) {
                if (dedupLoaded) return
                val raw = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_DEDUP, "[]") ?: "[]"
                val now = System.currentTimeMillis()
                runCatching {
                    val arr = JSONArray(raw)
                    for (i in 0 until arr.length()) {
                        val o = arr.optJSONObject(i) ?: continue
                        val k = o.optString("k", "")
                        val ts = o.optLong("t", 0L)
                        if (k.isNotEmpty() && now - ts < TX_TTL_MS) recentKeys[k] = ts
                    }
                }
                dedupLoaded = true
            }
        }

        private fun claimDedup(ctx: Context, key: String, ttlMs: Long): Boolean {
            loadDedupIfNeeded(ctx)
            val now = System.currentTimeMillis()
            synchronized(recentKeys) {
                val prev = recentKeys[key]
                if (prev != null && now - prev < ttlMs) return false
                recentKeys[key] = now
                val it = recentKeys.entries.iterator()
                while (it.hasNext()) {
                    val entry = it.next()
                    if (recentKeys.size > MAX_DEDUP || (now - entry.value) > TX_TTL_MS) {
                        it.remove()
                    } else {
                        break
                    }
                }
                val out = JSONArray()
                for ((k, t) in recentKeys) {
                    if (now - t < TX_TTL_MS) out.put(JSONObject().put("k", k).put("t", t))
                }
                ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_DEDUP, out.toString())
                    .apply()
                return true
            }
        }

        fun appendLog(ctx: Context, pkg: String, status: String, detail: String) {
            runCatching {
                val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val arr = runCatching { JSONArray(prefs.getString(KEY_LOG, "[]") ?: "[]") }.getOrElse { JSONArray() }
                val ts = SimpleDateFormat("HH:mm:ss", Locale("id", "ID")).format(Date())
                val entry = JSONObject()
                    .put("ts", ts)
                    .put("pkg", pkg.take(40))
                    .put("status", status.take(36))
                    .put("detail", detail.take(120))
                val next = JSONArray()
                next.put(entry)
                for (i in 0 until minOf(arr.length(), MAX_LOG - 1)) {
                    next.put(arr.get(i))
                }
                prefs.edit().putString(KEY_LOG, next.toString()).apply()
            }
        }

        fun readLogSummary(ctx: Context): String {
            val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val arr = runCatching { JSONArray(prefs.getString(KEY_LOG, "[]") ?: "[]") }.getOrElse { JSONArray() }
            if (arr.length() == 0) return "Belum ada notifikasi pembayaran yang tertangkap."
            val sb = StringBuilder()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                sb.append("[${o.optString("ts")}] ${o.optString("status")} · ${o.optString("pkg")}\n")
                sb.append("  ${o.optString("detail")}\n")
            }
            return sb.toString().trim()
        }

        fun speakAmount(ctx: Context, amount: Int) {
            val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean("tts_enabled", true)) return
            val formatted = NumberFormat.getIntegerInstance(Locale("id", "ID")).format(amount)
            val phrase = "Pembayaran QRIS sebesar $formatted rupiah diterima"
            runCatching {
                val appCtx = ctx.applicationContext
                if (tts == null) {
                    tts = TextToSpeech(appCtx) { st ->
                        if (st == TextToSpeech.SUCCESS) {
                            val langRes = tts?.setLanguage(Locale("id", "ID"))
                            ttsReady = langRes != TextToSpeech.LANG_MISSING_DATA && langRes != TextToSpeech.LANG_NOT_SUPPORTED
                            if (ttsReady) {
                                tts?.speak(phrase, TextToSpeech.QUEUE_ADD, null, "qris_${System.currentTimeMillis()}")
                            }
                        }
                    }
                } else if (ttsReady) {
                    tts?.speak(phrase, TextToSpeech.QUEUE_ADD, null, "qris_${System.currentTimeMillis()}")
                }
            }
        }

        fun postWebhook(
            ctx: Context,
            pkg: String,
            title: String,
            text: String,
            externalTxId: String?,
            amount: Int,
            notifId: Int,
            postTime: Long
        ): Pair<Int, String> {
            val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val apiBase = migrateApiBase(ctx)
            val secret = (prefs.getString("webhook_secret", "") ?: "").trim()
            if (secret.isEmpty()) {
                appendLog(ctx, pkg, "NO_SECRET", "Rp$amount — isi Webhook Secret di Atur")
                return 0 to "Webhook Secret belum diisi di menu Atur."
            }
            val payload = JSONObject()
                .put("package_name", pkg)
                .put("title", title.take(200))
                .put("text", text.take(400))
                .put("amount_hint", amount)
                .put("external_tx_id", externalTxId ?: JSONObject.NULL)
                .put("notif_id", notifId)
                .put("post_time", postTime)
                .toString()

            var lastCode = 0
            var lastMsg = "network_error"
            for (attempt in 0..1) {
                var conn: HttpURLConnection? = null
                try {
                    conn = (URL("$apiBase/api/public/qris-webhook").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 6000
                        readTimeout = 6000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("X-Webhook-Secret", secret)
                    }
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
                    lastCode = conn.responseCode
                    val stream = if (lastCode in 200..299) conn.inputStream else conn.errorStream
                    val body = runCatching { stream?.bufferedReader()?.readText() ?: "" }.getOrDefault("")
                    lastMsg = body.take(180)
                    conn.disconnect()
                    if (lastCode in 200..499) break
                } catch (e: Exception) {
                    lastMsg = e.message ?: "error"
                    runCatching { conn?.disconnect() }
                }
                if (attempt == 0) runCatching { Thread.sleep(2000L) }
            }
            val tag = when {
                lastCode in 200..299 -> {
                    val o = runCatching { JSONObject(lastMsg) }.getOrNull()
                    when {
                        o?.optBoolean("auto_approved") == true -> "OK AUTO-ACC"
                        o?.optBoolean("deduplicated") == true -> "OK DUP"
                        o?.optBoolean("ambiguous") == true -> "WARN AMBIGU"
                        o?.optBoolean("matched") == true -> "OK COCOK"
                        else -> "OK $lastCode"
                    }
                }
                lastCode == 401 -> "ERR 401 SECRET"
                else -> "ERR $lastCode"
            }
            appendLog(ctx, pkg, tag, "Rp$amount${if (externalTxId != null) " #$externalTxId" else ""} · $lastMsg")
            return lastCode to lastMsg
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        loadDedupIfNeeded(applicationContext)
        appendLog(applicationContext, "system", "READY", "Listener aktif & siap baca QRIS")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName?.lowercase(Locale.ROOT) ?: return
        if (!isPaymentPackage(pkg)) return

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean("notif_enabled", false)) return

        val notif = sbn.notification ?: return
        // Skip Android group summary banners ("3 pesan baru") when many notifications arrive at once.
        if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

        val extras: Bundle = notif.extras ?: return
        val title = sequenceOf(
            extras.getCharSequence(Notification.EXTRA_TITLE_BIG)?.toString(),
            extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        ).firstOrNull { !it.isNullOrBlank() }?.trim() ?: ""

        val mainText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim() ?: ""
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim() ?: ""
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim() ?: ""
        val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            ?.mapNotNull { it?.toString()?.trim()?.takeIf { s -> s.isNotEmpty() } }
            ?: emptyList()

        // If an app bundles multiple payments inside EXTRA_TEXT_LINES, inspect each line separately.
        val candidates = mutableListOf<Pair<String, String>>()
        val primaryBody = if (bigText.length >= mainText.length) bigText else mainText
        if (title.isNotEmpty() || primaryBody.isNotEmpty()) {
            val fullBody = listOf(primaryBody, if (subText.isNotEmpty() && !primaryBody.contains(subText)) subText else "")
                .filter { it.isNotEmpty() }
                .joinToString(" ")
            candidates.add(title to fullBody)
        }
        for (ln in lines) {
            if (ln != primaryBody) candidates.add(title to ln)
        }

        val notifId = sbn.id
        val postTime = sbn.postTime

        for ((cTitle, cBody) in candidates) {
            val combined = "$cTitle $cBody".trim()
            if (!isIncomingPayment(combined)) continue
            val amount = extractAmountRp(combined) ?: continue
            val extTxId = extractTxId(combined)

            val dedupKey = if (extTxId != null) {
                "tx:$pkg:$extTxId"
            } else {
                "n:$pkg:$notifId:$postTime:$amount"
            }
            val ttl = if (extTxId != null) TX_TTL_MS else FALLBACK_TTL_MS
            if (!claimDedup(applicationContext, dedupKey, ttl)) continue

            speakAmount(applicationContext, amount)
            pool.execute {
                postWebhook(applicationContext, pkg, cTitle, cBody, extTxId, amount, notifId, postTime)
            }
        }
    }

    override fun onDestroy() {
        runCatching { pool.shutdownNow() }
        super.onDestroy()
    }
}

package id.warnet.tvagent

import android.content.SharedPreferences
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

object TvRemoteConfig {
    const val DEFAULT_SERVER_URL = "https://premiumgaming.vercel.app"
    const val DEFAULT_API_BASE = "https://nnnsffafzfjgmzjimzul.supabase.co/functions/v1/member-api"
    const val CONFIG_PATH = "/tv-config.json"
    const val LEGACY_SUPA_HOST = "dgmltfhweiisxadmvhpm.supabase.co"
    const val NEW_SUPA_HOST = "nnnsffafzfjgmzjimzul.supabase.co"
    const val DEFAULT_REALTIME_TOPIC = "realtime:arena-pings"
    const val DEFAULT_REALTIME_APIKEY = "sb_publishable_ueUViHYBOfJzjXu8YFhMkg_PqabLYn5"

    private const val DEFAULT_POLL_ACTIVE_MS = 60_000L
    private const val DEFAULT_POLL_ACTIVE_WS_MS = 180_000L
    private const val DEFAULT_POLL_IDLE_BRIDGE_MS = 300_000L
    private const val DEFAULT_BACKOFF_MIN_MS = 60_000L
    private const val DEFAULT_BACKOFF_MAX_MS = 600_000L
    private const val DEFAULT_BRIDGE_FRESH_MS = 120_000L
    private const val DEFAULT_CONFIG_FETCH_MS = 1_800_000L
    private const val DEFAULT_IDLE_SLEEP_MS = 60_000L
    private const val ERROR_RETRY_CONFIG_MS = 300_000L
    private const val MAX_BODY_BYTES = 16 * 1024

    private const val KEY_SERVER_URL = "server_url"
    private const val KEY_API_BASE = "api_base"
    private const val KEY_ARENA_API_BASE = "rc_arena_api_base"
    private const val KEY_CONFIG_URL = "rc_config_url"
    private const val KEY_LAST_FETCH_AT = "rc_last_fetch_at"
    private const val KEY_LAST_OK_AT = "rc_last_ok_at"
    private const val KEY_REVISION = "rc_revision"
    private const val KEY_POLL_ACTIVE_MS = "rc_poll_active_ms"
    private const val KEY_POLL_ACTIVE_WS_MS = "rc_poll_active_ws_ms"
    private const val KEY_POLL_IDLE_BRIDGE_MS = "rc_poll_idle_bridge_ms"
    private const val KEY_REALTIME_ENABLED = "rc_realtime_enabled"
    private const val KEY_REALTIME_TOPIC = "rc_realtime_topic"
    private const val KEY_REALTIME_APIKEY = "rc_realtime_apikey"
    private const val KEY_BACKOFF_MIN_MS = "rc_backoff_min_ms"
    private const val KEY_BACKOFF_MAX_MS = "rc_backoff_max_ms"
    private const val KEY_BRIDGE_FRESH_MS = "rc_bridge_fresh_ms"
    private const val KEY_CONFIG_FETCH_MS = "rc_config_fetch_ms"
    private const val KEY_IDLE_SLEEP_MS = "rc_idle_sleep_ms"
    private const val KEY_SLEEP_ON_EXPIRE = "sleep_on_expire"

    data class RefreshResult(
        val fetched: Boolean = false,
        val applied: Boolean = false,
        val apiBaseChanged: Boolean = false,
        val serverUrlChanged: Boolean = false
    )

    fun serverUrl(prefs: SharedPreferences): String {
        val raw = prefs.getString(KEY_SERVER_URL, "") ?: ""
        return validateHttpsUrl(raw) ?: DEFAULT_SERVER_URL
    }

    fun apiBase(prefs: SharedPreferences): String {
        val raw = prefs.getString(KEY_API_BASE, "") ?: ""
        if (raw.contains(LEGACY_SUPA_HOST)) {
            val migrated = raw.replace(LEGACY_SUPA_HOST, NEW_SUPA_HOST).trimEnd('/')
            prefs.edit().putString(KEY_API_BASE, migrated).apply()
            return validateHttpsUrl(migrated) ?: DEFAULT_API_BASE
        }
        return validateHttpsUrl(raw) ?: DEFAULT_API_BASE
    }

    fun arenaApiBase(prefs: SharedPreferences): String {
        val explicit = validateHttpsUrl(prefs.getString(KEY_ARENA_API_BASE, "") ?: "")
        if (explicit != null && !explicit.contains(LEGACY_SUPA_HOST)) return explicit
        val base = apiBase(prefs)
        return base.replace("/functions/v1/member-api", "/functions/v1/arena-api")
    }

    fun idleSleepMs(prefs: SharedPreferences): Long {
        val v = prefs.getLong(KEY_IDLE_SLEEP_MS, DEFAULT_IDLE_SLEEP_MS)
        return if (v <= 0L) 0L else v.coerceIn(15_000L, 3_600_000L)
    }

    fun sleepOnExpire(prefs: SharedPreferences): Boolean =
        prefs.getBoolean(KEY_SLEEP_ON_EXPIRE, true)

    fun pollActiveMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_POLL_ACTIVE_MS, DEFAULT_POLL_ACTIVE_MS).coerceIn(30_000L, 600_000L)

    fun pollActiveWsMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_POLL_ACTIVE_WS_MS, DEFAULT_POLL_ACTIVE_WS_MS).coerceIn(60_000L, 600_000L)

    fun realtimeEnabled(prefs: SharedPreferences): Boolean =
        prefs.getBoolean(KEY_REALTIME_ENABLED, true)

    fun realtimeTopic(prefs: SharedPreferences): String =
        (prefs.getString(KEY_REALTIME_TOPIC, DEFAULT_REALTIME_TOPIC) ?: DEFAULT_REALTIME_TOPIC).trim().ifEmpty { DEFAULT_REALTIME_TOPIC }

    fun realtimeApiKey(prefs: SharedPreferences): String =
        (prefs.getString(KEY_REALTIME_APIKEY, DEFAULT_REALTIME_APIKEY) ?: DEFAULT_REALTIME_APIKEY).trim().ifEmpty { DEFAULT_REALTIME_APIKEY }

    fun pollIdleBridgeMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_POLL_IDLE_BRIDGE_MS, DEFAULT_POLL_IDLE_BRIDGE_MS).coerceIn(60_000L, 1_800_000L)

    fun backoffMinMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_BACKOFF_MIN_MS, DEFAULT_BACKOFF_MIN_MS).coerceIn(30_000L, 600_000L)

    fun backoffMaxMs(prefs: SharedPreferences): Long {
        val min = backoffMinMs(prefs)
        return prefs.getLong(KEY_BACKOFF_MAX_MS, DEFAULT_BACKOFF_MAX_MS).coerceIn(min, 3_600_000L)
    }

    fun bridgeFreshMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_BRIDGE_FRESH_MS, DEFAULT_BRIDGE_FRESH_MS).coerceIn(30_000L, 600_000L)

    fun configFetchMs(prefs: SharedPreferences): Long =
        prefs.getLong(KEY_CONFIG_FETCH_MS, DEFAULT_CONFIG_FETCH_MS).coerceIn(300_000L, 86_400_000L)

    fun refreshIfDue(prefs: SharedPreferences, forceOnError: Boolean): RefreshResult {
        val now = System.currentTimeMillis()
        val lastFetch = prefs.getLong(KEY_LAST_FETCH_AT, 0L)
        val minWait = if (forceOnError) ERROR_RETRY_CONFIG_MS else configFetchMs(prefs)
        if (lastFetch > 0L && (now - lastFetch) < minWait) {
            return RefreshResult()
        }
        prefs.edit().putLong(KEY_LAST_FETCH_AT, now).apply()

        val primaryUrl = resolveConfigUrl(prefs)
        val fallbackUrl = DEFAULT_SERVER_URL + CONFIG_PATH
        var body = fetchText(primaryUrl)
        if (body == null && primaryUrl != fallbackUrl) {
            body = fetchText(fallbackUrl)
        }
        if (body == null) return RefreshResult(fetched = true)

        return applyJson(prefs, body, now)
    }

    private fun resolveConfigUrl(prefs: SharedPreferences): String {
        val explicit = prefs.getString(KEY_CONFIG_URL, "") ?: ""
        validateHttpsUrl(explicit)?.let { return it }
        return serverUrl(prefs) + CONFIG_PATH
    }

    private fun fetchText(urlStr: String): String? {
        var conn: HttpURLConnection? = null
        return try {
            val http = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 5000
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
            }
            conn = http
            if (http.responseCode != 200) return null
            readLimitedUtf8(http)
        } catch (_: Exception) {
            null
        } finally {
            runCatching { conn?.disconnect() }
        }
    }

    private fun readLimitedUtf8(conn: HttpURLConnection): String? {
        return conn.inputStream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(2048)
            var total = 0
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > MAX_BODY_BYTES) return null
                out.write(buf, 0, n)
            }
            out.toString("UTF-8")
        }
    }

    private fun applyJson(prefs: SharedPreferences, rawJson: String, now: Long): RefreshResult {
        return try {
            val obj = JSONObject(rawJson)
            if (obj.optInt("schema_version", 0) != 1) {
                return RefreshResult(fetched = true)
            }

            val oldApi = apiBase(prefs)
            val oldServer = serverUrl(prefs)
            val editor = prefs.edit().putLong(KEY_LAST_OK_AT, now)
            var apiChanged = false
            var serverChanged = false

            if (obj.has("revision")) {
                val rev = obj.optLong("revision", -1L)
                if (rev >= 0L) editor.putLong(KEY_REVISION, rev)
            }
            if (obj.has("api_base")) {
                val candidate = validateHttpsUrl(obj.optString("api_base", ""))
                if (candidate != null) {
                    editor.putString(KEY_API_BASE, candidate)
                    apiChanged = candidate != oldApi
                }
            }
            if (obj.has("arena_api_base")) {
                val candidate = validateHttpsUrl(obj.optString("arena_api_base", ""))
                if (candidate != null) {
                    editor.putString(KEY_ARENA_API_BASE, candidate)
                }
            }
            if (obj.has("idle_sleep_ms")) {
                val rawIdle = obj.optLong("idle_sleep_ms", DEFAULT_IDLE_SLEEP_MS)
                editor.putLong(KEY_IDLE_SLEEP_MS, if (rawIdle <= 0L) 0L else rawIdle.coerceIn(15_000L, 3_600_000L))
            }
            if (obj.has("server_url")) {
                val candidate = validateHttpsUrl(obj.optString("server_url", ""))
                if (candidate != null) {
                    editor.putString(KEY_SERVER_URL, candidate)
                    serverChanged = candidate != oldServer
                }
            }
            if (obj.has("poll_active_ms")) {
                val v = obj.optLong("poll_active_ms", DEFAULT_POLL_ACTIVE_MS).coerceIn(30_000L, 600_000L)
                editor.putLong(KEY_POLL_ACTIVE_MS, v)
            }
            if (obj.has("poll_active_ws_ms")) {
                val v = obj.optLong("poll_active_ws_ms", DEFAULT_POLL_ACTIVE_WS_MS).coerceIn(60_000L, 600_000L)
                editor.putLong(KEY_POLL_ACTIVE_WS_MS, v)
            }
            if (obj.has("realtime_enabled")) {
                editor.putBoolean(KEY_REALTIME_ENABLED, obj.optBoolean("realtime_enabled", true))
            }
            if (obj.has("realtime_topic")) {
                val t = obj.optString("realtime_topic", "").trim()
                if (t.matches(Regex("^realtime:[a-zA-Z0-9_:-]{1,64}$"))) {
                    editor.putString(KEY_REALTIME_TOPIC, t)
                }
            }
            if (obj.has("realtime_apikey")) {
                val k = obj.optString("realtime_apikey", "").trim()
                if (k.length in 16..512 && !k.any { it.isWhitespace() }) {
                    editor.putString(KEY_REALTIME_APIKEY, k)
                }
            }
            if (obj.has("poll_idle_bridge_ms")) {
                val v = obj.optLong("poll_idle_bridge_ms", DEFAULT_POLL_IDLE_BRIDGE_MS).coerceIn(60_000L, 1_800_000L)
                editor.putLong(KEY_POLL_IDLE_BRIDGE_MS, v)
            }
            val nextBackoffMin = if (obj.has("backoff_min_ms")) {
                obj.optLong("backoff_min_ms", DEFAULT_BACKOFF_MIN_MS).coerceIn(30_000L, 600_000L).also {
                    editor.putLong(KEY_BACKOFF_MIN_MS, it)
                }
            } else {
                backoffMinMs(prefs)
            }
            if (obj.has("backoff_max_ms")) {
                val v = obj.optLong("backoff_max_ms", DEFAULT_BACKOFF_MAX_MS).coerceIn(nextBackoffMin, 3_600_000L)
                editor.putLong(KEY_BACKOFF_MAX_MS, v)
            }
            if (obj.has("bridge_fresh_ms")) {
                val v = obj.optLong("bridge_fresh_ms", DEFAULT_BRIDGE_FRESH_MS).coerceIn(30_000L, 600_000L)
                editor.putLong(KEY_BRIDGE_FRESH_MS, v)
            }
            if (obj.has("config_fetch_ms")) {
                val v = obj.optLong("config_fetch_ms", DEFAULT_CONFIG_FETCH_MS).coerceIn(300_000L, 86_400_000L)
                editor.putLong(KEY_CONFIG_FETCH_MS, v)
            }
            if (obj.has("sleep_on_expire")) {
                editor.putBoolean(KEY_SLEEP_ON_EXPIRE, obj.optBoolean("sleep_on_expire", true))
            }

            editor.apply()
            RefreshResult(
                fetched = true,
                applied = true,
                apiBaseChanged = apiChanged,
                serverUrlChanged = serverChanged
            )
        } catch (_: Exception) {
            RefreshResult(fetched = true)
        }
    }

    fun validateHttpsUrl(raw: String): String? {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
        return try {
            val uri = URI(trimmed)
            if (!uri.scheme.equals("https", ignoreCase = true)) return null
            if (uri.host.isNullOrBlank()) return null
            if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
            trimmed
        } catch (_: Exception) {
            null
        }
    }
}

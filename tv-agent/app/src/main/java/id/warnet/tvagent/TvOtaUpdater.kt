package id.warnet.tvagent

import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Self-updating OTA installer for Premium Gaming TV Agent.
 * - Strict HTTPS host allowlist (GitHub Releases & Vercel) + optional SHA-256 verification.
 * - Calls TvSessionState.markUpdatePending before commit so active play timers pause & resume cleanly.
 * - Silent install when Device Owner (or privileged); system confirmation intent fallback otherwise.
 * - NOTE: Android requires the downloaded APK's signing certificate to match the currently installed APK.
 */
object TvOtaUpdater {
    const val ACTION_OTA_STATUS = "id.warnet.tvagent.ACTION_OTA_STATUS"
    const val EXTRA_COMMAND_ID = "ota_cmd_id"
    const val EXTRA_ARENA_BASE = "ota_arena_base"
    const val EXTRA_TV_TOKEN = "ota_tv_token"

    const val DEFAULT_OTA_URL =
        "https://github.com/Shiro291/warnet/releases/download/v1.5.0/PremiumGaming-TvAgent-v1.5.0.apk"

    private val ALLOWED_HOSTS = setOf(
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
        "premiumgaming.vercel.app"
    )
    private const val MAX_APK_BYTES = 25 * 1024 * 1024 // 25 MB safety cap
    private const val MIN_APK_BYTES = 100 * 1024       // 100 KB sanity floor
    private const val MAX_REDIRECTS = 5
    private val inFlight = AtomicBoolean(false)

    data class OtaResult(val ok: Boolean, val note: String)

    fun isAllowedUrl(raw: String): Boolean {
        return runCatching {
            val uri = URI(raw.trim())
            if (!uri.scheme.equals("https", ignoreCase = true)) return false
            val host = (uri.host ?: "").lowercase()
            host in ALLOWED_HOSTS
        }.getOrDefault(false)
    }

    fun isDeviceOwner(context: Context): Boolean = runCatching {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        dpm.isDeviceOwnerApp(context.packageName)
    }.getOrDefault(false)

    fun canInstallSilently(context: Context): Boolean = isDeviceOwner(context)

    fun startUpdate(
        context: Context,
        rawUrl: String?,
        expectedSha256: String?,
        commandId: Int,
        arenaBase: String,
        tvToken: String
    ): OtaResult {
        if (!inFlight.compareAndSet(false, true)) {
            return OtaResult(false, "ota_busy")
        }
        var apkFile: File? = null
        try {
            val targetUrl = (rawUrl ?: "").trim().ifEmpty { DEFAULT_OTA_URL }
            if (!isAllowedUrl(targetUrl)) {
                return OtaResult(false, "ota_bad_url")
            }
            val cleanSha = (expectedSha256 ?: "").trim().lowercase()
            if (cleanSha.isNotEmpty() && !cleanSha.matches(Regex("^[a-f0-9]{64}$"))) {
                return OtaResult(false, "ota_bad_sha")
            }

            val otaDir = File(context.cacheDir, "ota").apply { mkdirs() }
            apkFile = File(otaDir, "tv-agent-update.apk")
            if (apkFile.exists()) apkFile.delete()

            val dl = downloadWithRedirects(targetUrl, apkFile)
            if (!dl.first) return OtaResult(false, dl.second)

            val actualSha = sha256Hex(apkFile)
            if (cleanSha.isNotEmpty() && actualSha != cleanSha) {
                return OtaResult(false, "ota_sha_mismatch:${actualSha.take(12)}")
            }

            // Preserve active player countdown & pause across MY_PACKAGE_REPLACED
            val prefs = context.getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
            TvSessionState.markUpdatePending(context, prefs)
            prefs.edit()
                .putInt("ota_pending_cmd_id", commandId)
                .putString("ota_pending_arena_base", arenaBase)
                .putString("ota_pending_tv_token", tvToken)
                .commit()

            val pi = context.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(context.packageName)
                if (Build.VERSION.SDK_INT >= 31) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
            val sessionId = pi.createSession(params)
            pi.openSession(sessionId).use { session ->
                apkFile.inputStream().use { inp ->
                    session.openWrite("tv_agent.apk", 0, apkFile.length()).use { out ->
                        inp.copyTo(out, bufferSize = 16 * 1024)
                        session.fsync(out)
                    }
                }
                val cbIntent = Intent(context, OtaStatusReceiver::class.java).apply {
                    action = ACTION_OTA_STATUS
                    putExtra(EXTRA_COMMAND_ID, commandId)
                    putExtra(EXTRA_ARENA_BASE, arenaBase)
                    putExtra(EXTRA_TV_TOKEN, tvToken)
                }
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val sender = PendingIntent.getBroadcast(context, sessionId, cbIntent, flags).intentSender
                session.commit(sender)
            }
            val mode = if (canInstallSilently(context)) "silent" else "prompt"
            return OtaResult(true, "ota_committing:$mode:sha=${actualSha.take(12)}")
        } catch (e: SecurityException) {
            return OtaResult(false, "ota_perm:${e.message?.take(60) ?: "denied"}")
        } catch (e: Exception) {
            return OtaResult(false, "ota_err:${e.javaClass.simpleName}:${e.message?.take(60) ?: ""}")
        } finally {
            runCatching { apkFile?.delete() }
            inFlight.set(false)
        }
    }

    private fun downloadWithRedirects(startUrl: String, dest: File): Pair<Boolean, String> {
        var current = startUrl
        repeat(MAX_REDIRECTS + 1) {
            if (!isAllowedUrl(current)) return false to "ota_blocked_redir"
            var conn: HttpURLConnection? = null
            try {
                val http = (URL(current).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout = 45_000
                    instanceFollowRedirects = false
                    setRequestProperty("Accept", "application/vnd.android.package-archive,*/*")
                    setRequestProperty("User-Agent", "ArenaOS-TvAgent-OTA/1.13.0")
                }
                conn = http
                val code = http.responseCode
                if (code in setOf(301, 302, 303, 307, 308)) {
                    val loc = http.getHeaderField("Location") ?: return false to "ota_redir_empty"
                    val resolved = URI(current).resolve(loc).toString()
                    current = resolved
                    return@repeat
                }
                if (code != 200) return false to "ota_http_$code"
                val contentLen = http.contentLengthLong
                if (contentLen > MAX_APK_BYTES) return false to "ota_too_large"
                var total = 0L
                http.inputStream.use { inp ->
                    FileOutputStream(dest).use { out ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = inp.read(buf)
                            if (n < 0) break
                            total += n
                            if (total > MAX_APK_BYTES) return false to "ota_too_large"
                            out.write(buf, 0, n)
                        }
                    }
                }
                if (total < MIN_APK_BYTES) return false to "ota_too_small:$total"
                return true to "ok"
            } finally {
                runCatching { conn?.disconnect() }
            }
        }
        return false to "ota_too_many_redir"
    }

    private fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { inp ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val n = inp.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}

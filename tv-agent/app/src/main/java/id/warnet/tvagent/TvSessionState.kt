package id.warnet.tvagent

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock

object TvSessionState {
    private const val KEY_LAYAR = "ss_layar"
    private const val KEY_REMAINING_SEC = "ss_remaining_sec"
    private const val KEY_SERVER_PAUSED = "ss_server_paused"
    private const val KEY_PAUSED_FOR_UPDATE = "ss_paused_for_update"
    private const val KEY_SAVED_WALL_MS = "ss_saved_wall_ms"
    private const val KEY_SAVED_ELAPSED_MS = "ss_saved_elapsed_ms"
    private const val KEY_SAVED_VERSION_CODE = "ss_saved_version_code"
    private const val KEY_TV_LOCKED = "tv_locked"

    data class Snapshot(
        val layar: String = "siaga",
        val remainingSec: Long = 0L,
        val serverPaused: Boolean = false,
        val pausedForUpdate: Boolean = false,
        val wasUpdated: Boolean = false,
        val didReboot: Boolean = false,
        val hasSavedState: Boolean = false
    )

    @Suppress("DEPRECATION")
    fun appVersionCode(context: Context): Long = runCatching {
        val pi = context.packageManager.getPackageInfo(context.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()
    }.getOrDefault(0L)

    fun saveSync(
        context: Context,
        prefs: SharedPreferences,
        layar: String,
        remainingSec: Long,
        serverPaused: Boolean,
        pausedForUpdate: Boolean
    ) {
        val cleanLayar = layar.ifBlank { "siaga" }
        val cleanSec = remainingSec.coerceAtLeast(0L)
        val tvLocked = cleanLayar != "berjalan"
        prefs.edit()
            .putString(KEY_LAYAR, cleanLayar)
            .putLong(KEY_REMAINING_SEC, cleanSec)
            .putBoolean(KEY_SERVER_PAUSED, serverPaused)
            .putBoolean(KEY_PAUSED_FOR_UPDATE, pausedForUpdate)
            .putBoolean(KEY_TV_LOCKED, tvLocked)
            .putLong(KEY_SAVED_WALL_MS, System.currentTimeMillis())
            .putLong(KEY_SAVED_ELAPSED_MS, SystemClock.elapsedRealtime())
            .putLong(KEY_SAVED_VERSION_CODE, appVersionCode(context))
            .commit()
    }

    fun markUpdatePending(context: Context, prefs: SharedPreferences) {
        val layar = prefs.getString(KEY_LAYAR, "siaga") ?: "siaga"
        val sec = prefs.getLong(KEY_REMAINING_SEC, 0L).coerceAtLeast(0L)
        val shouldPause = layar == "berjalan" && sec > 0L
        prefs.edit()
            .putBoolean(KEY_PAUSED_FOR_UPDATE, shouldPause)
            .putBoolean(KEY_TV_LOCKED, layar != "berjalan")
            .putLong(KEY_SAVED_WALL_MS, System.currentTimeMillis())
            .putLong(KEY_SAVED_ELAPSED_MS, SystemClock.elapsedRealtime())
            .commit()
    }

    fun clearUpdatePauseSync(context: Context, prefs: SharedPreferences) {
        prefs.edit()
            .putBoolean(KEY_PAUSED_FOR_UPDATE, false)
            .putLong(KEY_SAVED_VERSION_CODE, appVersionCode(context))
            .commit()
    }

    fun shouldStayUnlocked(prefs: SharedPreferences): Boolean {
        val layar = prefs.getString(KEY_LAYAR, "") ?: ""
        val sec = prefs.getLong(KEY_REMAINING_SEC, 0L)
        if (layar == "berjalan" && sec > 0L) return true
        if (layar.isNotEmpty()) return false
        return !prefs.getBoolean(KEY_TV_LOCKED, true)
    }

    fun restore(context: Context, prefs: SharedPreferences, afterUpdateExtra: Boolean): Snapshot {
        val hasSaved = prefs.contains(KEY_LAYAR)
        if (!hasSaved) {
            prefs.edit().putLong(KEY_SAVED_VERSION_CODE, appVersionCode(context)).commit()
            return Snapshot()
        }

        val currentVc = appVersionCode(context)
        val savedVc = prefs.getLong(KEY_SAVED_VERSION_CODE, currentVc)
        val wasUpdated = afterUpdateExtra || (currentVc > 0L && savedVc > 0L && currentVc != savedVc)
        val savedLayar = prefs.getString(KEY_LAYAR, "siaga") ?: "siaga"
        var savedSec = prefs.getLong(KEY_REMAINING_SEC, 0L).coerceAtLeast(0L)
        val serverPaused = prefs.getBoolean(KEY_SERVER_PAUSED, false)
        val savedPauseFlag = prefs.getBoolean(KEY_PAUSED_FOR_UPDATE, false)
        val savedWallMs = prefs.getLong(KEY_SAVED_WALL_MS, 0L)
        val savedElapsedMs = prefs.getLong(KEY_SAVED_ELAPSED_MS, 0L)
        val nowElapsed = SystemClock.elapsedRealtime()
        val nowWall = System.currentTimeMillis()
        val didReboot = savedElapsedMs > 0L && nowElapsed < savedElapsedMs

        var effectiveLayar = savedLayar
        val resumePausedForUpdate = (wasUpdated || savedPauseFlag) && savedLayar == "berjalan" && savedSec > 0L

        if (savedLayar == "berjalan" && !serverPaused && !resumePausedForUpdate && didReboot && savedWallMs > 0L) {
            val wallDeltaSec = (nowWall - savedWallMs) / 1000L
            if (wallDeltaSec in 1L..86_400L) {
                savedSec = (savedSec - wallDeltaSec).coerceAtLeast(0L)
                if (savedSec == 0L) effectiveLayar = "habis"
            }
        }

        prefs.edit()
            .putLong(KEY_SAVED_VERSION_CODE, currentVc)
            .putBoolean(KEY_TV_LOCKED, effectiveLayar != "berjalan")
            .putBoolean(KEY_PAUSED_FOR_UPDATE, resumePausedForUpdate)
            .commit()

        return Snapshot(
            layar = effectiveLayar,
            remainingSec = savedSec,
            serverPaused = serverPaused,
            pausedForUpdate = resumePausedForUpdate,
            wasUpdated = wasUpdated,
            didReboot = didReboot,
            hasSavedState = true
        )
    }
}

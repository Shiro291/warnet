package id.warnet.tvagent

import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class AdminReceiver : DeviceAdminReceiver()

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        runCatching {
            context.startForegroundService(Intent(context, TvAgentService::class.java))
        }
        val prefs = context.getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        if (!TvSessionState.shouldStayUnlocked(prefs)) {
            val launch = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { context.startActivity(launch) }
        }
    }
}

class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val prefs = context.getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        TvSessionState.markUpdatePending(context, prefs)
        val stayUnlocked = TvSessionState.shouldStayUnlocked(prefs)
        val pendingCmd = prefs.getInt("ota_pending_cmd_id", 0)
        val pendingBase = prefs.getString("ota_pending_arena_base", "") ?: ""
        val pendingTok = prefs.getString("ota_pending_tv_token", "") ?: ""
        if (pendingCmd > 0 && pendingBase.isNotEmpty() && pendingTok.isNotEmpty()) {
            prefs.edit()
                .remove("ota_pending_cmd_id")
                .remove("ota_pending_arena_base")
                .remove("ota_pending_tv_token")
                .commit()
            val newVc = TvSessionState.appVersionCode(context)
            Thread {
                sendOtaAck(pendingBase, pendingTok, pendingCmd, true, "ota_installed:vc$newVc")
            }.start()
        }
        runCatching {
            context.startForegroundService(
                Intent(context, TvAgentService::class.java)
                    .putExtra(TvAgentService.EXTRA_AFTER_UPDATE, true)
            )
        }
        if (!stayUnlocked) {
            val launch = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            runCatching { context.startActivity(launch) }
        }
    }
}

class OtaStatusReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
        val cmdId = intent.getIntExtra(TvOtaUpdater.EXTRA_COMMAND_ID, 0)
        val arenaBase = intent.getStringExtra(TvOtaUpdater.EXTRA_ARENA_BASE) ?: ""
        val tvTok = intent.getStringExtra(TvOtaUpdater.EXTRA_TV_TOKEN) ?: ""

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { context.startActivity(confirm) }
            }
            return
        }

        if (status == PackageInstaller.STATUS_SUCCESS) {
            // PackageReplacedReceiver will send final ack with new vc number.
            return
        }

        val prefs = context.getSharedPreferences("warnet_tv", Context.MODE_PRIVATE)
        TvSessionState.clearUpdatePauseSync(context, prefs)
        prefs.edit()
            .remove("ota_pending_cmd_id")
            .remove("ota_pending_arena_base")
            .remove("ota_pending_tv_token")
            .commit()
        if (cmdId > 0 && arenaBase.isNotEmpty() && tvTok.isNotEmpty()) {
            val note = "ota_fail:$status:${msg.take(100)}"
            val pending = goAsync()
            Thread {
                try {
                    sendOtaAck(arenaBase, tvTok, cmdId, false, note)
                } finally {
                    pending.finish()
                }
            }.start()
        }
    }
}

internal fun sendOtaAck(arenaBase: String, token: String, commandId: Int, ok: Boolean, note: String) {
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

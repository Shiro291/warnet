package id.warnet.tvagent

import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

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

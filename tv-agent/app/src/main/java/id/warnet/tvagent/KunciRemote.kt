package id.warnet.tvagent

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent

class KunciRemote : AccessibilityService() {
    private val allowedKeys = setOf(
        KeyEvent.KEYCODE_DPAD_UP,
        KeyEvent.KEYCODE_DPAD_DOWN,
        KeyEvent.KEYCODE_DPAD_LEFT,
        KeyEvent.KEYCODE_DPAD_RIGHT,
        KeyEvent.KEYCODE_DPAD_CENTER,
        KeyEvent.KEYCODE_ENTER,
        KeyEvent.KEYCODE_VOLUME_UP,
        KeyEvent.KEYCODE_VOLUME_DOWN,
        KeyEvent.KEYCODE_VOLUME_MUTE
    )

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val locked = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE).getBoolean("tv_locked", true)
        if (!locked) return
        val pkg = event.packageName?.toString() ?: return
        // If user tries to escape to another app/launcher/HDMI/settings while locked, pull lock screen back immediately
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            pkg != packageName &&
            pkg != "com.android.systemui"
        ) {
            val i = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            }
            runCatching { startActivity(i) }
        }
    }

    override fun onInterrupt() {}

    override fun onKeyEvent(event: KeyEvent?): Boolean {
        if (event == null) return false
        val locked = getSharedPreferences("warnet_tv", Context.MODE_PRIVATE).getBoolean("tv_locked", true)
        if (!locked) return false
        // Blocks HOME, BACK, APP_SWITCH, SETTINGS, TV_INPUT, HDMI, MENU, SEARCH, etc.
        return event.keyCode !in allowedKeys
    }
}

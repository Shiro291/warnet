package id.warnet.owner

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.*
import java.security.MessageDigest

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("warnet_owner", Context.MODE_PRIVATE) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requirePinThenLoad()
    }

    private fun sha256(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun requirePinThenLoad() {
        val savedHash = prefs.getString("pin_hash", null)
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = if (savedHash == null) "Buat PIN Keamanan (4-8 angka)" else "Masukkan PIN Keamanan"
        }
        AlertDialog.Builder(this)
            .setTitle("Premium Gaming Owner")
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Masuk") { _, _ ->
                val pin = input.text.toString().trim()
                if (savedHash == null) {
                    if (pin.length < 4) {
                        Toast.makeText(this, "PIN minimal 4 angka", Toast.LENGTH_SHORT).show()
                        requirePinThenLoad()
                    } else {
                        prefs.edit().putString("pin_hash", sha256(pin)).apply()
                        buildMainUi()
                    }
                } else if (sha256(pin) == savedHash) {
                    buildMainUi()
                } else {
                    Toast.makeText(this, "PIN salah", Toast.LENGTH_SHORT).show()
                    requirePinThenLoad()
                }
            }
            .show()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildMainUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#050812"))
        }

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(24, 16, 24, 16)
            setBackgroundColor(Color.parseColor("#0b1124"))
        }
        val title = TextView(this).apply {
            text = "PREMIUM GAMING"
            setTextColor(Color.parseColor("#00d4ff"))
            textSize = 15f
            layoutParams = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)
        }
        val toggle = Switch(this).apply {
            text = "Auto QRIS "
            setTextColor(Color.parseColor("#ff85d8"))
            isChecked = prefs.getBoolean("notif_enabled", false)
            setOnCheckedChangeListener { _, checked ->
                prefs.edit().putBoolean("notif_enabled", checked).apply()
                if (checked) startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }
        val cfgBtn = Button(this).apply {
            text = "⚙"
            setOnClickListener { showConfigDialog() }
        }
        bar.addView(title)
        bar.addView(toggle)
        bar.addView(cfgBtn)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webViewClient = WebViewClient()
        }
        root.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        root.addView(webView, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        setContentView(root)

        val url = prefs.getString("dashboard_url", "") ?: ""
        if (url.isEmpty()) showConfigDialog() else webView.loadUrl(url)
    }

    private fun showConfigDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 10)
        }
        val dashIn = EditText(this).apply {
            hint = "URL Dashboard (Vercel / Tunnel, mis. https://warnet.vercel.app)"
            setText(prefs.getString("dashboard_url", ""))
        }
        val apiIn = EditText(this).apply {
            hint = "URL API Server (mis. https://tunnel.trycloudflare.com)"
            setText(prefs.getString("api_base", ""))
        }
        val secIn = EditText(this).apply {
            hint = "Webhook Secret (dari Tab Operasional -> Order Mandiri)"
            setText(prefs.getString("webhook_secret", ""))
        }
        box.addView(dashIn)
        box.addView(apiIn)
        box.addView(secIn)
        AlertDialog.Builder(this)
            .setTitle("Pengaturan Server & Webhook")
            .setView(box)
            .setPositiveButton("Simpan") { _, _ ->
                val dash = dashIn.text.toString().trim().trimEnd('/')
                val api = apiIn.text.toString().trim().trimEnd('/')
                val sec = secIn.text.toString().trim()
                prefs.edit()
                    .putString("dashboard_url", dash)
                    .putString("api_base", if (api.isNotEmpty()) api else dash)
                    .putString("webhook_secret", sec)
                    .apply()
                if (dash.isNotEmpty()) webView.loadUrl(dash)
            }
            .setNegativeButton("Batal", null)
            .show()
    }
}

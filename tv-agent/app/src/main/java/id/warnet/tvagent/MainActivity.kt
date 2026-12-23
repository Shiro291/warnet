package id.warnet.tvagent

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.Toast

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("warnet_tv", Context.MODE_PRIVATE) }

    private val defaultDash = "https://premiumgaming.vercel.app"
    private val defaultApi = "https://dgmltfhweiisxadmvhpm.supabase.co/functions/v1/portal-api"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            addJavascriptInterface(TvBridge(), "WarnetTvBridge")
            webViewClient = WebViewClient()
        }
        setContentView(webView)
        startForegroundService(Intent(this, TvAgentService::class.java))

        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }

        val url = prefs.getString("server_url", "") ?: ""
        if (url.isEmpty()) {
            prefs.edit().putString("server_url", defaultDash).putString("api_base", defaultApi).apply()
            webView.loadUrl("$defaultDash/tv")
        } else {
            if ((prefs.getString("api_base", "") ?: "").isEmpty()) {
                val inferred = if (url.contains("vercel.app")) defaultApi else url
                prefs.edit().putString("api_base", inferred).apply()
            }
            webView.loadUrl("${url.trimEnd('/')}/tv")
        }
    }

    private fun askServerUrl() {
        val input = EditText(this).apply {
            hint = defaultDash
            setText(defaultDash)
        }
        AlertDialog.Builder(this)
            .setTitle("Alamat Server ArenaOS / TV")
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Simpan") { _, _ ->
                val url = input.text.toString().trim().trimEnd('/')
                if (url.startsWith("http")) {
                    val api = if (url.contains("vercel.app")) defaultApi else url
                    prefs.edit().putString("server_url", url).putString("api_base", api).apply()
                    webView.loadUrl("$url/tv")
                } else {
                    Toast.makeText(this, "Harus diawali http:// atau https://", Toast.LENGTH_SHORT).show()
                    askServerUrl()
                }
            }
            .show()
    }

    inner class TvBridge {
        @JavascriptInterface
        fun setToken(token: String) {
            prefs.edit().putString("tv_token", token.trim()).apply()
        }
    }
}

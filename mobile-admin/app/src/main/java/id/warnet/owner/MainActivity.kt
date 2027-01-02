package id.warnet.owner

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.*
import java.security.MessageDigest

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val prefs by lazy { getSharedPreferences("warnet_owner", Context.MODE_PRIVATE) }
    private var fileUploadCb: ValueCallback<Array<Uri>>? = null

    private val defaultDash = "https://premiumgaming.vercel.app/login"
    private val defaultApi = QrisNotifListener.DEFAULT_API_BASE
    private val fileReqCode = 1001

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if ((prefs.getString("dashboard_url", "") ?: "").isEmpty()) {
            prefs.edit().putString("dashboard_url", defaultDash).apply()
        }
        QrisNotifListener.migrateApiBase(this)
        requirePinThenLoad()
    }

    private fun isNotifListenerGranted(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: return false
        return enabled.contains(packageName)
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
            .setTitle("Premium Gaming Owner v1.6")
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
            setBackgroundColor(Color.parseColor("#09090d"))
        }

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(24, 14, 16, 14)
            setBackgroundColor(Color.parseColor("#111117"))
        }
        val title = TextView(this).apply {
            text = "PREMIUM GAMING"
            setTextColor(Color.parseColor("#0ea5e9"))
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)
        }
        val toggle = Switch(this).apply {
            text = "Auto QRIS "
            setTextColor(Color.parseColor("#f9a8d4"))
            isChecked = prefs.getBoolean("notif_enabled", false)
            setOnCheckedChangeListener { _, checked ->
                prefs.edit().putBoolean("notif_enabled", checked).apply()
                if (checked && !isNotifListenerGranted()) {
                    Toast.makeText(this@MainActivity, "Aktifkan izin 'Premium Gaming QRIS Listener'", Toast.LENGTH_LONG).show()
                    startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                } else if (checked) {
                    Toast.makeText(this@MainActivity, "Listener QRIS aktif (termasuk ShopeePay)", Toast.LENGTH_SHORT).show()
                }
            }
        }
        val reloadBtn = Button(this).apply {
            text = "Muat"
            textSize = 11f
            setOnClickListener { webView.reload() }
        }
        val cfgBtn = Button(this).apply {
            text = "Atur"
            textSize = 11f
            setOnClickListener { showConfigDialog() }
        }
        bar.addView(title)
        bar.addView(toggle)
        bar.addView(reloadBtn)
        bar.addView(cfgBtn)

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#09090d"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webViewClient = WebViewClient()
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    fileUploadCb?.onReceiveValue(null)
                    fileUploadCb = filePathCallback
                    val intent = fileChooserParams?.createIntent() ?: return false
                    return runCatching {
                        startActivityForResult(intent, fileReqCode)
                        true
                    }.getOrElse {
                        fileUploadCb = null
                        false
                    }
                }
            }
        }
        root.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        root.addView(webView, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        setContentView(root)

        val url = prefs.getString("dashboard_url", defaultDash) ?: defaultDash
        webView.loadUrl(if (url.isNotEmpty()) url else defaultDash)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == fileReqCode) {
            val cb = fileUploadCb ?: return
            fileUploadCb = null
            cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }

    private fun showConfigDialog() {
        val scroll = ScrollView(this)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 20, 40, 10)
        }
        val statusTv = TextView(this).apply {
            val granted = isNotifListenerGranted()
            val secSet = !(prefs.getString("webhook_secret", "") ?: "").isBlank()
            text = "Izin Notifikasi: ${if (granted) "AKTIF" else "BELUM AKTIF"}\nWebhook Secret: ${if (secSet) "SUDAH DIISI" else "KOSONG (isi dari Tab Operasional)"}\nAplikasi: ShopeePay (com.beeasy.airpay), Shopee Merchant, GoPay, DANA, OVO, BCA, BRI, Mandiri, BNI"
            setTextColor(if (granted && secSet) Color.parseColor("#86efac") else Color.parseColor("#fde68a"))
            textSize = 12f
            setPadding(0, 0, 0, 14)
        }
        val dashIn = EditText(this).apply {
            hint = "URL Dashboard (default: $defaultDash)"
            setText(prefs.getString("dashboard_url", defaultDash))
        }
        val apiIn = EditText(this).apply {
            hint = "URL API Webhook (default: Supabase ops-api)"
            setText(QrisNotifListener.migrateApiBase(this@MainActivity))
        }
        val secIn = EditText(this).apply {
            hint = "Webhook Secret (dari Tab Operasional -> Order Mandiri)"
            setText(prefs.getString("webhook_secret", ""))
        }
        val ttsChk = CheckBox(this).apply {
            text = "Bacakan nominal QRIS masuk (Suara HP Indonesia)"
            isChecked = prefs.getBoolean("tts_enabled", true)
        }
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 10, 0, 10)
        }
        val permBtn = Button(this).apply {
            text = "Izin Notif"
            textSize = 11f
            setOnClickListener { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        }
        val testBtn = Button(this).apply {
            text = "Tes Baca Rp3.000"
            textSize = 11f
            setOnClickListener {
                val sampleTitle = "Pembayaran sebesar Rp3.000 diterima"
                val sampleBody = "Pembayaran sebesar Rp3.000 telah diterima pada transaksi 106285748172510649."
                val amt = QrisNotifListener.extractAmountRp("$sampleTitle $sampleBody") ?: 3000
                val txId = QrisNotifListener.extractTxId("$sampleTitle $sampleBody")
                QrisNotifListener.speakAmount(this@MainActivity, amt)
                Toast.makeText(this@MainActivity, "Tes kirim Rp3.000 ke webhook...", Toast.LENGTH_SHORT).show()
                Thread {
                    val (code, msg) = QrisNotifListener.postWebhook(
                        this@MainActivity, "com.beeasy.airpay", sampleTitle, sampleBody, txId, amt, 0, System.currentTimeMillis()
                    )
                    runOnUiThread {
                        Toast.makeText(this@MainActivity, "Hasil tes: HTTP $code · ${msg.take(80)}", Toast.LENGTH_LONG).show()
                    }
                }.start()
            }
        }
        val logBtn = Button(this).apply {
            text = "Log"
            textSize = 11f
            setOnClickListener {
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("Log Notif QRIS Terakhir")
                    .setMessage(QrisNotifListener.readLogSummary(this@MainActivity))
                    .setPositiveButton("Tutup", null)
                    .show()
            }
        }
        btnRow.addView(permBtn)
        btnRow.addView(testBtn)
        btnRow.addView(logBtn)

        box.addView(statusTv)
        box.addView(dashIn)
        box.addView(apiIn)
        box.addView(secIn)
        box.addView(ttsChk)
        box.addView(btnRow)
        scroll.addView(box)
        AlertDialog.Builder(this)
            .setTitle("Pengaturan Cloud & Webhook")
            .setView(scroll)
            .setPositiveButton("Simpan") { _, _ ->
                val dash = dashIn.text.toString().trim().trimEnd('/').ifEmpty { defaultDash }
                val api = apiIn.text.toString().trim().trimEnd('/').ifEmpty { defaultApi }
                val sec = secIn.text.toString().trim()
                prefs.edit()
                    .putString("dashboard_url", dash)
                    .putString("api_base", api)
                    .putString("webhook_secret", sec)
                    .putBoolean("tts_enabled", ttsChk.isChecked)
                    .apply()
                webView.loadUrl(dash)
            }
            .setNegativeButton("Batal", null)
            .show()
    }
}

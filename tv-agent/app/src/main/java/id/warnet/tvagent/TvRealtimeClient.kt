package id.warnet.tvagent

import android.util.Base64
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.URI
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * Lightweight pure-JDK TLS WebSocket (RFC 6455) client for Supabase Phoenix Realtime v1.0.0.
 * Zero extra dependencies, zero Edge Function polling while idle.
 * Runs cleanly inside TvAgentService even while HDMI input puts WebView in the background.
 */
class TvRealtimeClient(
    private val onInvalidate: (target: String) -> Unit,
    private val onStateChange: (connected: Boolean) -> Unit
) {
    private val running = AtomicBoolean(false)
    private val connected = AtomicBoolean(false)
    private val msgRef = AtomicInteger(1)
    private val rng = SecureRandom()
    private val sendLock = Any()

    @Volatile private var wsHost = ""
    @Volatile private var wsTopic = "realtime:arena-pings"
    @Volatile private var wsApiKey = ""
    @Volatile private var socket: SSLSocket? = null
    @Volatile private var out: OutputStream? = null
    @Volatile private var readerThread: Thread? = null
    @Volatile private var scheduler: ScheduledExecutorService? = null
    @Volatile private var hbFuture: ScheduledFuture<*>? = null
    @Volatile private var pausedUntilMs = 0L

    fun isConnected(): Boolean = connected.get()

    fun configureAndStart(apiBase: String, topic: String, apiKey: String, enabled: Boolean) {
        if (!enabled || apiKey.isBlank() || topic.isBlank()) {
            stop()
            return
        }
        val host = runCatching { URI(apiBase).host ?: "" }.getOrDefault("")
        if (host.isBlank() || !host.contains(".")) {
            stop()
            return
        }
        val changed = (host != wsHost || topic != wsTopic || apiKey != wsApiKey)
        wsHost = host
        wsTopic = topic
        wsApiKey = apiKey
        if (running.get() && !changed) return
        stop()
        running.set(true)
        scheduler = Executors.newSingleThreadScheduledExecutor()
        val t = Thread({ loop() }, "tv-rt-ws").apply { isDaemon = true }
        readerThread = t
        t.start()
    }

    fun pauseFor(ms: Long) {
        pausedUntilMs = System.currentTimeMillis() + ms.coerceIn(10_000L, 900_000L)
        closeSocket()
    }

    fun onNetworkAvailable() {
        if (!running.get() || connected.get()) return
        if (System.currentTimeMillis() < pausedUntilMs) return
        // Wake backoff sleep immediately when Wi-Fi returns
        readerThread?.interrupt()
    }

    fun stop() {
        running.set(false)
        setConnected(false)
        hbFuture?.cancel(true)
        hbFuture = null
        closeSocket()
        readerThread?.interrupt()
        readerThread = null
        scheduler?.shutdownNow()
        scheduler = null
    }

    private fun setConnected(ok: Boolean) {
        if (connected.getAndSet(ok) != ok) {
            runCatching { onStateChange(ok) }
        }
    }

    private fun closeSocket() {
        synchronized(sendLock) {
            runCatching { out?.close() }
            out = null
            runCatching { socket?.close() }
            socket = null
        }
    }

    private fun loop() {
        var backoffMs = 2_000L
        while (running.get()) {
            val waitPause = pausedUntilMs - System.currentTimeMillis()
            if (waitPause > 0L) {
                sleepInterruptibly(waitPause.coerceAtMost(15_000L))
                continue
            }
            val host = wsHost
            val key = wsApiKey
            val topic = wsTopic
            try {
                val rawSock = SSLSocketFactory.getDefault().createSocket() as SSLSocket
                runCatching {
                    val sslParams = rawSock.sslParameters
                    sslParams.serverNames = listOf(SNIHostName(host))
                    rawSock.sslParameters = sslParams
                }
                rawSock.soTimeout = 70_000
                rawSock.connect(InetSocketAddress(host, 443), 8_000)
                rawSock.startHandshake()
                val input = BufferedInputStream(rawSock.inputStream, 4096)
                val output = rawSock.outputStream
                synchronized(sendLock) {
                    socket = rawSock
                    out = output
                }
                val encodedKey = java.net.URLEncoder.encode(key, "UTF-8")
                if (!performHandshake(host, encodedKey, input, output)) {
                    throw IllegalStateException("ws_handshake_failed")
                }

                backoffMs = 2_000L
                setConnected(true)
                sendJson(
                    JSONObject()
                        .put("topic", topic)
                        .put("event", "phx_join")
                        .put("payload", JSONObject().put("config", JSONObject().put("broadcast", JSONObject().put("self", false))))
                        .put("ref", msgRef.getAndIncrement().toString())
                )
                hbFuture?.cancel(true)
                hbFuture = scheduler?.scheduleAtFixedRate({
                    if (!running.get() || !connected.get()) return@scheduleAtFixedRate
                    runCatching {
                        sendJson(
                            JSONObject()
                                .put("topic", "phoenix")
                                .put("event", "heartbeat")
                                .put("payload", JSONObject())
                                .put("ref", msgRef.getAndIncrement().toString())
                        )
                    }.onFailure { closeSocket() }
                }, 25, 25, TimeUnit.SECONDS)

                readFrames(input)
            } catch (_: Exception) {
                // Handled by reconnect backoff below.
            } finally {
                hbFuture?.cancel(true)
                hbFuture = null
                setConnected(false)
                closeSocket()
            }

            if (!running.get()) break
            val jitter = rng.nextInt(1_200).toLong()
            sleepInterruptibly(backoffMs + jitter)
            backoffMs = (backoffMs * 2L).coerceAtMost(30_000L)
        }
    }

    private fun performHandshake(host: String, encodedApiKey: String, input: InputStream, output: OutputStream): Boolean {
        val nonce = ByteArray(16)
        rng.nextBytes(nonce)
        val wsKey = Base64.encodeToString(nonce, Base64.NO_WRAP)
        val path = "/realtime/v1/websocket?apikey=$encodedApiKey&vsn=1.0.0"
        val req = buildString {
            append("GET ").append(path).append(" HTTP/1.1\r\n")
            append("Host: ").append(host).append("\r\n")
            append("Upgrade: websocket\r\n")
            append("Connection: Upgrade\r\n")
            append("Sec-WebSocket-Key: ").append(wsKey).append("\r\n")
            append("Sec-WebSocket-Version: 13\r\n")
            append("User-Agent: ArenaOS-TvAgent/1.9.0\r\n")
            append("\r\n")
        }
        synchronized(sendLock) {
            output.write(req.toByteArray(Charsets.US_ASCII))
            output.flush()
        }
        val hdr = StringBuilder()
        var tail = 0
        while (hdr.length < 8192) {
            val b = input.read()
            if (b < 0) return false
            hdr.append(b.toChar())
            tail = ((tail shl 8) or (b and 0xFF))
            if (tail == 0x0D0A0D0A) break
        }
        val firstLine = hdr.toString().lineSequence().firstOrNull() ?: return false
        return firstLine.startsWith("HTTP/1.1 101") || firstLine.startsWith("HTTP/1.0 101")
    }

    private fun readFrames(input: InputStream) {
        val frag = ByteArrayOutputStream()
        var fragOpcode = 0
        while (running.get()) {
            val b0 = input.read()
            if (b0 < 0) return
            val b1 = input.read()
            if (b1 < 0) return
            val fin = (b0 and 0x80) != 0
            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var len = (b1 and 0x7F).toLong()
            if (len == 126L) {
                len = ((readByte(input) shl 8) or readByte(input)).toLong()
            } else if (len == 127L) {
                len = 0L
                repeat(8) { len = (len shl 8) or readByte(input).toLong() }
            }
            if (len < 0L || len > 65_536L) throw IllegalStateException("ws_frame_too_large")
            val maskKey = if (masked) readFully(input, 4) else null
            val payload = readFully(input, len.toInt())
            if (maskKey != null) {
                for (i in payload.indices) {
                    payload[i] = (payload[i].toInt() xor maskKey[i % 4].toInt()).toByte()
                }
            }
            when (opcode) {
                0x8 -> return // close
                0x9 -> sendFrame(0xA, payload) // ping -> pong
                0xA -> { /* pong */ }
                0x1 -> {
                    if (fin) {
                        handleText(payload.toString(Charsets.UTF_8))
                    } else {
                        frag.reset()
                        frag.write(payload)
                        fragOpcode = 0x1
                    }
                }
                0x0 -> {
                    if (fragOpcode == 0x1) {
                        if (frag.size() + payload.size > 65_536) throw IllegalStateException("ws_msg_too_large")
                        frag.write(payload)
                        if (fin) {
                            handleText(frag.toString("UTF-8"))
                            frag.reset()
                            fragOpcode = 0
                        }
                    }
                }
            }
        }
    }

    private fun handleText(raw: String) {
        val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return
        if (msg.optString("event") != "broadcast") return
        val outer = msg.optJSONObject("payload") ?: return
        if (outer.optString("event") != "invalidate") return
        val inner = outer.optJSONObject("payload") ?: return
        val target = inner.optString("target", "").trim()
        if (target.isNotEmpty()) {
            runCatching { onInvalidate(target) }
        }
    }

    private fun sendJson(obj: JSONObject) {
        sendFrame(0x1, obj.toString().toByteArray(Charsets.UTF_8))
    }

    private fun sendFrame(opcode: Int, payload: ByteArray) {
        val mask = ByteArray(4)
        rng.nextBytes(mask)
        val header = ByteArrayOutputStream()
        header.write(0x80 or (opcode and 0x0F))
        val len = payload.size
        when {
            len <= 125 -> header.write(0x80 or len)
            len <= 65_535 -> {
                header.write(0x80 or 126)
                header.write((len shr 8) and 0xFF)
                header.write(len and 0xFF)
            }
            else -> throw IllegalStateException("ws_out_too_large")
        }
        header.write(mask)
        val masked = ByteArray(len)
        for (i in 0 until len) {
            masked[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
        }
        synchronized(sendLock) {
            val target = out ?: throw IllegalStateException("ws_closed")
            target.write(header.toByteArray())
            target.write(masked)
            target.flush()
        }
    }

    private fun readByte(input: InputStream): Int {
        val v = input.read()
        if (v < 0) throw EOFException("ws_eof")
        return v
    }

    private fun readFully(input: InputStream, count: Int): ByteArray {
        val buf = ByteArray(count)
        var off = 0
        while (off < count) {
            val n = input.read(buf, off, count - off)
            if (n < 0) throw EOFException("ws_eof")
            off += n
        }
        return buf
    }

    private fun sleepInterruptibly(ms: Long) {
        runCatching { Thread.sleep(ms.coerceAtLeast(100L)) }
    }
}

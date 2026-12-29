package app.casa

import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

/**
 * The Android side of native bridge v1. Frame layout and channel conversation are specified in
 * packages/bridge/src/protocol.ts: `net.tcp`, `net.http` and `net.ws` channels, `storage`, `device.*` (but
 * `fullscreen`) and `net.browse` requests, `lifecycle` and `sensor` events. Messages sent to the app are passed through `redact`
 * (decision §12: credentials travel in clear).
 *
 * Registered with `WebViewCompat.addWebMessageListener`, which exposes it to the allowed origins
 * only. Channel state is touched on the main thread only; socket I/O runs on its own threads.
 */
/**
 * The bridge level this shell has: `BRIDGE_LEVEL` in @tilez/bridge (app-updates AU-5), checked by
 * packages/bridge/test/level.test.ts.
 */
const val BRIDGE_LEVEL = 1

class BridgeHost(
    private val storageRoot: File,
    /** `device.keepAwake`, on the main thread. */
    private val keepAwake: (Boolean) -> Unit,
    /** `device.setBrightness`: 0..1, or null for the system's; on the main thread. */
    private val setBrightness: (Float?) -> Unit,
    /** `device.watchSensor`. */
    private val sensors: DeviceSensors,
    /** `net.browse`, on a thread of its own. */
    private val browser: ServiceBrowser,
    /** `app.*`: the shell's updates of the app (AppUpdates.kt); `app.checkForUpdates` on a thread of its own. */
    private val updates: AppUpdates,
) : WebViewCompat.WebMessageListener {
    /** Frames travel as ArrayBuffers where the WebView supports it, as base64 text otherwise. */
    val binary = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)

    private val main = Handler(Looper.getMainLooper())
    private val channels = HashMap<Int, Channel>()
    private var replyProxy: JavaScriptReplyProxy? = null

    /** One thread for all storage requests, so that they happen in the order they were sent. */
    private val storageWorker: ExecutorService = Executors.newSingleThreadExecutor()
    private val webSockets by lazy {
        OkHttpClient.Builder().connectTimeout(CONNECT_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS).build()
    }

    init {
        // Sensor readings arrive on the main thread, as `send` wants.
        sensors.onReading = { reading -> send(TYPE_EVENT, HOST_EVENT_CHANNEL, reading.toString().toByteArray()) }
    }

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy,
    ) {
        // Origin lock: the listener is registered for the app origin; sub-frames are refused here.
        if (!isMainFrame) {
            Log.w(TAG, "denied a frame from a sub-frame of $sourceOrigin")
            return
        }
        this.replyProxy = replyProxy

        val bytes = when (message.type) {
            WebMessageCompat.TYPE_ARRAY_BUFFER -> message.arrayBuffer
            else -> runCatching { Base64.decode(message.data ?: "", Base64.DEFAULT) }.getOrNull()
        }
        if (bytes == null || bytes.size < HEADER_BYTES) {
            Log.w(TAG, "dropped a malformed frame")
            return
        }
        val header = ByteBuffer.wrap(bytes) // big-endian by default
        val type = header.get().toInt()
        val channelId = header.getInt()
        val length = header.getInt()
        if (length < 0 || length > MAX_PAYLOAD_BYTES || bytes.size != HEADER_BYTES + length) {
            Log.w(TAG, "dropped a frame with a wrong length")
            return
        }
        val payload = bytes.copyOfRange(HEADER_BYTES, bytes.size)

        when (type) {
            TYPE_REQUEST -> request(channelId, payload)
            TYPE_OPEN -> open(channelId, payload)
            TYPE_DATA -> channels[channelId]?.write(payload)
            TYPE_CLOSE -> channels[channelId]?.close()
            else -> Log.w(TAG, "denied frame type $type")
        }
    }

    /**
     * Closes every channel, stops the sensors and gives the brightness back: what the page asked for
     * goes with it. Called when the page (re)loads and when the activity is destroyed. Main thread only.
     */
    fun reset() {
        val open = channels.values.toList()
        channels.clear()
        open.forEach { it.close() }
        sensors.stopAll()
        setBrightness(null)
    }

    /** Tells the app it went to the foreground or the background. Main thread only. */
    fun lifecycle(state: String) {
        send(TYPE_EVENT, HOST_EVENT_CHANNEL, JSONObject().put("type", "lifecycle").put("state", state).toString().toByteArray())
    }

    private fun open(channelId: Int, payload: ByteArray) {
        val request = runCatching { JSONObject(String(payload, Charsets.UTF_8)) }.getOrNull()
        val tcp = request?.takeIf { it.optString("kind") == "tcp" }?.let(::parseTcp)
        val http = request?.takeIf { it.optString("kind") == "http" }?.let(::parseHttp)
        val ws = request?.takeIf { it.optString("kind") == "ws" }?.let(::parseWs)
        when {
            tcp == null && http == null && ws == null -> sendError(channelId, "invalid open request")
            channels.containsKey(channelId) -> sendError(channelId, "channel id in use")
            channels.size >= MAX_CHANNELS -> sendError(channelId, "too many open channels")
            tcp != null -> channels[channelId] = TcpChannel(channelId, tcp.first, tcp.second)
            http != null -> channels[channelId] = HttpChannel(channelId, http)
            ws != null -> channels[channelId] = WsChannel(channelId, ws)
        }
    }

    private fun parseWs(request: JSONObject): Request? = runCatching {
        val url = request.getString("url")
        val headersJson = request.getJSONObject("headers")
        val protocolsJson = request.getJSONArray("protocols")
        val protocols = (0 until protocolsJson.length()).map { protocolsJson.getString(it) }
        val valid = (url.startsWith("ws://", ignoreCase = true) || url.startsWith("wss://", ignoreCase = true)) &&
            protocols.all { TOKEN.matches(it) }
        if (!valid) return@runCatching null
        // OkHttp takes ws: and wss: URLs and upgrades them itself.
        val builder = Request.Builder().url(url)
        headersJson.keys().forEach { builder.header(it, headersJson.getString(it)) }
        if (protocols.isNotEmpty()) builder.header("Sec-WebSocket-Protocol", protocols.joinToString(", "))
        builder.build()
    }.getOrNull()

    /** `storage.*` and `device.*`: answered on the storage thread, sent on the main thread. */
    private fun request(id: Int, payload: ByteArray) {
        val request = runCatching { JSONObject(String(payload, Charsets.UTF_8)) }.getOrNull()
        if (request == null) {
            sendError(id, "invalid request")
            return
        }
        // A browse or a check for updates takes seconds: on a thread of its own, so that storage requests go on meanwhile.
        val run: (Runnable) -> Unit = if (request.optString("op") in setOf("net.browse", "app.checkForUpdates")) { task -> thread(name = "casa-request") { task.run() } } else storageWorker::execute
        run {
            val answer = runCatching { answer(request) }
            main.post {
                answer.fold(
                    onSuccess = { result ->
                        if (result == null) sendError(id, "invalid request")
                        else send(TYPE_RESPONSE, id, result.toString().toByteArray())
                    },
                    onFailure = { sendError(id, it.message ?: "request failed") },
                )
            }
        }
    }

    /** The result of a request, or null when the request is not valid. Storage thread only. */
    private fun answer(request: JSONObject): JSONObject? {
        fun file(path: String): File? =
            if (path.length <= 255 && STORAGE_PATH.matches(path)) File(storageRoot, path) else null

        return when (request.optString("op")) {
            "storage.read" -> {
                val file = file(request.optString("path")) ?: return null
                val data: Any = if (file.isFile) Base64.encodeToString(file.readBytes(), Base64.NO_WRAP) else JSONObject.NULL
                JSONObject().put("data", data)
            }
            "storage.write" -> {
                val file = file(request.optString("path")) ?: return null
                val data = Base64.decode(request.getString("data"), Base64.DEFAULT)
                file.parentFile?.mkdirs()
                // Written beside the file and moved over it, so a reader never sees half a file.
                // The temporary name is not a valid storage path, so `list` never shows it.
                val temporary = File(file.parentFile, "${file.name}~${System.nanoTime()}")
                temporary.writeBytes(data)
                Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
                JSONObject()
            }
            "storage.list" -> {
                val prefix = request.optString("prefix")
                val bare = prefix.removeSuffix("/")
                if (prefix.isNotEmpty() && !(bare.length <= 255 && STORAGE_PATH.matches(bare))) return null
                val paths = storageRoot.walkTopDown()
                    .filter { it.isFile }
                    .map { it.relativeTo(storageRoot).invariantSeparatorsPath }
                    .filter { STORAGE_PATH.matches(it) && it.startsWith(prefix) }
                    .sorted()
                    .toList()
                JSONObject().put("paths", JSONArray(paths))
            }
            "storage.remove" -> {
                val file = file(request.optString("path")) ?: return null
                file.delete()
                JSONObject()
            }
            "device.keepAwake" -> {
                if (!request.has("enabled")) return null
                val enabled = request.getBoolean("enabled")
                main.post { keepAwake(enabled) }
                JSONObject()
            }
            "device.setBrightness" -> {
                if (!request.has("level")) return null
                val level = if (request.isNull("level")) null else request.optDouble("level", Double.NaN)
                if (level != null && level !in 0.0..1.0) return null
                main.post { setBrightness(level?.toFloat()) }
                JSONObject()
            }
            "device.watchSensor" -> {
                val sensor = request.optString("sensor")
                if (sensor !in setOf("proximity", "light") || !request.has("enabled")) return null
                if (sensor !in sensors.available) throw IllegalStateException("this device has no $sensor sensor")
                val enabled = request.getBoolean("enabled")
                main.post { sensors.watch(sensor, enabled) }
                JSONObject()
            }
            "net.browse" -> {
                val type = request.optString("type")
                val timeoutMs = request.optLong("timeoutMs", 0)
                if (!SERVICE_TYPE.matches(type) || timeoutMs !in 1..MAX_BROWSE_MS) return null
                JSONObject().put("services", browser.browse(type, timeoutMs))
            }
            "device.info" -> JSONObject()
                .put("platform", "android")
                .put("osVersion", Build.VERSION.RELEASE)
                .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("brightness", true)
                .put("sensors", JSONArray(sensors.available))
            "app.updateStatus" -> updates.status()
            "app.checkForUpdates" -> {
                if (updates.enabled) updates.check()
                updates.status()
            }
            "app.applyUpdate" -> {
                updates.apply()
                JSONObject()
            }
            "app.ready" -> {
                updates.ready()
                JSONObject()
            }
            "app.setChannel" -> {
                val channel = request.optString("channel")
                if (channel != "test" && channel != "stable") return null
                updates.setChannel(channel)
                updates.status()
            }
            else -> null
        }
    }

    private fun parseTcp(request: JSONObject): Pair<String, Int>? {
        val host = request.optString("host")
        val port = request.optInt("port", 0)
        return if (host.isEmpty() || host.length > 255 || port !in 1..65535) null else host to port
    }

    private class HttpOpen(
        val method: String,
        val url: String,
        val headers: Map<String, String>,
        val body: ByteArray?,
        val timeoutMs: Int,
        val followRedirects: Boolean,
        /** The request's own trust (`tls`), for an https: URL; null: the system's. */
        val trust: DeviceTrust?,
    )

    private fun parseHttp(request: JSONObject): HttpOpen? = runCatching {
        val method = request.getString("method")
        val url = request.getString("url")
        val timeoutMs = request.getInt("timeoutMs")
        val headersJson = request.getJSONObject("headers")
        val headers = headersJson.keys().asSequence().associateWith { headersJson.getString(it) }
        val body = if (request.has("body")) Base64.decode(request.getString("body"), Base64.DEFAULT) else null
        val redirect = if (request.has("redirect")) request.getString("redirect") else null
        val secure = url.startsWith("https://", ignoreCase = true)
        // A `tls` that is not well formed, or on http:, refuses the request rather than being ignored.
        val trust = if (request.has("tls")) DeviceTrust.parse(request.getJSONObject("tls")) else null
        val valid = METHOD.matches(method) &&
            (url.startsWith("http://", ignoreCase = true) || secure) &&
            timeoutMs in 1..MAX_HTTP_TIMEOUT_MS &&
            (redirect == null || redirect == "manual") &&
            (!request.has("tls") || (secure && trust != null))
        if (valid) HttpOpen(method.uppercase(), url, headers, body, timeoutMs, redirect == null, trust) else null
    }.getOrNull()

    private fun sendError(channelId: Int, message: String) {
        send(TYPE_ERROR, channelId, JSONObject().put("message", redact(message)).toString().toByteArray())
    }

    /** Main thread only. */
    private fun send(type: Int, channelId: Int, payload: ByteArray) {
        val proxy = replyProxy ?: return
        val frame = ByteBuffer.allocate(HEADER_BYTES + payload.size)
            .put(type.toByte())
            .putInt(channelId)
            .putInt(payload.size)
            .put(payload)
            .array()
        if (binary) proxy.postMessage(frame) else proxy.postMessage(Base64.encodeToString(frame, Base64.NO_WRAP))
    }

    private interface Channel {
        /** Data from the app. */
        fun write(data: ByteArray)

        /** The app asked to close, or the page is going away. */
        fun close()
    }

    private inner class TcpChannel(private val id: Int, host: String, port: Int) : Channel {
        private val socket = Socket()
        private val writer: ExecutorService = Executors.newSingleThreadExecutor()
        private val finished = AtomicBoolean(false)

        @Volatile
        private var opened = false

        init {
            thread(name = "casa-tcp-$id") { run(host, port) }
        }

        private fun run(host: String, port: Int) {
            try {
                socket.tcpNoDelay = true
                socket.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS)
            } catch (e: Exception) {
                finish(e.message ?: "connection failed")
                return
            }
            opened = true
            main.post { if (channels[id] === this) send(TYPE_RESPONSE, id, ByteArray(0)) }

            var reason: String? = null
            try {
                val input = socket.getInputStream()
                val buffer = ByteArray(READ_BUFFER_BYTES)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    val chunk = buffer.copyOf(count)
                    main.post { if (channels[id] === this) send(TYPE_DATA, id, chunk) }
                }
            } catch (e: Exception) {
                // An exception after our own close() is the expected way out of read().
                if (!finished.get()) reason = e.message ?: "read failed"
            }
            finish(reason)
        }

        /** One `written` event per data frame, sent once the bytes are handed to the OS. */
        override fun write(data: ByteArray) {
            writer.execute {
                try {
                    socket.getOutputStream().apply { write(data); flush() }
                    main.post { if (channels[id] === this) send(TYPE_EVENT, id, WRITTEN) }
                } catch (e: Exception) {
                    finish(e.message ?: "write failed")
                }
            }
        }

        /** Requested by the app: pending writes are flushed first. */
        override fun close() {
            runCatching { writer.execute { finish(null) } }.onFailure { finish(null) }
        }

        private fun finish(reason: String?) {
            if (!finished.compareAndSet(false, true)) return
            runCatching { socket.close() }
            writer.shutdown()
            main.post {
                if (channels[id] !== this) return@post
                channels.remove(id)
                if (opened) send(TYPE_CLOSE, id, redact(reason ?: "").toByteArray())
                else sendError(id, reason ?: "connection failed")
            }
        }
    }

    /**
     * One HTTP request on its own thread. The timeout covers the whole exchange, body included;
     * a close from the app cancels it. Redirects within the same scheme are followed, unless the
     * request says `redirect: "manual"`, and gzip is decoded by `HttpURLConnection` itself.
     */
    private inner class HttpChannel(private val id: Int, private val request: HttpOpen) : Channel {
        private val finished = AtomicBoolean(false)
        private val cancelled = AtomicBoolean(false)
        private val timeout = Runnable { cancel("timed out after ${request.timeoutMs} ms") }

        @Volatile
        private var connection: HttpURLConnection? = null

        @Volatile
        private var reason: String? = null

        @Volatile
        private var headSent = false

        init {
            main.postDelayed(timeout, request.timeoutMs.toLong())
            thread(name = "casa-http-$id") { run() }
        }

        private fun run() {
            try {
                val conn = URL(request.url).openConnection() as HttpURLConnection
                connection = conn
                if (cancelled.get()) throw IllegalStateException(reason ?: "cancelled")
                request.trust?.applyTo(conn as HttpsURLConnection)
                conn.requestMethod = request.method
                conn.instanceFollowRedirects = request.followRedirects
                conn.useCaches = false
                conn.connectTimeout = request.timeoutMs
                conn.readTimeout = request.timeoutMs
                request.headers.forEach { (name, value) -> conn.setRequestProperty(name, value) }
                request.body?.let { body ->
                    conn.doOutput = true
                    conn.setFixedLengthStreamingMode(body.size)
                    conn.outputStream.use { it.write(body) }
                }

                val status = conn.responseCode
                val headers = JSONObject()
                for ((name, values) in conn.headerFields) {
                    if (name != null) headers.put(name.lowercase(), values.joinToString(", "))
                }
                val head = JSONObject().put("status", status).put("headers", headers).toString().toByteArray()
                main.post { if (channels[id] === this) send(TYPE_RESPONSE, id, head) }
                headSent = true

                val input = if (status >= 400) conn.errorStream else conn.inputStream
                input?.use { stream ->
                    val buffer = ByteArray(READ_BUFFER_BYTES)
                    while (true) {
                        val count = stream.read(buffer)
                        if (count < 0) break
                        val chunk = buffer.copyOf(count)
                        main.post { if (channels[id] === this) send(TYPE_DATA, id, chunk) }
                    }
                }
                finish(null)
            } catch (e: Exception) {
                finish(reason ?: e.message ?: "request failed")
            } finally {
                connection?.disconnect()
            }
        }

        /** Requests carry no data from the app after the open. */
        override fun write(data: ByteArray) {
            Log.w(TAG, "data on http channel $id ignored")
        }

        override fun close() = cancel("cancelled")

        private fun cancel(why: String) {
            if (reason == null) reason = why
            if (!cancelled.compareAndSet(false, true)) return
            // disconnect() closes the socket, which is network I/O: never on the main thread.
            thread(name = "casa-http-cancel-$id") { connection?.disconnect() }
        }

        private fun finish(failure: String?) {
            if (!finished.compareAndSet(false, true)) return
            main.removeCallbacks(timeout)
            main.post {
                if (channels[id] !== this) return@post
                channels.remove(id)
                if (headSent) send(TYPE_CLOSE, id, redact(failure ?: "").toByteArray())
                else sendError(id, failure ?: "request failed")
            }
        }
    }

    /**
     * One WebSocket through OkHttp. Each Data frame is one message, its first byte the kind (text or
     * binary). Callbacks come on OkHttp's threads and are handed to the main thread.
     */
    private inner class WsChannel(private val id: Int, request: Request) : Channel {
        private val finished = AtomicBoolean(false)

        @Volatile
        private var opened = false

        @Volatile
        private var peerClose: String? = null

        private val socket: WebSocket = webSockets.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                opened = true
                val head = JSONObject().put("protocol", response.header("Sec-WebSocket-Protocol") ?: "").toString().toByteArray()
                main.post { if (channels[id] === this@WsChannel) send(TYPE_RESPONSE, id, head) }
            }

            override fun onMessage(webSocket: WebSocket, text: String) = deliver(WS_TEXT, text.toByteArray(Charsets.UTF_8))

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = deliver(WS_BINARY, bytes.toByteArray())

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // An empty reason is a clean close (1000, or 1005 when the peer gave no code).
                peerClose = if (code == 1000 || code == 1005) "" else "$code $reason".trim()
                webSocket.close(code, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) =
                finish(peerClose ?: if (code == 1000 || code == 1005) "" else "$code $reason".trim())

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: okhttp3.Response?) =
                finish(t.message ?: "connection failed")
        })

        private fun deliver(kind: Int, body: ByteArray) {
            val payload = ByteArray(body.size + 1)
            payload[0] = kind.toByte()
            body.copyInto(payload, 1)
            main.post { if (channels[id] === this) send(TYPE_DATA, id, payload) }
        }

        /** One message from the app; `written` once OkHttp has queued it, as for a TCP write. */
        override fun write(data: ByteArray) {
            if (data.isEmpty()) return
            val queued = when (data[0].toInt()) {
                WS_TEXT -> socket.send(String(data, 1, data.size - 1, Charsets.UTF_8))
                WS_BINARY -> socket.send(data.toByteString(1, data.size - 1))
                else -> {
                    Log.w(TAG, "ws message of unknown kind on channel $id")
                    return
                }
            }
            if (queued) send(TYPE_EVENT, id, WRITTEN)
        }

        override fun close() {
            socket.close(1000, null)
        }

        private fun finish(reason: String) {
            if (!finished.compareAndSet(false, true)) return
            main.post {
                if (channels[id] !== this) return@post
                channels.remove(id)
                if (opened) send(TYPE_CLOSE, id, redact(reason).toByteArray())
                else sendError(id, reason.ifEmpty { "connection failed" })
            }
        }
    }

    private companion object {
        const val TAG = "CasaBridge"
        const val HEADER_BYTES = 9
        const val MAX_PAYLOAD_BYTES = 16 * 1024 * 1024
        const val MAX_CHANNELS = 64
        const val CONNECT_TIMEOUT_MS = 10_000
        const val READ_BUFFER_BYTES = 64 * 1024
        const val MAX_HTTP_TIMEOUT_MS = 10 * 60_000
        val METHOD = Regex("^[A-Za-z]{1,16}$")

        /** A DNS-SD service type, as packages/bridge/src/protocol.ts (`SERVICE_TYPE_PATTERN`), and the longest look. */
        val SERVICE_TYPE = Regex("""^_[A-Za-z0-9-]{1,63}\._(?:tcp|udp)$""")
        const val MAX_BROWSE_MS = 10_000L

        /** A WebSocket subprotocol: an HTTP token. */
        val TOKEN = Regex("""^[!#$%&'*+.^_`|~0-9A-Za-z-]+$""")

        /** The storage path rule of packages/bridge/src/protocol.ts (`STORAGE_PATH_PATTERN`). */
        val STORAGE_PATH = Regex("""^(?!.*(?:^|/)\.{1,2}(?:/|$))[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$""")

        // The rules of packages/bridge/src/redact.ts, in the same order.
        private val URL_USERINFO = Regex("""([a-z][a-z0-9+.-]*://)[^\s/@]+@""", RegexOption.IGNORE_CASE)
        private val HEADER_VALUE = Regex(
            """\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)(["']?\s*[:=]\s*["']?)(?:(?:basic|bearer|token|digest)\s+)?[^\s"',;]+""",
            RegexOption.IGNORE_CASE,
        )
        private val AUTH_SCHEME = Regex("""\b(basic|bearer|token|digest)\s+[A-Za-z0-9._~+/=-]+""", RegexOption.IGNORE_CASE)
        private val QUERY_SECRET = Regex("""([?&](?:access_token|token|apikey|api_key|key|password|pass|secret|auth)=)[^&\s#"']+""", RegexOption.IGNORE_CASE)

        /** Masks credentials in messages sent to the app (decision §12). */
        fun redact(text: String): String = text
            .replace(URL_USERINFO, "$1***@")
            .replace(HEADER_VALUE, "$1$2***")
            .replace(AUTH_SCHEME, "$1 ***")
            .replace(QUERY_SECRET, "$1***")

        const val HOST_EVENT_CHANNEL = 0
        const val WS_TEXT = 0
        const val WS_BINARY = 1

        const val TYPE_REQUEST = 1
        const val TYPE_RESPONSE = 2
        const val TYPE_OPEN = 3
        const val TYPE_DATA = 4
        const val TYPE_CLOSE = 5
        const val TYPE_ERROR = 6
        const val TYPE_EVENT = 7

        val WRITTEN = "{\"type\":\"written\"}".toByteArray()
    }
}

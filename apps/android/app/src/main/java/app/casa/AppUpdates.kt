package app.casa

import android.content.res.AssetManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.time.Instant
import kotlin.concurrent.thread

/**
 * The Android shell's updates of the app (docs/specs/app-updates.md AU-21 to AU-27), as the Node
 * shells' (@tilez/bridge-node, updates/): the built-in bundle in `assets/www`, and the releases
 * downloaded from tilez-cloud in `filesDir/bundles/<build>/`, out of the bridge's `storage` reach,
 * with `state.json` beside them. A release is checked against the keys below before anything else
 * is read; only the files no kept bundle has are downloaded, each against its size and hash. A
 * pending release becomes active at the next load of the page, on trial until the page says it
 * started (`app.ready`); one that does not, within a minute or in three loads, is gone back from.
 */

/** The public keys of releases (AU-12); the same as @tilez/bridge-node's (release_keys.test.ts). */
val RELEASE_PUBLIC_KEYS: List<String> = listOf("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcmFVqDnpeMNf+8dzEmDLKewHwCv7XLUEBUcSoIDPJC0zLqgZQg9pyLZ1ESwX62C+TQieasgZP5x9j6uBMCZHQg==")
const val DEVELOPMENT_PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEYU+Cx/SmtrIExK5GC0NXB/VNLsIEOoekIoa9KglIOFQi3f/lMn3bqQgwDXpk3Tz79xTAlkRbjWi8c3ADTmvxTA=="

private const val TAG = "CasaUpdates"
private const val MANIFEST = "manifest.json"
private const val MAX_TRIAL_LOADS = 3
private const val TRIAL_MS = 60_000L
private const val FIRST_CHECK_MS = 30_000L
private const val CHECK_MS = 6 * 60 * 60_000L
private const val JITTER_MS = 30 * 60_000L
private val SEGMENT = Regex("^[A-Za-z0-9._-]+$")
private val SHA256 = Regex("^[0-9a-f]{64}$")

/** A release's manifest (AU-10), as apps/app/vite/release_manifest.ts writes it. */
class ReleaseManifest(val build: Int, val version: String, val bridgeLevel: Int, val files: List<Entry>) {
    class Entry(val path: String, val size: Long, val sha256: String)

    companion object {
        /** The manifest in `bytes`, or null when it is not one the shell can serve safely. */
        fun parse(bytes: ByteArray): ReleaseManifest? = runCatching {
            val json = JSONObject(String(bytes, Charsets.UTF_8))
            val build = json.getInt("build")
            val bridgeLevel = json.getInt("bridgeLevel")
            val version = json.getString("version")
            require(json.getInt("format") == 1 && json.getString("entry") == "index.html" && build > 0 && bridgeLevel > 0 && version.isNotEmpty())
            val list = json.getJSONArray("files")
            val files = (0 until list.length()).map { index ->
                val file = list.getJSONObject(index)
                val path = file.getString("path")
                require(path.length <= 200 && path.split('/').all { SEGMENT.matches(it) && it != "." && it != ".." })
                Entry(path, file.getLong("size"), file.getString("sha256").also { require(SHA256.matches(it)) })
            }
            require(files.map { it.path }.toSet().size == files.size && files.any { it.path == "index.html" })
            ReleaseManifest(build, version, bridgeLevel, files)
        }.getOrNull()

        /** Whether `signature` (base64 of a DER ECDSA signature) is one of `keys` over `bytes`. */
        fun isSigned(bytes: ByteArray, signature: String, keys: List<String>): Boolean = keys.any { key ->
            runCatching {
                val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.decode(key, Base64.NO_WRAP)))
                Signature.getInstance("SHA256withECDSA").run {
                    initVerify(publicKey)
                    update(bytes)
                    verify(Base64.decode(signature, Base64.DEFAULT))
                }
            }.getOrDefault(false)
        }
    }
}

private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/**
 * The bundles and the updater. `enabled`: whether this build updates itself (AU-30); `load`, on the
 * main thread, loads the page anew, from whichever bundle `activeDir` then names.
 */
class AppUpdates(
    private val root: File,
    private val assets: AssetManager,
    val enabled: Boolean,
    private val server: String,
    private val keys: List<String>,
    private val load: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private val stateFile = File(root, "state.json")
    private val builtIn = runCatching { ReleaseManifest.parse(assets.open("www/$MANIFEST").readBytes()) }.getOrNull()
    private var state = readState()
    private var served: Int? = null
    private var checking = false
    private val trialTimeout = Runnable {
        if (goBack()) {
            Log.i(TAG, "the release did not start within a minute; back to the one before")
            load()
        }
    }

    private fun readState(): JSONObject = runCatching { JSONObject(stateFile.readText()) }.getOrDefault(JSONObject())

    private fun save() {
        root.mkdirs()
        val temporary = File(root, "state.json~")
        temporary.writeText(state.toString(2))
        temporary.renameTo(stateFile)
    }

    private fun build(key: String): Int? = if (state.has(key)) state.getInt(key) else null

    private fun dirOf(build: Int) = File(root, build.toString())

    /** A downloaded release, if it is there whole and newer than the built-in bundle. */
    private fun downloaded(build: Int?): ReleaseManifest? {
        if (build == null || build <= (builtIn?.build ?: 0)) return null
        val manifest = runCatching { ReleaseManifest.parse(File(dirOf(build), MANIFEST).readBytes()) }.getOrNull()
        return manifest?.takeIf { it.build == build }
    }

    private fun bad(): List<Int> = state.optJSONArray("bad")?.let { array -> (0 until array.length()).map { array.getInt(it) } } ?: listOf()

    /** Deletes the folders no part of the state names: older releases, unfinished downloads. */
    private fun cleanUp() {
        val kept = listOf("active", "previous", "pending").mapNotNull { build(it) }.filter { downloaded(it) != null }.map { it.toString() }.toSet()
        root.listFiles()?.filter { it.name != "state.json" && it.name !in kept }?.forEach { it.deleteRecursively() }
    }

    init {
        // A store update with a newer built-in bundle makes the downloaded ones that are not newer useless.
        synchronized(lock) {
            for (key in listOf("active", "previous", "pending")) {
                if (downloaded(build(key)) == null) state.remove(key)
            }
        }
    }

    /** The folder of the release the page is served from, or null for the built-in bundle. Fixed until the next load. */
    fun activeDir(): File? = synchronized(lock) { served?.let { dirOf(it) } }

    /** Before each load of the page (main thread): a pending release becomes active, on trial. */
    fun beforeLoad() {
        main.removeCallbacks(trialTimeout)
        if (!enabled) return
        synchronized(lock) {
            val pending = downloaded(build("pending"))
            val active = build("active")
            if (pending != null && pending.build > (downloaded(active)?.build ?: builtIn?.build ?: 0) && pending.build !in bad()) {
                if (active != null) state.put("previous", active) else state.remove("previous")
                state.put("active", pending.build).put("trial", pending.build).put("trialLoads", 0).remove("pending")
            }
            if (state.has("trial")) {
                state.put("trialLoads", state.optInt("trialLoads") + 1)
                if (state.getInt("trialLoads") > MAX_TRIAL_LOADS) goBackLocked()
            }
            save()
            cleanUp()
            served = downloaded(build("active"))?.build
            if (state.has("trial")) main.postDelayed(trialTimeout, TRIAL_MS)
        }
    }

    private fun goBackLocked(): Boolean {
        val trial = build("trial") ?: return false
        state.put("bad", JSONArray(bad() + trial))
        val previous = build("previous")
        if (previous != null) state.put("active", previous) else state.remove("active")
        state.remove("previous")
        state.remove("trial")
        state.remove("trialLoads")
        save()
        cleanUp()
        served = downloaded(build("active"))?.build
        return true
    }

    private fun goBack(): Boolean = synchronized(lock) { goBackLocked() }

    /** The page said it started (`app.ready`). */
    fun ready() {
        main.removeCallbacks(trialTimeout)
        synchronized(lock) {
            if (state.has("trial")) {
                state.remove("trial")
                state.remove("trialLoads")
                save()
            }
        }
    }

    /** Loads the pending release now (`app.applyUpdate`). */
    fun apply() {
        val pending = synchronized(lock) { downloaded(build("pending")) }
        if (!enabled || pending == null) throw IllegalStateException("no update is ready")
        Log.i(TAG, "the page asked for release ${pending.build}")
        main.post(load)
    }

    fun setChannel(channel: String) {
        synchronized(lock) {
            state.put("channel", channel)
            save()
        }
        if (enabled) thread(name = "casa-updates") { check() }
    }

    /** What `app.updateStatus` answers (AU-27). */
    fun status(): JSONObject = synchronized(lock) {
        val active = downloaded(served)
        val pending = downloaded(build("pending"))
        JSONObject()
            .put("enabled", enabled)
            .put(
                "active",
                JSONObject()
                    .put("build", active?.build ?: builtIn?.build ?: 0)
                    .put("version", active?.version ?: builtIn?.version ?: "unknown")
                    .put("source", if (active != null) "downloaded" else "built-in"),
            )
            .put("channel", state.optString("channel", "stable"))
            .apply {
                if (pending != null) put("pending", JSONObject().put("build", pending.build).put("version", pending.version))
                if (state.has("lastCheck")) put("lastCheck", state.getString("lastCheck"))
                if (state.has("error")) put("error", state.getString("error"))
                if (state.optBoolean("storeUpdate")) put("storeUpdate", true)
            }
    }

    /** Checks tilez-cloud now, on the calling thread (not the main one), and downloads what it has. */
    fun check() {
        synchronized(lock) {
            if (checking) return
            checking = true
        }
        try {
            run()
        } catch (error: Exception) {
            Log.w(TAG, "the check failed: ${error.message}")
            synchronized(lock) {
                state.put("error", error.message ?: error.javaClass.simpleName)
                save()
            }
        } finally {
            synchronized(lock) { checking = false }
        }
    }

    /** Checks 30 s after the start, then every 6 hours or so. */
    fun scheduleChecks() {
        if (!enabled) return
        fun next(delay: Long) {
            main.postDelayed({
                thread(name = "casa-updates") {
                    check()
                    main.post { next(CHECK_MS + (Math.random() * JITTER_MS).toLong()) }
                }
            }, delay)
        }
        next(FIRST_CHECK_MS)
    }

    private fun get(path: String): ByteArray {
        val connection = URL(URL(server), path).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 60_000
        try {
            if (connection.responseCode != 200) throw IllegalStateException("tilez-cloud answered ${connection.responseCode}")
            return connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    private fun run() {
        val (have, channel) = synchronized(lock) {
            maxOf(downloaded(served)?.build ?: builtIn?.build ?: 0, downloaded(build("pending"))?.build ?: 0) to state.optString("channel", "stable")
        }
        val query = "channel=${URLEncoder.encode(channel, "UTF-8")}&bridgeLevel=$BRIDGE_LEVEL&build=$have&shell=android"
        val answer = JSONObject(String(get("/api/app/latest?$query"), Charsets.UTF_8))
        synchronized(lock) {
            state.put("lastCheck", Instant.now().toString()).put("storeUpdate", answer.optBoolean("storeUpdate")).remove("error")
            save()
        }
        val release = answer.optJSONObject("release") ?: return
        val bytes = Base64.decode(release.getString("manifest"), Base64.DEFAULT)
        val number = release.optInt("build")
        if (!ReleaseManifest.isSigned(bytes, release.getString("signature"), keys)) throw IllegalStateException("release $number is not signed with a key this app takes")
        val manifest = ReleaseManifest.parse(bytes) ?: throw IllegalStateException("release $number: its manifest is not as it should be")
        if (manifest.bridgeLevel > BRIDGE_LEVEL || manifest.build <= have || manifest.build in synchronized(lock) { bad() }) return

        val staging = File(root, "${manifest.build}.partial").apply { deleteRecursively(); mkdirs() }
        var fetched = 0
        for (file in manifest.files) {
            val target = File(staging, file.path).apply { parentFile?.mkdirs() }
            if (copyKept(file.sha256, target)) continue
            val data = get("/api/app/files/${file.sha256}")
            if (data.size.toLong() != file.size || sha256(data) != file.sha256) throw IllegalStateException("release ${manifest.build}: ${file.path} is not the file its manifest names")
            target.writeBytes(data)
            fetched++
        }
        File(staging, MANIFEST).writeBytes(bytes)
        synchronized(lock) {
            dirOf(manifest.build).deleteRecursively()
            staging.renameTo(dirOf(manifest.build))
            state.put("pending", manifest.build)
            save()
            cleanUp()
        }
        Log.i(TAG, "release ${manifest.build} (${manifest.version}) is ready, $fetched of ${manifest.files.size} files downloaded")
    }

    /** Copies a file of this hash from a bundle kept (the active one, the built-in one, the pending one); false when none has it. */
    private fun copyKept(sha256: String, target: File): Boolean {
        val (active, pending) = synchronized(lock) { downloaded(served) to downloaded(build("pending")) }
        for (manifest in listOfNotNull(active, pending)) {
            val entry = manifest.files.firstOrNull { it.sha256 == sha256 } ?: continue
            val source = File(dirOf(manifest.build), entry.path)
            if (source.isFile) {
                source.copyTo(target, overwrite = true)
                return true
            }
        }
        val entry = builtIn?.files?.firstOrNull { it.sha256 == sha256 } ?: return false
        return runCatching { assets.open("www/${entry.path}").use { input -> target.outputStream().use { input.copyTo(it) } } }.isSuccess
    }
}

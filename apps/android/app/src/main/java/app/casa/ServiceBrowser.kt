package app.casa

import android.content.Context
import android.net.nsd.NsdManager
import android.net.wifi.WifiManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * `net.browse` on Android: NSD (DNS-SD over mDNS) for a while, each service found resolved in turn
 * (NSD resolves one at a time before API 34), and beside it Tilez's own questions (`MdnsQuery`), which
 * a relay between VLANs answers where it does not answer NSD's. Both merged by name. Answers in the
 * shape of packages/bridge/src/protocol.ts (`BrowsedService`): IPv4 addresses first, the TXT record as texts.
 */
class ServiceBrowser(context: Context) {
    private val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager

    /** Blocks the calling thread for up to `timeoutMs`; never call it on the main thread. */
    fun browse(type: String, timeoutMs: Long): JSONArray {
        // Wi-Fi drops multicast to save power unless an app holds this lock.
        val lock = wifi.createMulticastLock("casa-browse").apply {
            setReferenceCounted(false)
            acquire()
        }
        try {
            var own: Map<String, JSONObject> = emptyMap()
            val asking = thread(name = "casa-mdns-browse") {
                own = runCatching { MdnsQuery.browse(type, timeoutMs) }
                    .onFailure { Log.w(TAG, "own browsing failed: ${it.message}") }
                    .getOrDefault(emptyMap())
            }
            val found = browseNsd(type, timeoutMs)
            asking.join(timeoutMs + 1_000)
            // Tilez's own answer first: it has the host name, which NSD does not report.
            val merged = LinkedHashMap(own)
            for (index in 0 until found.length()) {
                val service = found.getJSONObject(index)
                merged.putIfAbsent(service.getString("name"), service)
            }
            return JSONArray(merged.values)
        } finally {
            lock.release()
        }
    }

    private fun browseNsd(type: String, timeoutMs: Long): JSONArray {
        val found = LinkedBlockingQueue<NsdServiceInfo>()
        val results = ConcurrentHashMap<String, JSONObject>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(info: NsdServiceInfo) {
                found.add(info)
            }

            override fun onServiceLost(info: NsdServiceInfo) {}
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                Log.w(TAG, "browsing $serviceType failed to start: $errorCode")
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }

        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        try {
            while (true) {
                val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
                if (left <= 0) break
                val info = found.poll(left, TimeUnit.MILLISECONDS) ?: break
                if (results.containsKey(info.serviceName)) continue
                resolve(info, minOf(left, RESOLVE_TIMEOUT_MS))?.let { results[info.serviceName] = toJson(it) }
            }
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }

        return JSONArray(results.values)
    }

    private fun resolve(info: NsdServiceInfo, timeoutMs: Long): NsdServiceInfo? {
        val done = CountDownLatch(1)
        var resolved: NsdServiceInfo? = null
        // Deprecated in API 34 for registerServiceInfoCallback; this works on 31 and later alike.
        @Suppress("DEPRECATION")
        nsd.resolveService(info, object : NsdManager.ResolveListener {
            override fun onServiceResolved(service: NsdServiceInfo) {
                resolved = service
                done.countDown()
            }

            override fun onResolveFailed(service: NsdServiceInfo, errorCode: Int) {
                Log.w(TAG, "resolving ${service.serviceName} failed: $errorCode")
                done.countDown()
            }
        })
        done.await(timeoutMs, TimeUnit.MILLISECONDS)
        return resolved
    }

    private fun toJson(info: NsdServiceInfo): JSONObject {
        val addresses: List<InetAddress> =
            if (Build.VERSION.SDK_INT >= 34) info.hostAddresses
            else @Suppress("DEPRECATION") listOfNotNull(info.host)
        val texts = addresses.sortedBy { if (it is Inet4Address) 0 else 1 }.mapNotNull { it.hostAddress?.substringBefore('%') }
        val txt = JSONObject()
        for ((key, value) in info.attributes) {
            txt.put(key, value?.toString(Charsets.UTF_8) ?: "")
        }
        // NSD does not report the host name it resolved; the address stands in for it.
        return JSONObject()
            .put("name", info.serviceName)
            .put("host", texts.firstOrNull() ?: "")
            .put("port", info.port)
            .put("addresses", JSONArray(texts))
            .put("txt", txt)
    }

    private companion object {
        const val TAG = "CasaBrowse"
        const val RESOLVE_TIMEOUT_MS = 3_000L
    }
}

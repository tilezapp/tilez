package app.casa

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import kotlin.concurrent.thread

/**
 * DNS-SD browsing over plain sockets, beside NSD: a UniFi gateway relaying mDNS between VLANs
 * answers the ordinary question (QM) with address records only, and the full service records only
 * to a question asking for a unicast answer (QU, from port 5353) or a legacy one (from another
 * port), and NSD asks neither way (Mac check of E4a, 2026-10-16). The same as
 * packages/bridge-node/src/mdns.ts: ask all three ways, put the services together from whatever
 * answers. Needs a multicast lock (ServiceBrowser holds one).
 */
object MdnsQuery {
    private const val TAG = "CasaMdns"
    private val GROUP: InetAddress = InetAddress.getByName("224.0.0.251")
    private const val PORT = 5353
    private const val TYPE_A = 1
    private const val TYPE_PTR = 12
    private const val TYPE_TXT = 16
    private const val TYPE_AAAA = 28
    private const val TYPE_SRV = 33
    private const val CLASS_IN = 1
    private const val QU_BIT = 0x8000

    /** A question as a whole message; with `unicast` the QU bit is set. */
    fun question(name: String, type: Int, unicast: Boolean, id: Int = 0): ByteArray {
        val buffer = ByteBuffer.allocate(512)
        buffer.putShort(id.toShort()).putShort(0).putShort(1).putShort(0).putShort(0).putShort(0)
        for (label in name.trimEnd('.').split('.')) {
            val bytes = label.toByteArray(Charsets.UTF_8)
            buffer.put(bytes.size.toByte()).put(bytes)
        }
        buffer.put(0).putShort(type.toShort()).putShort((if (unicast) QU_BIT or CLASS_IN else CLASS_IN).toShort())
        return buffer.array().copyOf(buffer.position())
    }

    /** One resource record of an answer, as far as DNS-SD needs it. */
    sealed class Record(val name: String) {
        class Ptr(name: String, val target: String) : Record(name)
        class Srv(name: String, val port: Int, val target: String) : Record(name)
        class Txt(name: String, val entries: Map<String, String>) : Record(name)
        class Address(name: String, val address: String) : Record(name)
    }

    /** The records of a response (answers and additionals); empty for a question or what cannot be read. */
    fun records(message: ByteArray, length: Int): List<Record> = runCatching {
        val data = ByteBuffer.wrap(message, 0, length)
        data.position(2)
        val flags = data.short.toInt() and 0xffff
        if (flags and 0x8000 == 0) return@runCatching emptyList<Record>()
        val questions = data.short.toInt() and 0xffff
        val count = (data.short.toInt() and 0xffff) + (data.short.toInt() and 0xffff) + (data.short.toInt() and 0xffff)
        repeat(questions) {
            readName(message, data)
            data.position(data.position() + 4)
        }
        val records = mutableListOf<Record>()
        repeat(count) {
            val name = readName(message, data)
            val type = data.short.toInt() and 0xffff
            data.position(data.position() + 6) // class, TTL
            val size = data.short.toInt() and 0xffff
            val end = data.position() + size
            when (type) {
                TYPE_PTR -> records += Record.Ptr(name, readName(message, data))
                TYPE_SRV -> {
                    data.position(data.position() + 4) // priority, weight
                    val port = data.short.toInt() and 0xffff
                    records += Record.Srv(name, port, readName(message, data))
                }
                TYPE_TXT -> {
                    val entries = LinkedHashMap<String, String>()
                    while (data.position() < end) {
                        val text = ByteArray(data.get().toInt() and 0xff).also { data.get(it) }.toString(Charsets.UTF_8)
                        val equals = text.indexOf('=')
                        if (text.isNotEmpty() && equals != 0) {
                            entries[if (equals < 0) text else text.substring(0, equals)] = if (equals < 0) "" else text.substring(equals + 1)
                        }
                    }
                    records += Record.Txt(name, entries)
                }
                TYPE_A, TYPE_AAAA -> {
                    val bytes = ByteArray(size).also { data.get(it) }
                    InetAddress.getByAddress(bytes).hostAddress?.substringBefore('%')?.let { records += Record.Address(name, it) }
                }
            }
            data.position(end)
        }
        records
    }.getOrElse { emptyList() }

    private fun readName(message: ByteArray, data: ByteBuffer): String {
        val labels = mutableListOf<String>()
        var position = data.position()
        var jumped = false
        var hops = 0
        while (true) {
            val length = message[position].toInt() and 0xff
            if (length == 0) {
                position += 1
                break
            }
            if (length and 0xc0 == 0xc0) {
                val pointer = ((length and 0x3f) shl 8) or (message[position + 1].toInt() and 0xff)
                if (!jumped) data.position(position + 2)
                jumped = true
                position = pointer
                if (++hops > 32) error("a name that loops")
                continue
            }
            labels += String(message, position + 1, length, Charsets.UTF_8)
            position += 1 + length
        }
        if (!jumped) data.position(position)
        return labels.joinToString(".")
    }

    /** Puts services together from records that come in several answers, from a relay too. */
    class Collector(type: String) {
        private val typeName = "$type.local".lowercase()
        private val names = LinkedHashMap<String, String>()
        private val targets = HashMap<String, Pair<String, Int>>()
        private val texts = HashMap<String, Map<String, String>>()
        private val addresses = HashMap<String, MutableSet<String>>()

        @Synchronized
        fun add(records: List<Record>) {
            for (record in records) {
                val name = record.name.lowercase()
                when (record) {
                    is Record.Ptr -> if (name == typeName) {
                        val full = record.target
                        names[full.lowercase()] = if (full.lowercase().endsWith(".$typeName")) full.dropLast(typeName.length + 1) else full
                    }
                    is Record.Srv -> targets[name] = record.target to record.port
                    is Record.Txt -> texts[name] = record.entries
                    is Record.Address -> addresses.getOrPut(name) { LinkedHashSet() } += record.address
                }
            }
        }

        @Synchronized
        fun unresolved(): List<String> = names.keys.filter { it !in targets }

        @Synchronized
        fun services(): Map<String, JSONObject> = names.mapNotNull { (instance, label) ->
            val (host, port) = targets[instance] ?: return@mapNotNull null
            val found = (addresses[host.lowercase()] ?: emptySet<String>()).sortedBy { if (it.contains(':')) 1 else 0 }
            val txt = JSONObject().also { json -> texts[instance]?.forEach { (key, value) -> json.put(key, value) } }
            label to JSONObject().put("name", label).put("host", host).put("port", port).put("addresses", JSONArray(found)).put("txt", txt)
        }.toMap()
    }

    /** Asks for `type` the three ways for `timeoutMs` and answers the services found, by name. Blocks. */
    fun browse(type: String, timeoutMs: Long): Map<String, JSONObject> {
        val typeName = "$type.local"
        val collector = Collector(type)
        val deadline = System.currentTimeMillis() + timeoutMs
        val sockets = mutableListOf<DatagramSocket>()
        try {
            val group = runCatching {
                MulticastSocket(null).apply {
                    reuseAddress = true
                    bind(InetSocketAddress(PORT))
                    timeToLive = 255
                    val lan = lanInterface()
                    if (lan != null) {
                        networkInterface = lan
                        joinGroup(InetSocketAddress(GROUP, PORT), lan)
                    } else {
                        @Suppress("DEPRECATION")
                        joinGroup(GROUP)
                    }
                }
            }.onFailure { Log.w(TAG, "no socket on the mDNS port: ${it.message}") }.getOrNull()
            val legacy = DatagramSocket()
            group?.let { sockets += it }
            sockets += legacy

            val listeners = sockets.map { socket ->
                thread(name = "casa-mdns") {
                    val buffer = ByteArray(9000)
                    socket.soTimeout = 200
                    while (System.currentTimeMillis() < deadline && !socket.isClosed) {
                        try {
                            val received = DatagramPacket(buffer, buffer.size)
                            socket.receive(received)
                            collector.add(records(received.data, received.length))
                        } catch (_: SocketTimeoutException) {
                        } catch (_: Exception) {
                            break
                        }
                    }
                }
            }

            fun send(socket: DatagramSocket, message: ByteArray) = runCatching { socket.send(DatagramPacket(message, message.size, GROUP, PORT)) }
            group?.let { send(it, question(typeName, TYPE_PTR, unicast = true)) }
            send(legacy, question(typeName, TYPE_PTR, unicast = false, id = (1..65_535).random()))
            Thread.sleep(minOf(1_000L, timeoutMs / 2))
            group?.let { socket ->
                send(socket, question(typeName, TYPE_PTR, unicast = false))
                for (instance in collector.unresolved()) {
                    send(socket, question(instance, TYPE_SRV, unicast = true))
                    send(socket, question(instance, TYPE_TXT, unicast = true))
                }
            }
            listeners.forEach { it.join(maxOf(0L, deadline - System.currentTimeMillis()) + 300) }
        } finally {
            sockets.forEach { it.close() }
        }
        return collector.services()
    }

    /** The adapter with a site-local IPv4 address (Wi-Fi or Ethernet), for the group's membership. */
    private fun lanInterface(): NetworkInterface? = NetworkInterface.getNetworkInterfaces()?.toList()?.firstOrNull { candidate ->
        candidate.isUp && !candidate.isLoopback && candidate.supportsMulticast() &&
            candidate.inetAddresses.toList().any { it is Inet4Address && it.isSiteLocalAddress }
    }
}

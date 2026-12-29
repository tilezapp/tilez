package app.casa

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import javax.security.auth.x500.X500Principal

/**
 * The trust of an https request that names its own authorities (hue-driver HU-9, `HttpTls` in
 * packages/bridge/src/types.ts): the chain is checked against `ca` only, and the certificate's name
 * against `serverName`, or the URL's host. The name is a DNS name in the certificate's subject
 * alternative names, or its CN when it has none, in any case: Android's own verifier no longer takes
 * a CN, which is all a Hue bridge's certificate has. With `anyName`, any name `ca` signed.
 */
class DeviceTrust private constructor(ca: List<String>, private val serverName: String?, private val anyName: Boolean) {
    private val socketFactory: SSLSocketFactory

    init {
        val certificates = CertificateFactory.getInstance("X.509")
        val anchors = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null) }
        ca.forEachIndexed { index, pem ->
            anchors.setCertificateEntry("ca$index", certificates.generateCertificate(ByteArrayInputStream(pem.toByteArray())))
        }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(anchors) }
        socketFactory = SSLContext.getInstance("TLS").apply { init(null, trust.trustManagers, null) }.socketFactory
    }

    /** One verifier per trust, so that connections with the same trust share a pool. */
    private val verifier = HostnameVerifier { host, session ->
        val certificate = session.peerCertificates.firstOrNull() as? X509Certificate
        anyName || (certificate != null && carries(certificate, serverName ?: host))
    }

    fun applyTo(connection: HttpsURLConnection) {
        connection.sslSocketFactory = socketFactory
        connection.hostnameVerifier = verifier
    }

    companion object {
        private const val MAX_CA_COUNT = 8
        private const val MAX_CA_LENGTH = 16 * 1024
        private const val MAX_KEPT = 16
        private val HOST_NAME = Regex("^[A-Za-z0-9.-]{1,253}$")
        private const val DNS_NAME = 2

        /** Kept by their trust, most recently used last; touched on the main thread only. */
        private val kept = object : LinkedHashMap<String, DeviceTrust>(MAX_KEPT, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, DeviceTrust>) = size > MAX_KEPT
        }

        /** An http request's `tls`, or null when it is not well formed (as packages/bridge-node/src/host.ts `parseTls`). */
        fun parse(tls: JSONObject): DeviceTrust? = runCatching {
            val caJson = tls.getJSONArray("ca")
            val ca = (0 until caJson.length()).map { caJson.getString(it) }
            val serverName = if (tls.has("serverName")) tls.getString("serverName") else null
            val anyName = if (tls.has("anyName")) tls.get("anyName") as Boolean else false
            val valid = ca.size in 1..MAX_CA_COUNT &&
                ca.all { it.length <= MAX_CA_LENGTH && it.contains("-----BEGIN CERTIFICATE-----") } &&
                (serverName == null || HOST_NAME.matches(serverName)) &&
                !(anyName && serverName != null)
            if (!valid) return null
            val key = "$serverName|$anyName|${ca.joinToString("|")}"
            kept[key] ?: DeviceTrust(ca, serverName, anyName).also { kept[key] = it }
        }.getOrNull()

        /** Whether `certificate` names `name`: by its DNS names, or its CN when it has none. */
        private fun carries(certificate: X509Certificate, name: String): Boolean {
            val dnsNames = certificate.subjectAlternativeNames.orEmpty()
                .filter { it.size >= 2 && it[0] == DNS_NAME }
                .map { it[1] as String }
            val names = dnsNames.ifEmpty { listOfNotNull(commonName(certificate.subjectX500Principal)) }
            return names.any { it.equals(name, ignoreCase = true) }
        }

        /** The CN of a subject, from its RFC 2253 form, where a comma inside a value is escaped. */
        private fun commonName(subject: X500Principal): String? {
            val match = Regex("""(?:^|,)CN=((?:[^,\\]|\\.)*)""").find(subject.getName(X500Principal.RFC2253)) ?: return null
            return match.groupValues[1].replace(Regex("""\\(.)"""), "$1")
        }
    }
}

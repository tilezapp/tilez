import Foundation
import Security

/// The trust of an https request that names its own authorities (hue-driver HU-9, `HttpTls` in
/// packages/bridge/src/types.ts): the chain is checked against `ca` only, and the certificate's name
/// against `serverName`, or the URL's host. The name is a DNS name in the certificate's subject
/// alternative names, or its CN when it has none, in any case. The same as the Android shell's
/// DeviceTrust.kt.
///
/// The chain is judged by the basic X.509 policy, not the TLS server policy: that one holds a device's
/// certificate to the rules for public ones (its name in the subject alternative names, a limited
/// validity), which a Hue bridge's (its id in the CN only, valid 2017 to 2038) does not meet. The name
/// is checked here instead; iOS has no public call for a certificate's DNS names, so they are read
/// from its DER.
struct DeviceTrust {
    private static let maxCaCount = 8
    private static let maxCaLength = 16 * 1024
    /// 2.5.29.17, the subject alternative names extension.
    private static let subjectAltName: [UInt8] = [0x55, 0x1d, 0x11]
    /// A GeneralName's dNSName: [2] IMPLICIT IA5String.
    private static let dnsNameTag: UInt8 = 0x82

    private let anchors: [SecCertificate]
    private let serverName: String?
    private let anyName: Bool

    /// An http request's `tls`, or nil when it is not well formed (as packages/bridge-node/src/host.ts `parseTls`).
    static func parse(_ value: Any) -> DeviceTrust? {
        guard let tls = value as? [String: Any],
              let ca = tls["ca"] as? [String], (1...maxCaCount).contains(ca.count),
              ca.allSatisfy({ $0.count <= maxCaLength && $0.contains("-----BEGIN CERTIFICATE-----") })
        else { return nil }
        let serverName = tls["serverName"]
        let anyName = tls["anyName"]
        guard serverName == nil || (serverName as? String)?.range(of: "^[A-Za-z0-9.-]{1,253}$", options: .regularExpression) != nil,
              anyName == nil || anyName is Bool,
              !(anyName as? Bool == true && serverName != nil)
        else { return nil }
        let anchors = ca.map(certificates(fromPem:))
        guard anchors.allSatisfy({ !$0.isEmpty }) else { return nil }
        return DeviceTrust(anchors: anchors.flatMap { $0 }, serverName: serverName as? String, anyName: anyName as? Bool == true)
    }

    /// Whether a server's `trust`, reached at `host`, is to be trusted. May take time: not on the main thread.
    func evaluate(_ trust: SecTrust, host: String) -> Bool {
        guard SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, anchors as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil)
        else { return false }
        if anyName { return true }
        guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else { return false }
        let wanted = serverName ?? host
        return Self.names(of: leaf).contains { $0.caseInsensitiveCompare(wanted) == .orderedSame }
    }

    private static func certificates(fromPem pem: String) -> [SecCertificate] {
        pem.components(separatedBy: "-----BEGIN CERTIFICATE-----").dropFirst().compactMap { block in
            guard let body = block.components(separatedBy: "-----END CERTIFICATE-----").first,
                  let der = Data(base64Encoded: body, options: .ignoreUnknownCharacters)
            else { return nil }
            return SecCertificateCreateWithData(nil, der as CFData)
        }
    }

    /// The certificate's DNS names, or its CN when it has none.
    private static func names(of certificate: SecCertificate) -> [String] {
        let found = dnsNames(of: certificate)
        if !found.isEmpty { return found }
        var commonName: CFString?
        guard SecCertificateCopyCommonName(certificate, &commonName) == errSecSuccess, let commonName else { return [] }
        return [commonName as String]
    }

    /// The dNSNames of the subject alternative names extension: Certificate, TBSCertificate, its
    /// [3] extensions, the extension with the OID 2.5.29.17, its OCTET STRING, the SEQUENCE in it.
    private static func dnsNames(of certificate: SecCertificate) -> [String] {
        let der = [UInt8](SecCertificateCopyData(certificate) as Data)
        guard let whole = elements(der[...])?.first, whole.tag == 0x30,
              let tbs = elements(whole.body)?.first, tbs.tag == 0x30,
              let tagged = elements(tbs.body)?.first(where: { $0.tag == 0xa3 }),
              let list = elements(tagged.body)?.first, list.tag == 0x30,
              let extensions = elements(list.body)
        else { return [] }
        for item in extensions {
            // Extension: the OID, `critical` when present, then the value as an OCTET STRING.
            guard let parts = elements(item.body), let oid = parts.first, oid.tag == 0x06, Array(oid.body) == subjectAltName,
                  let value = parts.last, value.tag == 0x04,
                  let sequence = elements(value.body)?.first, sequence.tag == 0x30,
                  let generalNames = elements(sequence.body)
            else { continue }
            return generalNames.filter { $0.tag == dnsNameTag }.compactMap { String(bytes: $0.body, encoding: .ascii) }
        }
        return []
    }

    /// One DER element: its tag and its contents.
    private struct Element {
        let tag: UInt8
        let body: ArraySlice<UInt8>
    }

    /// The DER elements one after another in `bytes`, or nil when they are not well formed.
    private static func elements(_ bytes: ArraySlice<UInt8>) -> [Element]? {
        var result: [Element] = []
        var index = bytes.startIndex
        while index < bytes.endIndex {
            let tag = bytes[index]
            index += 1
            guard index < bytes.endIndex else { return nil }
            var length = Int(bytes[index])
            index += 1
            if length & 0x80 != 0 {
                let count = length & 0x7f
                guard (1...4).contains(count), index + count <= bytes.endIndex else { return nil }
                length = 0
                for _ in 0..<count {
                    length = length << 8 | Int(bytes[index])
                    index += 1
                }
            }
            guard index + length <= bytes.endIndex else { return nil }
            result.append(Element(tag: tag, body: bytes[index..<(index + length)]))
            index += length
        }
        return result
    }
}

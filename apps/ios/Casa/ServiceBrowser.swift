import Foundation

/// `net.browse` on iOS: Bonjour (DNS-SD over mDNS) for a while, each service found resolved for its
/// addresses and TXT record, and beside it Tilez's own questions (`MdnsQuery`), which a relay between
/// VLANs answers where it does not answer Bonjour's. Both merged by name. Answers in the shape of
/// packages/bridge/src/protocol.ts (`BrowsedService`): IPv4 addresses first, the TXT record as texts.
///
/// iOS browses only the service types listed in Info.plist (`NSBonjourServices`, project.yml), and
/// asks the user for the local network the first time. On the main thread: `NetService` needs a run
/// loop, and the bridge's requests arrive there.
final class ServiceBrowser: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    private let browser = NetServiceBrowser()
    private var services: [NetService] = []
    private var resolved: [String: [String: Any]] = [:]
    private var completion: (([[String: Any]]) -> Void)?

    /// Looks for `type` (`_casa._tcp`) for `timeoutMs`, then calls `completion` once with what was found.
    static func browse(type: String, timeoutMs: Int, completion: @escaping ([[String: Any]]) -> Void) {
        var own: [String: [String: Any]] = [:]
        let asking = DispatchGroup()
        asking.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            own = MdnsQuery.browse(type: type, timeoutMs: timeoutMs)
            asking.leave()
        }

        let session = ServiceBrowser()
        session.completion = { found in
            asking.notify(queue: .main) {
                // Tilez's own answer first; Bonjour's fills in what it did not hear.
                var merged = own
                for service in found {
                    if let name = service["name"] as? String, merged[name] == nil {
                        merged[name] = service
                    }
                }
                completion(Array(merged.values))
            }
        }
        session.browser.delegate = session
        session.browser.searchForServices(ofType: "\(type).", inDomain: "local.")
        // The closure keeps the session alive until it is done.
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) { session.finish() }
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        services.append(service)
        service.delegate = self
        service.resolve(withTimeout: 3)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        // For example a type missing from NSBonjourServices, or the local network refused.
        NSLog("CasaBrowse: browsing failed: \(errorDict)")
        finish()
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        resolved[sender.name] = Self.describe(sender)
    }

    private func finish() {
        guard let completion else { return }
        self.completion = nil
        browser.stop()
        for service in services {
            service.stop()
        }
        completion(Array(resolved.values))
    }

    private static func describe(_ service: NetService) -> [String: Any] {
        let addresses = (service.addresses ?? []).compactMap(numericHost)
            .sorted { !$0.contains(":") && $1.contains(":") }
        var txt: [String: String] = [:]
        if let record = service.txtRecordData() {
            for (key, value) in NetService.dictionary(fromTXTRecord: record) {
                txt[key] = String(decoding: value, as: UTF8.self)
            }
        }
        return [
            "name": service.name,
            "host": service.hostName ?? addresses.first ?? "",
            "port": service.port,
            "addresses": addresses,
            "txt": txt,
        ]
    }

    /// A socket address as text (`192.168.1.20`, `fe80::1`), without an IPv6 zone.
    private static func numericHost(_ data: Data) -> String? {
        data.withUnsafeBytes { raw -> String? in
            guard let address = raw.baseAddress?.assumingMemoryBound(to: sockaddr.self) else { return nil }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let status = getnameinfo(address, socklen_t(data.count), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST)
            guard status == 0 else { return nil }
            return String(cString: host).components(separatedBy: "%").first
        }
    }
}

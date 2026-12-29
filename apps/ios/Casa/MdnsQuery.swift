import Foundation

/// DNS-SD browsing over plain sockets, beside Bonjour: a UniFi gateway relaying mDNS between VLANs
/// answers the ordinary question (QM) with address records only, and the full service records only
/// to a question asking for a unicast answer (QU, from port 5353) or a legacy one (from another
/// port), and Bonjour asks neither way (Mac check of E4a, 2026-10-16). The same as
/// packages/bridge-node/src/mdns.ts and the Android shell's MdnsQuery.kt.
///
/// Sending to the mDNS group from an app needs the multicast networking entitlement
/// (`com.apple.developer.networking.multicast`, Casa.entitlements), which Apple grants
/// for an app's ID.
enum MdnsQuery {
    private static let group = "224.0.0.251"
    private static let port: UInt16 = 5353
    private static let typeA: UInt16 = 1
    private static let typePtr: UInt16 = 12
    private static let typeTxt: UInt16 = 16
    private static let typeAaaa: UInt16 = 28
    private static let typeSrv: UInt16 = 33
    private static let classIn: UInt16 = 1
    private static let quBit: UInt16 = 0x8000

    /// A question as a whole message; with `unicast` the QU bit is set.
    static func question(_ name: String, type: UInt16, unicast: Bool, id: UInt16 = 0) -> Data {
        var data = Data()
        func put16(_ value: UInt16) { data.append(UInt8(value >> 8)); data.append(UInt8(value & 0xff)) }
        put16(id); put16(0); put16(1); put16(0); put16(0); put16(0)
        for label in name.split(separator: ".") {
            let bytes = Array(label.utf8)
            data.append(UInt8(bytes.count))
            data.append(contentsOf: bytes)
        }
        data.append(0)
        put16(type)
        put16(unicast ? quBit | classIn : classIn)
        return data
    }

    /// One resource record of an answer, as far as DNS-SD needs it.
    enum Record {
        case ptr(name: String, target: String)
        case srv(name: String, port: UInt16, target: String)
        case txt(name: String, entries: [String: String])
        case address(name: String, address: String)
    }

    /// The records of a response (answers and additionals); empty for a question or what cannot be read.
    static func records(_ message: [UInt8]) -> [Record] {
        var offset = 0
        func u16() throws -> UInt16 {
            guard offset + 2 <= message.count else { throw ReadError.short }
            defer { offset += 2 }
            return UInt16(message[offset]) << 8 | UInt16(message[offset + 1])
        }
        do {
            offset = 2
            let flags = try u16()
            guard flags & 0x8000 != 0 else { return [] }
            let questions = Int(try u16())
            let count = Int(try u16()) + Int(try u16()) + Int(try u16())
            for _ in 0..<questions {
                _ = try readName(message, &offset)
                offset += 4
            }
            var records: [Record] = []
            for _ in 0..<count {
                let name = try readName(message, &offset)
                let type = try u16()
                offset += 6 // class, TTL
                let size = Int(try u16())
                let end = offset + size
                guard end <= message.count else { throw ReadError.short }
                switch type {
                case typePtr:
                    records.append(.ptr(name: name, target: try readName(message, &offset)))
                case typeSrv:
                    offset += 4 // priority, weight
                    let servicePort = try u16()
                    records.append(.srv(name: name, port: servicePort, target: try readName(message, &offset)))
                case typeTxt:
                    var entries: [String: String] = [:]
                    var at = offset
                    while at < end {
                        let length = Int(message[at])
                        let text = String(decoding: message[(at + 1)..<min(at + 1 + length, end)], as: UTF8.self)
                        at += 1 + length
                        if let equals = text.firstIndex(of: "=") {
                            if equals != text.startIndex { entries[String(text[..<equals])] = String(text[text.index(after: equals)...]) }
                        } else if !text.isEmpty {
                            entries[text] = ""
                        }
                    }
                    records.append(.txt(name: name, entries: entries))
                case typeA where size == 4:
                    records.append(.address(name: name, address: message[offset..<end].map(String.init).joined(separator: ".")))
                case typeAaaa where size == 16:
                    let groups = stride(from: offset, to: end, by: 2).map { String(UInt16(message[$0]) << 8 | UInt16(message[$0 + 1]), radix: 16) }
                    records.append(.address(name: name, address: groups.joined(separator: ":")))
                default:
                    break
                }
                offset = end
            }
            return records
        } catch {
            return []
        }
    }

    private enum ReadError: Error { case short, loop }

    private static func readName(_ message: [UInt8], _ offset: inout Int) throws -> String {
        var labels: [String] = []
        var position = offset
        var jumped = false
        var hops = 0
        while true {
            guard position < message.count else { throw ReadError.short }
            let length = Int(message[position])
            if length == 0 {
                position += 1
                break
            }
            if length & 0xc0 == 0xc0 {
                guard position + 1 < message.count else { throw ReadError.short }
                let pointer = (length & 0x3f) << 8 | Int(message[position + 1])
                if !jumped { offset = position + 2 }
                jumped = true
                position = pointer
                hops += 1
                if hops > 32 { throw ReadError.loop }
                continue
            }
            guard position + 1 + length <= message.count else { throw ReadError.short }
            labels.append(String(decoding: message[(position + 1)..<(position + 1 + length)], as: UTF8.self))
            position += 1 + length
        }
        if !jumped { offset = position }
        return labels.joined(separator: ".")
    }

    /// Puts services together from records that come in several answers, from a relay too.
    final class Collector {
        private let typeName: String
        private var names: [(key: String, label: String)] = []
        private var targets: [String: (host: String, port: UInt16)] = [:]
        private var texts: [String: [String: String]] = [:]
        private var addresses: [String: [String]] = [:]
        private let lock = NSLock()

        init(type: String) { typeName = "\(type).local".lowercased() }

        func add(_ records: [Record]) {
            lock.lock(); defer { lock.unlock() }
            for record in records {
                switch record {
                case .ptr(let name, let target) where name.lowercased() == typeName:
                    let key = target.lowercased()
                    if !names.contains(where: { $0.key == key }) {
                        let label = key.hasSuffix(".\(typeName)") ? String(target.dropLast(typeName.count + 1)) : target
                        names.append((key, label))
                    }
                case .srv(let name, let servicePort, let target):
                    targets[name.lowercased()] = (target, servicePort)
                case .txt(let name, let entries):
                    texts[name.lowercased()] = entries
                case .address(let name, let address):
                    let key = name.lowercased()
                    if !(addresses[key] ?? []).contains(address) { addresses[key, default: []].append(address) }
                default:
                    break
                }
            }
        }

        func unresolved() -> [String] {
            lock.lock(); defer { lock.unlock() }
            return names.map(\.key).filter { targets[$0] == nil }
        }

        func services() -> [String: [String: Any]] {
            lock.lock(); defer { lock.unlock() }
            var services: [String: [String: Any]] = [:]
            for (key, label) in names {
                guard let target = targets[key] else { continue }
                let found = (addresses[target.host.lowercased()] ?? []).sorted { !$0.contains(":") && $1.contains(":") }
                services[label] = ["name": label, "host": target.host, "port": Int(target.port), "addresses": found, "txt": texts[key] ?? [:]]
            }
            return services
        }
    }

    /// Asks for `type` the three ways for `timeoutMs` and answers the services found, by name. Blocks.
    static func browse(type: String, timeoutMs: Int) -> [String: [String: Any]] {
        let typeName = "\(type).local"
        let collector = Collector(type: type)
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)

        let groupSocket = openSocket(port: port, joinGroup: true)
        let legacySocket = openSocket(port: 0, joinGroup: false)
        defer {
            if groupSocket >= 0 { close(groupSocket) }
            if legacySocket >= 0 { close(legacySocket) }
        }

        let sockets = [groupSocket, legacySocket].filter { $0 >= 0 }
        let listening = DispatchGroup()
        for socket in sockets {
            listening.enter()
            DispatchQueue.global(qos: .userInitiated).async {
                defer { listening.leave() }
                var buffer = [UInt8](repeating: 0, count: 9000)
                while Date() < deadline {
                    let received = recv(socket, &buffer, buffer.count, 0)
                    if received > 0 {
                        collector.add(records(Array(buffer[0..<received])))
                    } else if received < 0 && errno != EAGAIN && errno != EWOULDBLOCK {
                        break
                    }
                }
            }
        }

        if groupSocket >= 0 { send(groupSocket, question(typeName, type: typePtr, unicast: true)) }
        if legacySocket >= 0 { send(legacySocket, question(typeName, type: typePtr, unicast: false, id: UInt16.random(in: 1...65_535))) }
        Thread.sleep(forTimeInterval: min(1.0, Double(timeoutMs) / 2000))
        if groupSocket >= 0 {
            send(groupSocket, question(typeName, type: typePtr, unicast: false))
            for instance in collector.unresolved() {
                send(groupSocket, question(instance, type: typeSrv, unicast: true))
                send(groupSocket, question(instance, type: typeTxt, unicast: true))
            }
        }
        _ = listening.wait(timeout: .now() + .milliseconds(max(0, Int(deadline.timeIntervalSinceNow * 1000)) + 300))
        return collector.services()
    }

    /// A UDP socket with a 200 ms receive timeout; on `port` 5353 shared with the system, joined to the group.
    private static func openSocket(port: UInt16, joinGroup: Bool) -> Int32 {
        let socket = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard socket >= 0 else { return -1 }
        var yes: Int32 = 1
        setsockopt(socket, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(socket, SOL_SOCKET, SO_REUSEPORT, &yes, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 0, tv_usec: 200_000)
        setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var ttl: UInt8 = 255
        setsockopt(socket, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, socklen_t(MemoryLayout<UInt8>.size))

        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr = in_addr(s_addr: INADDR_ANY)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard bound == 0 else {
            NSLog("CasaMdns: no socket on port \(port): \(String(cString: strerror(errno)))")
            close(socket)
            return -1
        }

        if joinGroup {
            var membership = ip_mreq(imr_multiaddr: in_addr(s_addr: inet_addr(group)), imr_interface: in_addr(s_addr: INADDR_ANY))
            if setsockopt(socket, IPPROTO_IP, IP_ADD_MEMBERSHIP, &membership, socklen_t(MemoryLayout<ip_mreq>.size)) != 0 {
                NSLog("CasaMdns: could not join the mDNS group: \(String(cString: strerror(errno)))")
            }
        }
        return socket
    }

    private static func send(_ socket: Int32, _ message: Data) {
        var destination = sockaddr_in()
        destination.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        destination.sin_family = sa_family_t(AF_INET)
        destination.sin_port = port.bigEndian
        destination.sin_addr = in_addr(s_addr: inet_addr(group))
        let sent = message.withUnsafeBytes { bytes in
            withUnsafePointer(to: &destination) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    sendto(socket, bytes.baseAddress, message.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }
        if sent < 0 {
            NSLog("CasaMdns: sending failed: \(String(cString: strerror(errno)))")
        }
    }
}

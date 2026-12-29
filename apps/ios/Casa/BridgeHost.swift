import Foundation
import Network
import UIKit
import WebKit

/// The iOS side of native bridge v1. Frame layout and channel conversation are specified in
/// packages/bridge/src/protocol.ts: `net.tcp`, `net.http` and `net.ws` channels; `storage`,
/// `device.info`, `device.keepAwake`, `device.setBrightness`, `device.watchSensor` and `net.browse`
/// requests; `lifecycle` and `sensor` events. Messages sent to the app are passed through `redact`
/// (decision §12: credentials travel in clear).
///
/// The brightness is the device's own setting on iOS, not the window's as on Android, so the one the
/// screen had is put back when the app stops being active or the page reloads. The only sensor
/// open to apps is the iPhone's proximity sensor; while it is watched, iOS turns the screen off when
/// it is covered.
///
/// `WKScriptMessage` cannot carry binary data, so frames cross as base64 text in both directions:
/// in through the `casaBridge` message handler, out through `window.__casaBridgeReceive`.
/// Everything here runs on the main queue, including the connection and session callbacks; storage
/// requests are answered on their own serial queue.
final class BridgeHost: NSObject, WKScriptMessageHandler {
    static let handlerName = "casaBridge"
    /// The bridge level this shell has: `BRIDGE_LEVEL` in @tilez/bridge (app-updates AU-5), checked
    /// by packages/bridge/test/level.test.ts.
    static let level = 1

    weak var webView: WKWebView?
    /// `app.*`: the shell's updates of the app (AppUpdates.swift); nil without a built-in bundle.
    weak var updates: AppUpdates?
    private var channels: [UInt32: Channel] = [:]
    private let storageQueue = DispatchQueue(label: "app.casa.storage")
    private let storageRoot = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("storage", isDirectory: true)

    private static let headerBytes = 9
    private static let maxPayloadBytes = 16 * 1024 * 1024
    private static let maxChannels = 64
    private static let maxHttpTimeoutMs = 10 * 60_000
    private static let maxDataFrameBytes = 64 * 1024
    private static let written = Data(#"{"type":"written"}"#.utf8)
    private static let hostEventChannel: UInt32 = 0
    private static let wsText: UInt8 = 0
    private static let wsBinary: UInt8 = 1

    private enum FrameType: UInt8 {
        case request = 1, response = 2, open = 3, data = 4, close = 5, error = 6, event = 7
    }

    /// The brightness the screen had before the app first changed it; nil while the app has not.
    private var systemBrightness: CGFloat?
    /// Whether the app stopped being active without going to the background since it was last active.
    private var resignedInFront = false
    /// Whether the page asked to watch the proximity sensor; it is paused in the background.
    private var proximityWanted = false

    override init() {
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(proximityDidChange), name: UIDevice.proximityStateDidChangeNotification, object: nil)
    }

    /// The brightness goes back as the app stops being active: the Home gesture, the app switcher,
    /// Control Center. Once in the background, iOS no longer takes a change from the app (checked on
    /// the iPad Air, 2026-10-28).
    @objc private func willResignActive() {
        resignedInFront = true
        restoreBrightness()
    }

    /// Active again without having gone to the background: on the iPad Air, the Home gesture and
    /// back within seconds goes this way. Coming back is someone using the app, so the page is told
    /// it is in front, as after the background; it wakes the screen.
    @objc private func didBecomeActive() {
        guard resignedInFront else { return }
        resignedInFront = false
        lifecycle("foreground")
    }

    @objc private func didEnterBackground() {
        resignedInFront = false
        UIDevice.current.isProximityMonitoringEnabled = false
        lifecycle("background")
    }

    @objc private func willEnterForeground() {
        if proximityWanted {
            startProximity()
        }
        lifecycle("foreground")
    }

    @objc private func proximityDidChange() {
        guard proximityWanted else { return }
        sendProximity()
    }

    /// Tells the app it went to the foreground or the background.
    func lifecycle(_ state: String) {
        sendJson(.event, Self.hostEventChannel, ["type": "lifecycle", "state": state])
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        // Origin lock: only the main frame of the app origin may use the bridge.
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol == AppSchemeHandler.scheme,
              origin.host == AppSchemeHandler.host
        else {
            NSLog("CasaBridge: denied a frame from %@://%@", origin.protocol, origin.host)
            return
        }
        guard let text = message.body as? String,
              let decoded = Data(base64Encoded: text),
              decoded.count >= Self.headerBytes
        else {
            NSLog("CasaBridge: dropped a malformed frame")
            return
        }
        let bytes = [UInt8](decoded)
        let channelId = Self.readUInt32(bytes, at: 1)
        let length = Int(Self.readUInt32(bytes, at: 5))
        guard length <= Self.maxPayloadBytes, bytes.count == Self.headerBytes + length else {
            NSLog("CasaBridge: dropped a frame with a wrong length")
            return
        }
        let payload = Data(bytes[Self.headerBytes...])

        switch FrameType(rawValue: bytes[0]) {
        case .request: request(channelId, payload)
        case .open: open(channelId, payload)
        case .data: channels[channelId]?.write(payload)
        case .close: channels[channelId]?.close()
        default: NSLog("CasaBridge: denied frame type %d", Int(bytes[0]))
        }
    }

    /// Closes every channel, stops the sensor and gives the brightness back: what the page asked for
    /// ends with it. Called when the page (re)loads.
    func reset() {
        let open = Array(channels.values)
        channels.removeAll()
        open.forEach { $0.cancel() }
        restoreBrightness()
        proximityWanted = false
        UIDevice.current.isProximityMonitoringEnabled = false
    }

    // MARK: Brightness and the proximity sensor (on the main thread)

    /// The screen the app is shown on.
    private var screen: UIScreen {
        webView?.window?.windowScene?.screen ?? UIScreen.main
    }

    /// Sets the screen's brightness, 0...1, keeping the one it had before the first change; nil puts that one back.
    private func setBrightness(_ level: Double?) {
        guard let level else {
            restoreBrightness()
            return
        }
        if systemBrightness == nil {
            systemBrightness = screen.brightness
        }
        screen.brightness = CGFloat(level)
    }

    private func restoreBrightness() {
        guard let brightness = systemBrightness else { return }
        systemBrightness = nil
        screen.brightness = brightness
    }

    /// Whether the device has a proximity sensor: monitoring stays enabled only where there is one.
    private static let hasProximitySensor: Bool = {
        let device = UIDevice.current
        let wasEnabled = device.isProximityMonitoringEnabled
        device.isProximityMonitoringEnabled = true
        let has = device.isProximityMonitoringEnabled
        device.isProximityMonitoringEnabled = wasEnabled
        return has
    }()

    /// Starts monitoring and sends the current state once, as the Android host does; the app ignores that first reading.
    private func startProximity() {
        UIDevice.current.isProximityMonitoringEnabled = true
        sendProximity()
    }

    private func sendProximity() {
        sendJson(.event, Self.hostEventChannel, ["type": "sensor", "sensor": "proximity", "near": UIDevice.current.proximityState])
    }

    private enum OpenRequest {
        case tcp(host: String, port: NWEndpoint.Port)
        case http(URLRequest, timeoutMs: Int, followRedirects: Bool, trust: DeviceTrust?)
        case ws(URLRequest)
    }

    private func open(_ channelId: UInt32, _ payload: Data) {
        guard let request = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
              let parsed = Self.parseOpen(request)
        else {
            sendError(channelId, "invalid open request")
            return
        }
        if channels[channelId] != nil {
            sendError(channelId, "channel id in use")
        } else if channels.count >= Self.maxChannels {
            sendError(channelId, "too many open channels")
        } else {
            switch parsed {
            case .tcp(let host, let port):
                channels[channelId] = TcpChannel(id: channelId, host: host, port: port, owner: self)
            case .http(let urlRequest, let timeoutMs, let followRedirects, let trust):
                channels[channelId] = HttpChannel(
                    id: channelId, request: urlRequest, timeoutMs: timeoutMs, followRedirects: followRedirects, trust: trust, owner: self
                )
            case .ws(let urlRequest):
                channels[channelId] = WsChannel(id: channelId, request: urlRequest, owner: self)
            }
        }
    }

    private static func parseOpen(_ request: [String: Any]) -> OpenRequest? {
        switch request["kind"] as? String {
        case "tcp":
            guard let host = request["host"] as? String, !host.isEmpty, host.count <= 255,
                  let portNumber = request["port"] as? Int, (1...65535).contains(portNumber),
                  let port = NWEndpoint.Port(rawValue: UInt16(portNumber))
            else { return nil }
            return .tcp(host: host, port: port)
        case "http":
            guard let method = request["method"] as? String,
                  method.range(of: "^[A-Za-z]{1,16}$", options: .regularExpression) != nil,
                  let urlText = request["url"] as? String,
                  let url = URL(string: urlText),
                  let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
                  url.host?.isEmpty == false,
                  let headers = request["headers"] as? [String: String],
                  let timeoutMs = request["timeoutMs"] as? Int, (1...maxHttpTimeoutMs).contains(timeoutMs)
            else { return nil }
            let redirect = request["redirect"]
            guard redirect == nil || redirect as? String == "manual" else { return nil }
            // A `tls` that is not well formed, or on http:, refuses the request rather than being ignored.
            var trust: DeviceTrust?
            if let tls = request["tls"] {
                guard scheme == "https", let parsed = DeviceTrust.parse(tls) else { return nil }
                trust = parsed
            }
            var urlRequest = URLRequest(url: url)
            urlRequest.httpMethod = method.uppercased()
            headers.forEach { urlRequest.setValue($1, forHTTPHeaderField: $0) }
            if let body = request["body"] {
                guard let text = body as? String, let data = Data(base64Encoded: text) else { return nil }
                urlRequest.httpBody = data
            }
            return .http(urlRequest, timeoutMs: timeoutMs, followRedirects: redirect == nil, trust: trust)
        case "ws":
            guard let urlText = request["url"] as? String,
                  let url = URL(string: urlText),
                  let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss",
                  url.host?.isEmpty == false,
                  let headers = request["headers"] as? [String: String],
                  let protocols = request["protocols"] as? [String],
                  protocols.allSatisfy({ $0.range(of: #"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$"#, options: .regularExpression) != nil })
            else { return nil }
            var urlRequest = URLRequest(url: url)
            headers.forEach { urlRequest.setValue($1, forHTTPHeaderField: $0) }
            if !protocols.isEmpty {
                urlRequest.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
            }
            return .ws(urlRequest)
        default:
            return nil
        }
    }

    // MARK: Requests (storage, device.info, device.keepAwake, net.browse)

    /// The storage path rule of packages/bridge/src/protocol.ts (`STORAGE_PATH_PATTERN`).
    private static let storagePath = try! NSRegularExpression(
        pattern: #"^(?!.*(?:^|/)\.{1,2}(?:/|$))[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$"#
    )

    /// A DNS-SD service type, as packages/bridge/src/protocol.ts (`SERVICE_TYPE_PATTERN`), and the longest look.
    private static let serviceType = try! NSRegularExpression(pattern: #"^_[A-Za-z0-9-]{1,63}\._(?:tcp|udp)$"#)
    private static let maxBrowseMs = 10_000

    private static func isValidStoragePath(_ path: String) -> Bool {
        path.count <= 255 && storagePath.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil
    }

    private func request(_ id: UInt32, _ payload: Data) {
        guard let request = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
              let op = request["op"] as? String
        else {
            sendError(id, "invalid request")
            return
        }
        if op == "device.info" {
            sendJson(.response, id, Self.deviceInfo())
            return
        }
        if op.hasPrefix("app.") {
            answerUpdates(id, op, request)
            return
        }
        if op == "net.browse" {
            guard let type = request["type"] as? String,
                  Self.serviceType.firstMatch(in: type, range: NSRange(type.startIndex..., in: type)) != nil,
                  let timeoutMs = request["timeoutMs"] as? Int, (1...Self.maxBrowseMs).contains(timeoutMs)
            else {
                sendError(id, "invalid request")
                return
            }
            ServiceBrowser.browse(type: type, timeoutMs: timeoutMs) { [weak self] services in
                self?.sendJson(.response, id, ["services": services])
            }
            return
        }
        if op == "device.keepAwake" {
            guard let enabled = request["enabled"] as? Bool else {
                sendError(id, "invalid request")
                return
            }
            // The screen stays on while the app is shown (requests arrive on the main thread).
            UIApplication.shared.isIdleTimerDisabled = enabled
            sendJson(.response, id, [:])
            return
        }
        if op == "device.setBrightness" {
            let value = request["level"]
            if value is NSNull {
                setBrightness(nil)
            } else if let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), (0...1).contains(number.doubleValue) {
                setBrightness(number.doubleValue)
            } else {
                sendError(id, "invalid request")
                return
            }
            sendJson(.response, id, [:])
            return
        }
        if op == "device.watchSensor" {
            guard let sensor = request["sensor"] as? String, sensor == "proximity" || sensor == "light",
                  let enabled = request["enabled"] as? Bool
            else {
                sendError(id, "invalid request")
                return
            }
            guard sensor == "proximity", Self.hasProximitySensor else {
                sendError(id, "this device has no \(sensor) sensor")
                return
            }
            sendJson(.response, id, [:])
            proximityWanted = enabled
            if enabled {
                startProximity()
            } else {
                UIDevice.current.isProximityMonitoringEnabled = false
            }
            return
        }

        let root = storageRoot
        storageQueue.async { [weak self] in
            let result = Result { try Self.answerStorage(op, request, root) }
            DispatchQueue.main.async {
                guard let self else { return }
                switch result {
                case .success(let answer?): self.sendJson(.response, id, answer)
                case .success(nil): self.sendError(id, "invalid request")
                case .failure(let error): self.sendError(id, error.localizedDescription)
                }
            }
        }
    }

    /// The answer to a storage request, or nil when it is not valid. On the storage queue only.
    private static func answerStorage(_ op: String, _ request: [String: Any], _ root: URL) throws -> [String: Any]? {
        let files = FileManager.default
        func file(_ key: String) -> URL? {
            guard let path = request[key] as? String, isValidStoragePath(path) else { return nil }
            return root.appendingPathComponent(path)
        }

        switch op {
        case "storage.read":
            guard let url = file("path") else { return nil }
            guard files.fileExists(atPath: url.path) else { return ["data": NSNull()] }
            return ["data": try Data(contentsOf: url).base64EncodedString()]
        case "storage.write":
            guard let url = file("path"),
                  let text = request["data"] as? String,
                  let data = Data(base64Encoded: text)
            else { return nil }
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            // Written to a temporary file and moved over the old one, so a reader never sees half a file.
            try data.write(to: url, options: .atomic)
            return [:]
        case "storage.list":
            guard let prefix = request["prefix"] as? String else { return nil }
            let bare = prefix.hasSuffix("/") ? String(prefix.dropLast()) : prefix
            guard prefix.isEmpty || isValidStoragePath(bare) else { return nil }
            let rootPath = root.resolvingSymlinksInPath().path
            var paths: [String] = []
            if let walker = files.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey]) {
                for case let url as URL in walker {
                    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { continue }
                    let full = url.resolvingSymlinksInPath().path
                    guard full.hasPrefix(rootPath + "/") else { continue }
                    let relative = String(full.dropFirst(rootPath.count + 1))
                    if isValidStoragePath(relative) && relative.hasPrefix(prefix) {
                        paths.append(relative)
                    }
                }
            }
            return ["paths": paths.sorted()]
        case "storage.remove":
            guard let url = file("path") else { return nil }
            if files.fileExists(atPath: url.path) {
                try files.removeItem(at: url)
            }
            return [:]
        default:
            return nil
        }
    }

    /// `app.updateStatus`, `app.checkForUpdates`, `app.applyUpdate`, `app.ready`, `app.setChannel`
    /// (app-updates AU-27), on the main thread; a check answers once it is done.
    private func answerUpdates(_ id: UInt32, _ op: String, _ request: [String: Any]) {
        guard let updates else {
            sendError(id, "updates are not available in this host")
            return
        }
        switch op {
        case "app.updateStatus":
            sendJson(.response, id, updates.status())
        case "app.checkForUpdates":
            updates.check { [weak self, weak updates] in
                guard let self, let updates else { return }
                self.sendJson(.response, id, updates.status())
            }
        case "app.applyUpdate":
            if updates.apply() {
                sendJson(.response, id, [:])
            } else {
                sendError(id, "no update is ready")
            }
        case "app.ready":
            updates.ready()
            sendJson(.response, id, [:])
        case "app.setChannel":
            guard let channel = request["channel"] as? String, channel == "test" || channel == "stable" else {
                sendError(id, "invalid request")
                return
            }
            updates.setChannel(channel)
            sendJson(.response, id, updates.status())
        default:
            sendError(id, "invalid request")
        }
    }

    private static func deviceInfo() -> [String: Any] {
        var system = utsname()
        uname(&system)
        let machine = withUnsafeBytes(of: &system.machine) { bytes in
            String(decoding: bytes.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        // On a simulator `machine` is the Mac's architecture; the simulated model is in the environment.
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine
        // The light sensor is not open to apps; the proximity sensor is the iPhone's only.
        return [
            "platform": "ios", "osVersion": UIDevice.current.systemVersion, "model": model,
            "brightness": true, "sensors": hasProximitySensor ? ["proximity"] : [],
        ]
    }

    // MARK: Sending

    // The rules of packages/bridge/src/redact.ts, in the same order.
    private static let redactions: [(NSRegularExpression, String)] = [
        (#"([a-z][a-z0-9+.-]*://)[^\s/@]+@"#, "$1***@"),
        (#"\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)(["']?\s*[:=]\s*["']?)(?:(?:basic|bearer|token|digest)\s+)?[^\s"',;]+"#, "$1$2***"),
        (#"\b(basic|bearer|token|digest)\s+[A-Za-z0-9._~+/=-]+"#, "$1 ***"),
        (#"([?&](?:access_token|token|apikey|api_key|key|password|pass|secret|auth)=)[^&\s#"']+"#, "$1***"),
    ].map { (try! NSRegularExpression(pattern: $0.0, options: .caseInsensitive), $0.1) }

    /// Masks credentials in messages sent to the app (decision §12).
    static func redact(_ text: String) -> String {
        redactions.reduce(text) { result, rule in
            rule.0.stringByReplacingMatches(in: result, range: NSRange(result.startIndex..., in: result), withTemplate: rule.1)
        }
    }

    private func sendJson(_ type: FrameType, _ channelId: UInt32, _ value: [String: Any]) {
        send(type, channelId, (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{}".utf8))
    }

    private func sendError(_ channelId: UInt32, _ message: String) {
        sendJson(.error, channelId, ["message": Self.redact(message)])
    }

    private func send(_ type: FrameType, _ channelId: UInt32, _ payload: Data) {
        var frame = Data(capacity: Self.headerBytes + payload.count)
        frame.append(type.rawValue)
        Self.appendUInt32(channelId, to: &frame)
        Self.appendUInt32(UInt32(payload.count), to: &frame)
        frame.append(payload)
        // Base64 has no characters that need escaping inside a JavaScript string literal.
        webView?.evaluateJavaScript("window.__casaBridgeReceive('\(frame.base64EncodedString())')")
    }

    private static func readUInt32(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        (UInt32(bytes[offset]) << 24) | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8) | UInt32(bytes[offset + 3])
    }

    private static func appendUInt32(_ value: UInt32, to data: inout Data) {
        data.append(contentsOf: [
            UInt8(truncatingIfNeeded: value >> 24), UInt8(truncatingIfNeeded: value >> 16),
            UInt8(truncatingIfNeeded: value >> 8), UInt8(truncatingIfNeeded: value),
        ])
    }

    private protocol Channel: AnyObject {
        func write(_ data: Data)
        /// Requested by the app.
        func close()
        /// Drops the channel without telling the page (it is gone or reloading).
        func cancel()
    }

    private final class TcpChannel: Channel {
        private let id: UInt32
        private let connection: NWConnection
        private weak var owner: BridgeHost?
        private var opened = false
        private var finished = false

        init(id: UInt32, host: String, port: NWEndpoint.Port, owner: BridgeHost) {
            self.id = id
            self.owner = owner
            let tcp = NWProtocolTCP.Options()
            tcp.noDelay = true
            tcp.connectionTimeout = 10
            connection = NWConnection(
                host: NWEndpoint.Host(host),
                port: port,
                using: NWParameters(tls: nil, tcp: tcp)
            )
            connection.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    guard !self.opened else { return }
                    self.opened = true
                    self.owner?.send(.response, self.id, Data())
                    self.receive()
                case .waiting(let error):
                    // No route or connection refused. A dashboard peer is either there or not,
                    // so report it instead of waiting for the network to change.
                    self.finish(error.localizedDescription)
                case .failed(let error):
                    self.finish(error.localizedDescription)
                default:
                    break
                }
            }
            connection.start(queue: .main)
        }

        private func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
                [weak self] data, _, isComplete, error in
                guard let self, !self.finished else { return }
                if let data, !data.isEmpty { self.owner?.send(.data, self.id, data) }
                if let error {
                    self.finish(error.localizedDescription)
                } else if isComplete {
                    self.finish(nil)
                } else {
                    self.receive()
                }
            }
        }

        /// One `written` event per data frame, sent once the bytes are handed to the network stack.
        func write(_ data: Data) {
            connection.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self, !self.finished else { return }
                if let error {
                    self.finish(error.localizedDescription)
                } else {
                    self.owner?.send(.event, self.id, BridgeHost.written)
                }
            })
        }

        /// Requested by the app. Sends are processed in order, so this runs after pending writes.
        func close() {
            connection.send(content: nil, completion: .contentProcessed { [weak self] _ in
                self?.finish(nil)
            })
        }

        /// Drops the connection without telling the page (it is gone or reloading).
        func cancel() {
            finished = true
            connection.cancel()
        }

        private func finish(_ reason: String?) {
            guard !finished else { return }
            finished = true
            connection.cancel()
            guard let owner, owner.channels[id] === self else { return }
            owner.channels[id] = nil
            if opened {
                owner.send(.close, id, Data(BridgeHost.redact(reason ?? "").utf8))
            } else {
                owner.sendError(id, reason ?? "connection failed")
            }
        }
    }
    /// One HTTP request on its own ephemeral session: no cache, no cookies, as the Node and Android
    /// hosts. The timeout covers the whole exchange, body included; a close from the app cancels
    /// it. URLSession follows redirects, unless the request says `redirect: "manual"`, and decodes gzip
    /// itself. With `tls`, the server is trusted by `DeviceTrust` alone.
    private final class HttpChannel: NSObject, Channel, URLSessionDataDelegate {
        private let id: UInt32
        private weak var owner: BridgeHost?
        private var session: URLSession?
        private var headSent = false
        private var finished = false
        private var reason: String?
        private var timer: DispatchWorkItem?
        private let followRedirects: Bool
        private let trust: DeviceTrust?

        init(id: UInt32, request: URLRequest, timeoutMs: Int, followRedirects: Bool, trust: DeviceTrust?, owner: BridgeHost) {
            self.id = id
            self.owner = owner
            self.followRedirects = followRedirects
            self.trust = trust
            super.init()
            let configuration = URLSessionConfiguration.ephemeral
            configuration.urlCache = nil
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.httpCookieStorage = nil
            configuration.httpShouldSetCookies = false
            configuration.timeoutIntervalForRequest = Double(timeoutMs) / 1000
            configuration.timeoutIntervalForResource = Double(timeoutMs) / 1000
            // The session keeps its delegate until it is invalidated in finish or cancel.
            let session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
            self.session = session
            let timer = DispatchWorkItem { [weak self] in self?.abort("timed out after \(timeoutMs) ms") }
            self.timer = timer
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: timer)
            session.dataTask(with: request).resume()
        }

        func write(_ data: Data) {
            NSLog("CasaBridge: data on http channel %u ignored", id)
        }

        func close() { abort("cancelled") }

        func cancel() {
            finished = true
            timer?.cancel()
            session?.invalidateAndCancel()
            session = nil
        }

        private func abort(_ why: String) {
            if reason == nil { reason = why }
            session?.invalidateAndCancel()
        }

        func urlSession(
            _ session: URLSession,
            dataTask: URLSessionDataTask,
            didReceive response: URLResponse,
            completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
        ) {
            guard !finished, let owner, let http = response as? HTTPURLResponse else {
                completionHandler(.cancel)
                return
            }
            var headers: [String: String] = [:]
            for (name, value) in http.allHeaderFields {
                guard let name = name as? String else { continue }
                headers[name.lowercased()] = "\(value)"
            }
            // URLSession has already decoded the body, so these would describe bytes the app never sees.
            headers["content-encoding"] = nil
            headers["content-length"] = nil
            let head: [String: Any] = ["status": http.statusCode, "headers": headers]
            owner.send(.response, id, (try? JSONSerialization.data(withJSONObject: head)) ?? Data())
            headSent = true
            completionHandler(.allow)
        }

        /// Not to be followed: nil makes the redirect itself the response, its location included.
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(followRedirects ? request : nil)
        }

        /// A request with its own trust (`tls`): the server's certificate is judged by it alone, never by
        /// the system's. Evaluated off the main thread, as Apple asks of `SecTrustEvaluateWithError`.
        func urlSession(
            _ session: URLSession,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let space = challenge.protectionSpace
            guard let trust, space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let serverTrust = space.serverTrust else {
                completionHandler(.performDefaultHandling, nil)
                return
            }
            DispatchQueue.global(qos: .userInitiated).async {
                let trusted = trust.evaluate(serverTrust, host: space.host)
                DispatchQueue.main.async { [weak self] in
                    if trusted {
                        completionHandler(.useCredential, URLCredential(trust: serverTrust))
                    } else {
                        if self?.reason == nil { self?.reason = "the server's certificate is not the one the request trusts" }
                        completionHandler(.cancelAuthenticationChallenge, nil)
                    }
                }
            }
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            guard !finished, let owner else { return }
            var offset = data.startIndex
            while offset < data.endIndex {
                let end = min(offset + BridgeHost.maxDataFrameBytes, data.endIndex)
                owner.send(.data, id, data.subdata(in: offset..<end))
                offset = end
            }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            finish(error.map { reason ?? $0.localizedDescription })
        }

        func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
            // Invalidated before the task reported (cancelled while connecting): report it here.
            finish(reason ?? error?.localizedDescription ?? "request failed")
        }

        private func finish(_ failure: String?) {
            guard !finished else { return }
            finished = true
            timer?.cancel()
            session?.finishTasksAndInvalidate()
            session = nil
            guard let owner, owner.channels[id] === self else { return }
            owner.channels[id] = nil
            if headSent {
                owner.send(.close, id, Data(BridgeHost.redact(failure ?? "").utf8))
            } else {
                owner.sendError(id, failure ?? "request failed")
            }
        }
    }

    /// One WebSocket on its own ephemeral session (`URLSessionWebSocketTask`). Each Data frame is
    /// one message, its first byte the kind (text or binary). A close by the peer is reported with
    /// its code and reason; an empty reason is a clean close (1000, or 1005 without a code).
    private final class WsChannel: NSObject, Channel, URLSessionWebSocketDelegate {
        private let id: UInt32
        private weak var owner: BridgeHost?
        private var session: URLSession?
        private var task: URLSessionWebSocketTask?
        private var opened = false
        private var finished = false
        private var closeRequested = false
        private var timer: DispatchWorkItem?

        init(id: UInt32, request: URLRequest, owner: BridgeHost) {
            self.id = id
            self.owner = owner
            super.init()
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpCookieStorage = nil
            configuration.httpShouldSetCookies = false
            // The session keeps its delegate until it is invalidated in finish or cancel.
            let session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
            self.session = session
            let task = session.webSocketTask(with: request)
            self.task = task
            let timer = DispatchWorkItem { [weak self] in self?.finish("connect timed out") }
            self.timer = timer
            DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timer)
            task.resume()
        }

        func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
            guard !finished, let owner else { return }
            opened = true
            timer?.cancel()
            owner.sendJson(.response, id, ["protocol": `protocol` ?? ""])
            receive()
        }

        private func receive() {
            task?.receive { [weak self] result in
                DispatchQueue.main.async {
                    guard let self, !self.finished, let owner = self.owner else { return }
                    guard case .success(let message) = result else {
                        // The close or the failure is reported by the delegate.
                        return
                    }
                    var payload = Data()
                    switch message {
                    case .string(let text):
                        payload.append(BridgeHost.wsText)
                        payload.append(Data(text.utf8))
                    case .data(let data):
                        payload.append(BridgeHost.wsBinary)
                        payload.append(data)
                    @unknown default:
                        return
                    }
                    owner.send(.data, self.id, payload)
                    self.receive()
                }
            }
        }

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
            reason: Data?
        ) {
            let code = closeCode.rawValue
            let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            finish(code == 1000 || code == 1005 ? "" : "\(code) \(text)".trimmingCharacters(in: .whitespaces))
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            // After a close the app asked for, the task ends with a cancellation: a clean close.
            finish(closeRequested ? "" : (error?.localizedDescription ?? ""))
        }

        /// One `written` event per message, once URLSession has sent it.
        func write(_ data: Data) {
            guard let kind = data.first, let task else { return }
            let body = data.dropFirst()
            let message: URLSessionWebSocketTask.Message
            switch kind {
            case BridgeHost.wsText: message = .string(String(decoding: body, as: UTF8.self))
            case BridgeHost.wsBinary: message = .data(Data(body))
            default:
                NSLog("CasaBridge: ws message of unknown kind on channel %u", id)
                return
            }
            task.send(message) { [weak self] error in
                DispatchQueue.main.async {
                    guard let self, !self.finished else { return }
                    if let error {
                        self.finish(error.localizedDescription)
                    } else {
                        self.owner?.send(.event, self.id, BridgeHost.written)
                    }
                }
            }
        }

        func close() {
            closeRequested = true
            task?.cancel(with: .normalClosure, reason: nil)
        }

        func cancel() {
            finished = true
            timer?.cancel()
            task?.cancel(with: .goingAway, reason: nil)
            session?.invalidateAndCancel()
            session = nil
        }

        private func finish(_ reason: String) {
            guard !finished else { return }
            finished = true
            timer?.cancel()
            task?.cancel(with: .normalClosure, reason: nil)
            session?.finishTasksAndInvalidate()
            session = nil
            guard let owner, owner.channels[id] === self else { return }
            owner.channels[id] = nil
            if opened {
                owner.send(.close, id, Data(BridgeHost.redact(reason).utf8))
            } else {
                owner.sendError(id, reason.isEmpty ? "connection failed" : reason)
            }
        }
    }
}

import CryptoKit
import Foundation

/// The iOS shell's updates of the app (docs/specs/app-updates.md AU-21 to AU-27), as the Node and
/// Android shells' (@tilez/bridge-node's `updates/`, `AppUpdates.kt`): the built-in bundle in the app's
/// `www` folder, and the releases downloaded from tilez-cloud in `Application Support/bundles/<build>/`,
/// out of the bridge's `storage` reach, with `state.json` beside them. A release is checked against
/// the keys below before anything else is read; only the files no kept bundle has are downloaded,
/// each against its size and hash. A pending release becomes active at the next load of the page,
/// on trial until the page says it started (`app.ready`); one that does not, within a minute or in
/// three loads, is gone back from. Main thread only, but for the downloads.
final class AppUpdates {
    /// The public keys of releases (AU-12); the same as @tilez/bridge-node's (release_keys.test.ts).
    static let releaseKeys: [String] = ["MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcmFVqDnpeMNf+8dzEmDLKewHwCv7XLUEBUcSoIDPJC0zLqgZQg9pyLZ1ESwX62C+TQieasgZP5x9j6uBMCZHQg=="]
    static let developmentKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEYU+Cx/SmtrIExK5GC0NXB/VNLsIEOoekIoa9KglIOFQi3f/lMn3bqQgwDXpk3Tz79xTAlkRbjWi8c3ADTmvxTA=="
    static let server = "https://cloud.tilezapp.com"

    private static let manifestName = "manifest.json"
    private static let maxTrialLoads = 3
    private static let trialSeconds = 60.0
    private static let firstCheckSeconds = 30.0
    private static let checkSeconds = 6 * 60 * 60.0
    private static let jitterSeconds = 30 * 60.0
    private static let segment = try! NSRegularExpression(pattern: "^[A-Za-z0-9._-]+$")
    private static let sha256Pattern = try! NSRegularExpression(pattern: "^[0-9a-f]{64}$")

    /// A release's manifest (AU-10), as apps/app/vite/release_manifest.ts writes it.
    struct Manifest {
        struct Entry {
            let path: String
            let size: Int
            let sha256: String
        }

        let build: Int
        let version: String
        let bridgeLevel: Int
        let files: [Entry]

        /// The manifest in `data`, or nil when it is not one the shell can serve safely.
        init?(_ data: Data) {
            func matches(_ pattern: NSRegularExpression, _ text: String) -> Bool {
                pattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
            }
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  json["format"] as? Int == 1, json["entry"] as? String == "index.html",
                  let build = json["build"] as? Int, build > 0,
                  let bridgeLevel = json["bridgeLevel"] as? Int, bridgeLevel > 0,
                  let version = json["version"] as? String, !version.isEmpty,
                  let list = json["files"] as? [[String: Any]]
            else { return nil }
            var files: [Entry] = []
            for file in list {
                guard let path = file["path"] as? String, path.count <= 200,
                      path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ matches(AppUpdates.segment, String($0)) && $0 != "." && $0 != ".." }),
                      let size = file["size"] as? Int, size >= 0,
                      let sha = file["sha256"] as? String, matches(AppUpdates.sha256Pattern, sha)
                else { return nil }
                files.append(Entry(path: path, size: size, sha256: sha))
            }
            guard Set(files.map(\.path)).count == files.count, files.contains(where: { $0.path == "index.html" }) else { return nil }
            self.build = build
            self.version = version
            self.bridgeLevel = bridgeLevel
            self.files = files
        }

        /// Whether `signature` (base64 of a DER ECDSA signature) is one of `keys` over `data`.
        static func isSigned(_ data: Data, signature: String, keys: [String]) -> Bool {
            guard let signed = Data(base64Encoded: signature),
                  let ecdsa = try? P256.Signing.ECDSASignature(derRepresentation: signed)
            else { return false }
            return keys.contains { key in
                guard let der = Data(base64Encoded: key), let publicKey = try? P256.Signing.PublicKey(derRepresentation: der) else { return false }
                return publicKey.isValidSignature(ecdsa, for: data)
            }
        }
    }

    let enabled: Bool
    private let builtIn: URL
    private let root: URL
    private let server: URL
    private let keys: [String]
    private let builtInManifest: Manifest?
    private var state: [String: Any]
    private var served: Int?
    private var checking = false
    private var trialTimer: DispatchWorkItem?
    /// Loads the page anew, from whichever bundle `webRoot` then names.
    var load: () -> Void = {}

    init(builtIn: URL, enabled: Bool, server: String, keys: [String]) {
        self.builtIn = builtIn
        self.enabled = enabled
        self.server = URL(string: server) ?? URL(string: Self.server)!
        self.keys = keys
        root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("bundles", isDirectory: true)
        builtInManifest = (try? Data(contentsOf: builtIn.appendingPathComponent(Self.manifestName))).flatMap(Manifest.init)
        state = (try? Data(contentsOf: root.appendingPathComponent("state.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        // A store update with a newer built-in bundle makes the downloaded ones that are not newer useless.
        for key in ["active", "previous", "pending"] where downloaded(build(key)) == nil {
            state[key] = nil
        }
    }

    private func build(_ key: String) -> Int? { state[key] as? Int }

    private func dir(_ build: Int) -> URL { root.appendingPathComponent(String(build), isDirectory: true) }

    private var bad: [Int] { state["bad"] as? [Int] ?? [] }

    /// A downloaded release, if it is there whole and newer than the built-in bundle.
    private func downloaded(_ build: Int?) -> Manifest? {
        guard let build, build > (builtInManifest?.build ?? 0),
              let manifest = (try? Data(contentsOf: dir(build).appendingPathComponent(Self.manifestName))).flatMap(Manifest.init),
              manifest.build == build
        else { return nil }
        return manifest
    }

    private func save() {
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        if let data = try? JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: root.appendingPathComponent("state.json"), options: .atomic)
        }
    }

    /// Deletes the folders no part of the state names: older releases, unfinished downloads.
    private func cleanUp() {
        let kept = Set(["active", "previous", "pending"].compactMap { build($0) }.filter { downloaded($0) != nil }.map(String.init))
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        for name in names where name != "state.json" && !kept.contains(name) {
            try? FileManager.default.removeItem(at: root.appendingPathComponent(name))
        }
    }

    /// The folder the page is served from, until the next load.
    var webRoot: URL { served.map(dir) ?? builtIn }

    /// Whether a release is on trial: a page that crashes then is loaded again.
    var isOnTrial: Bool { state["trial"] != nil }

    /// Before each load of the page: a pending release becomes active, on trial.
    func beforeLoad() {
        trialTimer?.cancel()
        guard enabled else { return }
        if let pending = downloaded(build("pending")),
           pending.build > (downloaded(build("active"))?.build ?? builtInManifest?.build ?? 0), !bad.contains(pending.build) {
            state["previous"] = build("active")
            state["active"] = pending.build
            state["trial"] = pending.build
            state["trialLoads"] = 0
            state["pending"] = nil
        }
        if state["trial"] != nil {
            state["trialLoads"] = (state["trialLoads"] as? Int ?? 0) + 1
            if (state["trialLoads"] as? Int ?? 0) > Self.maxTrialLoads {
                _ = goBack()
            }
        }
        save()
        cleanUp()
        served = downloaded(build("active"))?.build
        if state["trial"] != nil {
            let timer = DispatchWorkItem { [weak self] in
                guard let self, self.goBack() else { return }
                NSLog("updates: the release did not start within a minute; back to the one before")
                self.load()
            }
            trialTimer = timer
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.trialSeconds, execute: timer)
        }
    }

    private func goBack() -> Bool {
        guard let trial = build("trial") else { return false }
        state["bad"] = bad + [trial]
        state["active"] = build("previous")
        state["previous"] = nil
        state["trial"] = nil
        state["trialLoads"] = nil
        save()
        cleanUp()
        served = downloaded(build("active"))?.build
        return true
    }

    /// The page said it started (`app.ready`).
    func ready() {
        trialTimer?.cancel()
        if state["trial"] != nil {
            state["trial"] = nil
            state["trialLoads"] = nil
            save()
        }
    }

    /// Loads the pending release now (`app.applyUpdate`); false when there is none.
    func apply() -> Bool {
        guard enabled, let pending = downloaded(build("pending")) else { return false }
        NSLog("updates: the page asked for release \(pending.build)")
        DispatchQueue.main.async { self.load() }
        return true
    }

    func setChannel(_ channel: String) {
        state["channel"] = channel
        save()
        check {}
    }

    /// What `app.updateStatus` answers (AU-27).
    func status() -> [String: Any] {
        let active = downloaded(served)
        var status: [String: Any] = [
            "enabled": enabled,
            "active": [
                "build": active?.build ?? builtInManifest?.build ?? 0,
                "version": active?.version ?? builtInManifest?.version ?? "unknown",
                "source": active == nil ? "built-in" : "downloaded",
            ],
            "channel": state["channel"] as? String ?? "stable",
        ]
        if let pending = downloaded(build("pending")) {
            status["pending"] = ["build": pending.build, "version": pending.version]
        }
        status["lastCheck"] = state["lastCheck"]
        status["error"] = state["error"]
        if state["storeUpdate"] as? Bool == true {
            status["storeUpdate"] = true
        }
        return status
    }

    /// Checks 30 s after the start, then every 6 hours or so.
    func scheduleChecks() {
        guard enabled else { return }
        func next(after seconds: Double) {
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
                self?.check { next(after: Self.checkSeconds + Double.random(in: 0...Self.jitterSeconds)) }
            }
        }
        next(after: Self.firstCheckSeconds)
    }

    /// Checks tilez-cloud now and downloads what it has; `done` on the main thread.
    func check(_ done: @escaping () -> Void) {
        guard enabled, !checking else {
            done()
            return
        }
        checking = true
        let have = max(downloaded(served)?.build ?? builtInManifest?.build ?? 0, downloaded(build("pending"))?.build ?? 0)
        let channel = state["channel"] as? String ?? "stable"
        let badBuilds = bad
        let kept = [downloaded(served), downloaded(build("pending"))].compactMap { $0 }
        let builtIn = builtInManifest
        DispatchQueue.global(qos: .utility).async {
            let outcome = Result { try self.fetchRelease(have: have, channel: channel, bad: badBuilds, kept: kept, builtIn: builtIn) }
            DispatchQueue.main.async {
                self.checking = false
                switch outcome {
                case .success(let result):
                    self.state["lastCheck"] = ISO8601DateFormatter().string(from: Date())
                    self.state["storeUpdate"] = result.answer["storeUpdate"] as? Bool == true
                    self.state["error"] = nil
                    if let manifest = result.pending {
                        try? FileManager.default.removeItem(at: self.dir(manifest.build))
                        try? FileManager.default.moveItem(at: self.root.appendingPathComponent("\(manifest.build).partial"), to: self.dir(manifest.build))
                        self.state["pending"] = manifest.build
                    }
                    self.save()
                    self.cleanUp()
                case .failure(let error):
                    NSLog("updates: the check failed: \(error.localizedDescription)")
                    self.state["error"] = error.localizedDescription
                    self.save()
                }
                done()
            }
        }
    }

    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    /// One GET, waited for: off the main thread only.
    private func get(_ path: String) throws -> Data {
        guard let url = URL(string: path, relativeTo: server) else { throw Failure("no address for \(path)") }
        var outcome: Result<Data, Error> = .failure(Failure("no answer from tilez-cloud"))
        let done = DispatchSemaphore(value: 0)
        let task = URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 60)) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if let error {
                outcome = .failure(error)
            } else if status != 200 {
                outcome = .failure(Failure("tilez-cloud answered \(status)"))
            } else {
                outcome = .success(data ?? Data())
            }
            done.signal()
        }
        task.resume()
        done.wait()
        return try outcome.get()
    }

    /// Off the main thread: asks for the newest release, and stages it in `<build>.partial`.
    private func fetchRelease(have: Int, channel: String, bad: [Int], kept: [Manifest], builtIn: Manifest?) throws -> (answer: [String: Any], pending: Manifest?) {
        let answerData = try get("/api/app/latest?channel=\(channel)&bridgeLevel=\(BridgeHost.level)&build=\(have)&shell=ios")
        guard let answer = try JSONSerialization.jsonObject(with: answerData) as? [String: Any] else { throw Failure("tilez-cloud's answer is not JSON") }
        guard let release = answer["release"] as? [String: Any] else { return (answer, nil) }
        let number = release["build"] as? Int ?? 0
        guard let text = release["manifest"] as? String, let bytes = Data(base64Encoded: text),
              let signature = release["signature"] as? String,
              Manifest.isSigned(bytes, signature: signature, keys: keys)
        else { throw Failure("release \(number) is not signed with a key this app takes") }
        guard let manifest = Manifest(bytes) else { throw Failure("release \(number): its manifest is not as it should be") }
        guard manifest.bridgeLevel <= BridgeHost.level, manifest.build > have, !bad.contains(manifest.build) else { return (answer, nil) }

        let files = FileManager.default
        let staging = root.appendingPathComponent("\(manifest.build).partial", isDirectory: true)
        try? files.removeItem(at: staging)
        try files.createDirectory(at: staging, withIntermediateDirectories: true)
        var fetched = 0
        for file in manifest.files {
            let target = staging.appendingPathComponent(file.path)
            try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            if let source = keptFile(file.sha256, kept: kept, builtIn: builtIn) {
                try files.copyItem(at: source, to: target)
                continue
            }
            let data = try get("/api/app/files/\(file.sha256)")
            let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            guard data.count == file.size, hash == file.sha256 else { throw Failure("release \(manifest.build): \(file.path) is not the file its manifest names") }
            try data.write(to: target)
            fetched += 1
        }
        try bytes.write(to: staging.appendingPathComponent(Self.manifestName))
        NSLog("updates: release \(manifest.build) (\(manifest.version)) is ready, \(fetched) of \(manifest.files.count) files downloaded")
        return (answer, manifest)
    }

    /// A file of this hash in a bundle kept (the active one, the pending one, the built-in one).
    private func keptFile(_ sha256: String, kept: [Manifest], builtIn: Manifest?) -> URL? {
        for manifest in kept {
            if let entry = manifest.files.first(where: { $0.sha256 == sha256 }) {
                let url = dir(manifest.build).appendingPathComponent(entry.path)
                if FileManager.default.fileExists(atPath: url.path) { return url }
            }
        }
        if let entry = builtIn?.files.first(where: { $0.sha256 == sha256 }) {
            let url = self.builtIn.appendingPathComponent(entry.path)
            if FileManager.default.fileExists(atPath: url.path) { return url }
        }
        return nil
    }
}

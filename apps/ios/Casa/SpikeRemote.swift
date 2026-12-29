#if DEBUG
import Foundation
import Network
import WebKit

/// Spike-only scaffolding (thrown away at the gate), compiled into debug builds only: lets the
/// report scripts drive the page, because WKWebView has no DevTools port.
///
/// Off unless the app is started with the environment variable `CASA_SPIKE_PORT`. It then listens
/// on that TCP port, on all interfaces, and evaluates each received line as a JavaScript
/// expression in the page. The answer is one line of JSON: `{"value": "<JSON text>"}` or
/// `{"error": "..."}`. Used by `--ios host:port` of scripts/spike-report.mjs and video-report.mjs.
final class SpikeRemote {
    private let listener: NWListener
    private weak var webView: WKWebView?

    init?(webView: WKWebView) {
        guard let text = ProcessInfo.processInfo.environment["CASA_SPIKE_PORT"],
              let number = UInt16(text),
              let port = NWEndpoint.Port(rawValue: number),
              let listener = try? NWListener(using: .tcp, on: port)
        else { return nil }
        self.listener = listener
        self.webView = webView
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: .main)
            self?.read(connection, Data())
        }
        listener.start(queue: .main)
        NSLog("CasaSpike: remote evaluation on port %d", Int(number))
    }

    private func read(_ connection: NWConnection, _ pending: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
            [weak self] data, _, isComplete, error in
            guard let self else { return }
            var buffer = pending
            if let data { buffer.append(data) }
            while let newline = buffer.firstIndex(of: 0x0A) {
                let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self)
                buffer = Data(buffer[buffer.index(after: newline)...])
                self.evaluate(line, connection)
            }
            if error != nil || isComplete {
                connection.cancel()
            } else {
                self.read(connection, buffer)
            }
        }
    }

    private func evaluate(_ expression: String, _ connection: NWConnection) {
        guard let webView else { return }
        // The expression is part of the function body, not passed to eval(): the page's
        // Content-Security-Policy does not apply to it.
        webView.callAsyncJavaScript(
            "return JSON.stringify((await (\(expression))) ?? null)",
            arguments: [:],
            in: nil,
            in: .page
        ) { result in
            let answer: [String: String]
            switch result {
            case .success(let value):
                answer = ["value": value as? String ?? "null"]
            case .failure(let error):
                let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
                answer = ["error": message ?? error.localizedDescription]
            }
            var line = (try? JSONSerialization.data(withJSONObject: answer)) ?? Data("{}".utf8)
            line.append(0x0A)
            connection.send(content: line, completion: .contentProcessed { _ in })
        }
    }
}
#endif

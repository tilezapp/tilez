import Foundation
import WebKit

/// Serves the web app under `casa://app/`: the bundled `www` folder, or a release downloaded since
/// (AppUpdates.swift), whichever `root` names at each request; it changes only between loads.
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "casa"
    static let host = "app"
    static let entryURL = URL(string: "\(scheme)://\(host)/index.html")!

    private let rootOf: () -> URL

    init(root: @escaping () -> URL) {
        rootOf = root
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.host == Self.host else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let root = rootOf().standardizedFileURL
        let path = (url.path.isEmpty || url.path == "/") ? "/index.html" : url.path
        let file = root.appendingPathComponent(path).standardizedFileURL

        // Refuse path traversal out of the web root.
        guard file.path.hasPrefix(root.path + "/") else {
            respond(urlSchemeTask, url: url, status: 403, body: Data("Forbidden".utf8), mime: "text/plain")
            return
        }
        guard let data = try? Data(contentsOf: file) else {
            respond(urlSchemeTask, url: url, status: 404, body: Data("Not found".utf8), mime: "text/plain")
            return
        }
        respond(urlSchemeTask, url: url, status: 200, body: data, mime: Self.mimeType(for: file))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func respond(_ task: WKURLSchemeTask, url: URL, status: Int, body: Data, mime: String) {
        var headers = [
            "Content-Type": mime,
            "Content-Length": String(body.count),
            // Module scripts are fetched in CORS mode.
            "Access-Control-Allow-Origin": "*",
        ]
        // Everything under /sandbox/ (driver and probe workers) gets no network access, and
        // scripts only from the app and blob: URLs (an installed driver's module).
        if url.path.hasPrefix("/sandbox/") {
            headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self' blob:"
        }
        let response = HTTPURLResponse(
            url: url,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    private static func mimeType(for file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "map": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "woff2": return "font/woff2"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }
}

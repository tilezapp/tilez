import SwiftUI
import WebKit

struct WebContainerView: UIViewRepresentable {
    /// Called once, when the page's splash is on screen (its message), the page failed to load, or
    /// the page loaded but sent nothing for a while.
    let onLoaded: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onLoaded: onLoaded) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()

        // Host info for the app; mirrors HostInfo in @tilez/bridge. The locale is the regional format,
        // which the page cannot read itself.
        let locale = Locale.current.identifier(.bcp47)
        // The app's whole version (apps/app/package.json, four numbers since 2026-11-06), as the other
        // shells say it; Apple's CFBundleShortVersionString holds only its first three. Digits and dots.
        let version = Bundle.main.object(forInfoDictionaryKey: "CasaAppVersion") as? String
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            ?? "0.0.0"
        let hostInfo = WKUserScript(
            source: "window.casaHost={shell:'ios',shellVersion:'\(version)',bridgeLevel:\(BridgeHost.level),"
                + "platform:'ios',bridgeEncoding:'base64',locale:'\(locale)'};",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        configuration.userContentController.addUserScript(hostInfo)
        // The frame transport of @tilez/bridge; BridgeHost checks main frame and origin itself.
        configuration.userContentController.add(context.coordinator.bridge, name: BridgeHost.handlerName)
        // The page's splash is painted with its font (index.html).
        configuration.userContentController.add(context.coordinator, name: Coordinator.splashHandlerName)

        let webRoot = Bundle.main.url(forResource: "www", withExtension: nil)
        if let webRoot {
            // The built-in bundle, or a release downloaded from tilez-cloud since (AppUpdates.swift).
            let updates = context.coordinator.makeUpdates(builtIn: webRoot)
            configuration.setURLSchemeHandler(
                AppSchemeHandler(root: { updates.webRoot }),
                forURLScheme: AppSchemeHandler.scheme
            )
        }

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        context.coordinator.bridge.webView = webView
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        // The page always gets the whole screen and keeps clear of the safe area itself
        // (viewport-fit=cover, env(safe-area-inset-*)). Adjusting for it here shortened the page by
        // the safe area for a frame at launch, moving the splash 48 pt up on an iPhone 17 Pro.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // An app, not a page: a drag must not pull the whole page away (rubber band). What scrolls
        // inside the page still does.
        webView.scrollView.bounces = false
        #if DEBUG
        webView.isInspectable = true
        context.coordinator.spikeRemote = SpikeRemote(webView: webView)
        #endif

        if let updates = context.coordinator.updates {
            updates.load = { [weak webView, weak updates] in
                updates?.beforeLoad()
                webView?.load(URLRequest(url: AppSchemeHandler.entryURL))
            }
            updates.load()
            updates.scheduleChecks()
        } else {
            webView.loadHTMLString(
                "<body style='background:#000;color:#eee;font:16px system-ui'>"
                    + "Web bundle missing. Run <code>node scripts/sync-web.mjs ios</code> and rebuild.</body>",
                baseURL: nil
            )
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        static let splashHandlerName = "casaSplash"
        /// After the page has loaded, the longest wait for its splash message.
        private static let splashWaitSeconds = 2.0

        let bridge = BridgeHost()
        /// The app's updates from tilez-cloud; nil without a built-in bundle.
        private(set) var updates: AppUpdates?
        #if DEBUG
        var spikeRemote: SpikeRemote?
        #endif

        /// A release build updates the app from tilez-cloud (app-updates AU-21); a debug build only when
        /// launched with `-casaUpdates YES` (and `-casaUpdatesServer http://…` for a local tilez-cloud),
        /// and only a debug build takes the development key (AU-12, AU-30).
        func makeUpdates(builtIn: URL) -> AppUpdates {
            #if DEBUG
            let defaults = UserDefaults.standard
            let made = AppUpdates(
                builtIn: builtIn,
                enabled: defaults.bool(forKey: "casaUpdates"),
                server: defaults.string(forKey: "casaUpdatesServer") ?? AppUpdates.server,
                keys: AppUpdates.releaseKeys + [AppUpdates.developmentKey]
            )
            #else
            let made = AppUpdates(builtIn: builtIn, enabled: true, server: AppUpdates.server, keys: AppUpdates.releaseKeys)
            #endif
            updates = made
            bridge.updates = made
            return made
        }
        private var onLoaded: (() -> Void)?

        init(onLoaded: @escaping () -> Void) {
            self.onLoaded = onLoaded
        }

        private func loaded() {
            onLoaded?()
            onLoaded = nil
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == Coordinator.splashHandlerName, message.frameInfo.isMainFrame {
                loaded()
            }
        }

        // didFinish can come before the page is painted: the splash message says when it is.
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.asyncAfter(deadline: .now() + Coordinator.splashWaitSeconds) { [weak self] in
                self?.loaded()
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loaded() }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: Error
        ) { loaded() }

        // A reload or navigation must not leave sockets behind.
        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            bridge.reset()
        }

        // A release on trial whose page crashes is loaded again, and goes after a few times
        // (AppUpdates.swift). Outside a trial a crash is left as it was before updates.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard let updates, updates.isOnTrial else { return }
            NSLog("updates: the page's process ended on trial; loading it again")
            updates.load()
        }

        // Origin lock: only the app origin (and the initial about:blank) may load.
        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            let isApp = url.scheme == AppSchemeHandler.scheme && url.host == AppSchemeHandler.host
            decisionHandler(isApp || url.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
}

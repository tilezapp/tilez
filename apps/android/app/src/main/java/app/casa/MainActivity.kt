package app.casa

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.view.WindowInsets
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : Activity() {
    private lateinit var webView: WebView
    // App-private files of the `storage` bridge operations.
    private val sensors by lazy { DeviceSensors(this) }
    private val bridge by lazy { BridgeHost(java.io.File(filesDir, "storage"), ::keepAwake, ::setBrightness, sensors, ServiceBrowser(this), updates) }
    /** The app's updates from tilez-cloud (AppUpdates.kt); made in onCreate, which knows the build and the intent. */
    private lateinit var updates: AppUpdates
    private var pageUrl = ""

    // Back goes back in the page (the settings lie over the dashboard as history entries) while it
    // can; otherwise the system's back applies. Registered only then, so predictive back still
    // shows going home.
    private val backInPage = OnBackInvokedCallback { webView.goBack() }
    private var isBackInPageRegistered = false
    // The page's file input waiting for the system picker (a dashboard file, a driver's files).
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lockPortraitOnPhones(resources.configuration)

        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        // Debug builds only: `am start --es casaDevUrl http://localhost:5173/` loads the Vite dev
        // server (reached through `adb reverse`) instead of the bundled assets.
        val devUri: Uri? = if (debuggable) intent.getStringExtra(EXTRA_DEV_URL)?.let(Uri::parse) else null

        // A release build updates the app from tilez-cloud (app-updates AU-21); a debug build only when
        // told (`--ez casaUpdates true`, and `--es casaUpdatesServer http://10.0.2.2:8192` for a
        // local tilez-cloud), and only a debug build takes the development key (AU-12, AU-30).
        updates = AppUpdates(
            root = java.io.File(filesDir, "bundles"),
            assets = assets,
            enabled = devUri == null && (!debuggable || intent.getBooleanExtra(EXTRA_UPDATES, false)),
            server = (if (debuggable) intent.getStringExtra(EXTRA_UPDATES_SERVER) else null) ?: UPDATES_SERVER,
            keys = if (debuggable) RELEASE_PUBLIC_KEYS + DEVELOPMENT_PUBLIC_KEY else RELEASE_PUBLIC_KEYS,
            load = ::loadApp,
        )

        // Serves assets/www over https://appassets.androidplatform.net (a secure-context origin), or
        // under the same address a release downloaded since (AppUpdates.kt), fixed until the next load.
        val assetsHandler = WebViewAssetLoader.AssetsPathHandler(this)
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_HOST)
            .addPathHandler("/www/") { path -> releaseFile(path) ?: assetsHandler.handle("www/$path") }
            .addPathHandler("/", assetsHandler)
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            // A page's file input opens the system picker; without this, a WebView ignores it.
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    params: FileChooserParams,
                ): Boolean = showFileChooser(callback, params)
            }
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)?.also {
                    // Everything under /sandbox/ (driver and probe workers) gets no network access.
                    if (request.url.path?.contains("/sandbox/") == true) {
                        it.responseHeaders = mapOf("Content-Security-Policy" to SANDBOX_CSP)
                    }
                }

                // A reload or navigation must not leave sockets behind.
                override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                    bridge.reset()
                }

                override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                    updateBack()
                }

                // Origin lock: never navigate away from the app origin.
                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean = request.url.host != APP_HOST && request.url.host != devUri?.host
            }
        }

        // Host info and the bridge are available only to pages served from the app origin.
        val appOrigins = setOfNotNull("https://$APP_HOST", devUri?.let { "${it.scheme}://${it.authority}" })
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            val encoding = if (bridge.binary) "binary" else "base64"
            // The version name is the app's version and its commit (`0.26.10201+afe34ae`, build.gradle.kts).
            val version = packageManager.getPackageInfo(packageName, 0).versionName ?: "0.0.0"
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                "window.casaHost={shell:'android',shellVersion:'$version',bridgeLevel:$BRIDGE_LEVEL,platform:'android'," +
                    "bridgeEncoding:'$encoding',locale:'${java.util.Locale.getDefault().toLanguageTag()}'};",
                appOrigins,
            )
        }
        // Injects `window.casaBridge` (postMessage / onmessage), the frame transport of @tilez/bridge.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "casaBridge", appOrigins, bridge)
        }

        // Android draws apps edge to edge (enforced from target SDK 35), so the status bar and the
        // taskbar covered the dashboard. The page is laid out between them instead; hiding them is
        // the kiosk mode of Phase 4.
        val frame = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(webView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
        }
        setContentView(frame)
        pageUrl = devUri?.toString() ?: "https://$APP_HOST/www/index.html"
        loadApp()
        updates.scheduleChecks()
    }

    /** Loads the page anew; a pending release becomes active first, on trial (AppUpdates.kt). */
    private fun loadApp() {
        updates.beforeLoad()
        webView.loadUrl(pageUrl)
    }

    /** A file of the downloaded release the page is served from; null for the built-in bundle, or no such file. */
    private fun releaseFile(path: String): WebResourceResponse? {
        val dir = updates.activeDir() ?: return null
        val file = java.io.File(dir, path.ifEmpty { "index.html" }).canonicalFile
        // Refuse path traversal out of the release's folder.
        if (!file.path.startsWith(dir.canonicalPath + java.io.File.separator) || !file.isFile) return null
        return WebResourceResponse(mimeOf(file.name), if (file.name.endsWith(".html") || file.name.endsWith(".js") || file.name.endsWith(".css")) "utf-8" else null, file.inputStream())
    }

    private fun mimeOf(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html"
        "js", "mjs" -> "text/javascript"
        "css" -> "text/css"
        "json", "map" -> "application/json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "woff2" -> "font/woff2"
        "wasm" -> "application/wasm"
        else -> "application/octet-stream"
    }

    /**
     * Phones stay in portrait, tablets turn freely (the owner, 2026-10-27; iOS likewise, Info.plist).
     * A phone is what Android counts as one: a smallest width below 600 dp. No manifest attribute
     * tells them apart, so it is set here, and again when the screen changes (a foldable opened).
     */
    private fun lockPortraitOnPhones(configuration: Configuration) {
        val isPhone = configuration.smallestScreenWidthDp < TABLET_SMALLEST_WIDTH_DP
        requestedOrientation = if (isPhone) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    // Comes here instead of a restart: the manifest's configChanges include smallestScreenSize.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        lockPortraitOnPhones(newConfig)
    }

    /** `device.keepAwake`: the screen stays on while this window is shown. */
    private fun keepAwake(enabled: Boolean) {
        if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /**
     * `device.setBrightness`: this window's brightness, 0..1, or the system's again (null). Only while
     * the window is shown; the system's own setting is never changed, so nothing stays dim when Tilez closes.
     */
    private fun setBrightness(level: Float?) {
        window.attributes = window.attributes.apply {
            screenBrightness = level ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        }
    }

    private fun updateBack() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val canGoBack = webView.canGoBack()
        if (canGoBack && !isBackInPageRegistered) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, backInPage)
        } else if (!canGoBack && isBackInPageRegistered) {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(backInPage)
        }
        isBackInPageRegistered = canGoBack
    }

    // Android 12 (API 31, 32): before the back callbacks.
    @Deprecated("Replaced by OnBackInvokedCallback from API 33; used below it.")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onResume() {
        super.onResume()
        sensors.resume()
        bridge.lifecycle("foreground")
    }

    override fun onPause() {
        sensors.pause()
        bridge.lifecycle("background")
        super.onPause()
    }

    /**
     * Any file (the page checks what it gets: `accept` lists extensions such as `.json`, which are
     * not MIME types, and pickers filter on those unreliably); several where the page allows it.
     */
    private fun showFileChooser(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        val multiple = params.mode != WebChromeClient.FileChooserParams.MODE_OPEN
        val intent = Intent(Intent.ACTION_GET_CONTENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        return try {
            startActivityForResult(intent, REQUEST_FILES)
            true
        } catch (_: ActivityNotFoundException) {
            fileCallback = null
            false
        }
    }

    @Deprecated("The platform Activity has no result API besides this one")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_FILES) {
            @Suppress("DEPRECATION")
            super.onActivityResult(requestCode, resultCode, data)
            return
        }

        val clip = data?.clipData
        val uris = when {
            resultCode != RESULT_OK -> null
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> data?.data?.let { arrayOf(it) }
        }
        // Null tells the page the choice was cancelled; the input can then be used again.
        fileCallback?.onReceiveValue(uris)
        fileCallback = null
    }

    override fun onDestroy() {
        bridge.reset()
        webView.destroy()
        super.onDestroy()
    }

    private companion object {
        const val APP_HOST = "appassets.androidplatform.net"
        const val EXTRA_DEV_URL = "casaDevUrl"
        const val EXTRA_UPDATES = "casaUpdates"
        const val EXTRA_UPDATES_SERVER = "casaUpdatesServer"
        const val UPDATES_SERVER = "https://cloud.tilezapp.com"
        // Android's own line between phones and tablets (the sw600dp resource qualifier).
        const val TABLET_SMALLEST_WIDTH_DP = 600
        // No connections, and scripts only from the app and blob: URLs (an installed driver's module).
        const val REQUEST_FILES = 1
        const val SANDBOX_CSP = "default-src 'none'; script-src 'self' blob:"
    }
}

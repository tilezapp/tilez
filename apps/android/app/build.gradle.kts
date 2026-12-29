plugins {
    id("com.android.application")
}

// Release builds (docs/android-release.md): the upload key, the build number and the commit
// come from the environment; the key is never in the repository. Without the key a release build
// is unsigned, and Play refuses it; debug builds do not need it.
fun env(name: String): String? = providers.environmentVariable(name).orNull?.takeIf { it.isNotBlank() }

val uploadKeystore = env("CASA_UPLOAD_KEYSTORE")

// The app's version, one for every shell: apps/app/package.json. CI adds the commit it built.
val appVersion = (groovy.json.JsonSlurper().parse(rootProject.file("../app/package.json")) as Map<*, *>)["version"] as String
val buildCommit = env("CASA_BUILD_COMMIT")?.take(7)

// The app's ID: apps/app_ids.xcconfig's, or the official one where the private repository's file is there.
// With CASA_APP_IDS=official (the release workflow) the build stops without it (as scripts/app_ids.mjs).
val officialIds = rootProject.file("../../private/app_ids.xcconfig")
if (env("CASA_APP_IDS") == "official" && !officialIds.exists()) {
    throw GradleException("CASA_APP_IDS is \"official\", but private/app_ids.xcconfig is not there")
}
val appIdLine = Regex("""^\s*CASA_APP_ID\s*=\s*([\w.]+)""")
val appId = listOf(officialIds, rootProject.file("../app_ids.xcconfig"))
    .filter { it.exists() }
    .flatMap { it.readLines() }
    .firstNotNullOf { appIdLine.find(it)?.groupValues?.get(1) }

android {
    // The Kotlin package; the app's identity on the device and in Play is applicationId.
    namespace = "app.casa"
    compileSdk = 36

    defaultConfig {
        // Kept forever once on Play; the same as the iOS bundle id.
        applicationId = appId
        minSdk = 31 // Android 12 (decision §2)
        targetSdk = 36
        // Play wants a higher versionCode with every upload: CI gives its run number.
        versionCode = env("CASA_VERSION_CODE")?.toInt() ?: 1
        versionName = if (buildCommit != null) "$appVersion+$buildCommit" else "$appVersion-dev"
        manifestPlaceholders["appLabel"] = "Tilez"
    }

    signingConfigs {
        if (uploadKeystore != null) {
            create("upload") {
                storeFile = file(uploadKeystore)
                storePassword = env("CASA_UPLOAD_KEYSTORE_PASSWORD")
                keyAlias = env("CASA_UPLOAD_KEY_ALIAS") ?: "upload"
                // A PKCS12 keystore (keytool's default) has one password for the store and the key.
                keyPassword = env("CASA_UPLOAD_KEY_PASSWORD") ?: env("CASA_UPLOAD_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            // Beside the Play build on one device, each with its own storage (and signer).
            applicationIdSuffix = ".debug"
            manifestPlaceholders["appLabel"] = "Tilez dev"
        }
        release {
            // Off for now: the page calls the WebView bridge by name, which R8 would need rules for.
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("upload")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // WebViewAssetLoader (https asset origin = secure context) and document-start script injection.
    implementation("androidx.webkit:webkit:1.17.1")
    // WebSocket client for `net.ws`; the platform has none.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}

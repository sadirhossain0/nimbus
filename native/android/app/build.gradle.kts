plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

/**
 * With -PinPlace=1.13.0 it's that version of the app people use now: the same package and signing key (android/build-apk.sh makes or
 * unpacks it), so it installs over it and finds its sign-in. Without, it's the Preview, which installs beside it.
 */
val inPlace = (findProperty("inPlace") as String?)?.takeIf { it.isNotEmpty() }

android {
    namespace = "app.nimbus.preview"
    compileSdk = 34
    buildToolsVersion = "35.0.0"
    defaultConfig {
        applicationId = if (inPlace != null) "app.nimbus.cloud" else "app.nimbus.cloud.preview"
        minSdk = 24
        targetSdk = 34
        // As android/build-apk.sh counts: 1.2.3 is 10203.
        versionCode = inPlace?.split(".")?.map(String::toInt)?.let { (a, b, c) -> a * 10000 + b * 100 + c } ?: 1
        versionName = inPlace ?: "preview"
        // Only for the kinds of device there's an engine for (engine.sh): the map comes for all of them.
        file("src/main/jniLibs").list()?.let { ndk { abiFilters += it.toList() } }
        manifestPlaceholders["label"] = if (inPlace != null) "Nimbus" else "Nimbus Preview"
    }
    // The current icon, from the app people use now.
    sourceSets["main"].res.srcDir(layout.buildDirectory.dir("icons"))
    if (inPlace != null) {
        val keys = file("../../../android")
        signingConfigs.create("people") {
            storeFile = keys.resolve("nimbus-release.jks")
            storePassword = keys.resolve("keystore.properties").readLines().first { it.startsWith("storePassword=") }.substringAfter("=")
            keyAlias = "nimbus"
            keyPassword = storePassword
        }
        buildTypes.all { signingConfig = signingConfigs["people"] }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
    // The oldest Android this runs on is the one the current app does: nothing newer is used unasked.
    lint { checkOnly += "NewApi"; abortOnError = true; checkDependencies = false }
}

val icons by tasks.registering(Sync::class) {
    from("../../../android/res") { include("mipmap-*/**", "drawable*/ic_launcher_bg.xml") }
    into(layout.buildDirectory.dir("icons"))
}
tasks.named("preBuild") { dependsOn(icons) }

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.10.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-session:1.4.1")
    // The map of where photos were taken.
    implementation("org.maplibre.gl:android-sdk:11.13.5")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
}

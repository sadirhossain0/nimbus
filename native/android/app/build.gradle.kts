plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.nimbus.preview"
    compileSdk = 34
    buildToolsVersion = "35.0.0"
    defaultConfig {
        // Not app.nimbus.cloud: this installs beside the real Nimbus and can't touch its data.
        applicationId = "app.nimbus.cloud.preview"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "preview"
    }
    // The current icon, from the app people use now.
    sourceSets["main"].res.srcDir(layout.buildDirectory.dir("icons"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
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

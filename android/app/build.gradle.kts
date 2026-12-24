plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "reader.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "de.yomu.reader"
        minSdk = 30
        targetSdk = 35
        versionCode = 3
        versionName = "1.2"
    }
    buildFeatures { buildConfig = true }
    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        // Signed with this computer's debug key: fine for installing on your own phone, not for a store.
        release { signingConfig = signingConfigs.getByName("debug") }
    }
    sourceSets["main"].assets.srcDir("generated-assets")
    sourceSets["main"].kotlin.srcDir("src/main/kotlin")
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    packaging { resources.excludes += setOf("META-INF/*", "system_full.dic", "system_core.dic") }
    lint { checkReleaseBuilds = false }
}

dependencies {
    implementation(project(":core"))
    implementation("androidx.webkit:webkit:1.13.0")
}

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "id.warnet.tvagent"
    compileSdk = 35

    defaultConfig {
        applicationId = "id.warnet.tvagent"
        minSdk = 26
        targetSdk = 35
        versionCode = 11
        versionName = "1.13.0"
    }

    signingConfigs {
        val customKs = System.getenv("TV_DEBUG_KEYSTORE_FILE")?.let { file(it) }
        if (customKs != null && customKs.exists()) {
            getByName("debug") {
                storeFile = customKs
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

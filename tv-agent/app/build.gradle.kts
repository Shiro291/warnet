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
        versionCode = 10
        versionName = "1.12.0"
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

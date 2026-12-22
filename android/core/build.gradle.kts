plugins { id("org.jetbrains.kotlin.jvm") }

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
java { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }

dependencies {
    api("com.worksap.nlp:sudachi:0.8.2")
    compileOnly("org.json:json:20240303") // part of Android itself
    testImplementation("org.json:json:20240303")
    testImplementation("org.xerial:sqlite-jdbc:3.47.1.0")
    testImplementation("junit:junit:4.13.2")
}
tasks.test {
    // The parity test compares against output of the PC app; see tools/parity.sh
    listOf("parity", "dict", "sudachi", "glosses").forEach { k -> System.getenv("READER_" + k.uppercase())?.let { systemProperty(k, it) } }
    testLogging { showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.SHORT }
}

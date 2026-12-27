// Run after `tauri android init` (npm run android:init does both).
// Safe to run more than once.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const gen = "src-tauri/gen/android";
const app = join(gen, "app");
if (!existsSync(app)) {
  console.error("Android project not found. Run: npx tauri android init");
  process.exit(1);
}

// 1. Our MainActivity, in the package that matches tauri.conf.json.
const { identifier } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const packageName = identifier.replaceAll("-", "_");
const dir = join(app, "src/main/java", ...packageName.split("."));
mkdirSync(dir, { recursive: true });
const activity = readFileSync("android/MainActivity.kt", "utf8").replace(/^package .*$/m, `package ${packageName}`);
writeFileSync(join(dir, "MainActivity.kt"), activity);

// 2. Stop release shrinking from removing the methods JavaScript calls.
writeFileSync(
  join(app, "proguard-shell.pro"),
  "-keepclassmembers class * {\n    @android.webkit.JavascriptInterface <methods>;\n}\n",
);

// 3. Sign release builds when gen/android/keystore.properties exists.
const gradlePath = join(app, "build.gradle.kts");
let gradle = readFileSync(gradlePath, "utf8");
if (!gradle.includes("signingConfigs")) {
  const signing = `    signingConfigs {
        create("release") {
            val propsFile = rootProject.file("keystore.properties")
            if (propsFile.exists()) {
                val keys = Properties().apply { propsFile.inputStream().use { load(it) } }
                keyAlias = keys.getProperty("keyAlias")
                keyPassword = keys.getProperty("password")
                storeFile = file(keys.getProperty("storeFile"))
                storePassword = keys.getProperty("password")
            }
        }
    }
    buildTypes {`;
  gradle = gradle
    .replace(/^ {4}buildTypes \{/m, signing)
    .replace(
      /getByName\("release"\) \{/,
      `getByName("release") {
            if (rootProject.file("keystore.properties").exists()) {
                signingConfig = signingConfigs.getByName("release")
            }`,
    );
  if (!gradle.includes('signingConfig = signingConfigs.getByName("release")')) {
    console.error("Couldn't add signing to build.gradle.kts. See the README.");
    process.exit(1);
  }
  writeFileSync(gradlePath, gradle);
}

// 4. Launcher icons.
execSync("npx tauri icon app-icon.png", { stdio: "inherit" });
console.log("Android project is ready.");

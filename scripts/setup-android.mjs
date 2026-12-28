// Run after `tauri android init` (npm run android:init does both).
// Safe to run more than once.
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const gen = "src-tauri/gen/android";
const app = join(gen, "app");
if (!existsSync(app)) {
  console.error("Android project not found. Run: npx tauri android init");
  process.exit(1);
}

// 1. Our Kotlin files, in the package that matches tauri.conf.json.
const { identifier } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const packageName = identifier.replaceAll("-", "_");
const dir = join(app, "src/main/java", ...packageName.split("."));
mkdirSync(dir, { recursive: true });
for (const file of readdirSync("android").filter((name) => name.endsWith(".kt"))) {
  const code = readFileSync(join("android", file), "utf8").replace(/^package .*$/m, `package ${packageName}`);
  writeFileSync(join(dir, file), code);
}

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

// 4. Permissions and receivers for reminders.
const manifestPath = join(app, "src/main/AndroidManifest.xml");
let manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes("ReminderReceiver")) {
  const permissions = [
    'POST_NOTIFICATIONS"',
    'RECEIVE_BOOT_COMPLETED"',
    'USE_EXACT_ALARM"',
    'SCHEDULE_EXACT_ALARM" android:maxSdkVersion="32"',
  ]
    .map((p) => `    <uses-permission android:name="android.permission.${p} />\n`)
    .join("");
  const actions = ["BOOT_COMPLETED", "MY_PACKAGE_REPLACED", "TIME_SET", "TIMEZONE_CHANGED"]
    .map((a) => `                <action android:name="android.intent.action.${a}" />\n`)
    .join("");
  const receivers =
    `        <receiver android:name=".ReminderReceiver" android:exported="false" />\n` +
    `        <receiver android:name=".RescheduleReceiver" android:exported="false">\n` +
    `            <intent-filter>\n${actions}            </intent-filter>\n` +
    `        </receiver>\n`;
  manifest = manifest
    .replace(/^([ \t]*)<application\b/m, (match) => permissions + "\n" + match)
    .replace(/^[ \t]*<\/application>/m, (match) => receivers + match);
  if (!manifest.includes("POST_NOTIFICATIONS") || !manifest.includes("ReminderReceiver")) {
    console.error("Couldn't update AndroidManifest.xml.");
    process.exit(1);
  }
  writeFileSync(manifestPath, manifest);
}

// 5. Launcher icons, then our sounds, notification icon and file paths.
execSync("npx tauri icon app-icon.png", { stdio: "inherit" });
cpSync("android/res", join(app, "src/main/res"), { recursive: true });
console.log("Android project is ready.");

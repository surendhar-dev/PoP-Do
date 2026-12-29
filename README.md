# Popdo

A bold, offline to-do list for Android, built with Tauri 2.
HTML, CSS and plain JavaScript draw the screens. Rust holds the rules and saves the data.
No login, no network calls, no web framework.

## Project structure

```
popdo/
├── package.json                 npm scripts and the Tauri CLI
├── package-lock.json
├── app-icon.png / app-icon.svg  original launcher icon
├── README.md
├── SIGNING.md                   one-time key setup for release builds
├── .gitignore
├── .github/workflows/android.yml  build the APK on GitHub
├── android/
│   ├── MainActivity.kt          system bars, keyboard, file picker, permission
│   ├── Reminders.kt             alarms and notifications
│   ├── SoundFiles.kt            keeps the app's copy of a custom MP3
│   └── res/                     3 built-in sounds, notification icon, file paths
├── scripts/setup-android.mjs    applies the Android tweaks after `android init`
├── src/                         the interface
│   ├── index.html               Home, Tasks, Settings, task sheet, confirm dialog
│   ├── styles.css               colours, layout, light/dark, animations
│   ├── js/app.js                draws screens, calls Rust
│   └── fonts/                   Poppins (bundled, so it works offline) + licence
└── src-tauri/                   the Rust app
    ├── Cargo.toml / Cargo.lock
    ├── build.rs
    ├── tauri.conf.json          name, package id, version
    ├── capabilities/default.json
    ├── icons/
    └── src/
        ├── main.rs              desktop entry point
        ├── lib.rs               commands the interface can call
        └── store.rs             tasks, sorting, search, saving, tests
```

`src-tauri/gen/android/` is created by Tauri in step 3. You don't write it by hand.

## Build the APK

### Option A: on GitHub (nothing to install for the build)
1. Set up your signing key once: **[SIGNING.md](SIGNING.md)**.
2. Open **Actions → Build APK → Run workflow**.
3. Download **popdo-apk**, unzip it and open the APK on your phone.

This makes a signed release APK for 64-bit ARM phones.

### Option B: on your computer

**1. Install once**
- [Node.js](https://nodejs.org) 20 or newer
- [Rust](https://rustup.rs) (on Windows also the Microsoft C++ Build Tools)
- Android Studio. In **SDK Manager** install: SDK Platform, Platform-Tools, Build-Tools,
  Command-line Tools and **NDK (Side by side)**, r28 or newer
- On Windows, turn on **Developer Mode** (Tauri needs symbolic links)

Full list: https://v2.tauri.app/start/prerequisites/

**2. Set environment variables** (use your own NDK version number)

macOS / Linux:
```bash
export JAVA_HOME="/path/to/android-studio/jbr"   # macOS: "/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Android/Sdk"          # macOS: "$HOME/Library/Android/sdk"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
```
Windows PowerShell (then open a new window):
```powershell
[Environment]::SetEnvironmentVariable("JAVA_HOME", "C:\Program Files\Android\Android Studio\jbr", "User")
[Environment]::SetEnvironmentVariable("ANDROID_HOME", "$env:LocalAppData\Android\Sdk", "User")
[Environment]::SetEnvironmentVariable("NDK_HOME", "$env:LocalAppData\Android\Sdk\ndk\28.2.13676358", "User")
```

**3. Prepare the project** (inside the `popdo` folder)
```bash
rustup target add aarch64-linux-android
npm install
npm run android:init
```

**4. Build**
```bash
npm run android:apk:debug    # installable right away
```
The APK is under `src-tauri/gen/android/app/build/outputs/apk/`.

To run on a phone with USB debugging on: `npm run android:dev`.

These commands build for 64-bit ARM, which covers most current phones. For an emulator on a PC,
or an old 32-bit phone, add its Rust target and change `--target` in `package.json`
(`x86_64` or `armv7`).

### Signed release APK (smaller, and updates keep your tasks)
1. Create a key once. Back it up; without it you can't update the installed app.
   ```bash
   keytool -genkey -v -keystore upload-keystore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
2. Create `src-tauri/gen/android/keystore.properties` (never commit it):
   ```properties
   password=YOUR_PASSWORD
   keyAlias=upload
   storeFile=/full/path/to/upload-keystore.jks
   ```
   On Windows use forward slashes in the path.
3. `npm run android:apk`

Without `keystore.properties`, the release APK is unsigned and Android won't install it.

## Change things
- **App name / package id:** `productName` and `identifier` in `src-tauri/tauri.conf.json`
  (also the title in `index.html`). Set the id before `android:init`; to change it later,
  delete `src-tauri/gen/android` and run it again (save your `keystore.properties` first).
- **Version:** `version` in `tauri.conf.json`. Settings shows it.
- **Colours:** top of `src/styles.css`.

## Test
`npm test` runs the Rust tests. `npx tauri dev` opens the app in a desktop window.
Both need the desktop prerequisites from the link above.

## How it behaves
- Reminders ring at the due time (9 AM if none), with a sound per priority chosen in Settings.
  A custom MP3 is copied to the phone's `Notifications/Popdo` folder (Android 10 and newer).
  Vibrate, silent and notification volume apply unless "Ring on vibrate" is on (it uses alarm
  volume). Previews use media volume. Some battery savers delay reminders.
- A reminder has **Done** and **Snooze 10 min** buttons. A task marked done there shows as done
  the next time you open the app.
- Pull down on Home (below the greeting) to open the calendar.
- Data is one JSON file in the app's private storage. Uninstalling or "Clear storage" removes it.
  If the file is ever damaged it is renamed to `tasks.corrupt.json`, not deleted.
- Tap a card to edit or delete it. Tap the circle to mark it done.
- The date strip runs from 7 days back to 30 ahead, and stretches to reach a date you save.
  Overdue tasks are tagged on the Tasks screen.
- Back closes the task sheet or dialog.

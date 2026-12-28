# Set up the signing key (once)

GitHub now builds a small **release** APK. Android only installs it if it is signed
with your own key. You make the key once and give GitHub a copy as two secrets.

These commands are for Windows PowerShell (the VS Code terminal).

## 1. Install Java (it includes `keytool`)
```powershell
winget install EclipseAdoptium.Temurin.21.JDK
```
Close VS Code completely and open it again.

## 2. Create the key
This saves it in your user folder, outside the project, so it can't be committed.
```powershell
keytool -genkeypair -v -keystore "$HOME\popdo-key.jks" -alias upload -keyalg RSA -keysize 2048 -validity 10000
```
- Choose a password of at least 6 **letters and numbers**, and write it down.
- The name and organisation questions can be anything. Type `yes` to confirm.

## 3. Copy the key as text
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\popdo-key.jks")) | Set-Clipboard
```

## 4. Add two secrets on GitHub
Repository → **Settings → Secrets and variables → Actions → New repository secret**

| Name | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | paste (Ctrl+V) |
| `ANDROID_KEY_PASSWORD` | the password from step 2 |

## 5. Keep the key safe
Back up `popdo-key.jks` and the password. If you lose either one, you can't update the
installed app; you would have to uninstall it, which deletes your tasks.
Never send the file or password to anyone, and never add them to the repository.

## 6. Build and install
1. **Actions → Build APK → Run workflow**, then download **popdo-apk**.
2. **Uninstall the old Popdo first** (only this one time). It was signed with a debug key,
   so Android won't update it. This deletes the tasks in it.
3. Install the new APK.

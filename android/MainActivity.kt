package com.example.popdo

import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

/**
 * Draws the app edge to edge, tells the web page how big the system bars are,
 * keeps the form above the keyboard, matches the bar icons to the theme, and
 * connects the settings screen to Android's notifications and file picker.
 */
class MainActivity : TauriActivity() {
  @Volatile private var insetsJson = """{"top":0,"right":0,"bottom":0,"left":0}"""

  private var page: WebView? = null
  private var player: MediaPlayer? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    page = webView
    // The page only ever loads files bundled in the app.
    webView.addJavascriptInterface(Shell(), "AndroidShell")

    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      // Shrink the page so the keyboard never covers the form.
      view.setPadding(0, 0, 0, keyboard)

      val density = resources.displayMetrics.density
      val bottom = if (keyboard > 0) 0 else bars.bottom
      insetsJson = """{"top":${bars.top / density},"right":${bars.right / density},""" +
        """"bottom":${bottom / density},"left":${bars.left / density}}"""
      webView.evaluateJavascript("window.applyInsets && window.applyInsets()", null)

      // The keyboard is handled here, so the WebView shouldn't handle it again.
      WindowInsetsCompat.Builder(insets)
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onResume() {
    super.onResume()
    // The user may be coming back from Android's notification settings.
    callPage("window.onPermissionChanged && window.onPermissionChanged()")
  }

  override fun onStart() {
    super.onStart()
    Reminders.onDone = { callPage("window.onNotificationDone && window.onNotificationDone()") }
  }

  override fun onStop() {
    stopPlayer()
    callPage("window.onPreviewEnded && window.onPreviewEnded()")
    super.onStop()
  }

  private fun stopPlayer() {
    player?.release()
    player = null
  }

  override fun onDestroy() {
    Reminders.onDone = null
    stopPlayer()
    super.onDestroy()
  }

  private fun callPage(script: String) {
    runOnUiThread { page?.evaluateJavascript(script, null) }
  }

  private fun audio() = getSystemService(Context.AUDIO_SERVICE) as AudioManager

  private fun notificationsAllowed() =
    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).areNotificationsEnabled()

  /** Shows Android's permission prompt, once, if it is needed. */
  private fun askPermission(): Boolean {
    if (Build.VERSION.SDK_INT < 33) return false
    val permission = "android.permission.POST_NOTIFICATIONS"
    if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) return false
    val prefs = Reminders.prefs(this)
    if (prefs.getBoolean("asked", false) && !shouldShowRequestPermissionRationale(permission)) return false
    prefs.edit().putBoolean("asked", true).apply()
    requestPermissions(arrayOf(permission)) {
      callPage("window.onPermissionChanged && window.onPermissionChanged()")
    }
    return true
  }

  private fun chooseSound(priority: String) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("audio/mpeg")
    launchActivityForResult(intent) { result ->
      val source = result?.data?.data
      if (result?.resultCode == Activity.RESULT_OK && source != null) {
        // Copy off the main thread so the screen doesn't freeze.
        Thread {
          try {
            val (name, uri) = SoundFiles.keep(applicationContext, source)
            val args = listOf(priority, name, uri).joinToString(",") { JSONObject.quote(it) }
            callPage("window.onSoundPicked($args)")
          } catch (e: Exception) {
            val message = JSONObject.quote(e.message ?: "Couldn't use that file.")
            callPage("window.onSoundError($message)")
          }
        }.start()
      }
    }
  }

  inner class Shell {
    @JavascriptInterface
    fun insets(): String = insetsJson

    @JavascriptInterface
    fun syncReminders(plan: String) {
      Reminders.sync(applicationContext, plan)
      SoundFiles.removeUnused(applicationContext, plan)
      if (JSONObject(plan).getJSONArray("reminders").length() > 0) runOnUiThread { askPermission() }
    }

    @JavascriptInterface
    fun notificationsAllowed(): Boolean = this@MainActivity.notificationsAllowed()

    /** Why a reminder might be silent: "vibrate", "silent", "muted" or "ok". */
    @JavascriptInterface
    fun ringerState(): String = when {
      audio().ringerMode == AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      audio().ringerMode == AudioManager.RINGER_MODE_SILENT -> "silent"
      audio().getStreamVolume(AudioManager.STREAM_NOTIFICATION) == 0 -> "muted"
      else -> "ok"
    }

    @JavascriptInterface
    fun requestNotifications() = runOnUiThread {
      if (!askPermission()) {
        // Already refused (or switched off): only Android's settings can turn it on.
        val intent = if (Build.VERSION.SDK_INT >= 26) {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        } else {
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName"))
        }
        startActivity(intent)
      }
    }

    @JavascriptInterface
    fun pickSound(priority: String) = runOnUiThread { chooseSound(priority) }

    @JavascriptInterface
    fun stopPreview() = runOnUiThread { stopPlayer() }

    /** Tasks marked done from a notification, waiting for Rust to save them. */
    @JavascriptInterface
    fun pendingDone(): String = Reminders.pendingDone(applicationContext)

    @JavascriptInterface
    fun clearPendingDone(ids: String) = Reminders.clearPendingDone(applicationContext, ids)

    @JavascriptInterface
    fun previewSound(key: String, uri: String) = runOnUiThread {
      player?.release()
      // Previews use media volume, so they are heard even on vibrate.
      if (audio().getStreamVolume(AudioManager.STREAM_MUSIC) == 0) {
        callPage("window.onSoundError(\"Turn up your media volume to hear it.\")")
      }
      player = try {
        MediaPlayer().apply {
          setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
          )
          setDataSource(applicationContext, Reminders.soundUri(applicationContext, key, uri))
          setOnCompletionListener {
            stopPlayer()
            callPage("window.onPreviewEnded && window.onPreviewEnded()")
          }
          prepare()
          start()
        }
      } catch (e: Exception) {
        callPage("window.onSoundError(\"That sound can't be played.\")")
        callPage("window.onPreviewEnded && window.onPreviewEnded()")
        null
      }
    }

    @JavascriptInterface
    fun setDark(dark: Boolean) = runOnUiThread {
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      controller.isAppearanceLightStatusBars = !dark
      controller.isAppearanceLightNavigationBars = !dark
      window.decorView.setBackgroundColor(Color.parseColor(if (dark) "#121212" else "#FFFFFF"))
    }
  }
}

package com.example.popdo

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Draws the app edge to edge, tells the web page how big the system bars are,
 * keeps the form above the keyboard, and matches the bar icons to the theme.
 */
class MainActivity : TauriActivity() {
  @Volatile private var insetsJson = """{"top":0,"right":0,"bottom":0,"left":0}"""

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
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

  inner class Shell {
    @JavascriptInterface
    fun insets(): String = insetsJson

    @JavascriptInterface
    fun setDark(dark: Boolean) = runOnUiThread {
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      controller.isAppearanceLightStatusBars = !dark
      controller.isAppearanceLightNavigationBars = !dark
      window.decorView.setBackgroundColor(Color.parseColor(if (dark) "#121212" else "#FFFFFF"))
    }
  }
}

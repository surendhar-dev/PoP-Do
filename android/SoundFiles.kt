package com.example.popdo

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream

/** Keeps the app's own copy of each MP3 the user picks. */
object SoundFiles {
  private const val MAX_BYTES = 10 * 1024 * 1024

  /** Returns the file's name and the address of the copy. */
  fun keep(context: Context, source: Uri): Pair<String, String> {
    val resolver = context.contentResolver
    val name = resolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
      ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "sound.mp3"
    val fileName = "popdo-${System.currentTimeMillis()}.mp3"
    val input = resolver.openInputStream(source) ?: error("Couldn't open that file.")

    val copy: Uri = input.use { stream ->
      if (Build.VERSION.SDK_INT >= 29) {
        // Saved with the phone's notification sounds, where Android can always play it.
        val values = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
          put(MediaStore.MediaColumns.MIME_TYPE, "audio/mpeg")
          put(MediaStore.MediaColumns.RELATIVE_PATH, "Notifications/Popdo")
          put("is_notification", 1)
        }
        val target = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
          ?: error("Couldn't save that sound.")
        try {
          resolver.openOutputStream(target)?.use { copyLimited(stream, it) }
            ?: error("Couldn't save that sound.")
        } catch (e: Exception) {
          resolver.delete(target, null, null)
          throw e
        }
        target
      } else {
        val file = File(context.filesDir, "sounds/$fileName").apply { parentFile?.mkdirs() }
        file.outputStream().use { copyLimited(stream, it) }
        val shared = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        context.grantUriPermission("com.android.systemui", shared, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        shared
      }
    }
    remember(context, copy.toString())
    return name to copy.toString()
  }

  private fun copyLimited(input: InputStream, output: OutputStream) {
    val buffer = ByteArray(64 * 1024)
    var total = 0
    while (true) {
      val read = input.read(buffer)
      if (read < 0) break
      total += read
      if (total > MAX_BYTES) error("Pick an MP3 smaller than 10 MB.")
      output.write(buffer, 0, read)
    }
  }

  private fun remember(context: Context, uri: String) {
    val prefs = Reminders.prefs(context)
    val all = HashSet(prefs.getStringSet("imported", emptySet()) ?: emptySet())
    all.add("${System.currentTimeMillis()}|$uri")
    prefs.edit().putStringSet("imported", all).apply()
  }

  /** Deletes copies no priority uses any more. Very new ones may not be saved yet. */
  fun removeUnused(context: Context, plan: String) {
    val sounds = JSONObject(plan).getJSONObject("sounds")
    val used = listOf("low", "medium", "high").map { sounds.getJSONObject(it).optString("uri") }
    val prefs = Reminders.prefs(context)
    val kept = HashSet<String>()
    for (entry in prefs.getStringSet("imported", emptySet()) ?: emptySet()) {
      val (added, uri) = entry.split("|", limit = 2)
      if (uri in used || System.currentTimeMillis() - added.toLong() < 60_000) {
        kept.add(entry)
        continue
      }
      try {
        context.contentResolver.delete(Uri.parse(uri), null, null)
      } catch (e: Exception) {
        // Already gone, or no longer ours after a reinstall.
      }
    }
    prefs.edit().putStringSet("imported", kept).apply()
  }
}

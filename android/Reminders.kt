package com.example.popdo

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.util.Calendar

/**
 * Turns the plan made by Rust into Android alarms. The last plan is kept so the
 * alarms can be set again after a restart, without opening the app.
 */
object Reminders {
  private const val PREFS = "reminders"
  private const val EXTRA_ID = "id"

  fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun sync(context: Context, plan: String) {
    prefs(context).edit().putString("plan", plan).apply()
    schedule(context)
  }

  @Synchronized
  fun schedule(context: Context) {
    val json = JSONObject(prefs(context).getString("plan", null) ?: return)
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    // Start clean: drop every alarm set last time.
    val old = prefs(context).getStringSet("ids", emptySet()) ?: emptySet()
    old.forEach { alarms.cancel(alarmIntent(context, it.toInt())) }

    val reminders = json.getJSONArray("reminders")
    val ids = HashSet<String>()
    val now = System.currentTimeMillis()

    for (i in 0 until reminders.length()) {
      val item = reminders.getJSONObject(i)
      val id = item.getInt("id")
      ids.add(id.toString())
      val at = timeOf(item.getString("date"), item.getString("time"))
      if (at <= now) continue

      notifications.cancel(id) // moved to later: remove the old notification
      val intent = alarmIntent(context, id)
      val exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()
      if (exact) {
        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
      } else {
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
      }
    }
    // Done or deleted tasks shouldn't stay in the notification shade.
    old.filter { !ids.contains(it) }.forEach { notifications.cancel(it.toInt()) }
    prefs(context).edit().putStringSet("ids", ids).apply()
  }

  private fun timeOf(date: String, time: String): Long {
    val (year, month, day) = date.split("-").map { it.toInt() }
    val (hour, minute) = time.split(":").map { it.toInt() }
    return Calendar.getInstance().apply {
      clear()
      set(year, month - 1, day, hour, minute)
    }.timeInMillis
  }

  private fun alarmIntent(context: Context, id: Int): PendingIntent =
    PendingIntent.getBroadcast(
      context, id,
      Intent(context, ReminderReceiver::class.java).putExtra(EXTRA_ID, id),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  fun soundUri(context: Context, key: String, custom: String): Uri {
    val builtIn = when (key) {
      "soft" -> R.raw.popdo_soft
      "urgent" -> R.raw.popdo_urgent
      else -> R.raw.popdo_bright
    }
    return if (key == "custom" && custom.isNotEmpty()) Uri.parse(custom)
    else Uri.parse("android.resource://${context.packageName}/$builtIn")
  }

  fun show(context: Context, intent: Intent) {
    val id = intent.getIntExtra(EXTRA_ID, 0)
    val json = JSONObject(prefs(context).getString("plan", null) ?: return)
    val reminders = json.getJSONArray("reminders")
    val item = (0 until reminders.length())
      .map { reminders.getJSONObject(it) }
      .firstOrNull { it.getInt("id") == id } ?: return

    val priority = item.getString("priority")
    val name = priority.replaceFirstChar { it.uppercase() }
    val chosen = json.getJSONObject("sounds").getJSONObject(priority)
    val sound = soundUri(context, chosen.getString("key"), chosen.optString("uri"))
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    val builder = if (Build.VERSION.SDK_INT >= 26) {
      // A channel's sound can't be changed later, so each sound gets its own.
      val prefix = "popdo_${priority}_"
      val loud = json.getJSONObject("sounds").optBoolean("ring_on_silent")
      val usage = if (loud) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION
      val channelId = prefix + (if (loud) "loud_" else "") + sound.toString().hashCode()
      manager.notificationChannels
        .filter { it.id.startsWith(prefix) && it.id != channelId }
        .forEach { manager.deleteNotificationChannel(it.id) }
      val importance = if (priority == "low") {
        NotificationManager.IMPORTANCE_DEFAULT
      } else {
        NotificationManager.IMPORTANCE_HIGH
      }
      val channel = NotificationChannel(channelId, "$name priority reminders", importance)
      channel.setSound(
        sound,
        AudioAttributes.Builder().setUsage(usage).build(),
      )
      manager.createNotificationChannel(channel)
      Notification.Builder(context, channelId)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context).setSound(sound).setPriority(Notification.PRIORITY_HIGH)
    }

    val open = PendingIntent.getActivity(
      context, 0,
      Intent(context, MainActivity::class.java),
      PendingIntent.FLAG_IMMUTABLE,
    )
    builder
      .setSmallIcon(R.drawable.ic_stat_popdo)
      .setContentTitle(item.getString("title"))
      .setContentText("$name priority task is due")
      .setContentIntent(open)
      .setAutoCancel(true)
    manager.notify(id, builder.build())
  }
}

class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Reminders.show(context, intent)
}

/** Android forgets alarms on restart or update, and clock changes move them. */
class RescheduleReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Reminders.schedule(context)
}

package app.nimbus.preview

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build

// Android 7 has no kinds of notification to switch off one by one.

fun kindOfNotice(c: Context, id: String, name: String, importance: Int) {
    if (Build.VERSION.SDK_INT >= 26) c.getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(id, name, importance))
}
fun noticeOf(c: Context, kind: String) = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(c, kind) else @Suppress("DEPRECATION") Notification.Builder(c)

package app.nimbus.preview

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.text.format.DateUtils
import android.widget.RemoteViews
import app.nimbus.core.Engine
import org.json.JSONObject

/**
 * On the home screen: one line about the backups, and three ways into the app. It's only drawn again while the app runs,
 * so it says when something was, never how long ago.
 */
class Widget : AppWidgetProvider() {
    override fun onUpdate(c: Context, manager: AppWidgetManager, ids: IntArray) = manager.updateAppWidget(ids, look(c))

    companion object {
        private fun prefs(c: Context) = c.getSharedPreferences("widget", Context.MODE_PRIVATE)

        /** Asks the engine how things are, and shows that. */
        suspend fun tell(c: Context) {
            val a = runCatching { Engine.ask("line") as JSONObject }.getOrNull() ?: return
            val at = a.optLong("at")
            say(c, a.optString("words") + if (at > 0) " " + DateUtils.formatDateTime(c, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_ALL or DateUtils.FORMAT_NO_YEAR or DateUtils.FORMAT_SHOW_TIME) else "")
        }
        fun say(c: Context, line: String) {
            if (line == prefs(c).getString("line", "")) return
            prefs(c).edit().putString("line", line).apply()
            // Some devices have no widgets.
            val manager = AppWidgetManager.getInstance(c) ?: return
            manager.updateAppWidget(ComponentName(c, Widget::class.java), look(c))
        }

        private fun look(c: Context) = RemoteViews(c.packageName, R.layout.widget).apply {
            prefs(c).getString("line", "").orEmpty().ifEmpty { c.getString(R.string.widget_status_default) }.let { setTextViewText(R.id.widget_status, it) }
            for ((n, press) in listOf(R.id.widget_upload to "upload", R.id.widget_search to "search", R.id.widget_photos to "photos", R.id.widget_status_row to "camera").withIndex()) {
                val i = Intent(c, MainActivity::class.java).putExtra("open", press.second).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                // The numbers keep these apart from each other and from the notifications.
                setOnClickPendingIntent(press.first, PendingIntent.getActivity(c, 100 + n, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            }
        }
    }
}

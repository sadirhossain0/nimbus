package app.nimbus.cloud

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import app.nimbus.preview.Widget

/** Android knows a placed widget by this name. It's the one from the app this one replaces, so those stay where they are. */
class NimbusWidget : AppWidgetProvider() {
    override fun onUpdate(c: Context, manager: AppWidgetManager, ids: IntArray) = Widget.draw(c, manager, ids)
}

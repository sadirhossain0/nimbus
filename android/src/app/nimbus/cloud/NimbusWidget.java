package app.nimbus.cloud;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

/**
 * Home-screen widget: one line about the backups (sent by the app with NimbusAndroid.widgetStatus),
 * and Upload / Search / Photos buttons that open the app on that screen (the "open" extra, which the
 * page takes with takeOpen()). The line itself opens Backup health.
 *
 * Resources are looked up by name: this shell is also compiled into Nimbus TV, which has no widget.
 */
public class NimbusWidget extends AppWidgetProvider {
    static final String PREFS = "nimbus-widget";
    static final String KEY_STATUS = "status";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        RemoteViews views = build(context);
        if (views != null) manager.updateAppWidget(ids, views);
    }

    /** Saves the line the widget shows and redraws every Nimbus widget on the home screen. */
    static void setStatus(Context context, String status) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (status == null) status = "";
        if (status.length() > 120) status = status.substring(0, 120);
        if (status.equals(prefs.getString(KEY_STATUS, ""))) return;
        prefs.edit().putString(KEY_STATUS, status).apply();
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, NimbusWidget.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews views = build(context);
            if (views != null) manager.updateAppWidget(ids, views);
        } catch (Throwable ignored) {
            // no widget support on this device (or Nimbus TV): nothing to redraw
        }
    }

    private static RemoteViews build(Context context) {
        int layout = res(context, "layout", "widget");
        if (layout == 0) return null;
        RemoteViews v = new RemoteViews(context.getPackageName(), layout);
        String status = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_STATUS, "");
        int statusId = res(context, "id", "widget_status");
        if (statusId != 0 && status != null && !status.isEmpty()) v.setTextViewText(statusId, status);
        click(context, v, "widget_upload", "upload", 1);
        click(context, v, "widget_search", "search", 2);
        click(context, v, "widget_photos", "photos", 3);
        click(context, v, "widget_status_row", "backup-health", 4);
        return v;
    }

    private static void click(Context context, RemoteViews v, String id, String open, int code) {
        int viewId = res(context, "id", id);
        if (viewId == 0) return;
        Intent i = new Intent(context, MainActivity.class);
        i.setAction("app.nimbus.cloud.WIDGET_" + open); // a different action per button keeps the PendingIntents apart
        i.putExtra("open", open);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        v.setOnClickPendingIntent(viewId, PendingIntent.getActivity(context, code, i, flags));
    }

    private static int res(Context context, String type, String name) {
        return context.getResources().getIdentifier(name, type, context.getPackageName());
    }
}

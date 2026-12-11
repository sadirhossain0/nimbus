package app.nimbus.cloud;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

/**
 * Stopped-backup notification. The app tells us when camera backup last finished (setState);
 * twice a day Android wakes this receiver, and if backup is on but hasn't finished for three
 * days, it posts one notification (at most once a day). Tapping it opens Nimbus, which carries
 * on backing up and shows why it stopped (Backup health). Rescheduled after a restart.
 */
public class BackupCheck extends BroadcastReceiver {
    static final String PREFS = "backup-check";
    static final long DAY = 24L * 60 * 60 * 1000;
    static final long STOPPED_AFTER = 3 * DAY;
    private static final String CHANNEL = "backup";
    private static final int NOTIFICATION = 4101;

    /** From the app: whether camera backup is on (and not paused), and when it last finished. */
    static void setState(Context c, boolean on, long last) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", on).putLong("last", last).apply();
        schedule(c, on);
        // Backing up again: take back a notification that's still showing.
        if (on && System.currentTimeMillis() - last < STOPPED_AFTER) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIFICATION);
        }
    }

    private static PendingIntent alarmIntent(Context c) {
        Intent i = new Intent(c, BackupCheck.class).setAction("app.nimbus.cloud.BACKUP_CHECK");
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void schedule(Context c, boolean on) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = alarmIntent(c);
        am.cancel(pi);
        // Inexact: Android groups it with other wake-ups, so it costs next to no battery.
        if (on) am.setInexactRepeating(AlarmManager.RTC, System.currentTimeMillis() + AlarmManager.INTERVAL_HALF_DAY, AlarmManager.INTERVAL_HALF_DAY, pi);
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean on = p.getBoolean("on", false);
        if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) || "android.intent.action.MY_PACKAGE_REPLACED".equals(intent.getAction())) {
            schedule(c, on);
            return;
        }
        long now = System.currentTimeMillis();
        long last = p.getLong("last", now);
        if (!on || now - last < STOPPED_AFTER || now - p.getLong("told", 0) < DAY) return;
        p.edit().putLong("told", now).apply();
        notifyStopped(c, (int) ((now - last) / DAY));
    }

    private static void notifyStopped(Context c, int days) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Backup", NotificationManager.IMPORTANCE_DEFAULT));
            b = new Notification.Builder(c, CHANNEL);
        } else {
            b = new Notification.Builder(c);
        }
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open == null) open = new Intent(c, MainActivity.class);
        open.putExtra("open", "backup-health").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        b.setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
                .setContentTitle("Camera backup has stopped")
                .setContentText("No photos backed up for " + days + " days. Open Nimbus to carry on.")
                .setContentIntent(pi)
                .setAutoCancel(true);
        nm.notify(NOTIFICATION, b.build());
    }
}

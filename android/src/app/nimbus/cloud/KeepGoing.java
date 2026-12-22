package app.nimbus.cloud;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Keeps uploads, downloads and copies going while another app is in front or the screen is off.
 * Android stops an app it can't see within minutes unless it runs a service like this one, which
 * has to show a notification: what's going on and how far along it is. The page says when there's
 * work (MainActivity's working()); the service runs only while the app isn't on screen.
 *
 * Swiping Nimbus away from the recent apps still stops it; a notification says so.
 */
public final class KeepGoing extends Service {
    private static final String CHANNEL = "working";
    private static final int NOTIFICATION = 4103;
    /** The processor stays awake this long after the last progress, so a stuck upload can't drain the battery. */
    private static final long AWAKE = 10 * 60 * 1000L;

    private static KeepGoing running;
    /** Whether it should run. Checked once it has started: Android crashes an app that takes back a
     *  service before it had time to show its notification. */
    private static boolean wanted;
    private static String title = "";
    private static String text = "";
    private static int percent = -1;

    private PowerManager.WakeLock awake;
    private WifiManager.WifiLock wifi;

    /** (All on the main thread.) */
    static void start(Context c) {
        wanted = true;
        if (running != null) return;
        try {
            Intent i = new Intent(c, KeepGoing.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (RuntimeException e) {
            wanted = false; // Android doesn't allow starting it from the background; next time the app is left
        }
    }

    static void stop() {
        wanted = false;
        if (running == null) return;
        running.stopSelf();
        running = null; // leaving the app again right away starts a new one
    }

    static void progress(String newTitle, String newText, int newPercent) {
        title = newTitle;
        text = newText;
        percent = newPercent;
        if (running == null || !wanted) return;
        running.stayAwake();
        NotificationManager nm = (NotificationManager) running.getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFICATION, running.notification());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        running = this;
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTIFICATION, notification());
        } catch (RuntimeException e) {
            wanted = false;
        }
        if (wanted) stayAwake();
        else {
            stopSelf();
            running = null;
        }
        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    private void stayAwake() {
        try {
            if (awake == null) {
                awake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Nimbus:working");
                awake.setReferenceCounted(false);
                wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Nimbus:working");
                wifi.setReferenceCounted(false);
                wifi.acquire();
            }
            awake.acquire(AWAKE);
        } catch (RuntimeException e) {
            // Without it the work is slower with the screen off, but goes on.
        }
    }

    private Notification notification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Uploads and downloads in progress", NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        Intent open = new Intent(this, MainActivity.class).putExtra("open", "transfers").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, 3, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return b.setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle(title)
                .setContentText(text)
                .setProgress(100, Math.max(0, percent), percent < 0)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    /** Closed in the middle of something (swiped away from the recent apps, say): says so. Android ends
     *  the app right after its screen, so this can't wait for the service to hear about it. */
    static void closed(Context c) {
        JobDone.show(c, "Nimbus was closed", "What was still uploading or downloading has stopped. Open Nimbus to carry on.");
        stop();
    }

    /** Swiped away while Android had already ended the screen to save memory. */
    @Override
    public void onTaskRemoved(Intent root) {
        if (wanted) closed(this);
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        if (awake != null && awake.isHeld()) awake.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

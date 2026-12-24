package app.nimbus.preview

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import kotlinx.coroutines.*

/** What Nimbus says outside its own screen. */
object Notices {
    private const val DAY = 86_400_000L
    private const val STOPPED = 4201
    private const val DONE = 4202

    private fun prefs(c: Context) = c.getSharedPreferences("backup-check", Context.MODE_PRIVATE)
    private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)
    fun open(c: Context, id: Int, page: String?): PendingIntent = PendingIntent.getActivity(
        c, id, Intent(c, MainActivity::class.java).putExtra("open", page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** Whether camera backup is on, and when it was last fine. */
    fun remember(c: Context, on: Boolean, fine: Long) {
        prefs(c).edit().putBoolean("on", on).putLong("fine", fine).apply()
        if (!on || System.currentTimeMillis() - fine < 3 * DAY) manager(c).cancel(STOPPED)
    }
    /** Backup hasn't worked for three days: says so, once a day at most. */
    fun check(c: Context) {
        val (p, now) = prefs(c) to System.currentTimeMillis()
        val fine = p.getLong("fine", now)
        if (!p.getBoolean("on", false) || now - fine < 3 * DAY || now - p.getLong("told", 0) < DAY) return
        p.edit().putLong("told", now).apply()
        show(c, STOPPED, "backup", "Backup", "Camera backup has stopped", "No photos backed up for ${(now - fine) / DAY} days. Open Nimbus to carry on.", "camera")
    }
    fun finished(c: Context, title: String, words: String) = show(c, DONE, "finished", "Finished uploads and copies", title, words, null)

    private fun show(c: Context, id: Int, channel: String, about: String, title: String, words: String, page: String?) {
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        manager(c).createNotificationChannel(NotificationChannel(channel, about, NotificationManager.IMPORTANCE_DEFAULT))
        manager(c).notify(id, Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_offline).setContentTitle(title).setContentText(words).setStyle(Notification.BigTextStyle().bigText(words)).setContentIntent(open(c, id, page)).setAutoCancel(true).build())
    }
}

/** Keeps uploads, downloads and camera backup going while another app is in front, or the screen is off. Android wants a notification for that. */
class Going : Service() {
    /** What's on its way, and how far; null when that's not known. */
    class Work(val title: String, val part: Float?, val about: String = "")

    private val scope = MainScope()
    private var awake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(i: Intent?) = null
    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        val first = what() ?: Work("Finishing", null)
        try {
            getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("working", "Uploads and downloads in progress", NotificationManager.IMPORTANCE_LOW))
            if (Build.VERSION.SDK_INT >= 29) startForeground(WORKING, notice(first), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else startForeground(WORKING, notice(first))
        } catch (e: RuntimeException) { stopSelf(); return START_NOT_STICKY }
        stayAwake()
        scope.coroutineContext.cancelChildren()
        scope.launch {
            var (none, seen) = 0 to first
            // Between two files there's nothing for a moment.
            while (none < 3 && !shown) {
                delay(1000)
                val w = what()
                if (w == null) { none++; continue }
                none = 0
                // Stuck for ten minutes: then the phone may sleep.
                if (w.title != seen.title || w.part != seen.part || w.about != seen.about) { stayAwake(); getSystemService(NotificationManager::class.java).notify(WORKING, notice(w)) }
                seen = w
            }
            stopSelf()
        }
        return START_NOT_STICKY
    }
    private fun notice(w: Work) = Notification.Builder(this, "working").setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle(w.title).setContentText(w.about.ifEmpty { null })
        .setProgress(100, ((w.part ?: 0f) * 100).toInt(), w.part == null).setContentIntent(Notices.open(this, WORKING, null)).setOngoing(true).setOnlyAlertOnce(true).build()

    @Suppress("DEPRECATION")
    private fun stayAwake() {
        runCatching {
            val a = awake ?: getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Nimbus:working").also { it.setReferenceCounted(false); awake = it }
            a.acquire(10 * 60_000L)
            if (wifi == null) wifi = applicationContext.getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Nimbus:working").also { it.setReferenceCounted(false); it.acquire() }
        }
    }
    /** Newer Android gives it six hours a day, and closes an app that goes on. */
    @Suppress("unused") fun onTimeout(id: Int, type: Int) = stopSelf()
    override fun onDestroy() {
        scope.cancel()
        awake?.takeIf { it.isHeld }?.release(); wifi?.takeIf { it.isHeld }?.release()
        super.onDestroy()
    }

    companion object {
        private const val WORKING = 4203
        /** Nimbus is on the screen: it shows all that itself. */
        @Volatile var shown = false
        /** What the open app is doing. */
        var mine: () -> Work? = { null }
        fun what(): Work? = mine() ?: CameraBackup.now?.takeIf { CameraBackup.uploading }?.let { Work("Camera backup: ${it.title.replaceFirstChar { c -> c.lowercase() }}", it.part) }

        fun screen(c: Context, on: Boolean) {
            shown = on
            // Android allows it only now, a moment after the app was on the screen.
            if (!on && what() != null) runCatching { c.startForegroundService(Intent(c, Going::class.java)) }
        }
    }
}

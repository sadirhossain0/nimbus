package app.nimbus.preview

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import java.io.File
import java.io.IOException

/** Hands a new version of Nimbus to Android, which checks that it's from the same people and asks before installing it. */
object Install {
    fun start(c: Context, apk: File) {
        val installer = c.packageManager.packageInstaller
        try {
            installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
            val how = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(c.packageName); setSize(apk.length()) }
            installer.openSession(installer.createSession(how)).use { s ->
                s.openWrite("nimbus", 0, apk.length()).use { out -> apk.inputStream().use { it.copyTo(out, 1 shl 16) }; s.fsync(out) }
                val change = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                s.commit(PendingIntent.getBroadcast(c, 0, Intent(c, Answer::class.java), PendingIntent.FLAG_UPDATE_CURRENT or change).intentSender)
            }
        } catch (e: IOException) {
            throw app.nimbus.core.Engine.Problem("The new version couldn't be handed to Android: ${e.message}", "INSTALL", false)
        }
    }

    /** What Android says about it. The first answer is its question. */
    class Answer : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            if (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE) != PackageInstaller.STATUS_PENDING_USER_ACTION) return
            @Suppress("DEPRECATION") val ask = if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else i.getParcelableExtra(Intent.EXTRA_INTENT)
            runCatching { c.startActivity(ask!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }
}

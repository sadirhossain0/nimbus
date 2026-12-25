package app.nimbus.preview

import android.Manifest.permission as May
import android.app.Activity
import android.app.Application
import android.app.job.*
import android.content.*
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import java.io.File
import java.io.IOException
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Collections
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

/** The photos and videos on this phone. */
class Roll(private val app: Context) {
    enum class Access { All, Picked, None }
    private fun has(p: String) = app.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    val access get() = when {
        Build.VERSION.SDK_INT < 33 -> if (has(May.READ_EXTERNAL_STORAGE)) Access.All else Access.None
        has(May.READ_MEDIA_IMAGES) || has(May.READ_MEDIA_VIDEO) -> Access.All
        Build.VERSION.SDK_INT >= 34 && has(May.READ_MEDIA_VISUAL_USER_SELECTED) -> Access.Picked
        else -> Access.None
    }

    /** Everything, for the engine to choose from. Not on the main thread. */
    fun all(): JSONArray {
        val out = JSONArray()
        if (access == Access.None) return out
        val new = Build.VERSION.SDK_INT >= 29
        val month = SimpleDateFormat("yyyy-MM", Locale.ROOT)
        val root = Environment.getExternalStorageDirectory().absolutePath + "/"
        val columns = arrayOf("_id", "media_type", "_display_name", "_size", "datetaken", "date_modified", if (new) "relative_path" else "_data")
        val which = "media_type IN (1, 3)" + if (new) " AND is_pending = 0" else ""
        // Access can be taken away while it's looking: then it's what was found so far.
        runCatching {
            app.contentResolver.query(MediaStore.Files.getContentUri("external"), columns, which, null, "_id ASC")?.use { c ->
                while (c.moveToNext()) {
                    val name = c.getString(2) ?: continue
                    val at = c.getLong(4).takeIf { it > 0 } ?: (c.getLong(5) * 1000)
                    var dir = c.getString(6).orEmpty()
                    if (!new) dir = dir.removePrefix(root).substringBeforeLast('/', "") + "/"
                    out.put(JSONObject().put("id", c.getLong(0)).put("video", c.getInt(1) == 3).put("name", name).put("size", c.getLong(3)).put("taken", at).put("month", month.format(Date(at))).put("dir", dir))
                }
            }
        }
        return out
    }
    fun uri(id: Long, video: Boolean): Uri = ContentUris.withAppendedId(if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
    /** With where it was taken still in it: Android takes that out otherwise. */
    fun whole(uri: Uri): Uri = if (Build.VERSION.SDK_INT >= 29 && has(May.ACCESS_MEDIA_LOCATION)) MediaStore.setRequireOriginal(uri) else uri

    /** Wi-Fi, or another network that isn't paid by the amount. */
    val free get() = app.getSystemService(ConnectivityManager::class.java).let { it.getNetworkCapabilities(it.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true }

    companion object {
        val asked = when {
            Build.VERSION.SDK_INT >= 34 -> arrayOf(May.READ_MEDIA_IMAGES, May.READ_MEDIA_VIDEO, May.READ_MEDIA_VISUAL_USER_SELECTED, May.ACCESS_MEDIA_LOCATION)
            Build.VERSION.SDK_INT >= 33 -> arrayOf(May.READ_MEDIA_IMAGES, May.READ_MEDIA_VIDEO, May.ACCESS_MEDIA_LOCATION)
            Build.VERSION.SDK_INT >= 29 -> arrayOf(May.READ_EXTERNAL_STORAGE, May.ACCESS_MEDIA_LOCATION)
            else -> arrayOf(May.READ_EXTERNAL_STORAGE)
        }
    }
}

/** What's chosen, and how it's going. */
class CameraNow(a: JSONObject) {
    class Run(val at: Long, val words: String)
    val on = a.getBoolean("on")
    val paused = a.getBoolean("paused")
    val videos = a.getBoolean("videos")
    val screenshots = a.getBoolean("screenshots")
    val wifiOnly = a.getBoolean("wifiOnly")
    val from = a.getLong("from")
    val folder: String = a.getString("folder")
    val busy = a.getBoolean("busy")
    val left = a.getInt("left")
    val part = if (a.isNull("part")) null else a.getDouble("part").toFloat()
    val level: String = a.getString("level")
    val title: String = a.getString("title")
    val detail: String = a.getString("detail")
    val fix = if (a.isNull("fix")) null else a.getString("fix")
    val stored = a.getLong("stored")
    /** When it was last fine, or was turned on. */
    val fine = if (a.isNull("finished")) a.getLong("added") else a.getLong("finished")
    val runs = a.getJSONArray("runs").map { r ->
        Run(r.getLong("at"), listOfNotNull(
            r.getInt("up").takeIf { it > 0 }?.let { "$it uploaded" }, r.getInt("failed").takeIf { it > 0 }?.let { "$it didn't upload" },
            r.optString("error").ifEmpty { null }, r.optString("hold").ifEmpty { null },
        ).joinToString(" · "))
    }
}

/** Backs up what the camera took. One round at a time for the whole app, whether it's open or Android woke it for this. */
object CameraBackup {
    var now by mutableStateOf<CameraNow?>(null); private set
    var access by mutableStateOf(Roll.Access.None); private set
    /** An engine with someone's account is running, and its files may be looked at. */
    @Volatile var ready = false
    /** There's a screen, or was one: then the engine is started there. */
    @Volatile private var screen = false
    private val starting = Mutex()
    /** Before the screen starts its own engine. */
    suspend fun give() {
        screen = true
        starting.withLock { ready = false }
        stop()
    }
    @Volatile var demo = false
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val one = Mutex()
    @Volatile private var again = false
    @Volatile private var waiting: String? = null
    @Volatile private var stopping = false
    private val going = Collections.synchronizedSet(mutableSetOf<String>())
    private val ops = AtomicInteger()
    private var watching: ContentObserver? = null
    private var soon: Job? = null

    /** Whether something is on its way, for keeping the app awake. */
    val uploading get() = now?.let { it.on && it.busy && it.left > 0 } == true

    suspend fun look(app: Context) {
        access = Roll(app).access
        val n = runCatching { CameraNow(Engine.ask("camera") as JSONObject) }.getOrNull() ?: return
        now = n
        if (!demo) Notices.remember(app, n.on && !n.paused, n.fine)
        Widget.tell(app)
    }
    suspend fun set(app: Application, vararg what: Pair<String, Any>) {
        Engine.ask("cameraSet", *what)
        look(app)
        val n = now ?: return
        watch(app, n.on)
        if (!demo) CameraJob.plan(app, n)
        if (n.on && !n.paused) start(app)
    }
    /** Android tells when there's something new, while the app is running. */
    fun watch(app: Application, on: Boolean) {
        val r = app.contentResolver
        if (!on) { watching?.let(r::unregisterContentObserver); watching = null; return }
        if (watching != null || Roll(app).access == Roll.Access.None) return
        watching = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(self: Boolean) { soon?.cancel(); soon = scope.launch { delay(4000); round(app) } }
        }.also { w -> listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, MediaStore.Video.Media.EXTERNAL_CONTENT_URI).forEach { r.registerContentObserver(it, true, w) } }
    }
    /** The app is open and the list is fresh. */
    fun opened(app: Application) { scope.launch { look(app); now?.takeIf { it.on }?.let { watch(app, true); if (!demo) CameraJob.plan(app, it); round(app) } } }
    fun start(app: Application) { scope.launch { round(app) } }

    /** Every few seconds while there's a screen: on Wi-Fi again, or once a minute after another problem, it goes on. */
    fun tick(app: Application, minute: Boolean) {
        val n = now?.takeIf { ready && it.on && !it.paused && !it.busy && it.left > 0 } ?: return
        if (if (n.wifiOnly && waiting == WIFI) Roll(app).free else minute) start(app)
    }

    /** Ends what's going, and waits for it. Another engine can start after that. */
    suspend fun stop() {
        soon?.cancel()
        again = false
        if (one.tryLock()) { one.unlock(); return }
        stopping = true
        while (one.isLocked) {
            synchronized(going) { going.toList() }.forEach { runCatching { Engine.ask("cancel", "op" to it) } }
            delay(50)
        }
    }

    suspend fun round(app: Application) {
        if (!ready) return
        if (!one.tryLock()) { again = true; return }
        try {
            stopping = false
            do { again = false; once(app) } while (again && !stopping)
        } finally {
            one.unlock()
            withContext(NonCancellable) { look(app) }
        }
    }

    private suspend fun once(app: Application) = coroutineScope {
        look(app)
        val n = now ?: return@coroutineScope
        if (!n.on || n.paused) return@coroutineScope
        val (roll, outside) = Roll(app) to Outside(app)
        if (roll.access == Roll.Access.None) { runCatching { Engine.ask("cameraEnd", "error" to "Nimbus isn't allowed to see your photos.") }; return@coroutineScope }
        var hold: String? = null
        var begun = false
        val side = launch {
            while (true) {
                delay(700)
                look(app)
                // Out of the house in the middle of a video.
                if (now?.wifiOnly == true && !roll.free && begun) { hold = WIFI; stopping = true; synchronized(going) { going.toList() }.forEach { runCatching { Engine.ask("cancel", "op" to it) } } }
            }
        }
        try {
            val items = withContext(Dispatchers.IO) { roll.all() }
            val plan = Engine.ask("cameraPlan", "items" to items) as? JSONObject ?: return@coroutineScope
            begun = true
            val todo = plan.getJSONArray("todo").map { it }
            if (todo.isEmpty()) return@coroutineScope
            if (n.wifiOnly && !roll.free) { hold = WIFI; return@coroutineScope }
            val next = AtomicInteger()
            List(2) { launch {
                while (!stopping && isActive) {
                    val t = todo.getOrNull(next.getAndIncrement()) ?: break
                    if (!one(roll, outside, t.getLong("id"), t.getBoolean("video"))) break
                }
            } }.joinAll()
        } catch (e: Engine.Problem) {
            // The words for it are in the engine already.
        } finally {
            side.cancel()
            waiting = hold
            if (begun) withContext(NonCancellable) { runCatching { Engine.ask("cameraEnd", "hold" to hold) } }
        }
    }
    /** Whether to go on after it. */
    private suspend fun one(roll: Roll, outside: Outside, id: Long, video: Boolean): Boolean {
        val op = "camera${ops.incrementAndGet()}"
        val uri = roll.uri(id, video)
        val (thumb, film) = withContext(Dispatchers.IO) { outside.film(uri) }
        going.add(op)
        try {
            // Without one it's gone from the phone meanwhile, or can't be read now. The next round looks again.
            val fd = withContext(Dispatchers.IO) { runCatching { outside.open(roll.whole(uri)) }.recoverCatching { outside.open(uri) }.getOrNull() }
            return (Engine.ask("cameraStore", "id" to id, "fd" to fd, "thumb" to thumb?.path, "video" to film, "op" to op) as JSONObject).getBoolean("go")
        } finally {
            going.remove(op)
            thumb?.delete()
        }
    }

    /** Android woke the app for this, perhaps without a screen. Then the engine has to start first. */
    suspend fun awoken(app: Application) {
        starting.withLock {
            if (!ready && (screen || !open(app))) return
            if (now?.on != true) return
            // What's in Nimbus tells what's done.
            runCatching { Engine.ask("refresh") }.onFailure { return }
        }
        round(app)
    }
    private suspend fun open(app: Application): Boolean {
        val keep = Keep(app)
        return runCatching {
            Engine.ask("settings", "at" to File(app.filesDir, "settings.json").path)
            val saved = keep.signIn ?: keep.takeOver(app.cacheDir.path) ?: return false
            val a = Engine.ask("start", "app" to "nimbus", "device" to device(), "saved" to saved, "cache" to app.cacheDir.path, "demo" to false) as JSONObject
            if (!a.getBoolean("signedIn")) return false
            look(app)
            if (now?.on != true) return false
            keep.signIn = (Engine.ask("ready") as JSONObject).getString("saved")
            ready = true
            true
        }.getOrDefault(false)
    }

    const val WIFI = "Waiting for Wi-Fi"
    fun device() = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
}

/** Android wakes the app when there are new photos, a few times a day, and twice a day to see whether backup still works. */
class CameraJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var work: Job? = null

    override fun onStartJob(p: JobParameters): Boolean {
        if (p.jobId == LOOK) { Notices.check(this); return false }
        work = scope.launch {
            try { CameraBackup.awoken(application) } finally {
                // This one has to be asked for again every time.
                if (p.jobId == NEW) CameraBackup.now?.let { plan(this@CameraJob, it, true) }
                jobFinished(p, false)
            }
        }
        return true
    }
    /** Its time is over, or Wi-Fi is gone. It goes on where it stopped later. */
    override fun onStopJob(p: JobParameters): Boolean {
        scope.launch { CameraBackup.stop(); work?.cancel() }
        return true
    }

    companion object {
        private const val NEW = 4101
        private const val OFTEN = 4102
        private const val LOOK = 4103

        fun plan(c: Context, n: CameraNow, onlyNew: Boolean = false) {
            val s = c.getSystemService(JobScheduler::class.java)
            if (!n.on || n.paused) { s.cancel(NEW); s.cancel(OFTEN); s.cancel(LOOK); return }
            fun job(id: Int) = JobInfo.Builder(id, ComponentName(c, CameraJob::class.java))
            val net = if (n.wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY
            fun same(j: JobInfo) = s.getPendingJob(j.id)?.networkType == j.networkType
            fun put(j: JobInfo) { if (!same(j)) s.schedule(j) }
            val new = job(NEW).setRequiredNetworkType(net).setTriggerContentUpdateDelay(10_000).setTriggerContentMaxDelay(120_000)
                .addTriggerContentUri(JobInfo.TriggerContentUri(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS))
                .addTriggerContentUri(JobInfo.TriggerContentUri(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS)).build()
            if (onlyNew) { s.schedule(new); return }
            put(new)
            put(job(OFTEN).setRequiredNetworkType(net).setPeriodic(4 * 3600_000L).setPersisted(true).build())
            put(job(LOOK).setPeriodic(12 * 3600_000L).setPersisted(true).build())
        }
        fun none(c: Context) { c.getSystemService(JobScheduler::class.java).run { cancel(NEW); cancel(OFTEN); cancel(LOOK) } }
    }
}

// ---- its page in the settings --------------------------------------------------------------------

private tailrec fun Context.activity(): Activity? = when (this) { is Activity -> this; is ContextWrapper -> baseContext.activity(); else -> null }
private fun Context.openPermissions() = startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

private sealed interface Ask {
    class Which(val count: Int) : Ask
    data object Off : Ask
    data object Denied : Ask
    data object Folder : Ask
    data object Older : Ask
    class Free(val recent: JSONObject, val all: JSONObject) : Ask
}

@Composable
fun CameraPage(m: Model) = PageFrame("Camera backup", m, side = false) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val n = CameraBackup.now
    var ask by remember { mutableStateOf<Ask?>(null) }
    var freeing by remember { mutableStateOf(false) }
    var room by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(Unit) { while (true) { CameraBackup.look(m.app); delay(1500) } }
    fun change(vararg what: Pair<String, Any>) { scope.launch { m.guarded { CameraBackup.set(m.app, *what) } } }

    var asked by remember { mutableStateOf<CancellableContinuation<Roll.Access>?>(null) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { asked?.resume(Roll(context).access); asked = null }
    val notices = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    suspend fun access(): Roll.Access = suspendCancellableCoroutine { asked = it; permissions.launch(Roll.asked) }
    var sure by remember { mutableStateOf<CancellableContinuation<Boolean>?>(null) }
    val deleting = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { sure?.resume(it.resultCode == Activity.RESULT_OK); sure = null }

    fun turnOn() { scope.launch {
        if (Roll(context).access == Roll.Access.None && access() == Roll.Access.None) { ask = Ask.Denied; return@launch }
        m.guarded {
            val count = (Engine.ask("cameraCount", "items" to withContext(Dispatchers.IO) { Roll(context).all() }) as Number).toInt()
            if (count > 0) ask = Ask.Which(count) else CameraBackup.set(m.app, "on" to true, "from" to 0)
        }
    } }
    fun begin(from: Long) {
        ask = null
        change("on" to true, "from" to from)
        m.said = Said("Camera backup is on")
        // So the phone can say it when backup stops. Android asks once.
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(May.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) notices.launch(May.POST_NOTIFICATIONS)
    }
    suspend fun canGo(days: Int?): JSONObject {
        val items = withContext(Dispatchers.IO) { Roll(context).all() }
        return Engine.ask("cameraFree", "items" to items, "keepAfter" to days?.let { System.currentTimeMillis() - it * 86_400_000L }) as JSONObject
    }
    LaunchedEffect(n?.stored, n?.busy, n?.on) { if (n?.on == true && !n.busy && Build.VERSION.SDK_INT >= 30) room = runCatching { canGo(30).getLong("bytes") }.getOrNull() }
    fun lookForRoom() { scope.launch {
        freeing = true
        // Only what's in Telegram right now counts.
        m.guarded {
            Engine.ask("refresh")
            val (recent, all) = canGo(30) to canGo(null)
            if (all.getInt("count") == 0) m.said = Said("Nothing to free up yet: photos can go once they're backed up.") else ask = Ask.Free(recent, all)
        }
        freeing = false
    } }
    fun free(what: JSONObject) { scope.launch {
        ask = null
        if (Build.VERSION.SDK_INT < 30) return@launch
        val items = what.getJSONArray("items").map { it }
        val roll = Roll(context)
        // Android can't be asked about any number at once.
        for (some in items.chunked(2000)) {
            val request = runCatching { MediaStore.createDeleteRequest(context.contentResolver, some.map { roll.uri(it.getLong("id"), it.getBoolean("video")) }) }.getOrNull() ?: break
            val yes = suspendCancellableCoroutine { sure = it; deleting.launch(IntentSenderRequest.Builder(request.intentSender).build()) }
            if (!yes) break
        }
        // What's really gone, not what was asked for.
        val still = withContext(Dispatchers.IO) { roll.all() }.map { it.getLong("id") }.toSet()
        val gone = items.filter { it.getLong("id") !in still }
        m.said = Said(if (gone.isEmpty()) "Nothing was removed" else "Freed ${android.text.format.Formatter.formatShortFileSize(context, gone.sumOf { it.getLong("size") })} · ${gone.size} removed from this phone")
        room = runCatching { canGo(30).getLong("bytes") }.getOrNull()
    } }

    @Composable fun Turn(title: String, about: String, on: Boolean, set: (Boolean) -> Unit) =
        ListItem({ Text(title) }, Modifier.toggleable(on, role = Role.Switch, onValueChange = set), supportingContent = { Text(about) }, trailingContent = { Switch(on, null) })
    @Composable fun Line(title: String, about: String, on: Boolean = true, act: () -> Unit) =
        ListItem({ Text(title) }, Modifier.clickable(on, role = Role.Button, onClick = act), supportingContent = { Text(about) })
    @Composable fun Warning(words: String, button: String, act: () -> Unit) = Surface(Modifier.fillMaxWidth().padding(16.dp, 8.dp), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.errorContainer) {
        Column(Modifier.padding(start = 16.dp, top = 12.dp, end = 8.dp)) { Text(words); TextButton(act, Modifier.align(Alignment.End)) { Text(button) } }
    }

    if (n == null) return@PageFrame
    Turn("Back up this phone's photos", "New photos and videos from the camera are uploaded to Nimbus, a folder for each month", n.on) { if (it) turnOn() else ask = Ask.Off }
    if (n.on) {
        fun allow() { scope.launch { val was = CameraBackup.access; if (access() == was) context.openPermissions(); CameraBackup.start(m.app) } }
        if (CameraBackup.access == Roll.Access.Picked) Warning("Nimbus can only see the photos you picked, so only those are backed up.", "Allow all", ::allow)
        if (CameraBackup.access == Roll.Access.None) Warning("Nimbus isn't allowed to see your photos any more.", "Allow access", ::allow)
        else Column(Modifier.fillMaxWidth().padding(16.dp, 8.dp), Arrangement.spacedBy(4.dp)) {
            Text(n.title, color = if (n.level in listOf("problem", "stopped")) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleMedium)
            Text(listOfNotNull(n.detail, n.fix).joinToString(" "), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            if (n.busy) n.part.let { if (it == null) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 8.dp)) else LinearProgressIndicator({ it }, Modifier.fillMaxWidth().padding(top = 8.dp)) }
            Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp)) {
                FilledTonalButton({ CameraBackup.start(m.app) }, enabled = !n.busy && !n.paused) { Text("Back up now") }
                TextButton({ change("paused" to !n.paused) }) { Text(if (n.paused) "Resume" else "Pause") }
            }
        }
        Line("Folder in Nimbus", n.folder) { ask = Ask.Folder }
        val older = Build.VERSION.SDK_INT < 30
        Line("Free up space on this phone", when {
            older -> "Needs Android 11 or newer"
            room == null -> "Delete photos and videos from this phone once they're safely in Nimbus"
            room!! > 0 -> "${size(room!!)} of photos and videos are safely in Nimbus (keeping the last 30 days)"
            else -> "Nothing older than 30 days to free up right now"
        }, !older && !freeing, ::lookForRoom)
        Turn("Videos too", "Videos can be large", n.videos) { change("videos" to it) }
        Turn("Screenshots", "Screenshots and screen recordings", n.screenshots) { change("screenshots" to it) }
        Turn("Only on Wi-Fi", "Wait for Wi-Fi instead of using mobile data", n.wifiOnly) { change("wifiOnly" to it) }
        if (n.from > 0) Line("Back up older photos too", "Only those since ${day(n.from)} are backed up now") { ask = Ask.Older }
        if (n.runs.isNotEmpty()) {
            Text("Recent backups", Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
            n.runs.forEach { r -> ListItem({ Text(DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(r.at))) }, supportingContent = { Text(r.words) }) }
        }
    }

    val close = { ask = null }
    @Composable fun Sure(title: String, words: String, yes: String, act: () -> Unit) =
        AlertDialog(close, title = { Text(title) }, text = { Text(words) }, confirmButton = { TextButton({ close(); act() }) { Text(yes) } }, dismissButton = { TextButton(close) { Text("Cancel") } })
    when (val a = ask) {
        null -> {}
        is Ask.Which -> AlertDialog(close, title = { Text("Back up which photos?") },
            text = { Text(if (a.count == 1) "There is 1 photo or video on this phone already." else "There are %,d photos and videos on this phone already.".format(a.count)) },
            confirmButton = { TextButton({ begin(0) }) { Text("All of them") } }, dismissButton = { TextButton({ begin(System.currentTimeMillis()) }) { Text("Only new ones from now on") } })
        Ask.Off -> Sure("Turn off camera backup?", "Photos and videos already in Nimbus stay there. Nothing on this phone is touched.", "Turn off") { change("on" to false) }
        Ask.Denied -> Sure("Allow access to photos", "Nimbus needs to see your photos and videos to back them up. Allow it in Android's settings for Nimbus, under Permissions, Photos and videos.", "Open settings") { context.openPermissions() }
        Ask.Older -> Sure("Back up older photos too?", "Photos and videos taken before ${day(n.from)} are uploaded as well.", "Back them up") { change("from" to 0) }
        Ask.Folder -> {
            var name by remember { mutableStateOf(n.folder) }
            AlertDialog(close, title = { Text("Folder in Nimbus") }, confirmButton = { TextButton({ close(); change("folder" to name.trim()) }, enabled = name.trim(' ', '/').isNotEmpty()) { Text("Save") } }, dismissButton = { TextButton(close) { Text("Cancel") } },
                text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { Text("A folder for each month is made inside it, like 2026-12."); OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), singleLine = true) } })
        }
        is Ask.Free -> AlertDialog(close, title = { Text("Free up space on this phone?") },
            text = { Text("${a.all.getString("words")} on this phone ${if (a.all.getInt("count") == 1) "is" else "are"} safely in Nimbus. They're deleted from this phone only and stay in Nimbus. Android asks you to confirm next.") },
            confirmButton = { Column(horizontalAlignment = Alignment.End) {
                val (some, all) = a.recent.getLong("bytes") to a.all.getLong("bytes")
                if (some > 0) TextButton({ free(a.recent) }) { Text("Free ${size(some)}, keep the last 30 days") }
                if (all > some) TextButton({ free(a.all) }) { Text("Free all ${size(all)}") }
                TextButton(close) { Text("Cancel") }
            } })
    }
}
private fun day(t: Long) = DateFormat.getDateInstance(DateFormat.LONG).format(Date(t))

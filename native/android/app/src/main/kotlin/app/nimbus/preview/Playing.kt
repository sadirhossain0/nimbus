package app.nimbus.preview

import android.app.Application
import android.content.Intent
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import app.nimbus.core.Engine
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

val speeds = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)
fun speedWords(r: Float) = (if (r % 1f == 0f) "${r.toInt()}" else "$r") + "×"
fun clock(seconds: Double): String {
    val s = seconds.toLong().coerceAtLeast(0)
    return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
}

/** One file being played, from the address the engine gives. */
@OptIn(UnstableApi::class)
class Deck(app: Application, private val scope: CoroutineScope, film: Boolean, private val ended: () -> Unit) : Player.Listener {
    val player: ExoPlayer = ExoPlayer.Builder(app)
        // Stops for calls and other apps' sound, and when the headphones are pulled out.
        .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(if (film) C.AUDIO_CONTENT_TYPE_MOVIE else C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
        .setHandleAudioBecomingNoisy(true).setWakeMode(C.WAKE_MODE_NETWORK).build()
    /** The person wants it to play; it may still be waiting for more of the file. */
    var on by mutableStateOf(false); private set
    var filling by mutableStateOf(true); private set
    var at by mutableDoubleStateOf(0.0); private set
    var long by mutableDoubleStateOf(0.0); private set
    /** What this phone can't do with it. */
    var trouble by mutableStateOf<String?>(null); private set
    var silent by mutableStateOf(false); private set
    var shape by mutableFloatStateOf(16 / 9f); private set
    private var key: String? = null
    private var clock: Job? = null

    init { player.addListener(this) }

    fun load(f: Item, url: String, from: Double, speed: Float, folder: String) {
        key = f.key; trouble = null; silent = false; filling = true; at = from; long = 0.0
        player.setMediaItem(
            MediaItem.Builder().setUri(url).setMediaMetadata(MediaMetadata.Builder().setTitle(f.name.substringBeforeLast('.')).setArtist(folder).build()).build(), (from * 1000).toLong(),
        )
        player.setPlaybackSpeed(speed)
        player.prepare()
        player.play()
        clock?.cancel()
        clock = scope.launch {
            var kept = 0
            while (true) {
                delay(250)
                look()
                if (on && !filling && ++kept % 20 == 0) keep()
            }
        }
    }
    private fun look() {
        at = player.currentPosition / 1000.0
        long = player.duration.takeIf { it != C.TIME_UNSET }?.let { it / 1000.0 } ?: 0.0
    }
    fun toggle() { if (on) player.pause() else { if (player.playbackState == Player.STATE_ENDED) player.seekTo(0); player.play() } }
    /** Not before it says how long it is: it would start again from the beginning. */
    fun jump(to: Double) { if (long <= 0) return; player.seekTo((to.coerceIn(0.0, maxOf(0.0, long - 0.1)) * 1000).toLong()); look() }
    /** Remembers where it is. */
    fun keep(at: Double = this.at, of: Double = long) {
        val mine = key ?: return
        if (of > 0 || at == 0.0) scope.launch(Dispatchers.IO) { runCatching { Engine.now("stopped", "key" to mine, "at" to at, "of" to of) } }
    }
    fun stop() {
        if (key != null && player.playbackState != Player.STATE_ENDED) { look(); keep() }
        key = null
        clock?.cancel()
        player.stop()
        player.clearMediaItems()
    }
    fun close() { stop(); player.release() }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { on = playWhenReady && player.playbackState != Player.STATE_ENDED; if (!on && player.playbackState == Player.STATE_READY) { look(); keep() } }
    override fun onPlaybackStateChanged(state: Int) {
        filling = state == Player.STATE_BUFFERING
        on = player.playWhenReady && state != Player.STATE_ENDED
        look()
        if (state == Player.STATE_ENDED && key != null) { keep(0.0, 0.0); ended() }
    }
    override fun onVideoSizeChanged(size: VideoSize) { if (size.height > 0) shape = size.width * size.pixelWidthHeightRatio / size.height }
    override fun onTracksChanged(t: Tracks) {
        fun cannot(kind: Int) = t.containsType(kind) && !t.isTypeSupported(kind)
        if (cannot(C.TRACK_TYPE_VIDEO)) { trouble = "This phone can't show this kind of video."; player.pause() }
        silent = cannot(C.TRACK_TYPE_AUDIO)
    }
    override fun onPlayerError(e: PlaybackException) {
        filling = false
        trouble = if (e.errorCode in 2000..2999) "The file didn't arrive. Check the connection and try again." else "This phone can't play this file."
    }
}

data class Line(val from: Double, val to: Double, val text: String)

/** Films: which one, and what's said in it. */
@OptIn(UnstableApi::class)
class Films(private val app: Application, private val scope: CoroutineScope, private val guarded: suspend (suspend () -> Unit) -> Boolean) {
    var list by mutableStateOf<List<Item>>(emptyList()); private set
    var at by mutableIntStateOf(0); private set
    var deck by mutableStateOf<Deck?>(null); private set
    val now get() = list.getOrNull(at)
    var speed by mutableFloatStateOf(1f); private set
    /** Where it went on from, till that's been seen. */
    var from by mutableStateOf<Double?>(null)
    var known by mutableStateOf<List<Pair<String, String>>>(emptyList()); private set
    /** Which subtitles: "" none, "file" the person's own. */
    var using by mutableStateOf(""); private set
    var lines by mutableStateOf<List<Line>>(emptyList()); private set
    private var next = true
    /** Headphones, the small window and "OK Google, pause". */
    private var session: MediaSession? = null
    /** Nimbus isn't on the screen: a film doesn't start then. */
    var away = false
    private var turn = 0

    fun open(f: Item, all: List<Item>) {
        list = all.filter { it.kind == "video" && it.complete }.ifEmpty { listOf(f) }.let { l -> if (l.any { it.key == f.key }) l else listOf(f) }
        session?.release(); deck?.close()
        deck = Deck(app, scope, true) { if (next) move(1) }.also { session = MediaSession.Builder(app, Steps(it.player, { !away }, ::move)).setId("film").build() }
        show(list.indexOfFirst { it.key == f.key })
    }
    fun move(by: Int) { if (at + by in list.indices) show(at + by) }
    fun show(n: Int = at) {
        at = n
        val f = now ?: return
        val mine = ++turn
        deck?.stop()
        from = null; known = emptyList(); using = ""; lines = emptyList()
        scope.launch {
            var there = false
            guarded {
                val s = Engine.ask("settings") as JSONObject
                val a = Engine.ask("stream", "key" to f.key) as JSONObject
                if (mine != turn) return@guarded
                there = true
                next = s.getBoolean("autoplayNext")
                speed = s.getDouble("speed").toFloat()
                from = a.optDouble("from").takeIf { it > 0 }
                deck?.load(f, a.getString("url"), from ?: 0.0, speed, f.folder.trim('/'))
                val subs = a.getJSONArray("subtitles").map { x -> Triple(x.getString("key"), x.getString("name"), x.getBoolean("fits")) }
                known = subs.map { it.first to it.second }
                subs.find { it.third }?.let { runCatching { read(it.first, "key" to it.first) } }
            }
            if (!there && mine == turn) close()
        }
    }
    private suspend fun read(name: String, which: Pair<String, String>) {
        val mine = turn
        val a = (Engine.ask("subtitles", which) as JSONArray).map { Line(it.getDouble("from"), it.getDouble("to"), it.getString("text")) }
        if (mine == turn) { lines = a; using = name }
    }
    fun use(key: String) { if (key == "") { using = ""; lines = emptyList() } else scope.launch { guarded { read(key, "key" to key) } } }
    /** The person's own subtitles. */
    fun use(copy: File) { scope.launch { guarded { try { read("file", "path" to copy.path) } finally { copy.delete() } } } }
    fun fast(r: Float) { speed = r; deck?.player?.setPlaybackSpeed(r); scope.launch { guarded { Engine.ask("settings", "set" to JSONObject().put("speed", r.toDouble())) } } }
    fun close() {
        turn++
        session?.release(); session = null
        deck?.close()
        deck = null; list = emptyList(); at = 0; from = null; lines = emptyList()
    }
}

/** Music that goes on while you look around, or with the screen off. */
@OptIn(UnstableApi::class)
class Music(private val app: Application, private val scope: CoroutineScope, private val guarded: suspend (suspend () -> Unit) -> Boolean) {
    var list by mutableStateOf<List<Item>>(emptyList()); private set
    var at by mutableIntStateOf(0); private set
    var deck by mutableStateOf<Deck?>(null); private set
    val now get() = list.getOrNull(at)
    var speed by mutableFloatStateOf(1f); private set
    var shuffle by mutableStateOf(false)
    /** "off", "all" or "one". */
    var repeat by mutableStateOf("off")
    /** The whole page is open, not only the bar. */
    var whole by mutableStateOf(false)
    private var turn = 0

    fun open(f: Item, all: List<Item>) {
        list = all.filter { it.kind == "audio" && it.complete }.let { l -> if (l.any { it.key == f.key }) l else listOf(f) }
        if (deck == null) deck = Deck(app, scope, false) { step("ended") }.also {
            session = MediaSession.Builder(app, Steps(it.player) { by -> step(if (by > 0) "next" else "back") }).setId("music").setSessionActivity(android.app.PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java), android.app.PendingIntent.FLAG_IMMUTABLE)).build()
            app.startService(Intent(app, MusicService::class.java))
        }
        play(list.indexOfFirst { it.key == f.key })
    }
    fun play(n: Int) {
        at = n
        val f = now ?: return
        val mine = ++turn
        deck?.keep()
        scope.launch {
            var there = false
            guarded {
                val a = Engine.ask("stream", "key" to f.key) as JSONObject
                if (mine != turn) return@guarded
                there = true
                deck?.load(f, a.getString("url"), a.optDouble("from").takeIf { it > 0 } ?: 0.0, speed, if (f.folder == "/") "Files" else f.folder.trim('/'))
            }
            if (!there && mine == turn) stop()
        }
    }
    fun step(step: String) {
        val to = Engine.now("queue", "count" to list.size, "index" to at, "shuffle" to shuffle, "repeat" to repeat, "step" to step, "at" to (deck?.at ?: 0.0)) as? Int ?: return
        if (to == at) { deck?.run { player.seekTo(0); player.play() } } else play(to)
    }
    fun fast(r: Float) { speed = r; deck?.player?.setPlaybackSpeed(r) }
    fun stop() {
        turn++
        deck?.stop()
        session?.release()
        session = null
        app.stopService(Intent(app, MusicService::class.java))
        deck?.close()
        deck = null; list = emptyList(); at = 0; whole = false
    }

    companion object {
        /** The one for the service, which Android makes itself. */
        var session: MediaSession? = null
    }
}

/** The buttons on the lock screen, headphones and in the notification: "next" is the next in what's open here. */
@OptIn(UnstableApi::class)
private class Steps(p: Player, private val may: () -> Boolean = { true }, private val step: (Int) -> Unit) : ForwardingPlayer(p) {
    private val more = intArrayOf(COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
    override fun getAvailableCommands(): Player.Commands = super.getAvailableCommands().buildUpon().addAll(*more).build()
    override fun isCommandAvailable(command: Int) = command in more || super.isCommandAvailable(command)
    override fun play() { if (may()) super.play() }
    override fun setPlayWhenReady(on: Boolean) { if (!on || may()) super.setPlayWhenReady(on) }
    override fun seekToNext() = step(1)
    override fun seekToNextMediaItem() = step(1)
    override fun seekToPrevious() = step(-1)
    override fun seekToPreviousMediaItem() = step(-1)
}

/** Keeps the music on with another app in front, and shows it in the notifications. */
class MusicService : MediaSessionService() {
    override fun onCreate() { super.onCreate(); Music.session?.let(::addSession) }
    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        Music.session?.let { if (!isSessionAdded(it)) addSession(it) }
        super.onStartCommand(i, flags, id)
        // Started again on its own it would have nothing to play.
        return START_NOT_STICKY
    }
    override fun onGetSession(who: MediaSession.ControllerInfo) = Music.session
    /** Swiped away: what's paused doesn't need to stay. */
    override fun onTaskRemoved(i: Intent?) { if (Music.session?.player?.playWhenReady != true) stopSelf() }
}

/** The subtitles someone picked, where the engine can read them. */
fun copied(app: Application, from: android.net.Uri): File {
    val name = app.contentResolver.query(from, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    val to = File.createTempFile("subtitles", if (name?.endsWith(".vtt", true) == true) ".vtt" else ".srt", app.cacheDir)
    (app.contentResolver.openInputStream(from) ?: throw IOException()).use { i -> to.outputStream().use { i.copyTo(it) } }
    return to
}

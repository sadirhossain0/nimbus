package app.nimbus.preview

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.nimbus.core.Engine
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

enum class Step { Loading, Phone, Code, Password, Files }

data class Folder(val path: String, val name: String, val files: Int, val bytes: Long, val colour: String)
data class Item(
    val key: String, val name: String, val folder: String, val size: Long, val date: Long, val mime: String, val kind: String,
    val favorite: Boolean, val thumb: Boolean, val seconds: Int, val complete: Boolean, val tags: List<String>, val note: String?,
)
data class Listing(val folders: List<Folder> = emptyList(), val files: List<Item> = emptyList())
data class Overview(val files: Int = 0, val bytes: Long = 0, val folders: List<Folder> = emptyList(), val recent: List<Item> = emptyList(), val trash: Int = 0, val tags: List<String> = emptyList())
data class Trouble(val text: String, val details: String)
/** A short word about something that worked, and how to take it back. */
data class Said(val text: String, val undo: (() -> Unit)? = null)

/** Where the person is: the first page, a kind of file, or a folder. The engine knows every view but "home". */
data class Place(val view: String, val folder: String = "/") {
    val title get() = when (view) {
        "home" -> "Nimbus"; "folder" -> if (folder == "/") "Files" else folder.substringAfterLast('/')
        else -> view.replaceFirstChar { it.uppercase() }
    }
}

/** One upload or download. */
class Transfer(val op: String, title: String) {
    var title by mutableStateOf(title)
    var part by mutableStateOf<Float?>(null)
    /** Not at once: files that are already on the phone open without anything flashing up. */
    var visible by mutableStateOf(false)
}

enum class After { Open, Share }

class Model(private val app: Application) : AndroidViewModel(app) {
    var step by mutableStateOf(Step.Loading); private set
    var busy by mutableStateOf(false); private set
    var hint by mutableStateOf<String?>(null); private set
    var trouble by mutableStateOf<Trouble?>(null)
    var said by mutableStateOf<Said?>(null)
    var asking by mutableStateOf<Asking?>(null)
    /** Chosen files, by key. While there are any, a tap chooses instead of opening. */
    var chosen by mutableStateOf<Map<String, Item>>(emptyMap()); private set

    var place by mutableStateOf(Place("home")); private set
    private val before = mutableStateListOf<Place>()
    val canGoBack get() = before.isNotEmpty() || chosen.isNotEmpty()
    var overview by mutableStateOf(Overview()); private set
    var listing by mutableStateOf(Listing()); private set
    /** What's on screen now: the place, and what was searched for. It follows `place` once the answer is there. */
    var listed by mutableStateOf<Pair<Place, String>?>(null); private set
    var query by mutableStateOf<String?>(null); private set
    var account by mutableStateOf(""); private set
    var loaded by mutableStateOf(false); private set
    var refreshing by mutableStateOf(false); private set
    var offline by mutableStateOf(false); private set
    val transfers = mutableStateListOf<Transfer>()
    /** A fetched file for the activity to hand to another app. */
    var ready by mutableStateOf<Triple<File, String, After>?>(null)
    /** The photos to swipe through in the viewer, and the one it opened with. */
    var viewing by mutableStateOf<Pair<List<Item>, Int>?>(null)

    private val likes = app.getSharedPreferences("likes", Context.MODE_PRIVATE)
    var grid by mutableStateOf(likes.getBoolean("grid", false)); private set
    var sort by mutableStateOf(likes.getString("sort", null) ?: "newest"); private set

    private val keep = Keep(app)
    private var started = false
    private var demo = false
    private var showing: Job? = null
    private var ops = 0
    private var shared = emptyList<Uri>()

    // ---- start and problems ----------------------------------------------------------------

    fun start(demo: Boolean) {
        if (started) return
        started = true
        this.demo = demo
        viewModelScope.launch {
            val saved = if (demo) null else withContext(Dispatchers.IO) { keep.signIn }
            // An unreadable saved sign-in shouldn't stop a new one.
            if (!begin(saved) && saved != null) begin(null)
        }
    }

    private suspend fun begin(saved: String?): Boolean = guarded {
        val a = Engine.ask("start", "app" to "nimbus", "device" to device(), "saved" to saved, "cache" to app.cacheDir.path, "demo" to demo) as JSONObject
        if (a.getBoolean("signedIn")) enter(a.getBoolean("known")) else step = Step.Phone
    } || run { if (step == Step.Loading) step = Step.Phone; false }

    private fun device() = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
    private fun save(a: JSONObject) { if (!demo) keep.signIn = a.getString("saved") }

    /** Shows what went wrong instead of throwing. */
    private suspend fun guarded(work: suspend () -> Unit): Boolean = try {
        work()
        true
    } catch (e: Engine.Problem) {
        if (e.signedOut) signedOut()
        if (e.code != "CANCELLED") trouble = Trouble(e.message!!, "Nimbus Preview (Android ${Build.VERSION.RELEASE}): ${e.code}")
        false
    }

    private suspend fun signedOut() {
        if (!demo) keep.signIn = null
        Pictures.forget()
        before.clear()
        place = Place("home"); listing = Listing(); listed = null; overview = Overview(); query = null; viewing = null; asking = null; chosen = emptyMap()
        loaded = false; offline = false; account = ""
        step = Step.Phone
        // Starting without a sign-in also empties what's kept of the last one.
        runCatching { Engine.ask("start", "app" to "nimbus", "device" to device(), "cache" to app.cacheDir.path, "demo" to demo) }
    }

    fun signOut() {
        viewModelScope.launch {
            step = Step.Loading
            runCatching { Engine.ask("signOut") }
            signedOut()
        }
    }

    // ---- sign-in ---------------------------------------------------------------------------

    private fun signingIn(call: String, vararg fields: Pair<String, Any?>) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            guarded {
                val a = Engine.ask(call, *fields) as JSONObject
                when (a.getString("step")) {
                    "code" -> step = Step.Code
                    "password" -> { hint = a.optString("hint").takeUnless { a.isNull("hint") }; step = Step.Password }
                    "done" -> { save(a); enter(false) }
                }
            }
            busy = false
        }
    }
    fun sendCode(phone: String) = signingIn("sendCode", "phone" to phone)
    fun code(code: String) = signingIn("code", "code" to code)
    fun password(password: String) = signingIn("password", "password" to password)
    fun otherNumber() { step = Step.Phone }

    // ---- loading ---------------------------------------------------------------------------

    /** With a list from last time it's on screen at once, and only changes if something did. */
    private fun enter(known: Boolean) {
        loaded = known
        step = Step.Files
        if (known) show()
        refresh()
    }

    fun refresh() {
        if (refreshing) return
        refreshing = true
        viewModelScope.launch {
            try {
                val a = Engine.ask("ready") as JSONObject
                save(a)
                account = a.getJSONObject("account").getString("name")
                val changed = (Engine.ask("refresh") as JSONObject).getBoolean("changed")
                offline = false
                if (changed || !loaded) {
                    loaded = true
                    show()
                }
                shared.takeIf { it.isNotEmpty() }?.let { shared = emptyList(); upload(it) }
            } catch (e: Engine.Problem) {
                if (e.code == "OFFLINE" && loaded) offline = true else guarded { throw e }
            }
            refreshing = false
        }
    }

    // ---- going around ----------------------------------------------------------------------

    fun go(to: Place) {
        chosen = emptyMap()
        if (to == place) return
        before.add(place)
        place = to
        query = null
        show()
    }
    /** A tab at the bottom: a fresh start there, with Back leading to the first page. */
    fun tab(to: Place) {
        chosen = emptyMap()
        before.clear()
        if (to.view != "home") before.add(Place("home"))
        place = to
        query = null
        show()
    }
    fun back() {
        if (chosen.isNotEmpty()) { chosen = emptyMap(); return }
        if (query != null) { query = null; show(); return }
        place = before.removeLastOrNull() ?: return
        show()
    }
    fun search(words: String) { query = words; show(wait = 120) }
    fun look(grid: Boolean) { this.grid = grid; likes.edit().putBoolean("grid", grid).apply() }
    fun sortBy(by: String) { sort = by; likes.edit().putString("sort", by).apply(); show() }

    private fun show(wait: Long = 0) {
        showing?.cancel()
        if (!loaded) return
        val (at, words) = place to query.orEmpty().trim()
        showing = viewModelScope.launch {
            delay(wait)
            guarded {
                if (at.view == "home" && words.isEmpty()) {
                    val a = Engine.ask("overview") as JSONObject
                    overview = Overview(a.getInt("files"), a.getLong("bytes"), a.getJSONArray("folders").map(::folder), a.getJSONArray("recent").map(::item), a.getJSONObject("counts").getInt("trash"), a.getJSONArray("tags").words())
                } else {
                    val view = if (at.view == "home") "all" else at.view
                    // Photos are always in order of time, like in every gallery.
                    val a = Engine.ask("list", "view" to view, "folder" to at.folder, "query" to words, "sort" to if (view == "photos") "newest" else sort) as JSONObject
                    listing = withContext(Dispatchers.Default) { Listing(a.getJSONArray("folders").map(::folder), a.getJSONArray("files").map(::item)) }
                }
                listed = at to words
                if (chosen.isNotEmpty()) chosen = onScreen().filter { it.key in chosen }.associateBy { it.key }
                viewing = viewing?.let { (photos, first) -> onScreen().associateBy { it.key }.let { new -> photos.map { new[it.key] ?: it } to first } }
            }
        }
    }

    // ---- moving files ----------------------------------------------------------------------

    private fun transfer(title: String, work: suspend (Transfer) -> Unit) {
        val t = Transfer("job${++ops}", title)
        transfers.add(t)
        viewModelScope.launch {
            val watch = launch {
                delay(250)
                while (true) {
                    t.visible = true
                    (runCatching { Engine.ask("progress", "op" to t.op) }.getOrNull() as? JSONObject)?.let { p ->
                        if (p.getLong("total") > 0) t.part = (p.getLong("done").toFloat() / p.getLong("total")).coerceAtMost(1f)
                    }
                    delay(200)
                }
            }
            guarded { work(t) }
            watch.cancel()
            transfers.remove(t)
        }
    }
    fun cancel(t: Transfer) { viewModelScope.launch { runCatching { Engine.ask("cancel", "op" to t.op) } } }

    fun open(f: Item) {
        when {
            !f.complete -> trouble = Trouble("Parts of this file are missing in Telegram, so it can't be opened.", "MISSING")
            f.kind == "photo" -> {
                val photos = onScreen().filter { it.kind == "photo" && it.complete }
                viewing = photos to photos.indexOfFirst { it.key == f.key }.coerceAtLeast(0)
            }
            else -> hand(f, After.Open)
        }
    }
    /** Fetches a file and hands it to another app. */
    fun hand(f: Item, after: After) = transfer(app.getString(if (after == After.Open) R.string.opening else R.string.fetching, f.name)) {
        ready = Triple(fetch(f.key, it.op), f.mime, after)
    }
    private suspend fun fetch(key: String, op: String?) = File((Engine.ask("open", "key" to key, "op" to op) as JSONObject).getString("path"))
    /** The whole picture for the viewer; null when it can't be fetched. */
    suspend fun picture(f: Item): File? = try { fetch(f.key, null) } catch (e: Engine.Problem) { null }

    fun saveCopy(f: Item, to: Uri) = transfer(app.getString(R.string.saving, f.name)) {
        val from = fetch(f.key, it.op)
        withContext(Dispatchers.IO) {
            readable { (app.contentResolver.openOutputStream(to) ?: throw IOException()).use { o -> from.inputStream().use { i -> i.copyTo(o) } } }
        }
        said = Said(app.getString(R.string.saved, f.name))
    }

    /** Files another app shared with this one: stored once the files are there. */
    fun shareIn(uris: List<Uri>) { if (loaded && step == Step.Files) upload(uris) else shared = uris }

    fun upload(uris: List<Uri>) {
        if (uris.isEmpty()) return
        val to = place.folder
        transfer(app.getString(R.string.uploading, "")) { t ->
            for ((i, uri) in uris.withIndex()) {
                val name = withContext(Dispatchers.IO) { nameOf(uri) }
                t.part = null
                t.title = app.getString(R.string.uploading, name) + if (uris.size > 1) " (${i + 1} of ${uris.size})" else ""
                // The engine reads files, not Android's links to them, so it gets a copy for the moment.
                val copy = File.createTempFile("upload", null, app.cacheDir)
                try {
                    withContext(Dispatchers.IO) {
                        readable { (app.contentResolver.openInputStream(uri) ?: throw IOException()).use { from -> copy.outputStream().use { from.copyTo(it) } } }
                    }
                    Engine.ask("upload", "path" to copy.path, "name" to name, "folder" to to, "op" to t.op)
                } finally {
                    copy.delete()
                }
                show()
            }
            said = Said("Uploaded ${count(uris.size)}")
        }
    }

    // ---- changes ---------------------------------------------------------------------------

    private fun onScreen() = if (listed?.let { it.first.view == "home" && it.second.isEmpty() } == true) overview.recent else listing.files

    fun choose(f: Item) { chosen = if (f.key in chosen) chosen - f.key else chosen + (f.key to f) }
    fun chooseAll() { chosen = onScreen().associateBy { it.key } }
    fun chooseNone() { chosen = emptyMap() }

    private fun keys(files: List<Item>) = JSONArray(files.map { it.key })

    /** Asks the engine for a change, and shows what's there after it: also after a problem half-way. */
    private fun change(title: String, words: String?, call: String, vararg fields: Pair<String, Any?>, undo: ((Any?) -> Unit)? = null, then: (Any?) -> Unit = {}) {
        chosen = emptyMap()
        transfer(title) { t ->
            try {
                val a = Engine.ask(call, *fields, "op" to t.op)
                if (words != null) said = Said(words, undo?.let { u -> { u(a) } })
                then(a)
            } finally {
                show()
            }
        }
    }
    private fun of(files: List<Item>) = if (files.size == 1) "“${files[0].name}”" else count(files.size)

    fun newFolder(inside: String, name: String, then: ((String) -> Unit)?) = change("Making a folder", if (then == null) "Folder made" else null, "newFolder", "folder" to inside, "name" to name) { a ->
        then?.invoke((a as JSONObject).getString("path"))
    }
    fun renameFolder(d: Folder, name: String) = change("Renaming", null, "renameFolder", "path" to d.path, "name" to name) { a ->
        val to = (a as JSONObject).getString("path")
        fun moved(p: Place) = if (p.folder == d.path || p.folder.startsWith(d.path + "/")) p.copy(folder = to + p.folder.drop(d.path.length)) else p
        place = moved(place)
        before.replaceAll(::moved)
    }
    fun deleteFolder(d: Folder) = change("Moving to the trash", "“${d.name}” moved to the trash", "deleteFolder", "path" to d.path, undo = { a ->
        change("Restoring", null, "restore", "keys" to (a as JSONObject).getJSONArray("keys"), "folders" to a.getJSONArray("folders"))
    }) {
        before.removeAll { it.folder == d.path || it.folder.startsWith(d.path + "/") }
        if (place.folder == d.path) place = d.path.substringBeforeLast('/').let { if (it.isEmpty()) Place("folder") else Place("folder", it) }
    }
    fun rename(f: Item, name: String) = change("Renaming", null, "rename", "key" to f.key, "name" to name)
    fun put(files: List<Item>, to: String, copy: Boolean) {
        val where = if (to == "/") "My files" else to.substringAfterLast('/')
        change(if (copy) "Copying" else "Moving", "${of(files)} ${if (copy) "copied" else "moved"} to $where", if (copy) "copy" else "move", "keys" to keys(files), "folder" to to)
    }
    fun favorite(files: List<Item>) {
        val on = files.any { !it.favorite }
        change("Changing favorites", if (on) "Added to favorites" else "Removed from favorites", "favorite", "keys" to keys(files), "on" to on)
    }
    fun tag(files: List<Item>, tags: List<String>, note: String?) = change("Saving", null, "tag", "keys" to keys(files), "tags" to JSONArray(tags), "note" to note)
    fun trash(files: List<Item>) = change("Moving to the trash", "${of(files)} moved to the trash", "trash", "keys" to keys(files), undo = { restore(files, null) })
    fun restore(files: List<Item>, words: String? = "${of(files)} restored") = change("Restoring", words, "restore", "keys" to keys(files))
    /** Null: all of the trash. */
    fun deleteForever(files: List<Item>?) = change("Deleting", "Deleted for good", "deleteForever", "keys" to files?.let(::keys))

    data class Names(val names: List<Pair<String, String>>, val changes: Int, val problem: String?)
    suspend fun newNames(files: List<Item>, how: Map<String, Any>): Names? = try {
        val a = Engine.ask("renameMany", "keys" to keys(files), "how" to JSONObject(how)) as JSONObject
        Names(a.getJSONArray("names").map { it.getString("from") to it.getString("to") }, a.getInt("changes"), if (a.isNull("problem")) null else a.getString("problem"))
    } catch (e: Engine.Problem) { null }
    fun renameMany(files: List<Item>, how: Map<String, Any>) = change("Renaming", "Renamed ${count(files.size)}", "renameMany", "keys" to keys(files), "how" to JSONObject(how), "go" to true)

    suspend fun folders(): List<String> = try { (Engine.ask("folders") as JSONArray).words() } catch (e: Engine.Problem) { emptyList() }

    private fun nameOf(uri: Uri) = runCatching {
        app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    }.getOrNull() ?: "file"

    private fun readable(work: () -> Unit) = try { work() } catch (e: Exception) {
        throw Engine.Problem(app.getString(R.string.cant_read), "READ_${e.javaClass.simpleName}", false)
    }
}

private fun folder(a: JSONObject) = Folder(a.getString("path"), a.getString("name"), a.getInt("files"), a.getLong("bytes"), a.getString("colour"))
private fun item(a: JSONObject) = Item(
    a.getString("key"), a.getString("name"), a.getString("folder"), a.getLong("size"), a.getLong("date"), a.getString("mime"), a.getString("category"),
    a.getBoolean("favorite"), a.getBoolean("hasThumb"), if (a.isNull("seconds")) 0 else a.getInt("seconds"), a.getBoolean("complete"),
    a.getJSONArray("tags").words(), if (a.isNull("note")) null else a.getString("note"),
)
private fun <T> JSONArray.map(f: (JSONObject) -> T): List<T> = (0 until length()).map { f(getJSONObject(it)) }
private fun JSONArray.words(): List<String> = (0 until length()).map { getString(it) }
fun count(n: Int) = if (n == 1) "1 file" else "$n files"

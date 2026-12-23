package app.nimbus.preview

import android.app.Application
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.nimbus.core.Engine
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

enum class Step { Loading, Phone, Code, Password, Files }

data class Folder(val path: String, val name: String, val files: Int)
data class Item(val key: String, val name: String, val size: Long, val date: Long, val mime: String, val complete: Boolean)
data class Listing(val path: String = "/", val parent: String? = null, val folders: List<Folder> = emptyList(), val files: List<Item> = emptyList())
data class Moving(val title: String, val done: Long = 0, val total: Long = 0)
data class Trouble(val text: String, val details: String)

class Model(private val app: Application) : AndroidViewModel(app) {
    var step by mutableStateOf(Step.Loading); private set
    var busy by mutableStateOf(false); private set
    var hint by mutableStateOf<String?>(null); private set
    var trouble by mutableStateOf<Trouble?>(null)
    var listing by mutableStateOf(Listing()); private set
    var loaded by mutableStateOf(false); private set
    var refreshing by mutableStateOf(false); private set
    var moving by mutableStateOf<Moving?>(null); private set
    /** A fetched file for the activity to open. */
    var toOpen by mutableStateOf<Pair<File, String>?>(null)

    private val keep = Keep(app)
    private var started = false
    private var demo = false

    fun start(demo: Boolean) {
        if (started) return
        started = true
        viewModelScope.launch {
            this@Model.demo = demo
            val saved = if (demo) null else keep.signIn
            // An unreadable saved sign-in shouldn't stop a new one.
            if (!begin(saved) && saved != null) begin(null)
        }
    }

    private suspend fun begin(saved: String?): Boolean = guarded {
        val device = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
        val a = Engine.ask("start", "app" to "nimbus", "device" to device, "saved" to saved, "demo" to demo) as JSONObject
        if (a.getBoolean("signedIn")) enter() else step = Step.Phone
    } || run { if (step == Step.Loading) step = Step.Phone; false }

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
        listing = Listing()
        loaded = false
        step = Step.Phone
        runCatching { Engine.ask("start", "app" to "nimbus", "device" to Build.MODEL, "demo" to demo) }
    }

    private fun signingIn(call: String, vararg fields: Pair<String, Any?>) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            guarded {
                val a = Engine.ask(call, *fields) as JSONObject
                when (a.getString("step")) {
                    "code" -> step = Step.Code
                    "password" -> { hint = a.optString("hint").takeUnless { a.isNull("hint") }; step = Step.Password }
                    "done" -> { save(a); enter() }
                }
            }
            busy = false
        }
    }
    fun sendCode(phone: String) = signingIn("sendCode", "phone" to phone)
    fun code(code: String) = signingIn("code", "code" to code)
    fun password(password: String) = signingIn("password", "password" to password)
    fun otherNumber() { step = Step.Phone }

    private suspend fun enter() {
        step = Step.Files
        load()
    }

    private suspend fun load() {
        refreshing = true
        guarded {
            save(Engine.ask("ready") as JSONObject)
            Engine.ask("refresh")
            show(listing.path)
            loaded = true
        }
        refreshing = false
    }
    fun refresh() { if (!refreshing) viewModelScope.launch { load() } }

    fun go(path: String) { viewModelScope.launch { guarded { show(path) } } }

    private suspend fun show(path: String) {
        val a = Engine.ask("browse", "folder" to path) as JSONObject
        listing = Listing(
            a.getString("path"), if (a.isNull("parent")) null else a.getString("parent"),
            a.getJSONArray("folders").map { Folder(it.getString("path"), it.getString("name"), it.getInt("files")) },
            a.getJSONArray("files").map { Item(it.getString("key"), it.getString("name"), it.getLong("size"), it.getLong("date"), it.getString("mime"), it.getBoolean("complete")) },
        )
    }

    /** One upload or download at a time, with its progress. */
    private fun move(title: String, work: suspend () -> Unit) {
        if (moving != null) return
        moving = Moving(title)
        viewModelScope.launch {
            val watch: Job = launch {
                while (true) {
                    delay(300)
                    val p = runCatching { Engine.ask("progress", "op" to OP) }.getOrNull() as? JSONObject ?: continue
                    moving = Moving(title, p.getLong("done"), p.getLong("total"))
                }
            }
            guarded(work)
            watch.cancel()
            moving = null
        }
    }
    fun cancel() { viewModelScope.launch { runCatching { Engine.ask("cancel", "op" to OP) } } }

    fun open(f: Item) = move(app.getString(R.string.opening, f.name)) {
        val a = Engine.ask("open", "key" to f.key, "cache" to File(app.cacheDir, "open").path, "op" to OP) as JSONObject
        toOpen = File(a.getString("path")) to f.mime
    }

    fun upload(uri: Uri) {
        var name = "file"
        runCatching {
            app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) name = it.getString(0) ?: name }
        }
        val folder = listing.path
        move(app.getString(R.string.uploading, name)) {
            // The engine reads files, not Android's links to them, so it gets a copy for the moment.
            val copy = File.createTempFile("upload", null, app.cacheDir)
            try {
                withContext(Dispatchers.IO) {
                    try {
                        val from = app.contentResolver.openInputStream(uri) ?: throw java.io.IOException()
                        from.use { i -> copy.outputStream().use { i.copyTo(it) } }
                    } catch (e: Exception) {
                        throw Engine.Problem(app.getString(R.string.cant_read), "READ_${e.javaClass.simpleName}", false)
                    }
                }
                Engine.ask("upload", "path" to copy.path, "name" to name, "folder" to folder, "op" to OP)
            } finally {
                copy.delete()
            }
            show(listing.path)
        }
    }

    fun signOut() {
        viewModelScope.launch {
            runCatching { Engine.ask("signOut") }
            withContext(Dispatchers.IO) { File(app.cacheDir, "open").deleteRecursively() }
            signedOut()
        }
    }

    private companion object { const val OP = "move" }
}

private fun <T> JSONArray.map(f: (JSONObject) -> T): List<T> = (0 until length()).map { f(getJSONObject(it)) }

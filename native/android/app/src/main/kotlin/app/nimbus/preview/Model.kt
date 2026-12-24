package app.nimbus.preview

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Build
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
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

enum class Step { Loading, Phone, Qr, Code, Password, Lock, Files }

data class Folder(val path: String, val name: String, val files: Int, val bytes: Long, val colour: String)
/** This day in one earlier year. */
data class Memory(val title: String, val date: Long, val files: List<Item>)

data class Item(
    val key: String, val name: String, val folder: String, val size: Long, val date: Long, val mime: String, val kind: String,
    val favorite: Boolean, val thumb: Boolean, val seconds: Int, val complete: Boolean, val tags: List<String>, val note: String?,
    /** How far the photo was turned here: 0, 90, 180 or 270. */
    val turn: Int = 0,
    /** What it opens with in this app; null: another app. */
    val opens: String? = null,
    /** In the private vault. */
    val vault: Boolean = false,
    /** There's a copy on this phone. */
    val offline: Boolean = false,
    /** Stored twice, and this isn't the one to keep. */
    val copy: Boolean = false,
    /** In a Telegram chat, not stored. */
    val chat: Boolean = false,
    /** In a shared space: who added it, and whether this account may change it and delete it. */
    val by: String = "",
    val mine: Boolean = false,
    val canRemove: Boolean = false,
    /** Why it's suggested on the first page. */
    val why: String? = null,
) {
    /** The path of the shared space it's in. */
    val space get() = if (folder.startsWith("/space:")) "/" + folder.split('/')[1] else null
}
data class Listing(val folders: List<Folder> = emptyList(), val files: List<Item> = emptyList())
data class Overview(val files: Int = 0, val bytes: Long = 0, val folders: List<Folder> = emptyList(), val trash: Int = 0, val tags: List<String> = emptyList(), val exts: List<String> = emptyList())
data class Trouble(val text: String, val details: String)
/** A short word about something that worked, and how to take it back. */
data class Said(val text: String, val undo: (() -> Unit)? = null)

/** Where the person is: the first page, a kind of file, or a folder. The engine knows every view but "home". */
data class Place(val view: String, val folder: String = "/") {
    val title get() = when (view) {
        "home" -> "Nimbus"; "vault" -> "Private vault"; "offline" -> "Offline files"; "duplicates" -> "Stored twice"; "missing" -> "Missing parts"; "folder" -> if (folder == "/") "Files" else folder.substringAfterLast('/')
        "person" -> "No name yet"
        "chats" -> "Telegram chats"; "chat" -> "Telegram chat"; "spaces" -> "Shared spaces"; "space" -> "Shared space"
        else -> view.replaceFirstChar { it.uppercase() }
    }
}

data class Shown(val place: Place, val words: String, val picks: Picks) {
    /** The first page, with nothing being looked for. */
    val start get() = place.view == "home" && words.isEmpty() && !picks.any
    val looking get() = words.isNotEmpty() || picks.any
}

/** One upload or download. */
class Transfer(val op: String, title: String) {
    var title by mutableStateOf(title)
    var part by mutableStateOf<Float?>(null)
    /** How far it is and how long it still takes, in words. */
    var about by mutableStateOf("")
    /** Of several files, the bytes of those before this one, and of all of them. */
    var batch: Pair<Long, Long>? = null
    /** It takes a while: worth asking whether the phone may say when it's done. */
    var long by mutableStateOf(false)
    /** Not at once: files that are already on the phone open without anything flashing up. */
    var visible by mutableStateOf(false)
    /** All of it is in Telegram: that's shown for a moment. */
    var sent by mutableStateOf(false)
}

enum class After { Open, Share }

class Model(internal val app: Application) : AndroidViewModel(app) {
    var step by mutableStateOf(Step.Loading); private set
    var busy by mutableStateOf(false); private set
    var hint by mutableStateOf<String?>(null); private set
    var trouble by mutableStateOf<Trouble?>(null)
    var said by mutableStateOf<Said?>(null)
    var asking by mutableStateOf<Asking?>(null)
    /** Chosen files, by key. While there are any, a tap chooses instead of opening. */
    var chosen by mutableStateOf<Map<String, Item>>(emptyMap()); private set

    var place by mutableStateOf(Place("home")); private set
    var room by mutableStateOf<Room?>(null); private set
    /** How much the extra copies on screen take. */
    var freed by mutableStateOf(0L); private set
    private val before = mutableStateListOf<Place>()
    val canGoBack get() = before.isNotEmpty() || chosen.isNotEmpty()
    var overview by mutableStateOf(Overview()); private set
    var listing by mutableStateOf(Listing()); private set
    /** What's on screen now. It follows `place` once the answer is there. */
    var listed by mutableStateOf<Shown?>(null); private set
    var query by mutableStateOf<String?>(null); private set
    var picks by mutableStateOf(Picks()); private set
    /** What the engine understood in the words that were typed, and the words without it. */
    var understood by mutableStateOf<List<Pair<String, String>>>(emptyList()); private set
    var unfinished by mutableStateOf<List<Unfinished>>(emptyList()); private set
    var details by mutableStateOf<Details?>(null)
    var account by mutableStateOf(""); private set
    var loaded by mutableStateOf(false); private set
    var refreshing by mutableStateOf(false); private set
    var offline by mutableStateOf(false); private set
    val transfers = mutableStateListOf<Transfer>()
    /** A fetched file for the activity to hand to another app. */
    var ready by mutableStateOf<Triple<File, String, After>?>(null)
    /** The photos to swipe through in the viewer, and the one it opened with. */
    var viewing by mutableStateOf<Pair<List<Item>, Int>?>(null)

    val films = Films(app, viewModelScope, ::guarded)
    val music = Music(app, viewModelScope, ::guarded)
    val reader = Reader(this)
    val atlas = Atlas(this)
    val scanner = Scanner(this)
    val chats = Chats(this)
    val spaces = Spaces(this)
    internal fun later(work: suspend kotlinx.coroutines.CoroutineScope.() -> Unit) { viewModelScope.launch(block = work) }
    internal fun reload() = show()
    override fun onCleared() { films.close(); music.stop(); Going.mine = { null } }
    init {
        Going.mine = { transfers.firstOrNull { it.visible }?.let { Going.Work(it.title, it.part, it.about) } }
        // Photos that were just backed up appear in the lists.
        viewModelScope.launch {
            var (seen, times) = 0L to 0
            var news = 0L
            while (true) {
                delay(3000)
                if (step == Step.Files && loaded) metered(this@Model).let { if (it != costly) { costly = it; runCatching { Engine.ask("smartNetwork", "metered" to it) } } }
                // Files people sent through an upload link.
                if (step == Step.Files && loaded) runCatching { (Engine.ask("backups") as JSONObject).getJSONObject("news") }.getOrNull()?.let {
                    val n = it.getLong("n")
                    if (n != news && n > 0) { said = Said(it.getString("words")); if (!Going.shown) Notices.finished(app, "Nimbus", it.getString("words")); show() }
                    news = n
                }
                CameraBackup.tick(app, ++times % 20 == 0); val n = CameraBackup.now?.stored ?: 0; if (n != seen) { seen = n; if (step == Step.Files && loaded) show() }
            }
        }
    }
    fun subtitles(app: Application, from: Uri) { viewModelScope.launch { guarded { films.use(withContext(Dispatchers.IO) { readable { copied(app, from) } }) } } }

    /** The photo being edited, over the viewer. */
    var editing by mutableStateOf<Item?>(null)
    /** Turns that Telegram hasn't heard of yet. They're already on screen. */
    var turning by mutableStateOf(0); private set
    /** Whose photos are on screen. */
    var person by mutableStateOf<Person?>(null); private set
    var inside by mutableStateOf<Found?>(null); private set
    /** What the engine last heard about the connection. */
    private var costly: Boolean? = null
    /** This day in earlier years, and what to call it. */
    /** The first page. */
    var front by mutableStateOf(Front(JSONObject())); private set
    var memories by mutableStateOf<Pair<String, List<Memory>>>("" to emptyList()); private set

    /** Screens over the files; the last one is on top. */
    val pages = mutableStateListOf<Page>()
    var wear by mutableStateOf(Wear()); private set
    var version by mutableStateOf(""); private set
    var newer by mutableStateOf<Newer?>(null); private set
    var checking by mutableStateOf(false); private set
    /** Someone asked, and there's nothing newer. */
    var newest by mutableStateOf(false); private set
    var kept by mutableStateOf<Long?>(null); private set
    /** How many files have a copy on this phone, and the room they take. */
    var here by mutableStateOf(0 to 0L); private set
    /** The code to scan: rows of 0 and 1. */
    var dots by mutableStateOf<List<String>>(emptyList()); private set
    private var scanning: Job? = null

    private val likes = app.getSharedPreferences("likes", Context.MODE_PRIVATE)
    var grid by mutableStateOf(likes.getBoolean("grid", false)); private set
    var sort by mutableStateOf(likes.getString("sort", null) ?: "newest"); private set

    private val keep = Keep(app)
    internal val outside = Outside(app)
    /** How many uploads run now. */
    private var sending = 0
    private var started = false
    internal var demo = false; private set
    private var showing: Job? = null
    private var ops = 0
    private var shared = emptyList<Uri>()

    // ---- start and problems ----------------------------------------------------------------

    fun start(demo: Boolean) {
        if (started) return
        started = true
        this.demo = demo
        // Before the first screen, so it doesn't change its colours a moment later.
        runCatching { wear = Wear(Engine.now("settings", "at" to File(app.filesDir, "settings.json").path) as JSONObject) }
        viewModelScope.launch {
            var saved = if (demo) null else withContext(Dispatchers.IO) { keep.signIn }
            if (saved != null) launch(Dispatchers.IO) { runCatching { keep.clearEarlier() } }
            if (saved == null && !demo) guarded { saved = withContext(Dispatchers.IO) { keep.takeOver(app.cacheDir.path) }; if (saved != null) wearAgain() }
            // An unreadable saved sign-in shouldn't stop a new one.
            CameraBackup.give()
            CameraBackup.demo = demo
            if (!begin(saved) && saved != null) begin(null)
        }
    }

    private suspend fun begin(saved: String?): Boolean = guarded {
        val a = Engine.ask("start", "app" to "nimbus", "device" to CameraBackup.device(), "saved" to saved, "cache" to app.cacheDir.path, "demo" to demo) as JSONObject
        if (a.getBoolean("signedIn")) openOrLock(a.getBoolean("known")) else step = Step.Phone
    } || run { if (step == Step.Loading) step = Step.Phone; false }

    private fun save(a: JSONObject) { if (!demo) keep.signIn = a.getString("saved") }

    /** Shows what went wrong instead of throwing. */
    internal suspend fun guarded(work: suspend () -> Unit): Boolean = try {
        work()
        true
    } catch (e: Engine.Problem) {
        if (e.signedOut) signedOut()
        if (e.code != "CANCELLED") trouble = Trouble(e.message!!, "${app.applicationInfo.loadLabel(app.packageManager)} (Android ${Build.VERSION.RELEASE}): ${e.code}")
        false
    }

    val carry = Carry(this)
    val links = Links(this)
    /** The settings changed some other way. */
    suspend fun wearAgain() { wear = Wear(Engine.ask("settings") as JSONObject) }
    /** Another library (a copy on this account), or back to the account's own: like signing in again. */
    fun openCopy(id: String?) = otherLibrary("openCopy", "id" to id)
    /** Files go into Saved Messages from now on, or into the private channel again. */
    fun keepIn(saved: Boolean) = otherLibrary("keepIn", "saved" to saved)
    private fun otherLibrary(call: String, how: Pair<String, Any?>) = later { guarded {
        CameraBackup.ready = false
        CameraBackup.stop()
        val a = Engine.ask(call, how) as JSONObject
        save(a)
        clearScreen()
        enter(false)
    } }
    /** Nothing of the last library stays on screen. */
    private fun clearScreen() {
        Pictures.forget()
        films.close(); music.stop(); reader.close(); atlas.forget(); scanner.forget(); chats.forget(); spaces.forget(); links.forget()
        person = null; inside = null; costly = null
        before.clear()
        place = Place("home"); listing = Listing(); listed = null; overview = Overview(); query = null; picks = Picks(); understood = emptyList(); unfinished = emptyList(); details = null; viewing = null; editing = null; memories = "" to emptyList(); asking = null; chosen = emptyMap(); newer = null; pages.clear()
        vault = ""; vaultLeft = emptyList(); wrong = null; asking = null; pages.clear()
        loaded = false; offline = false; account = ""
    }
    private suspend fun signedOut() {
        CameraBackup.ready = false
        CameraBackup.stop()
        CameraBackup.watch(app, false)
        if (!demo) { CameraJob.none(app); Notices.remember(app, false, 0) }
        Widget.say(app, "")
        if (!demo) keep.signIn = null
        clearScreen()
        // The PIN went with the account.
        runCatching { wear = Wear(Engine.ask("settings") as JSONObject) }
        step = Step.Phone
        // Starting without a sign-in also empties what's kept of the last one.
        runCatching { Engine.ask("start", "app" to "nimbus", "device" to CameraBackup.device(), "cache" to app.cacheDir.path, "demo" to demo) }
    }

    fun signOut() {
        viewModelScope.launch {
            step = Step.Loading
            CameraBackup.ready = false
            CameraBackup.stop()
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
                next(Engine.ask(call, *fields) as JSONObject)
            }
            busy = false
        }
    }
    private fun next(a: JSONObject) {
        when (a.getString("step")) {
            "code" -> step = Step.Code
            "password" -> { hint = a.optString("hint").takeUnless { a.isNull("hint") }; step = Step.Password }
            "done" -> { save(a); openOrLock(false) }
        }
    }
    fun sendCode(phone: String) = signingIn("sendCode", "phone" to phone)
    fun code(code: String) = signingIn("code", "code" to code)
    fun password(password: String) = signingIn("password", "password" to password)
    fun otherNumber() { scanning?.cancel(); step = Step.Phone }

    /** Shows a code, and asks every few seconds whether it was scanned. Each code works for half a minute. */
    fun useQr() {
        dots = emptyList()
        step = Step.Qr
        scanning?.cancel()
        scanning = viewModelScope.launch {
            val fine = guarded {
                while (step == Step.Qr) {
                    val a = Engine.ask("qr") as JSONObject
                    if (step != Step.Qr) return@guarded
                    if (a.getString("step") != "qr") { next(a); return@guarded }
                    dots = a.getJSONArray("dots").words()
                    delay(3000)
                }
            }
            if (!fine && step == Step.Qr) step = Step.Phone
        }
    }

    // ---- settings, versions and problems ---------------------------------------------------

    fun set(name: String, value: Any) { viewModelScope.launch { guarded { wear = Wear(Engine.ask("settings", "set" to JSONObject().put(name, value)) as JSONObject) } } }
    /** Another look for the first page, and there it is. */
    fun wear(look: Front.Look) = later { if (guarded { wear = Wear(Engine.ask("settings", "set" to JSONObject().put("layout", look.id)) as JSONObject) }) { pages.clear(); tab(Place("home")) } }
    fun countKept(clear: Boolean) { viewModelScope.launch { guarded {
        kept = (Engine.ask("kept", "clear" to clear) as JSONObject).getLong("bytes")
        here = (Engine.ask("overview") as JSONObject).getJSONObject("offline").let { it.getInt("files") to it.getLong("bytes") }
    } } }
    fun dropOffline() { viewModelScope.launch { guarded { Engine.ask("dropOffline"); here = 0 to 0L; said = Said("Removed from this phone. The files are still in Telegram.") }; show() } }

    /** Once the files are on screen: the notes after an update, and a look for a newer version twice a day. */
    private fun opened() {
        viewModelScope.launch {
            try {
                val a = Engine.ask("about", "opened" to true) as JSONObject
                version = a.getString("version")
                if (a.getBoolean("updated") && !demo) pages.add(Page.WhatsNew(version, notes(a.getJSONArray("notes"))))
                // Nobody asked for this one, so a problem with it isn't shown.
                if (a.getBoolean("due")) lookForNewer(a, false)
            } catch (e: Engine.Problem) { }
        }
    }
    fun whatsNew() { viewModelScope.launch { guarded { pages.add(Page.WhatsNew(version, notes((Engine.ask("about") as JSONObject).getJSONArray("notes")))) } } }

    private suspend fun lookForNewer(about: JSONObject, asked: Boolean): Boolean {
        val answer = if (demo) "demo" else withContext(Dispatchers.IO) {
            val c = java.net.URL(about.getString("ask")).openConnection() as java.net.HttpURLConnection
            try {
                c.connectTimeout = 20_000; c.readTimeout = 20_000
                c.setRequestProperty("User-Agent", "Nimbus"); c.setRequestProperty("Accept", "application/vnd.github+json")
                if (c.responseCode != 200) throw IOException("${c.responseCode}")
                c.inputStream.bufferedReader().readText()
            } catch (e: IOException) {
                throw Engine.Problem("Couldn't check for a new version. Try again later.", "UPDATE ${e.message?.takeIf { it.length == 3 } ?: e.javaClass.simpleName}", false)
            } finally { c.disconnect() }
        }
        val a = Engine.ask("releases", "answer" to answer) as JSONObject
        val there = a.getBoolean("newer")
        newer = if (there && (asked || !a.getBoolean("skipped"))) Newer(a) else null
        return there
    }
    fun checkForNewer() {
        if (checking) return
        checking = true; newest = false
        viewModelScope.launch {
            guarded { if (lookForNewer(Engine.ask("about") as JSONObject, true)) pages.add(Page.Newer) else newest = true }
            checking = false
        }
    }
    /** The engine fetches the new version and checks it; Android asks before it installs it. */
    fun update() {
        if (!demo && Build.VERSION.SDK_INT >= 26 && !app.packageManager.canRequestPackageInstalls()) {
            said = Said("Allow Nimbus to install new versions, then press Update again")
            runCatching { app.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}")).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
            return
        }
        transfer("Getting the new version") { t ->
            val a = Engine.ask("update", "op" to t.op) as JSONObject
            if (a.isNull("file")) said = Said("Nimbus ${a.getString("version")} is here. Android asks before it's installed.")
            else withContext(Dispatchers.IO) { Install.start(app, java.io.File(a.getString("file"))) }
        }
    }
    fun skip(version: String) { newer = null; set("skipped", version) }
    suspend fun report(note: String): JSONObject? =
        runCatching { Engine.ask("report", "note" to note, "system" to "Android ${Build.VERSION.RELEASE}, ${CameraBackup.device()}", "language" to java.util.Locale.getDefault().toLanguageTag()) as JSONObject }.getOrNull()

    // ---- the vault and the PIN --------------------------------------------------------------

    /** What the engine says: none, locked or open. */
    var vault by mutableStateOf(""); private set
    var unlocking by mutableStateOf(false); private set
    /** What to say under the vault's password. */
    var wrong by mutableStateOf<String?>(null)
    /** Uploads to the vault that stopped: how much is sent, and of how much. */
    var vaultLeft by mutableStateOf<List<Pair<Long, Long>>>(emptyList()); private set
    private var known = false
    private var leaving: Job? = null
    private var left = 0L

    private fun openOrLock(known: Boolean) {
        this.known = known
        if (wear.pin && wear.lockOnOpen) step = Step.Lock else enter(known)
    }
    fun unlocked() { if (step == Step.Lock) enter(known) }
    /** Null when it's right, else what to say. */
    suspend fun checkPin(pin: String): String? = try { Engine.ask("pinCheck", "pin" to pin); null } catch (e: Engine.Problem) { e.message }
    /** Goes on at once, or after the PIN for whoever wants to be asked. [always]: also when they don't. */
    fun allowed(why: String, always: Boolean = false, then: () -> Unit) { if (wear.pin && (wear.protect || always)) asking = Asking.Pin(why, then) else then() }
    fun setPin(now: String?, new: String?) {
        viewModelScope.launch {
            if (guarded { Engine.ask("pinSet", "pin" to now, "new" to new); wear = Wear(Engine.ask("settings") as JSONObject) }) said = Said(if (new == null) "PIN removed" else "PIN set")
        }
    }

    fun openVault(with: Pair<String, String>) {
        if (unlocking) return
        unlocking = true; wrong = null
        viewModelScope.launch {
            guarded {
                try {
                    Engine.ask("vaultOpen", with)
                    if (with.first == "code") asking = newVaultPassword(true)
                    lookForUnfinished()
                } catch (e: Engine.Problem) {
                    if (e.code != "VAULT_WRONG") throw e
                    wrong = if (with.first == "code") "That recovery key doesn't open this vault." else "Wrong password"
                }
            }
            unlocking = false
            show()
        }
    }
    fun newVaultPassword(forgot: Boolean) = Asking.Secret(
        if (forgot) "Choose a new vault password" else "Change vault password", if (forgot) "You opened the vault with the recovery key. The recovery key stays the same." else "Files stay as they are; only the password that opens the vault changes.",
        listOf("New password", "New password again"), "Save", fits = ::longEnough,
    ) { t -> viewModelScope.launch { if (guarded { Engine.ask("vaultPassword", "password" to t[0]) }) said = Said("Vault password changed") } }
    fun makeVault(password: String) {
        unlocking = true
        transfer("Setting up your vault") { t ->
            // The recovery key is shown this one time.
            try { asking = Asking.Recovery((Engine.ask("vaultCreate", "password" to password, "op" to t.op) as JSONObject).getString("code")) } finally { unlocking = false; show() }
        }
    }

    /** Nothing from the vault stays on screen, or on this phone. */
    fun lockVault() {
        if (vault != "open") return
        vault = "locked"; vaultLeft = emptyList(); wrong = null
        if (place.view == "vault") { listing = Listing(); chosen = emptyMap(); query = null; picks = Picks() }
        // The recovery key is shown once: saving it somewhere can well take longer than a minute.
        if (place.view == "vault" && asking !is Asking.Recovery) asking = null
        if (details?.file?.vault == true) details = null
        if (editing?.vault == true) editing = null
        if (viewing?.first?.any { it.vault } == true) viewing = null
        if (films.now?.vault == true) films.close()
        if (music.now?.vault == true) music.stop()
        if (reader.levels.any { it.file?.vault == true }) reader.close()
        Pictures.forget()
        viewModelScope.launch { guarded { Engine.ask("vaultLock") }; show() }
    }
    /** Out of sight for a minute, and the vault is locked. Android may stop the app meanwhile, so it's also looked at on coming back. */
    fun away(on: Boolean) {
        leaving?.cancel()
        val now = android.os.SystemClock.elapsedRealtime()
        if (on) { left = now; leaving = viewModelScope.launch { delay(60_000); lockVault() } }
        else if (left > 0 && now - left > 60_000) lockVault()
    }
    fun forgetPrivate() { viewModelScope.launch { guarded { Engine.ask("vaultDropUnfinished") }; lookForUnfinished() } }

    // ---- loading ---------------------------------------------------------------------------

    /** With a list from last time it's on screen at once, and only changes if something did. */
    private fun enter(known: Boolean) {
        CameraBackup.ready = true
        loaded = known
        step = Step.Files
        if (known) show()
        opened()
        refresh()
    }

    fun refresh() {
        if (refreshing) return
        refreshing = true
        if (loaded && place.view in listOf("chat", "chats")) { chats.leave(); show() }
        if (loaded && place.view == "space") spaces.read() else if (loaded && place.view == "spaces") show()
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
                lookForUnfinished()
                CameraBackup.opened(app)
            } catch (e: Engine.Problem) {
                if (e.code == "OFFLINE" && loaded) offline = true else guarded { throw e }
            }
            refreshing = false
        }
    }

    // ---- going around ----------------------------------------------------------------------

    /** What was pressed on the widget: upload, search or photos. */
    var wants by mutableStateOf<String?>(null)
    /** Whatever is in front of the files makes room, but not a scan or a picture someone is still working on. */
    fun toFiles(view: String): Boolean {
        if (scanner.open || editing != null) return false
        viewing = null; films.close(); reader.close(); pages.clear()
        tab(Place(view))
        return true
    }

    fun open(p: Person) { person = p; go(Place("person", p.id)) }
    /** They may be someone else now, who was there before. */
    internal fun became(id: String) { if (place.view == "person") place = Place("person", id); show() }
    fun go(to: Place) {
        chosen = emptyMap()
        if (to == place) return
        if (to.view == "chat") chats.leave()
        before.add(place)
        place = to
        query = null; picks = Picks()
        show()
    }
    /** A tab at the bottom: a fresh start there, with Back leading to the first page. */
    fun tab(to: Place) {
        chosen = emptyMap()
        before.clear()
        if (to.view != "home") before.add(Place("home"))
        place = to
        query = null; picks = Picks()
        show()
    }
    fun back() {
        if (chosen.isNotEmpty()) { chosen = emptyMap(); return }
        if (query != null) { query = null; picks = Picks(); show(); return }
        place = before.removeLastOrNull() ?: return
        show()
    }
    fun search(words: String) { query = words; show(wait = if (place.view == "chat") 500 else 120) }
    fun pick(p: Picks) { picks = p; show() }
    fun look(grid: Boolean) { this.grid = grid; likes.edit().putBoolean("grid", grid).apply() }
    fun sortBy(by: String) { sort = by; likes.edit().putString("sort", by).apply(); show() }

    private fun show(wait: Long = 0) {
        showing?.cancel()
        if (!loaded) return
        val next = Shown(place, query.orEmpty().trim(), picks)
        val (at, words, picks) = next
        showing = viewModelScope.launch {
            delay(wait)
            guarded {
                if (words != inside?.words) inside = null
                val view = when (at.view) { "home", "storage" -> "all"; "places", "people" -> "photos"; else -> at.view }
                val request = arrayOf("view" to view, "folder" to at.folder, "query" to words, "filters" to picks.request())
                if (next.start) {
                    understood = emptyList()
                    val a = Engine.ask("overview") as JSONObject
                    vault = a.getString("vault")
                    overview = Overview(a.getInt("files"), a.getLong("bytes"), a.getJSONArray("folders").map(::folder), a.getJSONObject("counts").getInt("trash"), a.getJSONArray("tags").words(), a.getJSONArray("exts").words())
                    val page = Front(Engine.ask("home") as JSONObject)
                    if (page.parts.any { it.kind == "memories" }) {
                        val old = Engine.ask("memories") as JSONObject
                        memories = old.getString("title") to old.getJSONArray("years").map { Memory(it.getString("title"), it.getLong("date"), it.getJSONArray("files").map(::item)) }.filter { it.files.isNotEmpty() }
                    }
                    front = page
                } else if (at.view == "chats") {
                    listing = Listing(); understood = emptyList()
                    // Not for every letter that's typed.
                    if (words.isEmpty() || chats.all.isNullOrEmpty()) chats.load()
                } else if (at.view == "spaces") {
                    listing = Listing(); understood = emptyList()
                    if (words.isEmpty() || spaces.all == null) spaces.load()
                } else if (at.view == "chat") {
                    understood = emptyList()
                    listing = Listing(files = chats.list(at.folder, words))
                } else if (at.view == "storage" && !next.looking) {
                    room = Room(Engine.ask("storage") as JSONObject)
                    listing = Listing(); understood = emptyList()
                } else if (at.view in listOf("places", "people") && !next.looking) {
                    // These ask for their own.
                    listing = Listing(); understood = emptyList()
                } else if (at.view == "vault" && (Engine.ask("vault") as JSONObject).getString("state").also { vault = it } != "open") {
                    listing = Listing(); understood = emptyList()
                } else {
                    // Photos are always in order of time, like in every gallery.
                    if (at.view == "space") spaces.ready(at)
                    val a = Engine.ask("list", *request, "sort" to if (view in listOf("photos", "person")) "newest" else sort) as JSONObject
                    listing = withContext(Dispatchers.Default) { Listing(a.getJSONArray("folders").map(::folder), a.getJSONArray("files").map(::item)) }
                    freed = a.optLong("freed")
                    if (at.view == "space") spaces.show(a.optJSONObject("space"))
                    if (at.view == "person") person = a.optJSONObject("person")?.let(::person)
                    understood = a.getJSONArray("understood").map { it.getString("label") to it.getString("rest") }
                }
                listed = next
                if (chosen.isNotEmpty()) chosen = onScreen().filter { it.key in chosen }.associateBy { it.key }
                follow()
                if (words.isEmpty() || at.view in listOf("vault", "trash", "chats", "chat", "spaces", "space")) { inside = null; return@guarded }
                // Not for every letter.
                delay(250)
                inside = inside(words, Engine.ask("smartFound", *request) as JSONObject)
            }
        }
    }

    // ---- moving files ----------------------------------------------------------------------

    internal fun transfer(title: String, work: suspend (Transfer) -> Unit) {
        val t = Transfer("job${++ops}", title)
        transfers.add(t)
        viewModelScope.launch {
            val since = android.os.SystemClock.elapsedRealtime()
            val watch = launch {
                delay(250)
                while (true) {
                    t.visible = true
                    (runCatching { Engine.ask("progress", "op" to t.op, "before" to (t.batch?.first ?: 0), "whole" to t.batch?.second) }.getOrNull() as? JSONObject)?.let { p ->
                        if (p.getLong("total") > 0) t.part = (p.getLong("done").toFloat() / p.getLong("total")).coerceAtMost(1f)
                        t.about = p.getString("words")
                    }
                    t.long = android.os.SystemClock.elapsedRealtime() - since > 10_000
                    delay(200)
                }
            }
            val fine = guarded { work(t) }
            watch.cancel()
            if (fine && t.sent && t.visible) viewModelScope.launch { delay(1100); transfers.remove(t) } else transfers.remove(t)
            // It took a while, and nobody is looking.
            if (!Going.shown && android.os.SystemClock.elapsedRealtime() - since > 10_000) Notices.finished(app, if (fine) "Finished" else "It didn't finish", (if (fine) said?.text else trouble?.text) ?: t.title)
        }
    }
    fun cancel(t: Transfer) { viewModelScope.launch { runCatching { Engine.ask("cancel", "op" to t.op) } } }

    fun open(f: Item) {
        if (f.complete) viewModelScope.launch { runCatching { Engine.ask("opened", "key" to f.key) } }
        when {
            !f.complete -> trouble = Trouble("Parts of this file are missing in Telegram, so it can't be opened.", "MISSING")
            f.kind == "photo" -> look(f, onScreen())
            f.kind == "video" -> { music.deck?.player?.pause(); films.open(f, onScreen()) }
            f.kind == "audio" -> music.open(f, onScreen())
            else -> read(f)
        }
    }
    /** In this app if it can, also an earlier version. */
    fun read(f: Item) { if (!reader.open(f)) hand(f, After.Open) }
    /** A photo in the viewer, with the others from there to go on to. */
    fun look(f: Item, all: List<Item>) {
        val photos = all.filter { it.kind == "photo" && it.complete }.takeIf { l -> l.any { it.key == f.key } } ?: listOf(f)
        viewing = photos to photos.indexOfFirst { it.key == f.key }
    }
    /** The viewer after a change: turned, renamed or starred ones stay, ones that are gone go. */
    private suspend fun follow() {
        val (photos, first) = viewing ?: return
        if (turning > 0) return
        val now = (Engine.ask("look", "keys" to keys(photos)) as JSONArray).map(::item)
        // Meanwhile it was closed, or shows others.
        if (viewing?.first === photos && turning == 0) viewing = if (now.isEmpty()) null else now to first
    }
    private fun swap(key: String, to: (Item) -> Item) { viewing = viewing?.let { (all, first) -> all.map { if (it.key == key) to(it) else it } to first } }
    fun turn(f: Item) {
        swap(f.key) { it.copy(turn = (it.turn + 90) % 360) }
        turning++
        viewModelScope.launch {
            guarded { Engine.ask("turn", "keys" to keys(listOf(f)), "by" to 90) }
            if (--turning == 0) show()
        }
    }
    /** The photo with these changes, small enough for the screen. Null when it can't be made. */
    suspend fun preview(f: Item, edit: JSONObject): File? {
        var made: File? = null
        guarded { made = File((Engine.ask("preview", "key" to f.key, "edit" to edit) as JSONObject).getString("path")) }
        return made
    }
    /** Whether it worked. The one before stays as an earlier version. */
    suspend fun saveEdit(f: Item, edit: JSONObject): Boolean = guarded {
        val key = (Engine.ask("saveEdit", "key" to f.key, "edit" to edit) as JSONObject).getString("key")
        val made = (Engine.ask("look", "keys" to JSONArray(listOf(key))) as JSONArray).map(::item).first()
        swap(f.key) { made }
        editing = null
        said = Said("Saved. The one before is under Details.")
        show()
    }

    /** Fetches a file and hands it to another app. */
    fun hand(f: Item, after: After) = transfer(app.getString(if (after == After.Open) R.string.opening else R.string.fetching, f.name)) {
        ready = Triple(fetch(f.key, it.op), f.mime, after)
    }
    internal suspend fun fetch(key: String, op: String?) = File((Engine.ask("open", "key" to key, "op" to op) as JSONObject).getString("path"))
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
        val hidden = place.view == "vault"
        if (hidden && vault != "open") { said = Said("Unlock the vault first"); return }
        // Outside a folder they go to the top one.
        val to = if (place.view in listOf("folder", "space")) place.folder else "/"
        viewModelScope.launch {
            guarded {
                val found = withContext(Dispatchers.IO) { readable { outside.found(uris) } }
                val plan = (Engine.ask("plan", "files" to found, "folder" to to, "vault" to hidden) as JSONArray).map { it }
                val taken = plan.filter { !it.isNull("existing") }
                if (plan.isEmpty()) { said = Said("There are no files in it"); return@guarded }
                if (taken.isEmpty()) send(plan) else asking = Asking.Taken(if (taken.size == 1) "“${taken[0].getString("name")}” is already here" else "${count(taken.size)} are already here") { replace ->
                    if (!replace) plan.forEach { it.remove("existing") }
                    send(plan)
                }
            }
        }
    }

    private fun send(plan: List<JSONObject>) {
        sending++
        unfinished = emptyList(); vaultLeft = emptyList()
        transfer(app.getString(R.string.uploading, "")) { t ->
            try {
                val sizes = plan.mapNotNull { if (it.isNull("size")) null else it.getLong("size") }
                val whole = if (sizes.size == plan.size) sizes.sum() else null
                if (whole != null) t.batch = 0L to whole
                // As many at once as the settings say. To the person it's one job: the engine adds up what has the same name.
                var next = 0
                var stored = 0L
                var wrong: Throwable? = null
                val left = JSONArray()
                coroutineScope {
                    repeat(wear.uploads.coerceIn(1, 4).coerceAtMost(plan.size)) {
                        launch {
                            while (wrong == null && next < plan.size) {
                                val p = plan[next++]
                                // The vault can be locked while it's still going: then its names aren't for everyone.
                                val name = if (p.optBoolean("vault")) "a private file" else p.getString("name")
                                t.title = app.getString(R.string.uploading, name) + if (plan.size > 1) " ($next of ${plan.size})" else ""
                                // What already runs is finished, also when another one went wrong.
                                try { one(p, t.op) } catch (e: Engine.Problem) {
                                    // Only this one can't go: the others do.
                                    if (e.code == "APP") { left.put(JSONObject().put("name", name).put("text", e.message)); continue }
                                    if (wrong == null) wrong = e
                                    return@launch
                                }
                                stored += p.optLong("size")
                                if (whole != null) t.batch = stored to whole
                                show()
                            }
                        }
                    }
                }
                wrong?.let { throw it }
                if (left.length() > 0) {
                    if (left.length() < plan.size) said = Said("Uploaded ${count(plan.size - left.length())}")
                    throw Engine.Problem(Engine.ask("notSent", "of" to plan.size, "all" to left) as String, "APP", false)
                }
                said = Said("Uploaded ${count(plan.size)}")
                t.title = "Uploaded ${count(plan.size)}"; t.about = ""; t.sent = true
            } catch (e: Engine.Problem) {
                if (e.code == "CANCELLED") said = Said("Upload stopped")
                throw e
            } finally {
                sending--
                lookForUnfinished()
            }
        }
    }

    private suspend fun one(p: JSONObject, op: String) {
        val uri = Uri.parse(p.getString("path"))
        var copy: File? = null
        val (thumb, video) = withContext(Dispatchers.IO) { outside.film(uri) }
        try {
            val fd = withContext(Dispatchers.IO) {
                readable { outside.open(uri) ?: run { File.createTempFile("upload", null, app.cacheDir).also { copy = it }.let { outside.copy(uri, it) }; null } }
            }
            Engine.ask(
                "upload", "path" to (copy?.path ?: uri.toString()), "fd" to fd, "name" to p.getString("name"), "folder" to p.getString("folder"), "vault" to p.optBoolean("vault"),
                "replace" to if (p.isNull("existing")) null else p.getString("existing"), "thumb" to thumb?.path, "video" to video, "op" to op,
            )
        } finally {
            copy?.delete()
            thumb?.delete()
        }
    }

    fun paste() {
        val all = outside.copied()
        if (all.isEmpty()) said = Said("There's no file or picture to paste") else upload(all)
    }

    // ---- what stopped ----------------------------------------------------------------------

    /** Not while something uploads: that one isn't finished either. */
    private fun lookForUnfinished() {
        viewModelScope.launch {
            val all = (runCatching { Engine.ask("unfinished") }.getOrNull() as? JSONArray ?: return@launch).map { it }
            val found = withContext(Dispatchers.IO) { all.map { Unfinished(it, outside.there(it.getString("path"), it.getLong("size"))) } }
            val hidden = runCatching { (Engine.ask("vault") as JSONObject).let { if (it.getString("state") == "open") it.getJSONArray("unfinished").map { u -> u.getLong("done") to u.getLong("size") } else emptyList() } }.getOrDefault(emptyList())
            if (sending > 0) return@launch
            unfinished = found; vaultLeft = hidden
            if (found.isEmpty()) withContext(Dispatchers.IO) { outside.letGo() }
        }
    }
    fun goOn(u: Unfinished) = send(listOf(u.fields))
    fun forget(u: Unfinished) {
        viewModelScope.launch {
            guarded { Engine.ask("dropUnfinished", "name" to u.name, "folder" to u.fields.getString("folder"), "changed" to u.fields.getLong("changed")) }
            lookForUnfinished()
        }
    }

    // ---- details ---------------------------------------------------------------------------

    fun details(f: Item) {
        viewModelScope.launch {
            guarded {
                val a = Engine.ask("details", "key" to f.key) as JSONObject
                fun n(k: String) = if (a.isNull(k)) null else a.getLong(k)
                details = Details(item(a), n("uploaded"), n("taken"), n("trashed"), n("width")?.toInt() ?: 0, n("height")?.toInt() ?: 0, n("parts")?.toInt() ?: 1, n("missing")?.toInt() ?: 0,
                    a.optJSONArray("versions")?.map { Version(it.getString("key"), it.getLong("size"), it.getLong("replaced")) }.orEmpty(), if (a.isNull("who")) null else a.getString("who"))
            }
        }
    }
    fun makeCurrent(v: Version) = change("Restoring", "The earlier version is the current one again", "restoreVersion", "key" to v.key)
    fun deleteVersion(v: Version) = change("Deleting", "Version deleted", "deleteVersion", "key" to v.key)

    // ---- changes ---------------------------------------------------------------------------

    private fun onScreen() = if (listed?.start == true) front.files else listing.files

    fun choose(f: Item) { chosen = if (f.key in chosen) chosen - f.key else chosen + (f.key to f) }
    fun chooseAll() { chosen = onScreen().associateBy { it.key } }
    fun chooseCopies() { chosen = onScreen().filter { it.copy }.associateBy { it.key } }
    /** In Videos, with the filter for them. */
    fun showBigVideos() { go(Place("videos")); pick(Picks(size = "Over 1 GB")) }
    fun chooseNone() { chosen = emptyMap() }

    internal fun keys(files: List<Item>) = JSONArray(files.map { it.key })

    /** Asks the engine for a change, and shows what's there after it: also after a problem half-way. */
    internal fun change(title: String, words: String?, call: String, vararg fields: Pair<String, Any?>, undo: ((Any?) -> Unit)? = null, then: (Any?) -> Unit = {}) {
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
    internal fun of(files: List<Item>) = if (files.size == 1) "“${files[0].name}”" else count(files.size)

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
    /** Out of a shared space that isn't there any more. */
    internal fun leaveSpace(id: String) {
        before.removeAll { it.space == id }
        if (place.space == id) { place = Place("spaces"); query = null; picks = Picks(); show() }
    }
    fun rename(f: Item, name: String) = change("Renaming", null, "rename", "key" to f.key, "name" to name)
    fun takeFromChat(files: List<Item>, to: String) = change("Copying to Nimbus", null, "chatTake", "keys" to keys(files), "folder" to to) { said = Said((it as JSONObject).getString("words")) }
    fun send(files: List<Item>, chat: String) = change("Sending", null, "chatSend", "keys" to keys(files), "chat" to chat) { said = Said((it as JSONObject).getString("words")) }
    fun put(files: List<Item>, to: String, copy: Boolean) {
        val where = if (to == "/") "My files" else if (to.startsWith("/space:")) spaces.title(placeAt(to)) else to.substringAfterLast('/')
        change(if (copy) "Copying" else "Moving", "${of(files)} ${if (copy) "copied" else "moved"} to $where", if (copy) "copy" else "move", "keys" to keys(files), "folder" to to)
    }
    fun favorite(files: List<Item>) {
        val on = files.any { !it.favorite }
        change("Changing favorites", if (on) "Added to favorites" else "Removed from favorites", "favorite", "keys" to keys(files), "on" to on)
    }
    /** Copies on this phone, or none of them any more if they're all here. */
    fun keepOffline(files: List<Item>) {
        if (files.all { it.offline }) change("Removing offline copies", if (files.size == 1) "Offline copy removed" else "Offline copies removed", "dropOffline", "keys" to keys(files))
        else change("Saving for offline", "${of(files)} ${if (files.size == 1) "opens" else "open"} without internet now", "keepOffline", "keys" to keys(files))
    }
    fun tag(files: List<Item>, tags: List<String>, note: String?) = change("Saving", null, "tag", "keys" to keys(files), "tags" to JSONArray(tags), "note" to note)
    fun trash(files: List<Item>) {
        if (files.firstOrNull()?.vault == true) asking = Asking.DeleteForever(files) else if (wear.confirmDelete) asking = Asking.Trash(files) else trashNow(files)
    }
    fun trashNow(files: List<Item>) = allowed("Delete ${count(files.size)}") { closeFor(files); trashed(files) }
    /** What's playing or being read closes once it's really deleted. */
    private fun closeFor(files: List<Item>) { if (files.any { it.key == films.now?.key }) films.close(); if (reader.levels.any { l -> files.any { it.key == l.file?.key } }) reader.close() }
    private fun trashed(files: List<Item>) = change("Moving to the trash", "${of(files)} moved to the trash", "trash", "keys" to keys(files), undo = { restore(files, null) })
    fun restore(files: List<Item>, words: String? = "${of(files)} restored") = change("Restoring", words, "restore", "keys" to keys(files))
    fun deleteVersions() = change("Deleting earlier versions", "Earlier versions deleted", "deleteVersions")
    /** Null: all of the trash. */
    fun deleteForever(files: List<Item>?) {
        closeFor(files.orEmpty())
        change("Deleting", "Deleted for good", if (files?.firstOrNull()?.vault == true) "vaultDelete" else "deleteForever", "keys" to files?.let(::keys))
    }

    data class Names(val names: List<Pair<String, String>>, val changes: Int, val problem: String?)
    suspend fun newNames(files: List<Item>, how: Map<String, Any>): Names? = try {
        val a = Engine.ask("renameMany", "keys" to keys(files), "how" to JSONObject(how)) as JSONObject
        Names(a.getJSONArray("names").map { it.getString("from") to it.getString("to") }, a.getInt("changes"), if (a.isNull("problem")) null else a.getString("problem"))
    } catch (e: Engine.Problem) { null }
    fun renameMany(files: List<Item>, how: Map<String, Any>) = change("Renaming", "Renamed ${count(files.size)}", "renameMany", "keys" to keys(files), "how" to JSONObject(how), "go" to true)

    /** [to]: a place on the phone that was picked; null: next to the files. */
    fun pack(files: List<Item>, name: String, password: String, to: Uri?) {
        val made = File(app.cacheDir, "pack ${++ops}.zip").takeIf { to != null }
        change("Making $name", if (to == null) "$name made" else null, "pack", "keys" to keys(files), "name" to name, "password" to password,
            "to" to made?.path, "folder" to if (to != null) null else if (place.view == "folder") place.folder else files[0].folder) {
            if (made != null && to != null) {
                viewModelScope.launch {
                    guarded { withContext(Dispatchers.IO) { readable { (app.contentResolver.openOutputStream(to) ?: throw IOException()).use { o -> made.inputStream().use { it.copyTo(o) } } } }; said = Said("$name saved") }
                    withContext(Dispatchers.IO) { made.delete() }
                }
            }
        }
    }

    suspend fun folders(space: String? = null): List<String> = try { (Engine.ask("folders", "space" to space) as JSONArray).words() } catch (e: Engine.Problem) { emptyList() }

    internal fun <T> readable(work: () -> T): T = try { work() } catch (e: Exception) {
        throw Engine.Problem(app.getString(R.string.cant_read), "READ_${e.javaClass.simpleName}", false)
    }
}

internal fun folder(a: JSONObject) = Folder(a.getString("path"), a.getString("name"), a.getInt("files"), a.getLong("bytes"), a.getString("colour"))
internal fun item(a: JSONObject) = Item(
    a.getString("key"), a.getString("name"), a.getString("folder"), a.getLong("size"), a.getLong("date"), a.getString("mime"), a.getString("category"),
    a.getBoolean("favorite"), a.getBoolean("hasThumb"), if (a.isNull("seconds")) 0 else a.getInt("seconds"), a.getBoolean("complete"),
    a.getJSONArray("tags").words(), if (!a.isNull("note")) a.getString("note") else if (a.has("text") && !a.isNull("text")) a.getString("text") else null, a.optInt("turn"), if (a.isNull("opens")) null else a.getString("opens"),
    a.optBoolean("vault"), a.optBoolean("offline"), a.optBoolean("copy"), a.optBoolean("chat"),
    a.optJSONObject("space")?.getString("by").orEmpty(), a.optJSONObject("space")?.getBoolean("mine") == true, a.optJSONObject("space")?.getBoolean("remove") == true, if (a.isNull("why")) null else a.getString("why"),
)
internal fun <T> JSONArray.map(f: (JSONObject) -> T): List<T> = (0 until length()).map { f(getJSONObject(it)) }
internal fun JSONArray.words(): List<String> = (0 until length()).map { getString(it) }
fun count(n: Int) = if (n == 1) "1 file" else "$n files"

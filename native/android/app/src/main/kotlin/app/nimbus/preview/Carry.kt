package app.nimbus.preview

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import java.io.IOException
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

/** A copy on a second Telegram account, the import from Google Photos, and a backup of the settings: how they're going, in the engine's words. */
class Carry(private val m: Model) {
    class Second(a: JSONObject) { val name: String = a.getString("name"); val title: String = a.getString("title"); val state: String = a.getString("state"); val paused = a.getBoolean("paused") }
    class Import(a: JSONObject) {
        val state: String = a.getString("state")
        val title: String = a.getString("title")
        val lines = a.getJSONArray("lines").words() + listOfNotNull(a.optString("problem").takeUnless { a.isNull("problem") })
        val start: String? = if (a.isNull("start")) null else a.getString("start")
        val part: Float? = if (a.isNull("part")) null else a.getDouble("part").toFloat()
        val files = a.optInt("files")
    }
    class Saved(a: JSONObject) { val id: String = a.getString("id"); val day = day(a); val from = "${a.getString("device")}, Nimbus ${a.getString("version")}" }

    var second by mutableStateOf<Second?>(null); private set
    var away by mutableStateOf(false); private set
    var photos by mutableStateOf<Import?>(null); private set
    var reading by mutableStateOf(false); private set
    var backups by mutableStateOf<List<Saved>>(emptyList()); private set
    var busy by mutableStateOf(false); private set

    suspend fun look() {
        try {
            val s = Engine.ask("secondCopy") as JSONObject
            away = s.getBoolean("open")
            second = s.optJSONObject("copy")?.let { Second(it) }
            photos = Import(Engine.ask("takeout") as JSONObject)
            backups = (Engine.ask("prefs") as JSONArray).map { Saved(it) }
        } catch (e: Engine.Problem) { }
    }
    fun does(work: suspend () -> Unit) = m.later { busy = true; m.guarded(work); look(); busy = false }
    fun send(call: String, vararg fields: Pair<String, Any?>) = m.later { m.guarded { Engine.ask(call, *fields) }; look() }

    fun read(files: List<Uri>) = m.later {
        reading = true
        m.guarded {
            val all = withContext(Dispatchers.IO) { opened(m.app, files) }
            Engine.ask("takeoutRead", "files" to all)
        }
        look()
        reading = false
    }
    private fun opened(c: Context, files: List<Uri>): JSONArray {
        val open = files.map { at ->
            val name = runCatching { c.contentResolver.query(at, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } }.getOrNull()
            (name ?: "The ZIP file") to runCatching { c.contentResolver.openFileDescriptor(at, "r") }.getOrNull()
        }
        open.firstOrNull { it.second == null }?.let { bad ->
            open.forEach { it.second?.close() }
            throw Engine.Problem("${bad.first} can't be opened.", "FILE", false)
        }
        // The engine takes the open files over, and closes them.
        return JSONArray(open.map { (name, file) -> JSONObject().put("name", name).put("fd", file!!.detachFd()) })
    }

    // ---- signing in with the other account -----------------------------------------------------

    enum class Step { Intro, Phone, Qr, Code, Password }
    var step by mutableStateOf<Step?>(null); private set
    var hint by mutableStateOf<String?>(null); private set
    var dots by mutableStateOf<List<String>>(emptyList()); private set
    var problem by mutableStateOf<String?>(null); private set
    var waiting by mutableStateOf(false); private set
    private var turn = 0

    fun show(s: Step, about: String? = null) {
        turn++
        step = s; hint = about; problem = null; waiting = false; dots = emptyList()
        if (s != Step.Qr) return
        val mine = turn
        m.later {
            try {
                // Each code works for half a minute. Asking again also says whether it was scanned.
                while (mine == turn) {
                    val a = Engine.ask("secondSignIn") as JSONObject
                    if (mine != turn) return@later
                    if (a.getString("step") != "qr") { next(a); return@later }
                    dots = a.getJSONArray("dots").words()
                    delay(3000)
                }
            } catch (e: Engine.Problem) { if (mine == turn) { show(Step.Phone); problem = e.message } }
        }
    }
    fun submit(value: String) {
        val name = when (step) { Step.Phone -> "phone"; Step.Code -> "code"; Step.Password -> "password"; else -> return }
        if (waiting || value.isBlank()) return
        waiting = true; problem = null
        val mine = turn
        m.later {
            try {
                val a = Engine.ask("secondSignIn", name to value) as JSONObject
                if (mine == turn) next(a)
            } catch (e: Engine.Problem) { if (mine == turn) { waiting = false; problem = e.message } }
        }
    }
    private suspend fun next(a: JSONObject) {
        when (a.getString("step")) {
            "code" -> show(Step.Code)
            "password" -> show(Step.Password, a.optString("hint").takeUnless { a.isNull("hint") })
            else -> { turn++; step = null; m.said = Said("The copy has started. The other account is signed out again."); look() }
        }
    }
    fun leave() {
        turn++
        if (step != Step.Intro) m.later { runCatching { Engine.ask("secondCancel") } }
        step = null
    }

    companion object {
        fun day(a: JSONObject): String = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(a.getLong("at")))
    }
}

private sealed interface Asked {
    class CarryOn(val id: String, val name: String) : Asked
    class Open(val all: List<Pair<String, String>>) : Asked
    data object Stop : Asked
    data object Back : Asked
    data object Which : Asked
    class Restore(val what: Pair<String, Any>, val about: JSONObject) : Asked
}

@Composable
fun CarryPage(m: Model) = PageFrame("Copies and import", m, side = false) {
    val c = m.carry
    val context = LocalContext.current
    var ask by remember { mutableStateOf<Asked?>(null) }
    LaunchedEffect(Unit) { while (true) { c.look(); delay(1000) } }
    val zips = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { if (it.isNotEmpty()) c.read(it) }
    fun about(what: Pair<String, Any>) = c.does { ask = Asked.Restore(what, Engine.ask("prefsRestore", what) as JSONObject) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { to -> if (to != null) c.does {
        val text = (Engine.ask("prefsFile") as JSONObject).getString("text")
        try { withContext(Dispatchers.IO) { context.contentResolver.openOutputStream(to, "wt")!!.use { it.write(text.toByteArray()) } } }
        catch (e: Exception) { throw Engine.Problem("The file couldn't be saved.", "FILE", false) }
        m.said = Said("Settings saved")
    } }
    val load = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { from -> if (from != null) c.does {
        val text = try { withContext(Dispatchers.IO) { context.contentResolver.openInputStream(from)!!.use { s -> val b = ByteArray(100_001); var n = 0; while (n < b.size) { val r = s.read(b, n, b.size - n); if (r < 0) break; n += r }; if (n > 100_000) "" else String(b, 0, n) } } }
        catch (e: IOException) { throw Engine.Problem("The file couldn't be read.", "FILE", false) }
        ask = Asked.Restore("text" to text, Engine.ask("prefsRestore", "text" to text) as JSONObject)
    } }

    @Composable fun Heading(words: String) = Text(words, Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
    @Composable fun Small(words: String) = Text(words, Modifier.padding(16.dp, 4.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
    @Composable fun Line(title: String, about: String? = null, on: Boolean = true, act: () -> Unit) =
        ListItem({ Text(title) }, Modifier.clickable(on, role = Role.Button, onClick = act), supportingContent = about?.let { { Text(it) } })

    Heading("Copy on a second Telegram account")
    Small("Keeps a second copy of your files on another Telegram account of yours, in case you lose this one. Telegram copies them itself, so nothing is downloaded or uploaded. New files, new versions, renames and moves are followed while Nimbus is open. Files you delete stay in the copy. Vault files are copied encrypted, and open there with the same password.")
    val s = c.second
    if (c.away) Line("Go back to this account's own library", "You're using a copy of another library") { ask = Asked.Back }
    else if (s == null) {
        Line("Set up a copy", on = !c.busy) { c.does {
            val there = (Engine.ask("secondFind") as JSONObject).getJSONArray("posting").optJSONObject(0)
            if (there == null) c.show(Carry.Step.Intro) else ask = Asked.CarryOn(there.getString("id"), there.getString("name"))
        } }
        Line("Open a copy on this account", on = !c.busy) { c.does {
            val own = (Engine.ask("secondFind") as JSONObject).getJSONArray("own").map { it.getString("id") to it.getString("name") }
            if (own.isEmpty()) m.said = Said("This account doesn't hold a copy of another library.") else ask = Asked.Open(own)
        } }
    } else {
        ListItem({ Text(s.name) }, supportingContent = { Text(s.title, color = if (s.state == "error") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) })
        Row(Modifier.padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
            FilledTonalButton({ c.send("secondNow") }, enabled = !s.paused && s.state !in listOf("checking", "copying")) { Text("Check now") }
            TextButton({ c.send("secondPause", "on" to !s.paused) }) { Text(if (s.paused) "Resume" else "Pause") }
            TextButton({ ask = Asked.Stop }) { Text("Stop") }
        }
    }

    Heading("Import from Google Photos")
    Text(buildAnnotatedString {
        append("Brings in your pictures with their dates, places, albums, favorites and descriptions. At ")
        withLink(LinkAnnotation.Url("https://takeout.google.com", TextLinkStyles(SpanStyle(MaterialTheme.colorScheme.primary, textDecoration = TextDecoration.Underline)))) { append("takeout.google.com") }
        append(", choose only Google Photos and the .zip file type. When Google sends you the download, choose all of its ZIP files here together. No need to unpack them.")
    }, Modifier.padding(16.dp, 4.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
    val p = c.photos
    Column(Modifier.fillMaxWidth().padding(16.dp, 8.dp), Arrangement.spacedBy(8.dp)) {
        if (c.reading) { Text("Looking through the ZIP files…"); LinearProgressIndicator(Modifier.fillMaxWidth()) }
        else if (p != null) {
            if (p.state != "idle") Text(p.title, style = MaterialTheme.typography.titleMedium)
            if (p.lines.isNotEmpty()) Text(p.lines.joinToString("\n"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            p.part?.let { LinearProgressIndicator({ it }, Modifier.fillMaxWidth()) }
            if (p.state == "running") {
                // With the screen off, Android would stop it.
                val view = LocalView.current
                DisposableEffect(view) { view.keepScreenOn = true; onDispose { view.keepScreenOn = false } }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                when (p.state) {
                    "found" -> { Button({ c.send("takeoutStart") }, enabled = p.start != null) { Text(p.start ?: "Nothing new to import") }; TextButton({ c.send("takeoutCancel") }) { Text("Cancel") } }
                    "running" -> OutlinedButton({ c.send("takeoutStop") }) { Text("Stop") }
                    else -> {
                        // The demo has an export of its own.
                        FilledTonalButton({ if (m.demo) c.read(emptyList()) else zips.launch(arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream")) }) { Text("Choose ZIP files") }
                        if (p.state == "done" && p.files > 0) TextButton({ m.pages.clear(); m.go(Place("folder", "/Google Photos")) }) { Text("Open the folder") }
                    }
                }
            }
        }
    }

    Heading("These settings")
    Line("Back up settings to Telegram", c.backups.firstOrNull()?.let { "Last backup ${it.day}" } ?: "Theme, upload and playback settings, kept in your Telegram", !c.busy) { c.does { Engine.ask("prefsSave"); m.said = Said("Settings backed up") } }
    if (c.backups.isNotEmpty()) Line("Restore settings from Telegram", if (c.backups.size == 1) "1 backup" else "${c.backups.size} backups") { ask = Asked.Which }
    Line("Save settings to a file") { c.does { save.launch((Engine.ask("prefsFile") as JSONObject).getString("name")) } }
    Line("Restore settings from a file") { load.launch(arrayOf("application/json", "text/*", "application/octet-stream")) }

    val close = { ask = null }
    @Composable fun Sure(title: String, words: String, yes: String, act: () -> Unit) =
        AlertDialog(close, title = { Text(title) }, text = { Text(words) }, confirmButton = { TextButton({ close(); act() }) { Text(yes) } }, dismissButton = { TextButton(close) { Text("Cancel") } })
    @Composable fun Choice(title: String, words: String?, all: List<Triple<String, String?, () -> Unit>>) =
        AlertDialog(close, title = { Text(title) }, confirmButton = { TextButton(close) { Text("Cancel") } }, text = { Column(Modifier.verticalScroll(rememberScrollState())) {
            words?.let { Text(it, Modifier.padding(bottom = 8.dp)) }
            all.forEach { (name, about, act) -> Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { close(); act() }.padding(vertical = 12.dp)) { Text(name, style = MaterialTheme.typography.bodyLarge); about?.let { Text(it, style = MaterialTheme.typography.bodySmall) } } }
        } })
    when (val a = ask) {
        null -> {}
        is Asked.CarryOn -> Choice("Carry on with a copy?", "There's already a copy that this account can add to. Nimbus can carry on with it and add what's missing.", listOf(
            Triple("Carry on with “${a.name}”", null) { c.send("secondUse", "id" to a.id); Unit }, Triple("Use another account", null) { c.show(Carry.Step.Intro) }))
        is Asked.Open -> Choice("Open a copy?", "This account's library is shown from the copy from then on, and new files go there. Files you delete there are gone from the copy. Offline files and camera backup have to be set up again. You can go back at any time, here.",
            a.all.map { (id, name) -> Triple("Open “$name”", null) { m.openCopy(id) } })
        Asked.Stop -> Sure("Stop keeping this copy?", "What's already on the other account stays there.", "Stop copying") { c.send("secondStop") }
        Asked.Back -> Sure("Go back to this account's own library?", "The copy stays as it is.", "Go back") { m.openCopy(null) }
        Asked.Which -> Choice("Restore settings", null, c.backups.map { b -> Triple(b.day, b.from) { about("id" to b.id); Unit } })
        is Asked.Restore -> {
            val (from, n) = "Backup from ${Carry.day(a.about)} (${a.about.getString("device")}, Nimbus ${a.about.getString("version")})." to a.about.getInt("changes")
            if (n == 0) AlertDialog(close, title = { Text("Nothing to restore") }, text = { Text("$from Your settings already match it.") }, confirmButton = { TextButton(close) { Text("OK") } })
            else Sure("Restore settings?", "$from ${if (n == 1) "1 setting" else "$n settings"} will change. Your files and sign-in stay as they are.", "Restore") { c.does { Engine.ask("prefsRestore", a.what, "go" to true); m.wearAgain(); m.said = Said("Settings restored") } }
        }
    }
    c.step?.let { SecondSignIn(c, it) }
}

/** The other account signs in here once: by phone number, or by scanning a code. */
@Composable
private fun SecondSignIn(c: Carry, step: Carry.Step) {
    // Not saved: the system would write a password to disk.
    var value by remember(step) { mutableStateOf("") }
    val focus = remember(step) { FocusRequester() }
    val go = { if (step == Carry.Step.Intro) c.show(Carry.Step.Phone) else c.submit(value) }
    AlertDialog(
        { }, title = { Text(if (step == Carry.Step.Intro) "Copy on another account" else "Sign in with your other account") },
        confirmButton = { if (step != Carry.Step.Qr) TextButton(go, enabled = !c.waiting && (step == Carry.Step.Intro || value.isNotBlank())) { Text(if (c.waiting) "One moment…" else when (step) { Carry.Step.Intro -> "Continue"; Carry.Step.Phone -> "Next"; else -> "Sign in" }) } },
        dismissButton = { TextButton(c::leave) { Text("Cancel") } },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
            Text(when (step) {
                Carry.Step.Intro -> "You sign in with the other account once. Nimbus then:\n\n•  makes a private channel on it for the copy\n•  lets this account add files there\n•  signs the other account out again\n\nUse an account of your own, with its own phone number: whoever has it can see the copy. Nimbus never deletes anything from it."
                Carry.Step.Phone -> "The phone number of the other Telegram account. Telegram sends the code to that account."
                Carry.Step.Qr -> "In Telegram on the other account's phone, open Settings, Devices, Link Desktop Device, and point it at this code."
                Carry.Step.Code -> "Telegram sent a code to the other account's Telegram app."
                Carry.Step.Password -> "The other account has two-step verification." + (c.hint?.let { " Hint: $it" } ?: "")
            })
            if (step == Carry.Step.Qr) Dots(c.dots, Modifier.widthIn(max = 240.dp).fillMaxWidth().align(Alignment.CenterHorizontally))
            else if (step != Carry.Step.Intro) OutlinedTextField(
                value, { value = it }, Modifier.fillMaxWidth().focusRequester(focus), readOnly = c.waiting, singleLine = true, isError = c.problem != null,
                label = { Text(when (step) { Carry.Step.Phone -> "Other phone number"; Carry.Step.Code -> "Code"; else -> "Password" }) },
                visualTransformation = if (step == Carry.Step.Password) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(keyboardType = when (step) { Carry.Step.Phone -> KeyboardType.Phone; Carry.Step.Code -> KeyboardType.Number; else -> KeyboardType.Password }, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { go() }),
            )
            // In here, so the field is there by then. It keeps the keyboard while it waits: the key that sent the code would press
            // the button the focus went to otherwise, which is Cancel.
            if (step != Carry.Step.Intro && step != Carry.Step.Qr) LaunchedEffect(step) { focus.requestFocus() }
            c.problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (step == Carry.Step.Phone) TextButton({ c.show(Carry.Step.Qr) }, enabled = !c.waiting) { Text("Use a QR code") }
            else if (step != Carry.Step.Intro) TextButton({ c.show(Carry.Step.Phone) }, enabled = !c.waiting || step == Carry.Step.Qr) { Text(if (step == Carry.Step.Qr) "Use a phone number" else "Use another number") }
        } },
    )
}

package app.nimbus.preview

import android.graphics.Color.parseColor
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import java.text.DateFormat
import java.util.Date
import org.json.JSONArray
import org.json.JSONObject

/** The theme and colour someone chose. */
data class Wear(
    val theme: String = "system", val accent: String = "system", val accents: List<Accent> = emptyList(),
    val splitMB: Int = 1990, val checksums: Boolean = true, val thumbnails: Boolean = true, val autoUpdate: Boolean = true,
    val rememberPosition: Boolean = true, val autoplayNext: Boolean = true,
    val uploads: Int = 2, val layout: String = "drive",
    val pin: Boolean = false, val lockOnOpen: Boolean = false, val protect: Boolean = false, val confirmDelete: Boolean = true, val biometric: Boolean = false,
) {
    data class Accent(val id: String, val name: String, val fill: Color, val light: Color, val dark: Color)

    constructor(a: JSONObject) : this(
        a.getString("theme"), a.getString("accent"),
        a.getJSONArray("accents").map { x -> Accent(x.getString("id"), x.getString("name"), colour(x, "fill"), colour(x, "light"), colour(x, "dark")) },
        a.getInt("splitMB"), a.getBoolean("checksums"), a.getBoolean("thumbnails"), a.getBoolean("autoUpdate"),
        a.getBoolean("rememberPosition"), a.getBoolean("autoplayNext"),
        a.getInt("uploads"), a.getString("layout"),
        a.getBoolean("pin"), a.getBoolean("lockOnOpen"), a.getBoolean("protect"), a.getBoolean("confirmDelete"), a.getBoolean("biometric"),
    )

    /** The scheme with the chosen colour in it. */
    fun on(s: ColorScheme, dark: Boolean): ColorScheme {
        val mine = accents.find { it.id == accent } ?: return s
        val c = if (dark) mine.dark else mine.light
        val soft = lerp(s.surface, c, if (dark) 0.35f else 0.2f)
        val (onIt, onSoft) = (if (dark) Color.Black else Color.White) to lerp(s.onSurface, c, 0.25f)
        return s.copy(
            primary = c, onPrimary = onIt, primaryContainer = soft, onPrimaryContainer = onSoft, secondary = c, onSecondary = onIt, secondaryContainer = soft, onSecondaryContainer = onSoft,
            tertiary = c, onTertiary = onIt, tertiaryContainer = soft, onTertiaryContainer = onSoft, surfaceTint = c, inversePrimary = if (dark) mine.light else mine.dark,
        )
    }
    private companion object { fun colour(x: JSONObject, k: String) = Color(parseColor(x.getString(k))) }
}

/** A part of the notes: a point in a list, or a line. */
class Note(val item: Boolean, val words: AnnotatedString)
fun notes(a: JSONArray): List<Note> = a.map { b ->
    Note(b.getBoolean("item"), buildAnnotatedString {
        b.getJSONArray("parts").map { it }.forEach { p ->
            val how = SpanStyle(fontWeight = if (p.has("bold")) FontWeight.Bold else null, fontStyle = if (p.has("slanted")) FontStyle.Italic else null, fontFamily = if (p.has("code")) FontFamily.Monospace else null)
            val words = { withStyle(how) { append(p.getString("text")) } }
            if (p.has("link")) withLink(LinkAnnotation.Url(p.getString("link"), TextLinkStyles(SpanStyle(textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline)))) { words() } else words()
        }
    })
}

/** A newer version than this one. */
class Newer(a: JSONObject) {
    class Change(val version: String, val day: String, val notes: List<Note>)
    val version: String = a.getString("version")
    val changes = a.getJSONArray("changes").map { c -> Change(c.getString("version"), if (c.isNull("date")) "" else DateFormat.getDateInstance(DateFormat.LONG).format(Date(c.getLong("date"))), notes(c.getJSONArray("notes"))) }
    /** It can be fetched and installed here. */
    val installs = a.getBoolean("installs")
    val at: String = if (a.isNull("download")) a.getString("page") else a.getString("download")
}

/** A screen over the files. */
sealed interface Page {
    data object Settings : Page
    data object Protection : Page
    data object Camera : Page
    data object Carry : Page
    data object Smart : Page
    data object Links : Page
    data class Upload(val d: Folder) : Page
    data class Album(val folder: String, val name: String) : Page
    data object Report : Page
    data object Newer : Page
    class WhatsNew(val version: String, val notes: List<Note>) : Page
}

@Composable
fun Pages(m: Model, page: Page) {
    BackHandler { m.pages.removeLastOrNull() }
    when (page) {
        Page.Settings -> Settings(m)
        Page.Protection -> Protection(m)
        Page.Camera -> CameraPage(m)
        Page.Carry -> CarryPage(m)
        Page.Smart -> SmartPage(m)
        Page.Links -> LinksPage(m)
        is Page.Upload -> UploadLinkPage(m, page.d)
        is Page.Album -> AlbumPage(m, page.folder, page.name)
        Page.Report -> Report(m)
        Page.Newer -> m.newer?.let { NewerPage(m, it) }
        is Page.WhatsNew -> PageFrame("What's new in Nimbus ${page.version}", m) { Notes(page.notes) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PageFrame(title: String, m: Model, side: Boolean = true, below: @Composable (ColumnScope.() -> Unit)? = null, body: @Composable ColumnScope.() -> Unit) {
    val scroll = TopAppBarDefaults.pinnedScrollBehavior()
    Scaffold(
        topBar = { TopAppBar({ Text(title) }, scrollBehavior = scroll, navigationIcon = { IconButton({ m.pages.removeLastOrNull() }) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } }) },
        bottomBar = { below?.let { Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(16.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally, it) } },
    ) { inset ->
        Box(Modifier.fillMaxSize().padding(inset).consumeWindowInsets(inset).imePadding(), Alignment.TopCenter) {
            // Lines as wide as a tablet are hard to read.
            Column(Modifier.widthIn(max = 640.dp).fillMaxWidth().verticalScrollWith(scroll).padding(horizontal = if (side) 16.dp else 0.dp, vertical = 8.dp), content = body)
        }
    }
}
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Modifier.verticalScrollWith(b: TopAppBarScrollBehavior) = nestedScroll(b.nestedScrollConnection).verticalScroll(rememberScrollState())

@Composable
private fun Notes(all: List<Note>) = Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    all.forEach { n ->
        Row {
            if (n.item) Text("•", Modifier.padding(end = 10.dp), MaterialTheme.colorScheme.onSurfaceVariant)
            Text(n.words, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
private fun NewerPage(m: Model, n: Newer) {
    val web = LocalUriHandler.current
    PageFrame("Nimbus ${n.version} is available", m, below = {
        Button({ m.pages.removeLastOrNull(); if (n.installs) m.update() else runCatching { web.openUri(n.at) } }, Modifier.widthIn(max = 420.dp).fillMaxWidth()) { Text(if (n.installs) "Update" else "Download") }
        TextButton({ m.pages.removeLastOrNull(); m.skip(n.version) }) { Text("Skip this version") }
    }) {
        n.changes.forEach { c ->
            Text("Nimbus ${c.version}", style = MaterialTheme.typography.titleMedium)
            Text(c.day, Modifier.padding(bottom = 12.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            Notes(c.notes)
            Spacer(Modifier.height(24.dp))
        }
    }
}

private val splits = listOf(100 to "100 MB", 500 to "500 MB", 1024 to "1 GB", 1536 to "1.5 GB", 1990 to "1.9 GB", 3990 to "3.9 GB (Telegram Premium)")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Settings(m: Model) = PageFrame("Settings", m, side = false) {
    var leaving by remember { mutableStateOf(false) }
    var splitting by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf("") }
    // Files are kept in Saved Messages. Null: not known, or a copy of another library is open.
    val saved by produceState<Boolean?>(null) {
        value = runCatching { if ((Engine.ask("secondCopy") as JSONObject).getBoolean("open")) null else (Engine.ask("keptIn") as JSONObject).getBoolean("saved") }.getOrNull()
    }
    LaunchedEffect(Unit) { m.countKept(false) }
    @Composable fun Heading(words: String) = Text(words, Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
    @Composable fun Line(title: String, about: String? = null, act: (() -> Unit)? = null, end: @Composable (() -> Unit)? = null) =
        ListItem({ Text(title) }, if (act != null) Modifier.clickable(role = Role.Button, onClick = act) else Modifier, supportingContent = about?.let { { Text(it) } }, trailingContent = end)
    @Composable fun Turn(title: String, about: String?, on: Boolean, name: String) =
        ListItem({ Text(title) }, Modifier.toggleable(on, role = Role.Switch) { m.set(name, it) }, supportingContent = about?.let { { Text(it) } }, trailingContent = { Switch(on, null) })

    val w = m.wear
    Heading("Account")
    Line(m.account.ifEmpty { "Telegram account" }, "Your files are kept in your own Telegram account.") { TextButton({ leaving = true }) { Text("Sign out") } }

    Heading("Appearance")
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        listOf("system" to "System", "light" to "Light", "dark" to "Dark").forEachIndexed { i, (id, name) ->
            SegmentedButton(w.theme == id, { m.set("theme", id) }, SegmentedButtonDefaults.itemShape(i, 3)) { Text(name) }
        }
    }
    Row(Modifier.fillMaxWidth().selectableGroup().padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.SpaceBetween) {
        @Composable fun Dot(id: String, name: String, colour: Color) {
            val on = w.accent == id
            Box(Modifier.size(44.dp).clip(CircleShape).selectable(on, role = Role.RadioButton) { m.set("accent", id) }.semantics { contentDescription = name }.padding(5.dp).background(colour, CircleShape), Alignment.Center) {
                if (on) Icon(Icons.Default.Check, null, Modifier.size(20.dp), Color.White)
            }
        }
        Dot("system", if (Build.VERSION.SDK_INT >= 31) "Like the wallpaper" else "Like the system", if (w.accent == "system") MaterialTheme.colorScheme.primary.let { if (it.luminanceOver()) lerp(it, Color.Black, 0.45f) else it } else MaterialTheme.colorScheme.outline)
        w.accents.forEach { Dot(it.id, it.name, it.fill) }
    }

    Line("Home screen", Front.looks.find { it.id == w.layout }?.name, { picking = "layout" })

    Heading("Protection")
    Line("PIN, app lock and vault", if (w.pin) "A PIN is set" else "No PIN is set", { m.pages.add(Page.Protection) })

    Heading("Backup")
    val camera = CameraBackup.now
    LaunchedEffect(Unit) { CameraBackup.look(m.app) }
    Line("Camera backup", when { camera?.on != true -> "Off"; else -> camera.title }, { m.pages.add(Page.Camera) })
    Line("Copies and import", "A second Telegram account, Google Photos, and these settings", { m.pages.add(Page.Carry) })

    Heading("Sharing")
    Line("Links and bots", "Upload links, album links, and your downloader bot", { m.pages.add(Page.Links) })

    Heading("Search")
    Line("Search inside files", "Photos by what they show, people, and words in photos and PDFs", { m.pages.add(Page.Smart) })

    Heading("Uploads")
    saved?.let { Line("Files are kept in", if (it) "Saved Messages, mixed with your other saved messages" else "A private channel only you can see", { picking = "keep" }) }
    Line("Upload at once", count(w.uploads), { picking = "uploads" })
    Line("Split files larger than", splits.find { it.first == w.splitMB }?.second ?: "${w.splitMB} MB", { splitting = true })
    Turn("Make small pictures", "For photos and videos", w.thumbnails, "thumbnails")
    Turn("Keep a checksum", "Shows later whether a file is still the same", w.checksums, "checksums")

    Heading("Playing")
    Turn("Go on where I stopped", "For videos", w.rememberPosition, "rememberPosition")
    Turn("Play the next video", "When one ends, the one after it in the list starts", w.autoplayNext, "autoplayNext")

    Heading("This device")
    Line("Pictures and opened files", m.kept?.let { "${size(it)}, kept here so they show at once" } ?: "Kept here so they show at once") { TextButton({ m.countKept(true) }, enabled = (m.kept ?: 0) > 0) { Text("Clear") } }
    Line("Offline files", if (m.here.first == 0) "None. Open a file's menu and choose “Keep offline”." else "${count(m.here.first)}, ${size(m.here.second)}") { if (m.here.first > 0) TextButton(m::dropOffline) { Text("Remove all") } }

    Heading("About")
    Line("Check for a new version", when { m.checking -> "Checking…"; m.newest -> "Nimbus ${m.version} is the newest version"; else -> "This is Nimbus ${m.version}" }, { m.checkForNewer() })
    Turn("Look for new versions", "When Nimbus starts", w.autoUpdate, "autoUpdate")
    Line("What's new", "In the version you're using", { m.whatsNew() })
    Line("Report a problem", "You see everything before it's sent", { m.pages.add(Page.Report) })

    if (leaving) Leaving(m) { leaving = false }
    if (picking == "keep") AlertDialog(
        { picking = "" }, title = { Text("Switch storage?") },
        text = { Text((if (saved == true) "New files will be stored in a private channel made for Nimbus. Your library shows the channel, and what Nimbus put in Saved Messages." else "New files will be stored in Saved Messages, and your library shows those instead of the private channel. What's in the channel stays there: switch back to see it.") + " Offline files and camera backup have to be set up again.") },
        confirmButton = { TextButton({ picking = ""; m.keepIn(saved != true) }) { Text("Switch") } }, dismissButton = { TextButton({ picking = "" }) { Text("Cancel") } },
    )
    else if (picking != "") AlertDialog(
        { picking = "" }, title = { Text(if (picking == "layout") "Home screen" else "Upload at once") }, confirmButton = { TextButton({ picking = "" }) { Text("Cancel") } },
        text = {
            @Composable fun One(on: Boolean, words: String, about: String?, act: () -> Unit) = Row(Modifier.fillMaxWidth().selectable(on, role = Role.RadioButton) { picking = ""; act() }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(on, null)
                Column(Modifier.padding(start = 16.dp)) {
                    Text(words, style = MaterialTheme.typography.bodyLarge)
                    if (about != null) Text(about, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
            }
            Column(Modifier.selectableGroup().verticalScroll(rememberScrollState())) {
                if (picking == "layout") Front.looks.forEach { One(it.id == w.layout, it.name, it.about) { m.wear(it) } }
                else (1..4).forEach { n -> One(n == w.uploads, count(n), null) { m.set("uploads", n) } }
            }
        },
    )
    if (splitting) AlertDialog(
        { splitting = false }, title = { Text("Split files larger than") }, confirmButton = { TextButton({ splitting = false }) { Text("Cancel") } },
        text = {
            Column(Modifier.selectableGroup().verticalScroll(rememberScrollState())) {
                splits.forEach { (mb, words) ->
                    Row(Modifier.fillMaxWidth().selectable(mb == w.splitMB, role = Role.RadioButton) { splitting = false; m.set("splitMB", mb) }.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(mb == w.splitMB, null)
                        Text(words, Modifier.padding(start = 16.dp), style = MaterialTheme.typography.bodyLarge)
                    }
                }
            }
        },
    )
}
private fun Color.luminanceOver() = 0.299f * red + 0.587f * green + 0.114f * blue > 0.6f

@Composable
fun Leaving(m: Model, guard: Boolean = true, close: () -> Unit) = AlertDialog(
    close, title = { Text("Sign out of this device?") }, text = { Text("Your files stay in Telegram.") },
    confirmButton = { TextButton({ close(); if (guard) m.allowed("Sign out") { m.signOut() } else m.signOut() }) { Text("Sign out") } }, dismissButton = { TextButton(close) { Text("Cancel") } },
)

@Composable
private fun Report(m: Model) {
    var note by rememberSaveable { mutableStateOf("") }
    var made by remember { mutableStateOf<JSONObject?>(null) }
    var copied by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val web = LocalUriHandler.current
    LaunchedEffect(note) { m.report(note)?.let { made = it } }
    PageFrame("Report a problem", m, below = {
        Button({
            made?.let {
                if (it.getBoolean("trimmed")) {
                    clipboard.setText(AnnotatedString(it.getString("text")))
                    m.said = Said("The report is copied. Paste it on GitHub: it didn't fit in the link.")
                }
                m.pages.removeLastOrNull()
                runCatching { web.openUri(it.getString("url")) }
            }
        }, Modifier.widthIn(max = 420.dp).fillMaxWidth(), enabled = made != null) { Text("Open on GitHub") }
        TextButton({ made?.let { clipboard.setText(AnnotatedString(it.getString("text"))); copied = true } }) { Text(if (copied) "Copied" else "Copy") }
    }) {
        Text("This opens a report on GitHub with the details filled in. You can read and change it there, and nothing is sent until you press Submit.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(note, { note = it.take(1500) }, Modifier.fillMaxWidth().padding(vertical = 16.dp), label = { Text("What were you doing?") }, minLines = 3)
        Text("What's in the report", style = MaterialTheme.typography.titleSmall)
        Surface(Modifier.fillMaxWidth().padding(vertical = 8.dp), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.surfaceContainer) {
            SelectionContainer { Text(made?.getString("text").orEmpty(), Modifier.padding(12.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/** A code for another phone to scan. White around it in the dark too: without that edge phones don't find it. */
@Composable
fun Dots(rows: List<String>, modifier: Modifier) = Box(modifier.aspectRatio(1f).background(Color.White, RoundedCornerShape(16.dp)).semantics { contentDescription = "QR code" }, Alignment.Center) {
    if (rows.isEmpty()) CircularProgressIndicator()
    else Canvas(Modifier.fillMaxSize()) {
        val one = kotlin.math.floor(size.width / (rows.size + 8))
        val from = kotlin.math.floor((size.width - one * rows.size) / 2)
        rows.forEachIndexed { y, row -> row.forEachIndexed { x, dot -> if (dot == '1') drawRect(Color.Black, Offset(from + x * one, from + y * one), Size(one, one)) } }
    }
}

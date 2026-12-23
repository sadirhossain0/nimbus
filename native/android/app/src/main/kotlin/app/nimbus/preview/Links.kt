package app.nimbus.preview

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

private const val PUBLIC = "Anyone who gets the link, or finds it, can see these photos in a web browser without Telegram. The link may be forwarded or picked up by search engines. Videos keep their file names and any location stored in them."

/** A link people can send files into a folder with. */
data class UploadLink(val code: String, val url: String, val label: String, val folder: String, val on: Boolean, val works: Boolean, val ends: String, val words: String) {
    constructor(a: JSONObject) : this(a.getString("code"), if (a.isNull("url")) "" else a.getString("url"), a.getString("label"), a.getString("folder"), a.getBoolean("on"), a.getBoolean("works"), a.getString("ends"), a.getString("words"))
}
/** The bot people send files to. */
data class UploadBot(val username: String, val words: String, val rejected: Boolean)
/** A folder's photos, shown to people with a link. */
data class Album(val id: String, val folder: String, val title: String, val link: String, val open: Boolean, val page: String, val words: String, val add: String?) {
    constructor(a: JSONObject) : this(a.getString("id"), a.getString("folder"), a.getString("title"), a.getString("link"), a.getBoolean("public"), if (a.isNull("page")) "" else a.getString("page"), a.getString("words"), if (a.isNull("add")) null else a.getString("add"))
}

/** Upload links, album links and the bots, as the pages show them. */
class Links(private val m: Model) {
    var bot by mutableStateOf<UploadBot?>(null); private set
    var links by mutableStateOf<List<UploadLink>>(emptyList()); private set
    var albums by mutableStateOf<List<Album>?>(null); private set
    /** The bot and the links were read. */
    var loaded by mutableStateOf(false); private set
    var problem by mutableStateOf<String?>(null); private set
    var busy by mutableStateOf(false); private set
    var checked by mutableStateOf<List<Pair<Boolean, String>>>(emptyList()); private set
    var env by mutableStateOf(""); private set

    fun forget() { bot = null; links = emptyList(); albums = null; loaded = false; problem = null; checked = emptyList(); env = "" }
    private fun take(a: JSONObject) {
        bot = a.optJSONObject("bot")?.let { UploadBot(it.getString("username"), it.getString("words"), it.getString("status") == "rejected") }
        links = a.getJSONArray("links").map(::UploadLink)
        loaded = true; problem = null
    }
    suspend fun look() { try { take(Engine.ask("uploadLinks") as JSONObject) } catch (e: Engine.Problem) { if (!loaded) problem = e.message } }
    suspend fun lookAll() {
        look()
        try { albums = (Engine.ask("albumLinks") as JSONArray).map(::Album) } catch (e: Engine.Problem) { }
        if (env.isEmpty()) runCatching { env = (Engine.ask("downloaderBot") as JSONObject).getString("env") }
    }
    fun does(work: suspend () -> Unit) = m.later { busy = true; m.guarded(work); busy = false }
    /** Each of these answers with how things are then. */
    fun set(call: String, vararg fields: Pair<String, Any?>, then: () -> Unit = {}) = does { checked = emptyList(); take(Engine.ask(call, *fields) as JSONObject); then() }
    fun check() = does { checked = (Engine.ask("uploadBotCheck") as JSONArray).map { it.getBoolean("ok") to it.getString("text") } }
}

internal fun Context.copyLink(m: Model, words: String, said: String = "Link copied") {
    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Nimbus", words))
    // Newer phones show what was copied themselves.
    if (Build.VERSION.SDK_INT < 33) m.said = Said(said)
}
internal fun Context.shareLink(url: String, title: String, words: String = "") =
    startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, "$words $url".trim()), null))

@Composable
private fun LinkBox(m: Model, url: String, title: String, words: String = "") {
    val context = LocalContext.current
    Surface(Modifier.fillMaxWidth(), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.surfaceContainerHigh) {
        SelectionContainer { Text(url, Modifier.padding(16.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium) }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button({ context.shareLink(url, title, words) }) { Text("Share") }
        FilledTonalButton({ context.copyLink(m, url) }) { Text("Copy") }
    }
}
@Composable
private fun Warned() = Surface(Modifier.fillMaxWidth(), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.errorContainer) { Text(PUBLIC, Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium) }
@Composable
private fun Small(words: String, side: Modifier = Modifier) = Text(words, side, MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
@Composable
private fun Way(on: Boolean, title: String, about: String?, act: () -> Unit) = ListItem(
    { Text(title) }, Modifier.selectable(on, role = Role.RadioButton, onClick = act), supportingContent = about?.let { { Text(it) } }, leadingContent = { RadioButton(on, null) },
    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
)

/** The upload link of one folder. */
@Composable
fun UploadLinkPage(m: Model, d: Folder) {
    val l = m.links
    var made by remember { mutableStateOf<UploadLink?>(null) }
    var name by remember { mutableStateOf(d.name) }
    var days by remember { mutableIntStateOf(7) }
    val context = LocalContext.current
    LaunchedEffect(Unit) { l.look() }
    PageFrame("Upload link for “${d.name}”", m) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
            val bot = l.bot
            val new = made
            if (!l.loaded) { if (l.problem != null) Text(l.problem!!) else LinearProgressIndicator(Modifier.fillMaxWidth()); return@Column }
            if (bot == null) {
                Text("People send files to your own Telegram bot, and they land in this folder. Connect the bot first: it takes a minute.")
                Button({ m.pages.add(Page.Links) }) { Text("Set up") }
                return@Column
            }
            if (new != null) {
                Text("Send this link to the people who should add files. They open it in Telegram and send their photos, videos or files to @${bot.username}.")
                LinkBox(m, new.url, new.label, "Send me files for “${new.label}”:")
                Small("${new.ends}. Turn it off or delete it any time in Settings, Links and bots.")
            } else {
                Text("Anyone with the link can send files into this folder through @${bot.username}. They can't see what's already here.")
                OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth(), label = { Text("Name people see") }, singleLine = true)
                Column(Modifier.selectableGroup()) {
                    Text("Link works for", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                    listOf(0 to "Until I turn it off", 1 to "1 day", 7 to "7 days", 30 to "30 days").forEach { (n, words) -> Way(days == n, words, null) { days = n } }
                }
                Button({ l.does { made = UploadLink(Engine.ask("uploadLinkMake", "folder" to d.path, "name" to name, "days" to days) as JSONObject); l.look() } }, enabled = !l.busy) { Text(if (l.busy) "Making the link…" else "Make link") }
            }
            val before = l.links.filter { it.works && it.folder == d.path && it.code != new?.code }
            if (before.isNotEmpty()) Column {
                Text("Links already made for this folder", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                before.forEach { x ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("${x.label} · ${x.ends}", Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        TextButton({ context.shareLink(x.url, x.label) }, Modifier.semantics { contentDescription = "Share link for ${x.label}" }) { Text("Share") }
                    }
                }
            }
        }
    }
}

/** The album link of one folder. */
@Composable
fun AlbumPage(m: Model, folder: String, name: String) {
    var album by remember { mutableStateOf<Album?>(null) }
    var photos by remember { mutableIntStateOf(-1) }
    var problem by remember { mutableStateOf<String?>(null) }
    var title by remember { mutableStateOf(name) }
    var open by remember { mutableStateOf(false) }
    // What's being done.
    var working by remember { mutableStateOf<String?>(null) }
    var ask by remember { mutableStateOf<String?>(null) }
    suspend fun load() {
        try {
            val a = Engine.ask("albumOf", "folder" to folder) as JSONObject
            album = a.optJSONObject("album")?.let(::Album); photos = a.getInt("count")
        } catch (e: Engine.Problem) { problem = e.message }
    }
    LaunchedEffect(Unit) { load() }
    /** The engine goes on with it when this page is left. */
    fun act(words: String, call: String, vararg fields: Pair<String, Any?>) {
        working = words; problem = null
        m.transfer(words) { t ->
            try {
                val a = Engine.ask(call, *fields, "op" to t.op) as JSONObject
                if (a.has("problem") && !a.isNull("problem")) problem = a.getString("problem")
            } finally { load(); working = null }
        }
    }
    val a = album
    PageFrame("Album link for “$name”", m) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
            if (photos < 0) { if (problem != null) Text(problem!!) else LinearProgressIndicator(Modifier.fillMaxWidth()); return@Column }
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (working != null) { Small(working!!); LinearProgressIndicator(Modifier.fillMaxWidth()) }
            if (a != null) {
                Small(a.words)
                LinkBox(m, a.link, a.title)
                if (a.open) {
                    SelectionContainer { Small("In a browser the photos are at ${a.page}") }
                    Warned()
                }
                if (a.add != null) FilledTonalButton({ act("Adding to the album", "albumAdd", "id" to a.id) }, enabled = working == null) { Text(a.add) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ ask = "public" }, enabled = working == null) { Text(if (a.open) "Make private" else "Make public") }
                    TextButton({ ask = "stop" }, enabled = working == null, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("Stop sharing") }
                }
            } else if (photos == 0) Text("There are no photos or videos directly in this folder.")
            else {
                Text("Nimbus copies the photos and videos in this folder ($photos) into an album you can send to people. Your notes and tags stay private. Photos added later can be added with one tap.")
                OutlinedTextField(title, { title = it.take(100) }, Modifier.fillMaxWidth(), label = { Text("Album name") }, singleLine = true)
                Column(Modifier.selectableGroup()) {
                    Way(!open, "Private link", "Opens in Telegram. Only people you send it to can join.") { open = false }
                    Way(open, "Public link", "Opens in any web browser, no Telegram needed.") { open = true }
                }
                if (open) Warned()
                Button({ act("Making the album", "albumMake", "folder" to folder, "title" to title, "public" to open) }, enabled = working == null) { Text("Make link") }
            }
        }
    }
    if (a != null && ask == "public") Sure(
        if (a.open) "Make this album private?" else "Make this album public?", if (a.open) "The public link stops working. You get a new private link that opens in Telegram." else PUBLIC, if (a.open) "Make private" else "Make public", { ask = null },
    ) { act(if (a.open) "Making the album private" else "Making the album public", "albumPublic", "id" to a.id, "on" to !a.open) }
    if (a != null && ask == "stop") Sure("Stop sharing this album?", "The link for “${a.title}” stops working and the copies in it are deleted. Your own files stay.", "Stop sharing", { ask = null }) {
        act("Stopping the album link", "albumStop", "id" to a.id)
    }
}

/** Upload links, album links and the downloader bot, from the settings. */
@Composable
fun LinksPage(m: Model) = PageFrame("Links and bots", m, side = false) {
    val l = m.links
    val context = LocalContext.current
    var token by remember { mutableStateOf("") }
    var user by remember { mutableStateOf("") }
    var leaving by remember { mutableStateOf(false) }
    var gone by remember { mutableStateOf<UploadLink?>(null) }
    LaunchedEffect(Unit) { while (true) { l.lookAll(); delay(3000) } }
    @Composable fun Heading(words: String) = Text(words, Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
    val side = Modifier.padding(16.dp, 4.dp)

    Heading("Upload links")
    Small("Anyone with a link can send files into one of your folders through your own Telegram bot. They only need Telegram. Files arrive while Nimbus or Nimbus TV is open on one of your devices; Telegram holds them for up to a day.", side)
    val bot = l.bot
    if (!l.loaded) { if (l.problem != null) Text(l.problem!!, side) else LinearProgressIndicator(Modifier.fillMaxWidth().padding(16.dp)) }
    else if (bot == null) Column(Modifier.padding(16.dp, 8.dp), Arrangement.spacedBy(8.dp)) {
        Text("1. Copy your bot's token")
        Small("In Telegram, on the account that made the bot: @BotFather, /mybots, your bot, API Token.")
        Text("2. Paste it here")
        val go = { l.set("uploadBotConnect", "token" to token) { token = ""; m.said = Said("@${l.bot?.username} is ready. Make a link from a folder's menu.") }; Unit }
        val fits = token.trim().length >= 30 && !l.busy
        OutlinedTextField(
            token, { token = it }, Modifier.fillMaxWidth(), label = { Text("Bot token") }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { if (fits) go() }),
        )
        Button(go, enabled = fits) { Text(if (l.busy) "Connecting…" else "Connect") }
        Small("The token stays on your devices and in a note in your Saved Messages, so your other devices and Nimbus TV pick it up.")
    } else {
        ListItem({ Text("@${bot.username}") }, supportingContent = { Text(bot.words, color = if (bot.rejected) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) })
        Row(Modifier.padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
            FilledTonalButton({ l.check() }, enabled = !l.busy) { Text("Check setup") }
            TextButton({ leaving = true }, enabled = !l.busy) { Text("Disconnect") }
        }
        l.checked.forEach { (fine, words) ->
            Row(Modifier.padding(16.dp, 6.dp), Arrangement.spacedBy(12.dp)) {
                Icon(if (fine) Icons.Default.Check else Icons.Default.Close, if (fine) "Good" else "Not right", tint = if (fine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error)
                Text(words, style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (l.links.isEmpty()) Small("No links yet. Open a folder's menu and choose Upload link.", Modifier.padding(16.dp, 12.dp))
        l.links.forEach { x ->
            ListItem(
                { Text(x.label, maxLines = 1, overflow = TextOverflow.Ellipsis) }, supportingContent = { Text(x.words) },
                trailingContent = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton({ context.shareLink(x.url, x.label) }, enabled = x.works) { Icon(Icons.Default.Share, "Share link for ${x.label}") }
                        IconButton({ gone = x }) { Icon(Icons.Default.Delete, "Delete link for ${x.label}") }
                        Switch(x.on, { l.set("uploadLinkSet", "code" to x.code, "on" to it) }, Modifier.semantics { contentDescription = "${x.label} link on" }, enabled = !l.busy)
                    }
                },
            )
        }
    }

    Heading("Album links")
    Small("Share a folder's photos as an album: open the folder's menu and choose Album link. Private links open in Telegram; public ones open in any browser.", side)
    if (l.albums?.isEmpty() == true) Small("No album links yet.", Modifier.padding(16.dp, 12.dp))
    l.albums?.forEach { a ->
        ListItem({ Text(a.title) }, supportingContent = { Text("${a.folder} · ${a.words}") }, trailingContent = { TextButton({ m.pages.add(Page.Album(a.folder, if (a.folder == "/") "Files" else a.folder.substringAfterLast('/'))) }, Modifier.semantics { contentDescription = "Manage ${a.title}" }) { Text("Manage") } })
    }

    Heading("Downloader bot")
    Small("Your Telegram downloader bot can post what it downloads into your Nimbus channel. Files appear in Downloads, and big split files are joined back together.", side)
    Column(Modifier.padding(16.dp, 8.dp), Arrangement.spacedBy(8.dp)) {
        Text("1. Make the bot an admin of your channel")
        OutlinedTextField(user, { user = it }, Modifier.fillMaxWidth(), label = { Text("Bot username") }, singleLine = true)
        FilledTonalButton({ l.does { m.said = Said("${(Engine.ask("downloaderBot", "username" to user) as JSONObject).getString("added")} can now post into your Nimbus channel") } }, enabled = !l.busy && user.trim().trimStart('@').length >= 4) { Text("Make admin") }
        Text("2. Put these in the bot's .env, then restart it")
        Surface(Modifier.fillMaxWidth(), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.surfaceContainerHigh) { SelectionContainer { Text(l.env, Modifier.padding(16.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium) } }
        FilledTonalButton({ context.copyLink(m, l.env, "Copied") }, enabled = l.env.isNotEmpty()) { Text("Copy") }
    }

    if (leaving) Sure("Disconnect the bot?", "On every device and in both apps. Your upload links stop working until you connect a bot again. Files already sent stay.", "Disconnect", { leaving = false }) { l.set("uploadBotDisconnect") }
    gone?.let { x -> Sure("Delete this upload link?", "People who have the link for “${x.label}” won't be able to send files with it any more. Files already sent stay.", "Delete", { gone = null }) { l.set("uploadLinkSet", "code" to x.code) } }
}

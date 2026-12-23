package app.nimbus.preview

import android.net.Uri
import android.provider.DocumentsContract
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** A Telegram chat of this account. */
class Chat(a: JSONObject) {
    val id: String = a.getString("id")
    val title: String = a.getString("title")
    val kind: String = a.getString("kind")
    val words: String = a.getString("words")
    val post = a.getBoolean("post")
    val person get() = kind == "user" || kind == "bot"
    fun fits(words: String) = title.contains(words.trim(), ignoreCase = true)
}

/** Copying a whole chat into Nimbus. */
data class ChatCopy(val id: String, val title: String, val state: String, val about: String, val part: Float?) {
    val over get() = state == "done" || state == "error"
}

/** The chats, and what's in the one on screen. */
class Chats(private val m: Model) {
    /** What copying everything on screen would do. */
    class Whole(val chat: String, val kind: String, val query: String, val topic: Long?, val what: String, val into: String, val topics: Int)

    var all by mutableStateOf<List<Chat>>(emptyList()); private set
    var topics by mutableStateOf<List<Pair<Long, String>>>(emptyList()); private set
    var count by mutableStateOf<String?>(null); private set
    var more by mutableStateOf(false); private set
    var loading by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var kind by mutableStateOf("all"); private set
    var topic by mutableStateOf<Long?>(null); private set
    var copies by mutableStateOf<List<ChatCopy>>(emptyList()); private set
    private var what = "all files"
    private var into = "/"
    private var title by mutableStateOf("")
    /** What the files were asked for with. */
    private var got: String? = null
    private var files = emptyList<Item>()
    private var turn = 0
    private var fetching = false

    fun forget() { leave(); all = emptyList(); copies = emptyList() }
    /** Nothing is kept from the chat before. */
    fun leave() { got = null; files = emptyList(); topics = emptyList(); count = null; more = false; failed = false; kind = "all"; topic = null; title = "" }
    fun name(id: String) = all.firstOrNull { it.id == id }?.title ?: title.ifEmpty { "Telegram chat" }
    fun show(kind: String = this.kind, topic: Long? = this.topic) { this.kind = kind; this.topic = topic; m.reload() }

    private suspend fun <T> trying(work: suspend () -> T): T {
        val mine = ++turn
        failed = false; loading = true
        try { return work() } catch (e: Engine.Problem) { failed = true; throw e } finally { if (mine == turn) loading = false }
    }
    suspend fun load() = trying { all = (Engine.ask("chats") as JSONArray).map(::Chat) }

    /** The files of a chat: what's here already, unless something else was asked for. */
    suspend fun list(chat: String, words: String): List<Item> {
        val ask = "$chat $kind $topic $words"
        if (ask == got) return files
        return trying { take(ask(chat, words, false)); got = ask; files }
    }
    private suspend fun ask(chat: String, words: String, more: Boolean) = Engine.ask("chatFiles", "chat" to chat, "kind" to kind, "query" to words, "topic" to topic, "more" to more) as JSONObject
    private fun take(a: JSONObject) {
        files = a.getJSONArray("files").map(::item)
        topics = a.getJSONArray("topics").map { it.getLong("id") to it.getString("title") }
        count = if (a.isNull("count")) null else a.getString("count")
        more = a.getBoolean("more")
        what = a.getString("what"); into = a.getString("into"); title = a.getString("title")
    }
    fun loadMore() {
        val was = got ?: return
        if (fetching || !more || m.place.view != "chat") return
        fetching = true
        m.later {
            m.guarded {
                val a = ask(m.place.folder, m.query.orEmpty().trim(), true)
                if (was == got) { take(a); m.reload() }
            }
            fetching = false
        }
    }
    val whole get() = Whole(m.place.folder, kind, m.query.orEmpty().trim(), topic, what, into, topics.size)

    suspend fun followCopies() {
        val a = runCatching { Engine.ask("chatCopies") as JSONObject }.getOrNull() ?: return
        copies = a.getJSONArray("list").map { ChatCopy(it.getString("id"), it.getString("title"), it.getString("state"), it.getString("about"), if (it.isNull("part")) null else it.getDouble("part").toFloat().coerceIn(0f, 1f)) }
    }
    fun set(c: ChatCopy, to: String) = m.later { m.guarded { Engine.ask("chatCopySet", "id" to c.id, "to" to to) }; followCopies() }
    fun takeAll(w: Whole, folder: String, perTopic: Boolean) = m.later {
        m.guarded { Engine.ask("chatTakeAll", "chat" to w.chat, "kind" to w.kind, "query" to w.query, "topic" to w.topic, "folder" to folder, "perTopic" to perTopic) }
        followCopies()
    }
    /** Which chat, after asking the engine whether these can be sent. */
    fun sending(files: List<Item>) = m.later {
        m.guarded {
            val a = Engine.ask("chatSend", "keys" to JSONArray(files.map { it.key })) as JSONObject
            all = (Engine.ask("chats") as JSONArray).map(::Chat)
            m.asking = Asking.Send(files, a.getString("what"), a.optString("note"))
        }
    }
}

/** Several files, into a folder on this phone that was picked. */
fun Model.saveCopies(files: List<Item>, tree: Uri) {
    chooseNone()
    transfer("Saving ${count(files.size)}") { t ->
        val folder = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        for ((i, f) in files.withIndex()) {
            t.title = "Saving ${f.name} (${i + 1} of ${files.size})"
            t.part = null
            val from = fetch(f.key, t.op)
            withContext(Dispatchers.IO) {
                readable {
                    val to = app.contentResolver
                    val made = DocumentsContract.createDocument(to, folder, f.mime.ifEmpty { "application/octet-stream" }, f.name) ?: throw IOException()
                    (to.openOutputStream(made) ?: throw IOException()).use { o -> from.inputStream().use { it.copyTo(o) } }
                }
            }
        }
        said = Said("${count(files.size)} saved")
    }
}

// ---- the list of chats -------------------------------------------------------------------------

private val faces = listOf(0xFFE17076, 0xFF7BC862, 0xFF65AADD, 0xFFA695E7, 0xFFEE7AAE, 0xFF6EC9CB, 0xFFF0A35B).map(::Color)

@Composable
private fun Face(c: Chat) = Face(c.title, c.kind == "saved")
@Composable
internal fun Face(name: String, saved: Boolean = false) = Box(Modifier.size(40.dp).clip(CircleShape).background(faces[name.sumOf { it.code } % faces.size]), Alignment.Center) {
    if (saved) Icon(Icons.Default.Star, null, tint = Color.White)
    else Text(name.split(' ').filter { it.isNotEmpty() }.take(2).joinToString("") { it.substring(0, it.offsetByCodePoints(0, 1)) }.uppercase(), color = Color.White, style = MaterialTheme.typography.titleSmall)
}

@Composable
internal fun ChatsPage(m: Model) {
    val c = m.chats
    val words = m.query.orEmpty()
    val some = c.all.filter { it.kind != "saved" && it.fits(words) }
    when {
        c.all.isEmpty() && c.failed -> Message(painterResource(R.drawable.ic_chats), "Your chats couldn't be loaded", null) { Button({ m.reload() }) { Text("Try again") } }
        c.all.isEmpty() && (c.loading || m.listed?.place != m.place) -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        some.isEmpty() && words.isBlank() -> Message(painterResource(R.drawable.ic_chats), "No chats", "This Telegram account has no groups, channels or chats yet.")
        some.isEmpty() -> Message(rememberVectorPainter(Icons.Default.Search), "Nothing found", "No chat is called “${words.trim()}”.")
        else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            group("Groups and channels", some.filter { !it.person }, m)
            group("People and bots", some.filter { it.person }, m)
        }
    }
}
private fun LazyListScope.group(title: String, all: List<Chat>, m: Model) {
    if (all.isEmpty()) return
    item("heading $title") { Text(title, Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall) }
    items(all, { it.id }) { c ->
        ListItem(
            { Text(c.title, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable(role = Role.Button) { m.go(Place("chat", c.id)) },
            supportingContent = { Text(c.words) }, leadingContent = { Face(c) },
        )
    }
}

// ---- over a chat's files -----------------------------------------------------------------------

/** Kinds and topics, and how copying whole chats is going. */
@Composable
internal fun ChatBar(m: Model) {
    if (m.place.view != "chat" && m.place.view != "chats") return
    val c = m.chats
    LaunchedEffect(Unit) { while (true) { c.followCopies(); delay(700) } }
    if (m.place.view == "chat") {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            if (c.topics.isNotEmpty()) Box {
                var open by remember { mutableStateOf(false) }
                val now = c.topics.firstOrNull { it.first == c.topic }?.second
                FilterChip(now != null, { open = true }, { Text(now ?: "All topics") }, trailingIcon = { Icon(Icons.Default.ArrowDropDown, null) })
                DropdownMenu(open, { open = false }) {
                    (listOf<Pair<Long?, String>>(null to "All topics") + c.topics).forEach { (id, name) -> DropdownMenuItem({ Text(name) }, { open = false; c.show(topic = id) }) }
                }
            }
            listOf("all" to "All", "video" to "Videos", "photo" to "Photos", "file" to "Files", "music" to "Music").forEach { (id, name) -> FilterChip(c.kind == id, { c.show(kind = id) }, { Text(name) }) }
        }
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(c.count.orEmpty(), Modifier.weight(1f), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            TextButton({ m.asking = Asking.TakeAll(c.whole) }, enabled = !c.loading && m.listing.files.isNotEmpty()) { Text("Copy all to Nimbus") }
        }
    }
    c.copies.forEach { j ->
        Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, end = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                    Text(j.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!j.over && j.part != null) LinearProgressIndicator({ j.part }, Modifier.fillMaxWidth())
                    Text(j.about, style = MaterialTheme.typography.bodySmall, color = if (j.state == "error") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (j.state == "running" || j.state == "waiting") IconButton({ c.set(j, "pause") }) { Icon(painterResource(R.drawable.ic_pause), "Pause") }
                if (j.state == "paused") IconButton({ c.set(j, "go") }) { Icon(Icons.Default.PlayArrow, "Go on") }
                if (j.state == "error") IconButton({ c.set(j, "go") }) { Icon(Icons.Default.Refresh, "Try again") }
                IconButton({ c.set(j, "stop") }) { Icon(Icons.Default.Close, if (j.over) "Close" else "Stop. What was copied stays") }
            }
        }
    }
}

// ---- windows that ask --------------------------------------------------------------------------

@Composable
internal fun TakeAllDialog(w: Chats.Whole, m: Model, close: () -> Unit) {
    var into by remember { mutableStateOf(w.into.trim('/')) }
    var each by remember { mutableStateOf(true) }
    var picking by remember { mutableStateOf(false) }
    val folders by produceState(emptyList<String>()) { value = m.folders() }
    val per = w.topics > 1 && w.topic == null
    AlertDialog(
        close, title = { Text("Copy ${w.what} to Nimbus?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Text("Telegram copies them itself, so nothing is downloaded or uploaded. It goes on by itself, also after the app was closed.")
                OutlinedTextField(into, { into = it }, Modifier.fillMaxWidth(), label = { Text("Folder") }, singleLine = true, trailingIcon = {
                    Box {
                        IconButton({ picking = true }) { Icon(painterResource(R.drawable.ic_folder), "Put it inside a folder") }
                        DropdownMenu(picking, { picking = false }) {
                            folders.forEach { p -> DropdownMenuItem({ Text(if (p == "/") "My files" else p.trim('/')) }, { picking = false; into = "$p/${into.substringAfterLast('/')}".trim('/') }) }
                        }
                    }
                })
                if (per) Row(Modifier.fillMaxWidth().toggleable(each, role = Role.Checkbox) { each = it }, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Checkbox(each, null)
                    Text("Each topic in its own folder (${w.topics} topics)", Modifier.padding(vertical = 8.dp))
                }
            }
        },
        confirmButton = { TextButton({ close(); m.chats.takeAll(w, into, per && each) }) { Text("Copy") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

@Composable
internal fun SendDialog(a: Asking.Send, m: Model, close: () -> Unit) {
    var words by remember { mutableStateOf("") }
    var to by remember { mutableStateOf<Chat?>(null) }
    val some = m.chats.all.filter { it.post && it.fits(words) }
    AlertDialog(
        close, title = { Text("Send ${a.what} to a chat", maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth(), label = { Text("Find a chat") }, singleLine = true)
                LazyColumn(Modifier.fillMaxWidth().weight(1f, false).heightIn(max = 300.dp)) {
                    items(some, { it.id }) { c ->
                        Row(Modifier.fillMaxWidth().selectable(c.id == to?.id, role = Role.RadioButton) { to = c }.padding(vertical = 6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                            Face(c)
                            Column(Modifier.weight(1f)) {
                                Text(c.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(c.words, style = MaterialTheme.typography.bodySmall)
                            }
                            RadioButton(c.id == to?.id, null)
                        }
                    }
                }
                Text("It arrives as your own message. Nothing is uploaded again. ${a.note}".trim(), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton({ close(); m.send(a.files, to!!.id) }, enabled = to != null && some.any { it.id == to?.id }) { Text("Send") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

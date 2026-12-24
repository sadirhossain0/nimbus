package app.nimbus.preview

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import org.json.JSONArray
import org.json.JSONObject

/** A folder kept together with other people. */
data class Space(val id: String, val title: String, val path: String, val words: String, val mine: Boolean, val open: Boolean, val add: Boolean) {
    constructor(a: JSONObject) : this(a.getString("id"), a.getString("title"), a.getString("path"), a.getString("words"), a.getBoolean("mine"), a.getBoolean("open"), a.getBoolean("add"))
}

/** A folder. A shared space's have its number in their path. */
fun placeAt(path: String) = Place(if (path.startsWith("/space:")) "space" else "folder", path)
/** The number of the shared space it's in. */
val Place.space get() = if (folder.startsWith("/space:")) folder.removePrefix("/space:").substringBefore('/') else null

/** The shared spaces, and the one on screen. */
class Spaces(private val m: Model) {
    var all by mutableStateOf<List<Space>?>(null); private set
    var now by mutableStateOf<Space?>(null); private set
    var failed by mutableStateOf(false); private set
    /** What's typed as a link. */
    var link by mutableStateOf("")
    /** Read since the app started: they show at once, and are brought up to date behind it. */
    private val known = mutableSetOf<String>()
    private var reading = false

    fun forget() { all = null; now = null; failed = false; link = ""; known.clear() }
    suspend fun load() {
        failed = false
        try { all = (Engine.ask("spaces") as JSONArray).map(::Space) } catch (e: Engine.Problem) { failed = all == null; throw e }
    }
    fun show(a: JSONObject?) { now = a?.let(::Space) }
    fun name(id: String?) = now?.takeIf { it.id == id }?.title ?: all?.firstOrNull { it.id == id }?.title ?: "Shared space"
    fun title(p: Place) = if (p.folder.count { it == '/' } == 1) name(p.space) else p.folder.substringAfterLast('/')
    /** What's under the title: about the space, or what the folder is in. */
    fun about(p: Place) = if (p.folder.count { it == '/' } == 1) now?.takeIf { it.id == p.space }?.words.orEmpty() else (listOf(name(p.space)) + p.folder.split('/').drop(2).dropLast(1)).joinToString("/")

    /** Before its files are listed the first time, they're asked for. */
    suspend fun ready(p: Place) {
        val id = p.space ?: return
        if (id in known) return
        failed = false
        try { Engine.ask("spaceRefresh", "path" to p.folder); known.add(id) } catch (e: Engine.Problem) {
            if (e.code == "OFFLINE") failed = true else if (!e.signedOut) gone(id)
            throw e
        }
    }
    /** Brings the one on screen up to date. */
    fun read() {
        val at = m.place
        val id = at.space ?: return
        if (reading || id !in known) return
        reading = true
        m.later {
            try { if ((Engine.ask("spaceRefresh", "path" to at.folder) as JSONObject).getBoolean("changed") && m.place.space == id) m.reload() }
            catch (e: Engine.Problem) { if (e.code != "OFFLINE") { if (!e.signedOut) gone(id); m.guarded { throw e } } }
            finally { reading = false }
        }
    }
    /** It isn't there any more for this account, so the places in it aren't either. */
    fun gone(id: String) { all = null; known.remove(id); if (now?.id == id) now = null; m.leaveSpace(id) }

    private fun to(title: String, call: String, field: Pair<String, String>, words: (String) -> String) = m.transfer(title) { t ->
        val s = Space(Engine.ask(call, field, "op" to t.op) as JSONObject)
        link = ""
        m.go(placeAt(s.path))
        m.said = Said(words(s.title))
    }
    fun make(name: String) = to("Making a space", "spaceMake", "name" to name) { "“$it” is ready. Invite people with its link." }
    fun join() { if (link.isNotBlank()) to("Joining", "spaceJoin", "link" to link.trim()) { "You joined “$it”" } }
    fun invite(s: Space, fresh: Boolean = false) = m.later { m.guarded {
        val a = Engine.ask("spaceLink", "id" to s.id, "fresh" to fresh) as JSONObject
        m.asking = Asking.Invite(s, a.getString("link"), a.getString("words"))
    } }
    fun people(s: Space) = m.later { m.guarded { m.asking = Asking.Sharers(s, (Engine.ask("spacePeople", "id" to s.id) as JSONArray).map { it.getString("name") to it.getBoolean("owner") }) } }
    fun open(s: Space, on: Boolean) = m.change("Changing the space", if (on) "Everyone in the space can add files now" else "Only you can add files now", "spaceOpen", "id" to s.id, "open" to on)
    fun leave(s: Space) = m.change(if (s.mine) "Deleting" else "Leaving", if (s.mine) "“${s.title}” deleted" else "You left “${s.title}”", "spaceLeave", "id" to s.id, "delete" to s.mine) { gone(s.id) }
    fun remove(files: List<Item>) = m.change("Deleting", "${m.of(files)} deleted", "deleteForever", "keys" to m.keys(files))
    /** Which space, for the person's own files. */
    fun adding(files: List<Item>) = m.later { m.guarded { load(); m.asking = Asking.AddToSpace(files, all.orEmpty().filter { it.add }) } }
    fun add(files: List<Item>, s: Space) {
        known.remove(s.id)
        m.change("Adding to the space", null, "copy", "keys" to m.keys(files), "folder" to s.path) { m.said = Said((it as JSONObject).getString("words")) }
    }
}

// ---- the list of them --------------------------------------------------------------------------

@Composable
internal fun SpacesPage(m: Model) {
    val s = m.spaces
    val all = s.all
    if (all == null) {
        if (s.failed) Message(painterResource(R.drawable.ic_space), "Your shared spaces couldn't be loaded", null) { Button({ m.reload() }) { Text("Try again") } }
        else Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val words = m.query.orEmpty().trim()
    val some = all.filter { it.title.contains(words, ignoreCase = true) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item("about") {
            Column(Modifier.padding(16.dp, 8.dp), Arrangement.spacedBy(12.dp)) {
                Text("Folders you keep together with other people. Everyone in a space sees what the others added. Each space is a Telegram group, so the people in it can see each other's Telegram names.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                val source = remember { MutableInteractionSource() }
                Button({ m.asking = Asking.NewSpace }, interactionSource = source, contentPadding = ButtonDefaults.ButtonWithIconContentPadding) {
                    Icon(Icons.Default.Add, null, Modifier.size(ButtonDefaults.IconSize).turns(source.met(), m.asking != null)); Spacer(Modifier.width(ButtonDefaults.IconSpacing)); Text("New shared space")
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(s.link, { s.link = it }, Modifier.weight(1f), label = { Text("Invite link") }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { s.join() }))
                    FilledTonalButton({ s.join() }, enabled = s.link.isNotBlank()) { Text("Join") }
                }
            }
        }
        if (some.isEmpty()) item("none") {
            Column(Modifier.fillMaxWidth().padding(32.dp, 40.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                Text(if (all.isEmpty()) "No shared spaces yet" else "Nothing found", style = MaterialTheme.typography.titleLarge)
                Text(if (all.isEmpty()) "Make one and send its link, or paste a link someone sent you." else "No space is called “$words”.", color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
        }
        items(some, { it.id }) { x ->
            ListItem(
                { Text(x.title, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable(role = Role.Button) { m.go(placeAt(x.path)) },
                supportingContent = { Text(x.words) }, leadingContent = { Icon(painterResource(R.drawable.ic_space), null, Modifier.size(36.dp), MaterialTheme.colorScheme.primary) },
            )
        }
    }
}

/** What can be done with the space on screen, in the menu at the top. */
@Composable
internal fun SpaceMenu(m: Model, close: () -> Unit) {
    val s = m.spaces.now ?: return
    @Composable fun Entry(words: String, act: () -> Unit) = DropdownMenuItem({ Text(words) }, { close(); act() })
    if (s.mine) Entry("Invite people") { m.spaces.invite(s) }
    Entry("People in this space") { m.spaces.people(s) }
    if (s.mine) Entry(if (s.open) "Only I can add files" else "Everyone can add files") { m.spaces.open(s, !s.open) }
    Entry(if (s.mine) "Delete space" else "Leave space") { m.asking = Asking.LeaveSpace(s) }
    HorizontalDivider()
}

// ---- windows that ask --------------------------------------------------------------------------

@Composable
internal fun LeaveSpaceDialog(s: Space, m: Model, close: () -> Unit) =
    if (s.mine) Sure("Delete “${s.title}”?", "The space and all its files are deleted for everyone in it. Files people copied to their own Nimbus stay there.", "Delete space", close) { m.spaces.leave(s) }
    else Sure("Leave “${s.title}”?", "You won't see its files any more. You can join again with an invite link.", "Leave space", close) { m.spaces.leave(s) }

@Composable
internal fun RemoveSharedDialog(files: List<Item>, m: Model, close: () -> Unit) {
    val others = files.filter { !it.mine }
    val about = if (files.size == 1) "It's removed from the space for everyone." + (others.firstOrNull()?.let { " ${it.by} added it; as the space's owner you can remove it." } ?: "")
    else "They're removed from the space for everyone." + if (others.isEmpty()) "" else " Other people added some of them; as the space's owner you can remove them."
    Sure("Delete ${m.of(files)}?", about, "Delete", close) { m.spaces.remove(files) }
}

@Composable
internal fun InviteDialog(a: Asking.Invite, m: Model, close: () -> Unit) {
    val context = LocalContext.current
    AlertDialog(
        close, title = { Text("Invite people to “${a.space.title}”", maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(a.words)
                SelectionContainer { Text(a.link, fontFamily = FontFamily.Monospace) }
                Row {
                    TextButton({ close(); context.copyLink(m, a.link) }) { Text("Copy") }
                    TextButton({ m.spaces.invite(a.space, true) }) { Text("Make another link") }
                }
            }
        },
        confirmButton = { TextButton({ close(); context.shareLink(a.link, a.space.title) }) { Text("Share") } },
        dismissButton = { TextButton(close) { Text("Close") } },
    )
}

@Composable
internal fun SharersDialog(a: Asking.Sharers, close: () -> Unit) = AlertDialog(
    close, title = { Text("People in “${a.space.title}”", maxLines = 2, overflow = TextOverflow.Ellipsis) },
    text = {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
            items(a.people) { (name, owner) ->
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Face(name)
                    Column {
                        Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (owner) Text("Owner", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    },
    confirmButton = { TextButton(close) { Text("Close") } },
)

@Composable
internal fun AddToSpaceDialog(a: Asking.AddToSpace, m: Model, close: () -> Unit) {
    if (a.all.isEmpty()) {
        AlertDialog(
            close, title = { Text("No shared spaces yet") }, text = { Text("A shared space is a folder you keep together with other people. Make one first, or join one with its invite link.") },
            confirmButton = { TextButton({ close(); m.viewing = null; m.go(Place("spaces")) }) { Text("Shared spaces") } }, dismissButton = { TextButton(close) { Text("Cancel") } },
        )
        return
    }
    var to by remember { mutableStateOf(a.all[0]) }
    AlertDialog(
        close, title = { Text("Add ${m.of(a.files)} to a space", maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                LazyColumn(Modifier.fillMaxWidth().weight(1f, false).heightIn(max = 300.dp)) {
                    items(a.all, { it.id }) { s ->
                        Row(Modifier.fillMaxWidth().selectable(s == to, role = Role.RadioButton) { to = s }.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                            RadioButton(s == to, null)
                            Column(Modifier.weight(1f)) {
                                Text(s.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(s.words, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                Text("Everyone in the space can see it. Nothing is uploaded again.", style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton({ close(); m.spaces.add(a.files, to) }) { Text("Add") } }, dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

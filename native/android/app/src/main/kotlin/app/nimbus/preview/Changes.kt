package app.nimbus.preview

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** A window that asks something before files are changed. */
sealed interface Asking {
    data class NewFolder(val inside: String, val then: ((String) -> Unit)? = null) : Asking
    data class RenameFolder(val d: Folder) : Asking
    data class DeleteFolder(val d: Folder) : Asking
    data class Rename(val f: Item) : Asking
    data class RenameMany(val files: List<Item>) : Asking
    data class Tags(val files: List<Item>) : Asking
    data class Zip(val files: List<Item>) : Asking
    /** Files from an archive, for a folder in Nimbus. No paths: all of them. */
    data class Unpack(val f: Item, val paths: org.json.JSONArray?) : Asking
    data class Password(val wrong: Boolean, val answer: (String?) -> Unit) : Asking
    data class Put(val files: List<Item>, val copy: Boolean) : Asking
    data class DeleteVersion(val v: Version) : Asking
    data object DeleteVersions : Asking
    /** Names that are taken: the answer is whether to replace them. */
    data class Taken(val title: String, val answer: (Boolean) -> Unit) : Asking
    data object Unfinished : Asking
    /** Passwords or PINs. [fits]: whether the button works. */
    class Secret(val title: String, val about: String, val fields: List<String>, val yes: String, val pin: Boolean = false, val fits: (List<String>) -> Boolean, val act: (List<String>) -> Unit) : Asking
    data class Recovery(val code: String) : Asking
    class Pin(val why: String, val then: () -> Unit) : Asking
    data class NamePerson(val p: Person) : Asking
    data class SamePerson(val p: Person, val others: List<Person>) : Asking
    data class HidePerson(val p: Person) : Asking
    data class Take(val files: List<Item>) : Asking
    class TakeAll(val whole: Chats.Whole) : Asking
    data object NewSpace : Asking
    data class Invite(val space: Space, val link: String, val words: String) : Asking
    data class Sharers(val space: Space, val people: List<Pair<String, Boolean>>) : Asking
    data class LeaveSpace(val space: Space) : Asking
    data class RemoveShared(val files: List<Item>) : Asking
    data class AddToSpace(val files: List<Item>, val all: List<Space>) : Asking
    class Send(val files: List<Item>, val what: String, val note: String) : Asking
    data class Trash(val files: List<Item>) : Asking
    data class DeleteForever(val files: List<Item>?) : Asking
}

@Composable
fun Ask(a: Asking, m: Model) {
    val close = { m.asking = null }
    when (a) {
        is Asking.NewFolder -> Words("New folder", "Name", "", "Create", close) { name -> m.newFolder(a.inside, name, a.then) }
        is Asking.RenameFolder -> Words("Rename folder", "Name", a.d.name, "Rename", close) { m.allowed("Rename folder") { m.renameFolder(a.d, it) } }
        is Asking.Rename -> Words("Rename", "Name", a.f.name, "Rename", close) { m.allowed("Rename file") { m.rename(a.f, it) } }
        is Asking.DeleteFolder -> Sure("Delete “${a.d.name}”?", "Everything in it goes to the trash.", "Delete", close) { m.allowed("Delete folder") { m.deleteFolder(a.d) } }
        Asking.DeleteVersions -> Sure("Delete all earlier versions?", "The files as they are now stay. This can't be undone.", "Delete", close) { m.allowed("Delete earlier versions") { m.deleteVersions() } }
        is Asking.DeleteForever -> Sure(
            if (a.files == null) "Empty the trash?" else if (a.files.size == 1) "Delete “${a.files[0].name}” for good?" else "Delete ${count(a.files.size)} for good?",
            ((if (a.files?.firstOrNull()?.vault == true) "The vault has no trash. " else "") + "They're deleted from Telegram. This can't be undone.").let { if (a.files?.size == 1) it.replace("They're", "It's") else it }, if (a.files == null) "Empty trash" else "Delete for good", close,
        ) { m.allowed(if (a.files == null) "Empty trash" else "Delete forever") { m.deleteForever(a.files) } }
        is Asking.Trash -> Sure("Move ${if (a.files.size == 1) "“${a.files[0].name}”" else count(a.files.size)} to the trash?", "You can put it back from the trash.".let { if (a.files.size > 1) it.replace("it", "them") else it }, "Move to trash", close) { m.trashNow(a.files) }
        is Asking.NamePerson -> Words(if (a.p.name.isEmpty()) "Add a name" else "Rename person", "Name", a.p.name, "Save", close, "If someone else already has this name, they're joined into one person.") { m.namePerson(a.p, it) }
        is Asking.SamePerson -> SameDialog(a.p, a.others, m, close)
        is Asking.HidePerson -> Sure("Hide ${a.p.them}?", "They won't be shown in People. Their photos stay where they are.", "Hide", close) { m.hidePerson(a.p, true) }
        is Asking.Secret -> SecretDialog(a, close)
        is Asking.Recovery -> RecoveryDialog(a.code, close)
        is Asking.Pin -> PinDialog(a, m, close)
        is Asking.DeleteVersion -> Sure("Delete this version?", "It's deleted from Telegram. This can't be undone.", "Delete for good", close) { m.allowed("Delete forever") { m.deleteVersion(a.v) } }
        is Asking.Taken -> AlertDialog(
            close, title = { Text(a.title) }, text = { Text("Replacing keeps the ones that are here as earlier versions.") },
            confirmButton = { TextButton({ close(); a.answer(true) }) { Text("Replace") } },
            dismissButton = { TextButton(close) { Text("Cancel") }; TextButton({ close(); a.answer(false) }) { Text("Keep both") } },
        )
        is Asking.Unfinished -> UnfinishedDialog(m, close)
        is Asking.Tags -> TagsDialog(a.files, m, close)
        is Asking.RenameMany -> RenameManyDialog(a.files, m, close)
        is Asking.Put -> PutDialog((if (a.copy) "Copy " else "Move ") + (if (a.files.size == 1) "“${a.files[0].name}”" else count(a.files.size)) + " to…", if (a.copy) "Copy here" else "Move here", a.files.map { it.folder }.distinct().singleOrNull() ?: a.files[0].space, a.copy || a.files[0].space != null && a.files.any { it.folder != a.files[0].folder }, m, close) { m.put(a.files, it, a.copy) }
        is Asking.Take -> PutDialog("Copy ${if (a.files.size == 1) "“${a.files[0].name}”" else count(a.files.size)} to…", "Copy here", null, true, m, close) { m.takeFromChat(a.files, it) }
        Asking.NewSpace -> Words("New shared space", "Name", "", "Create", close) { m.spaces.make(it) }
        is Asking.Invite -> InviteDialog(a, m, close)
        is Asking.Sharers -> SharersDialog(a, close)
        is Asking.LeaveSpace -> LeaveSpaceDialog(a.space, m, close)
        is Asking.RemoveShared -> RemoveSharedDialog(a.files, m, close)
        is Asking.AddToSpace -> AddToSpaceDialog(a, m, close)
        is Asking.TakeAll -> TakeAllDialog(a.whole, m, close)
        is Asking.Send -> SendDialog(a, m, close)
        is Asking.Unpack -> PutDialog("Put in…", "Put here", null, true, m, close) { m.reader.toNimbus(a.f, a.paths, it) }
        is Asking.Zip -> ZipDialog(a.files, m, close)
        is Asking.Password -> PasswordDialog(a, close)
    }
}

@Composable
internal fun Sure(title: String, text: String, yes: String, close: () -> Unit, act: () -> Unit) = AlertDialog(
    close, title = { Text(title) }, text = { Text(text) },
    confirmButton = { TextButton({ close(); act() }, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text(yes) } },
    dismissButton = { TextButton(close) { Text("Cancel") } },
)

@Composable
private fun UnfinishedDialog(m: Model, close: () -> Unit) = AlertDialog(
    close, title = { Text("Unfinished uploads") }, confirmButton = { TextButton(close) { Text("Close") } },
    text = {
        LazyColumn(Modifier.heightIn(max = 360.dp)) {
            items(m.vaultLeft) { (done, all) ->
                Column(Modifier.padding(vertical = 8.dp)) {
                    Text("Private file", style = MaterialTheme.typography.bodyLarge)
                    Text("${size(done)} of ${size(all)} sent. Add the same file to the vault again to go on.", style = MaterialTheme.typography.bodySmall)
                    TextButton({ if (m.unfinished.isEmpty()) close(); m.forgetPrivate() }) { Text("Forget it") }
                }
            }
            items(m.unfinished) { u ->
                Column(Modifier.padding(vertical = 8.dp)) {
                    Text(u.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
                    Text(if (u.there) "${size(u.done)} of ${size(u.size)} sent" else "The file changed, or can't be read any more", style = MaterialTheme.typography.bodySmall)
                    Row {
                        if (u.there) TextButton({ close(); m.goOn(u) }) { Text("Go on") }
                        TextButton({ if (m.unfinished.size == 1) close(); m.forget(u) }) { Text("Forget it") }
                    }
                }
            }
        }
    },
)

/** One name. The ending of a file's name isn't selected, so typing keeps it. */
@Composable
private fun Words(title: String, label: String, now: String, yes: String, close: () -> Unit, about: String? = null, act: (String) -> Unit) {
    val dot = now.lastIndexOf('.').takeIf { it > 0 && title == "Rename" } ?: now.length
    var text by remember { mutableStateOf(TextFieldValue(now, TextRange(0, dot))) }
    val fine = text.text.isNotBlank() && text.text.trim() != now
    val go = { if (fine) { close(); act(text.text.trim()) } }
    val focus = remember { FocusRequester() }
    AlertDialog(
        close, title = { Text(title) },
        text = {
            LaunchedEffect(Unit) { focus.requestFocus() }
            Column {
                if (about != null) Text(about, Modifier.padding(bottom = 12.dp))
                OutlinedTextField(
                    text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus), label = { Text(label) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { go() }),
                )
            }
        },
        confirmButton = { TextButton(go, enabled = fine) { Text(yes) } }, dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

@Composable
private fun TagsDialog(files: List<Item>, m: Model, close: () -> Unit) {
    val one = files.singleOrNull()
    var tags by remember { mutableStateOf(TextFieldValue(one?.tags?.joinToString(" ").orEmpty())) }
    var note by remember { mutableStateOf(one?.note.orEmpty()) }
    val typed = tags.text.split(' ', ',').map { it.trimStart('#') }.filter { it.isNotEmpty() }
    // The last one is still being typed: offer the ones that begin like it.
    val part = if (tags.text.isEmpty() || tags.text.last() == ' ') "" else typed.lastOrNull().orEmpty()
    val offer = m.overview.tags.filter { it !in typed && it.startsWith(part, ignoreCase = true) }.take(12)
    AlertDialog(
        close, title = { Text(if (one != null) "Tags and note" else "Add tags to ${count(files.size)}") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(tags, { tags = it }, Modifier.fillMaxWidth(), label = { Text("Tags") }, supportingText = { Text("Put a space between tags") }, singleLine = true)
                if (offer.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(offer) { t -> SuggestionChip({ (tags.text.dropLast(part.length) + t + " ").let { tags = TextFieldValue(it, TextRange(it.length)) } }, { Text("#$t") }) }
                }
                if (one != null) OutlinedTextField(note, { note = it.take(300) }, Modifier.fillMaxWidth(), label = { Text("Note") }, minLines = 3, maxLines = 6)
            }
        },
        confirmButton = { TextButton({ close(); m.tag(files, typed, note.takeIf { one != null }) }, enabled = one != null || typed.isNotEmpty()) { Text("Save") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RenameManyDialog(files: List<Item>, m: Model, close: () -> Unit) {
    var mode by remember { mutableStateOf("number") }
    var text by remember { mutableStateOf("") }
    var with by remember { mutableStateOf("") }
    var start by remember { mutableStateOf("1") }
    var before by remember { mutableStateOf(false) }
    var plan by remember { mutableStateOf<Model.Names?>(null) }
    val how = when (mode) {
        "number" -> mapOf("mode" to mode, "text" to text, "start" to (start.toIntOrNull() ?: 1))
        "replace" -> mapOf("mode" to mode, "find" to text, "with" to with)
        else -> mapOf("mode" to mode, "text" to text, "before" to before)
    }
    LaunchedEffect(how) { delay(100); plan = m.newNames(files, how) }
    AlertDialog(
        close, title = { Text("Rename ${count(files.size)}") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                    listOf("number" to "Name and number", "replace" to "Replace", "add" to "Add").forEach { (id, words) -> FilterChip(mode == id, { mode = id; text = "" }, { Text(words) }) }
                }
                OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), label = { Text(when (mode) { "number" -> "Name"; "replace" -> "Find"; else -> "Text to add" }) }, singleLine = true)
                when (mode) {
                    "number" -> OutlinedTextField(start, { s -> start = s.filter { it.isDigit() }.take(6) }, Modifier.fillMaxWidth(), label = { Text("Start at") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    "replace" -> OutlinedTextField(with, { with = it }, Modifier.fillMaxWidth(), label = { Text("Replace with") }, singleLine = true)
                    else -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(before, { before = true }, { Text("Before the name") }); FilterChip(!before, { before = false }, { Text("After") })
                    }
                }
                plan?.let { p ->
                    p.names.take(4).forEach { (from, to) ->
                        Column {
                            Text(from, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(to, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    if (p.names.size > 4) Text("and ${p.names.size - 4} more", style = MaterialTheme.typography.bodySmall)
                    p.problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            }
        },
        confirmButton = { TextButton({ close(); m.allowed("Rename files") { m.renameMany(files, how) } }, enabled = plan?.let { it.problem == null && it.changes > 0 } == true) { Text("Rename") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

/** Every folder, each a little further in than the one it's in. New ones go in [from] at first, which can only be picked with [also]. */
@Composable
private fun PutDialog(title: String, yes: String, from: String?, also: Boolean, m: Model, close: () -> Unit, act: (String) -> Unit) {
    // In a shared space, that one's.
    val space = from?.takeIf { it.startsWith("/space:") }
    val all by produceState<List<String>?>(null) { value = m.folders(space) }
    fun deep(p: String) = p.count { it == '/' } - if (space == null) 0 else 1
    var chosen by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        close, title = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                item {
                    Row(Modifier.fillMaxWidth().clickable { m.asking = Asking.NewFolder(chosen ?: from ?: "/") { m.asking = null; act(it) } }.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        Icon(painterResource(R.drawable.ic_new_folder), null); Text("New folder")
                    }
                }
                items(all.orEmpty()) { p ->
                    val here = !also && p == from
                    Row(
                        Modifier.fillMaxWidth().selectable(p == chosen, enabled = !here) { chosen = p }.padding(start = (if (p == "/") 0 else deep(p)).times(16).dp, top = 4.dp, bottom = 4.dp),
                        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                    ) {
                        RadioButton(p == chosen, null, enabled = !here)
                        Text(if (p == "/") "My files" else if (space != null) m.spaces.title(placeAt(p)) else p.substringAfterLast('/'), Modifier.padding(vertical = 8.dp), maxLines = 1, overflow = TextOverflow.Ellipsis, color = if (here) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.onSurface)
                    }
                }
            }
        },
        confirmButton = { TextButton({ close(); act(chosen!!) }, enabled = chosen != null) { Text(yes) } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

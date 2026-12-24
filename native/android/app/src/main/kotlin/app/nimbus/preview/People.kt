package app.nimbus.preview

import android.net.ConnectivityManager
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

/** Someone in the photos. */
data class Person(val id: String, val name: String, val hidden: Boolean, val face: String, val photos: String) {
    val title get() = name.ifEmpty { "No name yet" }
    /** In the middle of a sentence. */
    val them get() = name.ifEmpty { "this person" }
}
internal fun person(a: JSONObject) = Person(a.getString("id"), a.getString("name"), a.getBoolean("hidden"), a.getString("face"), a.getString("photos"))

/** How far one of the three ways to look inside files is. */
data class Smart(
    val id: String, val name: String, val about: String, val hint: String, val removeTitle: String, val removeAbout: String, val removed: String,
    val on: Boolean, val kept: Boolean, val ready: Boolean, val title: String, val part: Float?, val error: String?, val mb: Int,
)
private fun smart(id: String, all: JSONObject): Smart {
    val a = all.getJSONObject(id)
    fun words(k: String) = if (a.isNull(k)) "" else a.getString(k)
    return Smart(
        id, words("name"), words("about"), words("hint"), words("removeTitle"), words("removeAbout"), words("removed"), a.getBoolean("on"), a.getBoolean("kept"), words("state") == "ready", words("title"),
        if (a.isNull("part")) null else a.getDouble("part").toFloat(), if (a.isNull("error")) null else a.getString("error"), a.getInt("mb"),
    )
}

data class Written(val file: Item, val before: String, val word: String, val after: String)
/** What a search found inside files: photos that show the words, and files they're written in. */
data class Found(val words: String, val photos: List<Item>, val written: List<Written>, val looked: String?, val read: String?) {
    val any get() = photos.isNotEmpty() || written.isNotEmpty()
}
internal fun inside(words: String, a: JSONObject) = Found(
    words, a.getJSONArray("photos").map(::item), a.getJSONArray("written").map { Written(item(it.getJSONObject("file")), it.getString("before"), it.getString("word"), it.getString("after")) },
    if (a.isNull("looked")) null else a.getString("looked"), if (a.isNull("read")) null else a.getString("read"),
)

private suspend fun everyone() = (Engine.ask("people") as JSONArray).map(::person)
/** Whether this connection costs money by the megabyte. */
internal fun metered(m: Model) = m.app.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: false

fun Model.namePerson(p: Person, name: String) = later { guarded { became((Engine.ask("personName", "id" to p.id, "name" to name) as JSONObject).getString("id")) } }
fun Model.joinPerson(p: Person, into: Person) = later { guarded {
    became((Engine.ask("personJoin", "id" to p.id, "into" to into.id) as JSONObject).getString("id"))
    said = Said("Joined with ${into.name.ifEmpty { "that person" }}")
} }
fun Model.askSame(p: Person) = later { guarded {
    val others = everyone().filter { it.id != p.id && !it.hidden }
    if (others.isEmpty()) said = Said("There's nobody else in your photos yet") else asking = Asking.SamePerson(p, others)
} }
/** These photos don't show them. */
fun Model.notPerson(p: Person, files: List<Item>) = later {
    guarded {
        Engine.ask("personNot", "id" to p.id, "keys" to JSONArray(files.map { it.key }))
        said = Said("${if (files.size == 1) "1 photo" else "${files.size} photos"} removed from ${p.them}")
    }
    chooseNone()
    reload()
}
fun Model.hidePerson(p: Person, hidden: Boolean) = later { guarded { Engine.ask("personHide", "id" to p.id, "hidden" to hidden); if (hidden) back() else reload() } }
internal fun notWords(p: Person) = if (p.name.isEmpty()) "This is someone else" else "This isn't ${p.name}"

// ---- everyone --------------------------------------------------------------------------------------

@Composable
private fun Face(p: Person, side: Dp) = Picture(Item(p.face, "", "/", 0, 0, "", "photo", false, true, 0, true, emptyList(), null), Modifier.size(side).clip(CircleShape), small = true)

/** Everyone, looked at again while it's on screen: faces are still being found. */
@Composable
fun PeoplePage(m: Model) {
    var state by remember { mutableStateOf<Smart?>(null) }
    var all by remember { mutableStateOf(emptyList<Person>()) }
    var hidden by remember { mutableStateOf(false) }
    suspend fun look() { runCatching { state = smart("people", Engine.ask("smart") as JSONObject); all = everyone() } }
    LaunchedEffect(Unit) { while (true) { look(); delay(if (state?.ready == false) 1000 else 3000) } }
    val turnOn: () -> Unit = { m.later { m.guarded { Engine.ask("smartSet", "what" to "people", "on" to true) }; look() } }
    val s = state ?: return Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
    if (!s.on) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(32.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
            Icon(painterResource(R.drawable.ic_people), null, Modifier.size(56.dp), MaterialTheme.colorScheme.primary)
            Text("See your photos by who's in them", style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            Text(
                "Nimbus finds the faces in your photos and puts photos of the same person together. It all happens on this phone: your photos and faces aren't sent anywhere. The first time, about ${s.mb} MB is downloaded once.",
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
            )
            Button(turnOn, Modifier.padding(top = 8.dp)) { Text("Turn on") }
        }
        return
    }
    val gone = all.count { it.hidden }
    LazyVerticalGrid(
        GridCells.Adaptive(104.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 8.dp, 16.dp, 24.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (s.error != null || !s.ready || all.isEmpty()) item("state", { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(s.error ?: if (!s.ready) s.title else "No one yet. People seen in at least two photos show up here.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (s.error != null) OutlinedButton(turnOn) { Text("Try again") }
                s.part?.let { LinearProgressIndicator({ it }, Modifier.fillMaxWidth()) }
            }
        }
        items(all.filter { hidden || !it.hidden }, { it.id }) { p ->
            Column(
                Modifier.clip(RoundedCornerShape(16.dp)).clickable(role = Role.Button) { m.open(p) }.clearAndSetSemantics { contentDescription = "${p.title}, ${p.photos}" }.padding(vertical = 8.dp).alpha(if (p.hidden) .5f else 1f),
                Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally,
            ) {
                Face(p, 92.dp)
                Text(
                    p.name.ifEmpty { "Add a name" }, Modifier.padding(top = 6.dp), if (p.name.isEmpty()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall,
                )
                Text(p.photos, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
        }
        item("below", { GridItemSpan(maxLineSpan) }) {
            Column {
                if (gone > 0) Row(Modifier.fillMaxWidth().toggleable(hidden, role = Role.Switch) { hidden = it }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Show hidden people ($gone)", Modifier.weight(1f))
                    Switch(hidden, null)
                }
                Text("Faces are found on this phone and stay here. Names you give are only on this phone too.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
internal fun SameDialog(p: Person, others: List<Person>, m: Model, close: () -> Unit) = AlertDialog(
    close, title = { Text("Same person as…") }, confirmButton = { TextButton(close) { Text("Cancel") } },
    text = {
        LazyColumn(Modifier.heightIn(max = 400.dp)) {
            items(others) { o ->
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button) { close(); m.joinPerson(p, o) }.padding(vertical = 8.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
                    Face(o, 48.dp)
                    Column {
                        Text(o.title, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodyLarge)
                        Text(o.photos, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    },
)

// ---- what a search finds in files --------------------------------------------------------------------

@Composable
internal fun InsideStrips(f: Found, m: Model) = Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
    @Composable fun Head(words: String, far: String?) = Column(Modifier.padding(16.dp, 12.dp, 16.dp, 8.dp)) {
        Text(words, style = MaterialTheme.typography.titleSmall)
        if (far != null) Text(far, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
    if (f.photos.isNotEmpty()) {
        Head("Photos showing “${f.words}”", f.looked)
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(f.photos, { it.key }) { p -> Picture(p, Modifier.size(112.dp, 88.dp).clip(RoundedCornerShape(12.dp)).clickable { m.look(p, f.photos) }.semantics { contentDescription = "Photo ${p.name}" }) }
        }
    }
    if (f.written.isNotEmpty()) {
        Head("Written in photos and PDFs", f.read)
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(f.written, { it.file.key }) { w ->
                Card({ if (w.file.kind == "photo") m.look(w.file, f.written.map { it.file }) else m.open(w.file) }) {
                    Row(Modifier.width(260.dp).padding(10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        Picture(w.file, Modifier.size(44.dp).clip(RoundedCornerShape(8.dp)), small = true)
                        Column {
                            Text(w.file.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            Text(
                                buildAnnotatedString { append(w.before); withStyle(SpanStyle(MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold)) { append(w.word) }; append(w.after) },
                                maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
    HorizontalDivider(Modifier.padding(top = 16.dp))
}

// ---- settings ----------------------------------------------------------------------------------------

@Composable
internal fun SmartPage(m: Model) = PageFrame("Search inside files", m, side = false) {
    var all by remember { mutableStateOf(emptyList<Smart>()) }
    var mobile by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Smart?>(null) }
    fun take(a: JSONObject) { all = listOf("photos", "people", "text").map { smart(it, a) }; mobile = a.getBoolean("mobile") }
    LaunchedEffect(Unit) { while (true) { runCatching { take(Engine.ask("smart") as JSONObject) }; delay(1000) } }
    fun turn(s: Smart, on: Boolean) = m.later { m.guarded { take(Engine.ask("smartSet", "what" to s.id, "on" to on) as JSONObject) } }
    all.forEach { s ->
        ListItem({ Text(s.name) }, Modifier.toggleable(s.on, role = Role.Switch) { turn(s, it) }, supportingContent = { Text(s.about) }, trailingContent = { Switch(s.on, null) })
        if (s.kept) Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp), Arrangement.spacedBy(6.dp)) {
            Text(s.error ?: if (s.on) s.title else "Turned off, and still on this phone", style = MaterialTheme.typography.bodyMedium)
            if (s.on && s.error == null && s.hint.isNotEmpty()) Text(s.hint, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            s.part?.let { LinearProgressIndicator({ it }, Modifier.fillMaxWidth()) }
            Row {
                if (s.error != null) TextButton({ turn(s, true) }) { Text("Try again") }
                TextButton({ removing = s }) { Text("Remove from this phone") }
            }
        }
        HorizontalDivider()
    }
    if (all.any { it.id == "text" && it.on }) ListItem(
        { Text("Also on mobile data") }, Modifier.toggleable(mobile, role = Role.Switch) { on -> mobile = on; m.later { m.guarded { Engine.ask("smartNetwork", "mobile" to on, "metered" to metered(m)) } } },
        supportingContent = { Text("Photos and PDFs are downloaded to read them. Off: only on Wi-Fi.") }, trailingContent = { Switch(mobile, null) },
    )
    removing?.let { s ->
        AlertDialog(
            { removing = null }, title = { Text(s.removeTitle) }, text = { Text(s.removeAbout) }, dismissButton = { TextButton({ removing = null }) { Text("Cancel") } },
            confirmButton = { TextButton({ removing = null; m.later { m.guarded { Engine.ask("smartRemove", "what" to s.id); m.said = Said(s.removed) } } }) { Text("Remove") } },
        )
    }
}

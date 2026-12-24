package app.nimbus.preview

import android.graphics.Color.parseColor
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject

/** The first page. The engine says what's on it, in one of four looks. */
class Front(a: JSONObject) {
    /** The engine's name for a look, ours, and what it's like. */
    class Look(val id: String, val name: String, val about: String)
    class Kind(a: JSONObject) {
        val name: String = a.getString("name")
        val badge: String = a.getString("badge")
        val colour = Color(parseColor(a.getString("colour")))
        val query: String = a.getString("query")
        val files = a.getInt("files")
    }
    class Part(a: JSONObject) {
        val kind: String = a.getString("is")
        val title: String = a.optString("title")
        val big = a.optBoolean("big")
        val folders = if (kind == "folders") a.getJSONArray("folders").map(::folder) else emptyList()
        val files = if (kind == "files") a.getJSONArray("files").map(::item) else emptyList()
        val types = (a.optJSONArray("types") ?: JSONArray()).map(::Kind)
        val chips = (a.optJSONArray("chips") ?: JSONArray()).map { it.getString("label") to it.getString("query") }
        val room = if (kind == "storage") Room(a) else null
    }
    val look: String = a.optString("layout")
    val title: String? = if (a.isNull("title")) null else a.getString("title")
    val status: String? = if (a.isNull("status")) null else a.getString("status")
    val parts = (a.optJSONArray("parts") ?: JSONArray()).map(::Part)
    val files get() = parts.flatMap { it.files }

    companion object {
        val looks = listOf(
            Look("drive", "Drive", "Folders, and the files you're likely to open next"), Look("dashboard", "Dashboard", "Storage, backups and quick actions at a glance"),
            Look("types", "Browse by type", "Documents, photos, videos, PDFs and more, with counts"), Look("search", "Search first", "A big search box, and where you left off"),
        )
    }
}

@Composable
internal fun Home(m: Model, touch: Touch) {
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { m.upload(it) }
    val (o, page) = m.overview to m.front
    val (day, years) = m.memories
    // Another look starts at its top.
    val at = key(page.look) { rememberLazyGridState() }
    LazyVerticalGrid(
        GridCells.Adaptive(132.dp), Modifier.fillMaxSize(), at, contentPadding = room, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        fun wide(key: String, look: @Composable LazyGridItemScope.() -> Unit) = item(key, { GridItemSpan(maxLineSpan) }, content = look)
        wide("kinds") {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(listOf("recent" to R.drawable.ic_recent, "places" to R.drawable.ic_place, "people" to R.drawable.ic_people, "videos" to R.drawable.ic_video, "music" to R.drawable.ic_audio, "documents" to R.drawable.ic_document, "vault" to R.drawable.ic_lock, "offline" to R.drawable.ic_offline, "trash" to R.drawable.ic_restore, "storage" to R.drawable.ic_storage, "chats" to R.drawable.ic_chats, "spaces" to R.drawable.ic_space)) { (view, icon) ->
                    val to = Place(view)
                    AssistChip({ touch.go(to) }, { Text(to.title) }, leadingIcon = { Icon(painterResource(icon), null, Modifier.size(AssistChipDefaults.IconSize)) })
                }
            }
        }
        page.title?.let { wide("title") { Greeting(it, page.status, page.look == "search") } }
        page.parts.forEach { p ->
            when (p.kind) {
                "folders" -> if (p.folders.isNotEmpty()) {
                    heading(p.title)
                    items(p.folders, { "folder ${it.path}" }, contentType = { "folder" }) { FolderCard(it, touch) }
                }
                "memories" -> if (years.isNotEmpty()) {
                    heading(day)
                    wide("years") { LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) { items(years, { it.title }) { MemoryCard(it) { f -> if (f.kind == "photo") m.look(f, it.files) else touch.open(f) } } } }
                }
                "files" -> if (p.files.isNotEmpty()) {
                    heading(p.title)
                    items(p.files, { it.key }, contentType = { "tile" }) { Tile(it, touch) }
                }
                "types" -> {
                    heading(p.title)
                    items(p.types, { "type ${it.name}" }, contentType = { "type" }) { t -> TypeCard(t) { m.search(t.query) } }
                }
                "chips" -> wide("chips") { Offers(p.chips, m::search) }
                "search" -> wide("search") { SearchLook(p.big) { m.search("") } }
                "actions" -> wide("actions") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Action("Upload", painterResource(R.drawable.widget_upload), true) { pick.launch(arrayOf("*/*")) }
                        Action("Folder", rememberVectorPainter(Icons.Default.Add), open = m.asking != null) { m.asking = Asking.NewFolder("/") }
                        Action("Vault", rememberVectorPainter(Icons.Default.Lock)) { touch.go(Place("vault")) }
                        Action("Chats", painterResource(R.drawable.ic_chats)) { touch.go(Place("chats")) }
                    }
                }
                "storage" -> p.room?.let { r -> wide("storage") { RoomCard(r) { touch.go(Place("storage")) } } }
            }
        }
        if (page.look != "dashboard") wide("total") {
            Text("${size(o.bytes)} · ${count(o.files)}", Modifier.clickable(role = Role.Button) { touch.go(Place("storage")) }.padding(top = 8.dp, bottom = 8.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun Greeting(title: String, status: String?, middle: Boolean) = Column(Modifier.fillMaxWidth().padding(top = if (middle) 32.dp else 8.dp), horizontalAlignment = if (middle) Alignment.CenterHorizontally else Alignment.Start) {
    Text(title, style = MaterialTheme.typography.headlineMedium)
    if (status != null) Text(status, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun RowScope.Action(name: String, icon: Painter, main: Boolean = false, open: Boolean? = null, act: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val on = source.met()
    Card(act, Modifier.weight(1f).traced(on && !main, CardDefaults.shape), interactionSource = source, colors = CardDefaults.cardColors(if (main) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerHigh)) {
        Column(Modifier.fillMaxWidth().padding(4.dp, 14.dp), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
            Icon(icon, null, if (open != null) Modifier.size(24.dp).turns(on, open) else Modifier.size(24.dp))
            if (main) ProvideTextStyle(MaterialTheme.typography.labelLarge) { Roll(name, on) } else Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** How much there is and the largest kinds. The rest is one press away. */
@Composable
private fun RoomCard(r: Room, open: () -> Unit) = Card(open, colors = CardDefaults.cardColors(MaterialTheme.colorScheme.surfaceContainerHigh)) {
    Column(Modifier.padding(16.dp), Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${size(r.bytes)} · ${count(r.files)}", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val most = r.kinds.maxOfOrNull { it.bytes }?.coerceAtLeast(1) ?: 1
        r.kinds.take(3).forEach { PartBar(it, it.name, most, Modifier) }
    }
}

@Composable
private fun TypeCard(t: Front.Kind, open: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val on = source.met()
    Card(open, Modifier.lifts(on), interactionSource = source, colors = CardDefaults.cardColors(MaterialTheme.colorScheme.surfaceContainerHigh)) { TypeWords(t, on) }
}
@Composable
private fun TypeWords(t: Front.Kind, on: Boolean) {
    Column(Modifier.fillMaxWidth().padding(16.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) { Text(t.badge, Modifier.background(t.colour.copy(alpha = .16f), RoundedCornerShape(8.dp)).padding(8.dp, 9.dp), t.colour, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold); Relay(on) }
        Text(t.name, Modifier.padding(top = 10.dp), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
        Text(count(t.files), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
}

/** Looks like a search box, and opens the one on top: that has the suggestions and filters. */
@Composable
private fun SearchLook(big: Boolean, open: () -> Unit) = Surface(open, Modifier.fillMaxWidth(), shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
    Row(Modifier.padding(16.dp, if (big) 18.dp else 13.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Icon(Icons.Default.Search, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text("Search your files", color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Offers(all: List<Pair<String, String>>, look: (String) -> Unit) = FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
    all.forEach { (words, query) -> SuggestionChip({ look(query) }, { Text(words) }) }
}

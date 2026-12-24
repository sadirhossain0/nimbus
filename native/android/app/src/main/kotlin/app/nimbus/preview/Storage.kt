package app.nimbus.preview

import android.graphics.Color.parseColor
import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.util.Calendar

/** How the library is doing, what takes the room, and what could go. */
class Room(a: JSONObject) {
    /** In the words, "{}" is where the size goes. */
    class Line(a: JSONObject) {
        val id: String = a.getString("id")
        val title: String = a.getString("title")
        val about: String = a.getString("about")
        val tone: String = a.optString("tone")
        val open: String? = if (a.isNull("open")) null else a.getString("open")
        val bytes = a.optLong("bytes")
    }
    class Part(a: JSONObject, val name: String, val colour: Color?) {
        val files = a.getInt("files")
        val bytes = a.getLong("bytes")
        val path: String? = if (a.isNull("path")) null else a.getString("path")
    }
    val files = a.getInt("files")
    val bytes = a.getLong("bytes")
    val health = a.getJSONArray("health").map(::Line)
    val tips = a.getJSONArray("tips").map(::Line)
    val kinds = a.getJSONArray("kinds").map { Part(it, it.getString("name"), Color(parseColor(colours[it.getString("category")] ?: "#8a8f98"))) }
    val folders = a.getJSONArray("folders").map { Part(it, it.getString("name"), Color(parseColor(it.getString("colour")))) }
    /** Named "2026-12" here; the page writes them the way the phone does. */
    val months = a.getJSONArray("months").map { Part(it, it.getString("month"), null) }
    val largest = a.getJSONArray("largest").map(::item)

    private companion object {
        val colours = mapOf("photo" to "#2bb3c9", "video" to "#9a6bf2", "audio" to "#e45fa5", "document" to "#4b8df8", "archive" to "#f08a3c")
    }
}

@Composable
internal fun StoragePage(m: Model, room: Room, more: (Item) -> Unit) {
    val context = LocalContext.current
    fun said(words: String, bytes: Long) = words.replace("{}", Formatter.formatShortFileSize(context, bytes))
    fun open(what: String) = when (what) {
        "backups" -> { m.pages.add(Page.Camera); Unit }
        "versions" -> m.asking = Asking.DeleteVersions
        "videos" -> m.showBigVideos()
        else -> m.go(Place(what))
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item("total") {
            Column(Modifier.padding(16.dp, 8.dp)) {
                Text(size(room.bytes), style = MaterialTheme.typography.displaySmall)
                Text("${count(room.files)} on Telegram", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        heading("Health")
        items(room.health, { "health ${it.id}" }) { h ->
            val (icon, tint) = when (h.tone) {
                "ok" -> Icons.Default.CheckCircle to Color(0xFF2E9E5B); "busy" -> Icons.Default.Refresh to MaterialTheme.colorScheme.primary
                "warn" -> Icons.Default.Warning to Color(0xFFD08700); else -> Icons.Default.Warning to MaterialTheme.colorScheme.error
            }
            Row(h.title, h.about, rememberVectorPainter(icon), tint, h.open?.let { { open(it) } })
        }
        if (room.tips.isNotEmpty()) heading("Free up space")
        items(room.tips, { "tip ${it.id}" }) { t ->
            val icon = when (t.id) {
                "missing" -> rememberVectorPainter(Icons.Default.Warning); "duplicates" -> painterResource(R.drawable.ic_copy); "trash" -> rememberVectorPainter(Icons.Default.Delete)
                "versions" -> painterResource(R.drawable.ic_recent); else -> painterResource(R.drawable.ic_video)
            }
            Row(said(t.title, t.bytes), said(t.about, t.bytes), icon, MaterialTheme.colorScheme.onSurfaceVariant) { open(t.id) }
        }
        parts("By kind", room.kinds, m) { it.name }
        parts("Biggest folders", room.folders, m) { it.name }
        parts("Added each month", room.months, m) { p ->
            val (year, month) = p.name.split("-").map(String::toInt)
            val day = Calendar.getInstance().apply { clear(); set(year, month - 1, 1) }.timeInMillis
            DateUtils.formatDateTime(context, day, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_NO_MONTH_DAY or DateUtils.FORMAT_SHOW_YEAR)
        }
        if (room.largest.isNotEmpty()) heading("Largest files")
        items(room.largest, { it.key }) { f ->
            ListItem(
                { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable { m.open(f) },
                supportingContent = { Text(listOf(size(f.size), if (f.folder == "/") "Not in a folder" else f.folder.trim('/')).joinToString(" · "), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingContent = { Picture(f, Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)), small = true) },
                trailingContent = { IconButton({ more(f) }) { Icon(Icons.Default.MoreVert, "More for ${f.name}") } },
            )
        }
    }
}

private fun LazyListScope.heading(words: String) = item("heading $words") {
    Text(words, Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp), MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
}
/** A name, how much, and how that compares with the largest. */
@Composable
internal fun PartBar(p: Room.Part, name: String, most: Long, modifier: Modifier) = Column(modifier, Arrangement.spacedBy(8.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f, false), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(count(p.files), Modifier.padding(horizontal = 8.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.weight(1f))
        Text(size(p.bytes))
    }
    LinearProgressIndicator({ p.bytes.toFloat() / most }, Modifier.fillMaxWidth().height(8.dp).clip(CircleShape), color = p.colour ?: MaterialTheme.colorScheme.primary, drawStopIndicator = {})
}
private fun LazyListScope.parts(title: String, all: List<Room.Part>, m: Model, name: (Room.Part) -> String) {
    if (all.isEmpty()) return
    heading(title)
    val most = all.maxOf { it.bytes }.coerceAtLeast(1)
    items(all, { "$title ${it.path} ${it.name}" }) { p ->
        PartBar(p, name(p), most, (p.path?.let { to -> Modifier.clickable(role = Role.Button) { m.go(Place("folder", to)) } } ?: Modifier).padding(16.dp, 10.dp))
    }
}

@Composable
private fun Row(title: String, about: String, icon: Painter, tint: Color, act: (() -> Unit)?) = ListItem(
    { Text(title) }, if (act != null) Modifier.clickable(role = Role.Button, onClick = act) else Modifier,
    supportingContent = if (about.isEmpty()) null else ({ Text(about) }), leadingContent = { Icon(icon, null, tint = tint) },
)

/** Over the files that are stored twice. */
@Composable
internal fun CopiesBar(m: Model) {
    if (m.place.view != "duplicates" || m.listed?.place?.view != "duplicates" || m.listing.files.isEmpty()) return
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Deleting extra copies frees ${size(m.freed)}", Modifier.weight(1f).padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium)
            TextButton(m::chooseCopies) { Text("Choose extra copies") }
        }
    }
}

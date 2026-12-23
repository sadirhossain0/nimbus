package app.nimbus.preview

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

private const val MB = 1L shl 20
private val kinds = listOf("photo" to "Photos", "video" to "Videos", "audio" to "Audio", "document" to "Documents", "archive" to "Archives")
private val whens = listOf("Today", "This week", "This month", "Last month", "This year")
private val sizes = listOf(Triple("Under 10 MB", null, 10 * MB), Triple("Over 100 MB", 100 * MB, null), Triple("Over 1 GB", 1024 * MB, null))

/** What's picked in the filter sheet. Null is "any". Days are midnight in UTC, as Android's calendar gives them. */
data class Picks(val kind: String? = null, val day: String? = null, val days: Pair<Long, Long>? = null, val size: String? = null, val ext: String? = null, val tag: String? = null, val favorites: Boolean = false, val offline: Boolean = false) {
    val any get() = this != Picks()

    fun request(): JSONObject {
        fun list(x: String?) = JSONArray(listOfNotNull(x))
        fun day(d: Long) = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(d))
        val bytes = sizes.firstOrNull { it.first == size }
        return JSONObject().put("cats", list(kinds.firstOrNull { it.second == kind }?.first)).put("exts", list(ext)).put("tags", list(tag)).put("fav", favorites).put("offline", offline)
            .put("minSize", bytes?.second).put("maxSize", bytes?.third).put("when", day?.lowercase()).put("since", days?.first?.let(::day)).put("until", days?.second?.let(::day))
    }

    /** Words for each, and what's left without it. */
    fun parts(): List<Pair<String, Picks>> = listOfNotNull(
        kind?.let { it to copy(kind = null) }, day?.let { it to copy(day = null) }, days?.let { between(it) to copy(days = null) }, size?.let { it to copy(size = null) },
        ext?.let { ".$it" to copy(ext = null) }, tag?.let { "#$it" to copy(tag = null) }, if (favorites) "Favorites" to copy(favorites = false) else null, if (offline) "Available offline" to copy(offline = false) else null,
    )
}
private fun between(d: Pair<Long, Long>) = DateFormat.getDateInstance(DateFormat.MEDIUM).apply { timeZone = TimeZone.getTimeZone("UTC") }.let { "${it.format(Date(d.first))} – ${it.format(Date(d.second))}" }

/** A chip for each thing that's looked for; a tap takes it away. */
@Composable
fun Chips(m: Model) {
    val all = m.picks.parts().map { (words, left) -> words to { m.pick(left) } } + m.understood.map { (words, left) -> words to { m.search(left) } }
    if (all.isNotEmpty()) LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(all) { (words, act) ->
            InputChip(true, act, { Text(words) }, trailingIcon = { Icon(Icons.Default.Close, "Don't look for this", Modifier.size(InputChipDefaults.IconSize)) })
        }
    }
}

/** The files behind it follow every change. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun FilterSheet(m: Model, close: () -> Unit) {
    val p = m.picks
    var calendar by remember { mutableStateOf(false) }
    @Composable fun Group(name: String, all: List<String>, now: String?, more: @Composable () -> Unit = {}, act: (String?) -> Unit) {
        Text(name, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            all.forEach { FilterChip(it == now, { act(it.takeIf { it != now }) }, { Text(it) }) }
            more()
        }
    }
    ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).navigationBarsPadding().padding(bottom = 16.dp)) {
            Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Text("Filters", style = MaterialTheme.typography.titleLarge)
                TextButton({ m.pick(Picks()) }, enabled = p.any) { Text("Clear") }
            }
            Group("Kind", kinds.map { it.second }, p.kind) { m.pick(p.copy(kind = it)) }
            Group("Day", whens, p.day, { FilterChip(p.days != null, { if (p.days != null) m.pick(p.copy(days = null)) else calendar = true }, { Text(p.days?.let(::between) ?: "Between days…") }) }) { m.pick(p.copy(day = it, days = null)) }
            Group("Size", sizes.map { it.first }, p.size) { m.pick(p.copy(size = it)) }
            if (m.overview.exts.isNotEmpty()) Group("File type", m.overview.exts, p.ext) { m.pick(p.copy(ext = it)) }
            if (m.overview.tags.isNotEmpty()) Group("Tag", m.overview.tags.take(20), p.tag) { m.pick(p.copy(tag = it)) }
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Text("Favorites only", style = MaterialTheme.typography.titleSmall)
                Switch(p.favorites, { m.pick(p.copy(favorites = it)) })
            }
            Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Text("Available offline", style = MaterialTheme.typography.titleSmall)
                Switch(p.offline, { m.pick(p.copy(offline = it)) })
            }
        }
    }
    if (calendar) {
        val state = rememberDateRangePickerState()
        val (from, to) = state.selectedStartDateMillis to state.selectedEndDateMillis
        DatePickerDialog(
            { calendar = false }, { TextButton({ calendar = false; m.pick(p.copy(day = null, days = from!! to (to ?: from))) }, enabled = from != null) { Text("OK") } },
            dismissButton = { TextButton({ calendar = false }) { Text("Cancel") } },
        ) { DateRangePicker(state, Modifier.weight(1f)) }
    }
}

package app.nimbus.preview

import android.text.format.DateUtils
import android.webkit.MimeTypeMap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

data class Version(val key: String, val size: Long, val replaced: Long)
/** Everything there is to know about one file. */
data class Details(val file: Item, val uploaded: Long?, val taken: Long?, val trashed: Long?, val width: Int, val height: Int, val parts: Int, val missing: Int, val versions: List<Version>, val who: String? = null)

@Composable
private fun moment(ms: Long) = DateUtils.formatDateTime(LocalContext.current, ms, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR or DateUtils.FORMAT_SHOW_TIME)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DetailsSheet(d: Details, m: Model, close: () -> Unit, save: (Item) -> Unit) = ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    val f = d.file
    @Composable fun Row(name: String, words: String?) {
        if (words.isNullOrEmpty()) return
        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
            Text(name, Modifier.width(112.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            Text(words, style = MaterialTheme.typography.bodyMedium)
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).navigationBarsPadding().padding(bottom = 16.dp)) {
        Picture(f, Modifier.align(Alignment.CenterHorizontally).size(240.dp, 170.dp).clip(RoundedCornerShape(16.dp)))
        SelectionContainer(Modifier.align(Alignment.CenterHorizontally)) { Text(f.name, Modifier.padding(vertical = 16.dp), style = MaterialTheme.typography.titleLarge) }
        Row("Kind", MimeTypeMap.getSingleton().getExtensionFromMimeType(f.mime)?.let { "${it.uppercase()} file" } ?: f.mime)
        Row("Size", if (f.complete) size(f.size) else "Parts are missing")
        if (d.width > 0 && d.height > 0) Row("Dimensions", "${d.width} × ${d.height}")
        if (f.seconds > 0) Row("Length", DateUtils.formatElapsedTime(f.seconds.toLong()))
        Row("Folder", if (f.vault) "Private vault" else if (f.folder == "/") "My files" else f.folder.trim('/'))
        Row("Taken", d.taken?.let { moment(it) })
        Row("Uploaded", d.uploaded?.let { moment(it) })
        Row("In the trash since", d.trashed?.let { moment(it) })
        Row("People", d.who)
        Row("Tags", f.tags.joinToString(" ") { "#$it" })
        Row("Note", f.note)
        if (d.parts > 1) Row("Stored as", "${d.parts} parts" + if (d.missing > 0) ", ${d.missing} missing" else "")
        if (f.complete) CheckRow(f)
        if (d.versions.isNotEmpty()) {
            Text("Earlier versions", Modifier.padding(top = 20.dp, bottom = 4.dp), style = MaterialTheme.typography.titleMedium)
            Text("Kept when a file is replaced by one with the same name. The ten newest stay.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        d.versions.forEach { v ->
            val old = f.copy(key = v.key, size = v.size, complete = true)
            var menu by remember { mutableStateOf(false) }
            @Composable fun Do(words: String, act: () -> Unit) = DropdownMenuItem({ Text(words) }, { menu = false; close(); act() })
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Replaced ${moment(v.replaced)}", style = MaterialTheme.typography.bodyMedium)
                    Text(size(v.size), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
                Box {
                    IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "More for this version") }
                    DropdownMenu(menu, { menu = false }) {
                        Do("Open") { m.read(old) }
                        Do("Save a copy") { save(old) }
                        Do("Make it the current one") { m.makeCurrent(v) }
                        Do("Delete for good") { m.asking = Asking.DeleteVersion(v) }
                    }
                }
            }
        }
    }
}

package app.nimbus.preview

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** One file or folder in an archive. */
class Inside(val path: String, val name: String, val folder: Boolean, val size: Long, val files: Int, val locked: Boolean, val opens: String?)

sealed interface Sheet {
    class Pdf(private val from: PdfRenderer) : Sheet {
        private val one = Mutex()
        /** Width by height of each page. */
        val shapes = (0 until from.pageCount).map { i -> from.openPage(i).use { it.width.coerceAtLeast(1).toFloat() / it.height.coerceAtLeast(1) } }
        /** Only one page can be open at a time. Null once it's closed, or when it's too much for the phone. */
        suspend fun draw(i: Int, wide: Int): ImageBitmap? = withContext(Dispatchers.IO) {
            one.withLock {
                runCatching {
                    val b = Bitmap.createBitmap(wide, (wide / shapes[i]).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                    b.eraseColor(android.graphics.Color.WHITE)
                    from.openPage(i).use { it.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
                    b.asImageBitmap()
                }.getOrNull()
            }
        }
        suspend fun close() = withContext(Dispatchers.IO) { one.withLock { runCatching { from.close() } } }
    }
    class Text(val lines: List<String>) : Sheet
    class Photo(val picture: ImageBitmap) : Sheet
    class Archive(val folder: String, val count: Int, val locked: Boolean, val all: List<Inside>) : Sheet
}

/** Reading inside files: PDFs, text, and what's in ZIP and RAR archives. */
class Reader(private val m: Model) {
    /** One thing that's open. What's opened from an archive lies on top of it. */
    class Level(val op: String, val name: String, val file: Item?) {
        var sheet by mutableStateOf<Sheet?>(null)
        var part by mutableStateOf<Float?>(null)
    }
    val levels = mutableStateListOf<Level>()
    var chosen by mutableStateOf<Set<String>>(emptySet())
    private val passwords = mutableMapOf<String, String>()
    private var ops = 0

    /** Shows it here if this app can. False: another app has to. */
    fun open(f: Item): Boolean {
        if (!f.complete || f.opens !in listOf("pdf", "text", "archive")) return false
        push(f.name, f) { op ->
            when (f.opens) {
                "pdf" -> pdf(File((Engine.ask("open", "key" to f.key, "op" to op) as JSONObject).getString("path"))) ?: run { m.hand(f, After.Open); null }
                "text" -> text(Engine.ask("text", "key" to f.key, "op" to op))
                else -> archive(f, "", op)
            }
        }
        return true
    }

    /** [load] answers null if the person didn't give a password, or if it opens in another app. */
    private fun push(name: String, file: Item?, load: suspend (String) -> Sheet?) {
        val l = Level("read${++ops}", name, file)
        levels.add(l)
        m.later {
            val watch = launch {
                while (true) {
                    delay(250)
                    (runCatching { Engine.ask("progress", "op" to l.op) }.getOrNull() as? JSONObject)?.let { p ->
                        if (p.getLong("total") > 0) l.part = (p.getLong("done").toFloat() / p.getLong("total")).coerceAtMost(1f)
                    }
                }
            }
            var sheet: Sheet? = null
            m.guarded { sheet = load(l.op) }
            watch.cancel()
            if (sheet == null) levels.remove(l) else if (l in levels) l.sheet = sheet else (sheet as? Sheet.Pdf)?.close()
        }
    }

    private suspend fun pdf(f: File): Sheet.Pdf? = withContext(Dispatchers.IO) {
        val fd = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
        try {
            Sheet.Pdf(PdfRenderer(fd))
        } catch (e: SecurityException) {
            // It has a password, which this Android can't take.
            fd.close()
            null
        } catch (e: Exception) {
            // Also a page in the middle that can't be read.
            fd.close()
            throw Engine.Problem("This PDF is damaged, or of a kind this phone can't show.", "PDF", false)
        }
    }
    private suspend fun text(a: Any?) = withContext(Dispatchers.Default) {
        // In pieces that can be laid out one by one, also when there are no line ends.
        Sheet.Text((a as JSONObject).getString("text").lineSequence().flatMap { if (it.length > 2000) it.chunked(2000).asSequence() else sequenceOf(it) }.toList())
    }

    /** Back: out of a folder in an archive, then out of what's open. */
    fun back() {
        val l = levels.lastOrNull() ?: return
        val a = l.sheet as? Sheet.Archive
        if (l.file != null && a != null && a.folder.isNotEmpty()) return enter(l, a.folder.substringBeforeLast('/', ""))
        levels.remove(l)
        chosen = emptySet()
        drop(l)
    }
    fun close() { val all = levels.toList(); levels.clear(); chosen = emptySet(); all.forEach(::drop) }
    private fun drop(l: Level) = m.later {
        (l.sheet as? Sheet.Pdf)?.close()
        if (l.sheet == null) runCatching { Engine.ask("cancel", "op" to l.op) }
    }

    // ---- archives ----------------------------------------------------------------------------

    /** Asks the engine, and for a password when it needs one. Null: the person didn't give one. */
    private suspend fun unlocked(call: String, f: Item, vararg fields: Pair<String, Any?>): Any? {
        while (true) {
            try {
                return Engine.ask(call, "key" to f.key, "password" to passwords[f.key], *fields)
            } catch (e: Engine.Problem) {
                if (!e.code.startsWith("ARCHIVE_PASSWORD")) throw e
                val answer = CompletableDeferred<String?>()
                m.asking = Asking.Password(e.code.endsWith("WRONG")) { answer.complete(it) }
                passwords[f.key] = answer.await() ?: return null
            }
        }
    }
    private suspend fun archive(f: Item, folder: String, op: String): Sheet? {
        val a = unlocked("archive", f, "folder" to folder, "op" to op) as? JSONObject ?: return null
        val folders = a.getJSONArray("folders").map { Inside(it.getString("path"), it.getString("name"), true, it.getLong("bytes"), it.getInt("files"), false, null) }
        val files = a.getJSONArray("files").map { Inside(it.getString("path"), it.getString("name"), false, it.getLong("size"), 1, it.getBoolean("locked"), if (it.isNull("opens")) null else it.getString("opens")) }
        return Sheet.Archive(folder, if (folder.isEmpty()) a.getInt("count") else (folders + files).sumOf { it.files }, a.getBoolean("locked"), folders + files)
    }
    private fun enter(l: Level, folder: String) = m.later { m.guarded { archive(l.file!!, folder, l.op)?.let { l.sheet = it; chosen = emptySet() } } }
    fun open(l: Level, x: Inside) {
        val f = l.file ?: return
        if (x.folder) return enter(l, x.path)
        push(x.name, null) { op ->
            val at = File((unlocked("unpack", f, "paths" to JSONArray(listOf(x.path)), "op" to op) as? JSONObject ?: return@push null).getJSONArray("paths").getString(0))
            when (x.opens) {
                "pdf" -> pdf(at)
                "text" -> text(Engine.ask("text", "path" to at.path, "op" to op))
                "photo" -> Pictures.whole(at)?.let { Sheet.Photo(it) }
                else -> null
            } ?: run { m.ready = Triple(at, kind(x.name), After.Open); null }
        }
    }
    private fun kind(name: String) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    /** What's chosen; else everything, or the folder that's open. */
    fun wanted(a: Sheet.Archive): JSONArray? = if (chosen.isNotEmpty()) JSONArray(chosen.toList()) else if (a.folder.isEmpty()) null else JSONArray(listOf(a.folder))
    fun toNimbus(f: Item, paths: JSONArray?, folder: String) {
        close()
        m.transfer("Taking files out of ${f.name}") { t ->
            val n = unlocked("unpack", f, "paths" to paths, "folder" to folder, "op" to t.op) as? Int ?: return@transfer
            m.said = Said("${count(n)} put in Nimbus")
            m.reload()
        }
    }
    fun toPhone(f: Item, paths: JSONArray?, tree: Uri) {
        close()
        m.transfer("Taking files out of ${f.name}") { t ->
            val all = (unlocked("unpack", f, "paths" to paths, "op" to t.op) as? JSONObject ?: return@transfer).getJSONArray("paths").words().map(::File)
            withContext(Dispatchers.IO) {
                m.readable {
                    val folder = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
                    val to = m.app.contentResolver
                    for (x in all) {
                        val made = DocumentsContract.createDocument(to, folder, kind(x.name), x.name) ?: throw IOException()
                        (to.openOutputStream(made) ?: throw IOException()).use { o -> x.inputStream().use { it.copyTo(o) } }
                        x.delete()
                    }
                }
            }
            m.said = Said("${count(all.size)} saved")
        }
    }
}

// ---- on screen ---------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReadPage(m: Model, snack: SnackbarHostState, more: (Item) -> Unit) {
    val r = m.reader
    val l = r.levels.lastOrNull() ?: return
    BackHandler { r.back() }
    val a = l.sheet
    val title = (a as? Sheet.Archive)?.folder?.takeIf { it.isNotEmpty() }?.substringAfterLast('/') ?: l.name
    val about = when (a) {
        is Sheet.Pdf -> if (a.shapes.size == 1) "1 page" else "${a.shapes.size} pages"
        is Sheet.Archive -> count(a.count) + if (a.locked) ", with a password" else ""
        else -> null
    }
    var taking by remember { mutableStateOf<Pair<Item, JSONArray?>?>(null) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { to -> taking?.let { (f, paths) -> to?.let { r.toPhone(f, paths, it) } }; taking = null }
    Scaffold(
        topBar = {
            TopAppBar(
                {
                    Column {
                        Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                        about?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                },
                navigationIcon = { IconButton(r::back) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
                actions = { l.file?.let { f -> IconButton({ more(f) }) { Icon(Icons.Default.MoreVert, "More") } } },
            )
        },
        snackbarHost = { SnackbarHost(snack) },
        bottomBar = {
            if (a is Sheet.Archive && l.file != null && a.all.isNotEmpty()) Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
                val n = if (r.chosen.isEmpty()) "all" else "${r.chosen.size}"
                Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp, Alignment.End)) {
                    OutlinedButton({ taking = l.file to r.wanted(a); save.launch(null) }) { Text("Save $n") }
                    // Out of the vault nothing goes back unencrypted.
                    if (!l.file.vault) Button({ m.asking = Asking.Unpack(l.file, r.wanted(a)) }) { Text("Put $n in Nimbus") }
                }
            }
        },
    ) { inset ->
        Box(Modifier.fillMaxSize().padding(inset), Alignment.Center) {
            when (a) {
                null -> l.part.let { if (it == null) CircularProgressIndicator() else LinearProgressIndicator({ it }, Modifier.width(220.dp)) }
                is Sheet.Pdf -> key(a) { PdfPages(a) }
                is Sheet.Text -> SelectionContainer(Modifier.fillMaxSize()) {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp)) { items(a.lines) { Text(it, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium) } }
                }
                is Sheet.Photo -> Image(a.picture, l.name, Modifier.fillMaxSize(), contentScale = ContentScale.Inside)
                is Sheet.Archive -> if (a.all.isEmpty()) Text("There's nothing in here.") else LazyColumn(Modifier.fillMaxSize()) { items(a.all, key = { it.path }) { x -> Line(r, l, x) } }
            }
        }
    }
}

@Composable
private fun Line(r: Reader, l: Reader.Level, x: Inside) = Row(Modifier.fillMaxWidth().clickable { r.open(l, x) }.padding(start = 16.dp, end = 4.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
    val icon = if (x.folder) R.drawable.ic_folder else when (x.opens) { "photo" -> R.drawable.ic_photo; "video" -> R.drawable.ic_video; "audio" -> R.drawable.ic_audio; "pdf", "text" -> R.drawable.ic_document; else -> R.drawable.ic_file }
    Icon(painterResource(icon), null, tint = if (x.folder) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
    Column(Modifier.weight(1f).padding(vertical = 10.dp)) {
        Text(x.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(if (x.folder) count(x.files) else size(x.size), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
    if (x.locked) Icon(Icons.Default.Lock, "With a password", Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    Checkbox(x.path in r.chosen, { r.chosen = if (it) r.chosen + x.path else r.chosen - x.path }, Modifier.semantics { contentDescription = "Choose ${x.name}" })
}

/** The pages under each other. Two fingers, or two taps, bring them closer. */
@Composable
private fun PdfPages(d: Sheet.Pdf) = BoxWithConstraints(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
    var zoom by remember { mutableFloatStateOf(1f) }
    val (list, side) = rememberLazyListState() to rememberScrollState()
    val scope = rememberCoroutineScope()
    fun closer(to: Float, x: Float, y: Float) {
        val by = to.coerceIn(1f, 4f) / zoom
        if (by == 1f) return
        val (right, down) = (side.value + x) * (by - 1) to (list.firstVisibleItemScrollOffset + y) * (by - 1)
        zoom *= by
        // What was under the fingers stays there: once it's laid out at the new size.
        scope.launch { withFrameNanos {}; side.scrollBy(right); list.scrollBy(down) }
    }
    val room = maxWidth
    val wide = room.coerceAtMost(900.dp) * zoom
    val dots = with(LocalDensity.current) { wide.roundToPx() }.coerceIn(1, 2400)
    Box(
        Modifier.fillMaxSize()
            .pointerInput(d) {
                awaitEachGesture {
                    awaitFirstDown(false, PointerEventPass.Initial)
                    do {
                        val e = awaitPointerEvent(PointerEventPass.Initial)
                        if (e.changes.count { it.pressed } > 1) {
                            e.calculateCentroid().let { closer(zoom * e.calculateZoom(), it.x, it.y) }
                            e.changes.forEach { it.consume() }
                        }
                    } while (e.changes.any { it.pressed })
                }
            }
            .pointerInput(d) { detectTapGestures(onDoubleTap = { closer(if (zoom > 1f) 1f else 2.5f, it.x, it.y) }) }
            .horizontalScroll(side),
        Alignment.TopCenter,
    ) {
        LazyColumn(Modifier.width(wide.coerceAtLeast(room)).fillMaxHeight(), list, PaddingValues(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(d.shapes) { i, shape ->
                var picture by remember { mutableStateOf<ImageBitmap?>(null) }
                // While fingers move, the one that's there is stretched.
                LaunchedEffect(dots) { if (picture != null) delay(200); d.draw(i, dots)?.let { picture = it } }
                Box(Modifier.width(wide).aspectRatio(shape).background(Color.White).semantics { contentDescription = "Page ${i + 1}" }) {
                    picture?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
                }
            }
        }
    }
}

// ---- windows that ask ----------------------------------------------------------------------------

@Composable
fun PasswordDialog(a: Asking.Password, close: () -> Unit) {
    var text by remember(a) { mutableStateOf("") }
    AlertDialog(
        { close(); a.answer(null) }, title = { Text("This archive needs a password") },
        text = {
            OutlinedTextField(
                text, { text = it }, Modifier.fillMaxWidth(), label = { Text("Password") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), isError = a.wrong,
                supportingText = if (a.wrong) { { Text("That password isn't right. Try again.") } } else null,
            )
        },
        confirmButton = { TextButton({ close(); a.answer(text) }, enabled = text.isNotEmpty()) { Text("Open") } },
        dismissButton = { TextButton({ close(); a.answer(null) }) { Text("Cancel") } },
    )
}

@Composable
fun ZipDialog(files: List<Item>, m: Model, close: () -> Unit) {
    var name by remember { mutableStateOf(files.singleOrNull()?.let { it.name.substringBeforeLast('.') + ".zip" } ?: "Archive.zip") }
    var password by remember { mutableStateOf("") }
    val called = name.trim().let { if (it.endsWith(".zip", true)) it else "$it.zip" }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { to -> if (to != null) { close(); m.pack(files, called, password, to) } }
    AlertDialog(
        close, title = { Text("Make a ZIP") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text("Name") }, singleLine = true)
                OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), label = { Text("Password, if you want one") }, singleLine = true, visualTransformation = PasswordVisualTransformation())
                Text("Nobody can open it without the password, if you give it one.", style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton({ close(); m.pack(files, called, password, null) }, enabled = name.isNotBlank()) { Text("Put in Nimbus") } },
        dismissButton = { TextButton({ save.launch(called) }, enabled = name.isNotBlank()) { Text("Save on this phone") } },
    )
}

/** Reads the whole file again, and says if it's still what was stored. */
@Composable
fun CheckRow(f: Item) {
    var said by remember(f.key) { mutableStateOf("Reads all of it again, to see that nothing is damaged.") }
    var part by remember(f.key) { mutableStateOf<Float?>(null) }
    var on by remember(f.key) { mutableStateOf(false) }
    val op = "check ${f.key}"
    if (on) LaunchedEffect(f.key) {
        val watch = launch {
            while (true) {
                delay(250)
                (runCatching { Engine.ask("progress", "op" to op) }.getOrNull() as? JSONObject)?.let { if (it.getLong("total") > 0) part = (it.getLong("done").toFloat() / it.getLong("total")).coerceAtMost(1f) }
            }
        }
        said = try {
            val a = Engine.ask("check", "key" to f.key, "op" to op) as JSONObject
            if (a.isNull("same")) "All of it can be read. No checksum was kept to compare it with." else if (a.getBoolean("same")) "It's intact: exactly what was stored." else "It's damaged: not what was stored. Upload the original again."
        } catch (e: Engine.Problem) { e.message!! }
        watch.cancel()
        on = false
        part = null
    }
    // The engine reads on by itself, so it has to be told.
    if (on) DisposableEffect(f.key) { onDispose { if (on) Thread { runCatching { Engine.now("cancel", "op" to op) } }.start() } }
    Column(Modifier.fillMaxWidth().padding(top = 12.dp), Arrangement.spacedBy(6.dp)) {
        if (!on) OutlinedButton({ on = true }) { Text("Check this file") }
        else part.let { if (it == null) LinearProgressIndicator(Modifier.fillMaxWidth()) else LinearProgressIndicator({ it }, Modifier.fillMaxWidth()) }
        Text(said, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

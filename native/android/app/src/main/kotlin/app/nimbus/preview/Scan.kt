package app.nimbus.preview

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import app.nimbus.core.Engine
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private val looks = listOf("color" to "Color", "gray" to "Grayscale", "bw" to "Black & white", "photo" to "As photographed")
private val all = listOf(Offset(0f, 0f), Offset(1f, 0f), Offset(1f, 1f), Offset(0f, 1f))
private fun points(a: JSONArray) = (0 until a.length()).map { i -> a.getJSONArray(i).let { Offset(it.getDouble(0).toFloat(), it.getDouble(1).toFloat()) } }
private fun parts(all: List<Offset>) = JSONArray(all.map { JSONArray(listOf(it.x.toDouble(), it.y.toDouble())) })

/** One photo of a page, and the finished page once it's made. */
class Paper(a: JSONObject) {
    val id: String = a.getString("id")
    val photo = File(a.getString("photo"))
    var corners by mutableStateOf(points(a.getJSONArray("corners")))
    var look by mutableStateOf(a.getString("look"))
    var made: JSONObject? = null
}

/** Paper to one PDF: photos of pages, whose edges are checked by the person. The engine does the drawing. */
class Scanner(private val m: Model) {
    var open by mutableStateOf(false); private set
    val pages = mutableStateListOf<Paper>()
    /** Photos still to be checked. */
    val queue = mutableStateListOf<Paper>()
    var now by mutableStateOf<Paper?>(null); private set
    /** The page's place, when it was there already. */
    var editing by mutableStateOf<Int?>(null); private set
    var name by mutableStateOf("")
    /** What it's doing. */
    var busy by mutableStateOf<String?>(null); private set
    var saving by mutableStateOf<String?>(null); private set
    var leaving by mutableStateOf(false)
    private var folder = "/"
    /** Goes up when it closes: answers that come later are for nobody. */
    private var turn = 0
    private var ops = 0

    fun start(folder: String) { forget(); this.folder = folder; open = true }
    /** Nothing of the last scan stays. */
    fun forget() {
        turn++
        pages.clear(); queue.clear()
        now = null; editing = null; name = ""; busy = null; saving = null; leaving = false; open = false
    }
    fun close() {
        forget()
        m.later { runCatching { Engine.ask("scanClose") } }
    }
    /** This photo isn't used; a page that was opened again stays as it was. */
    fun back() {
        if (busy != null) return
        if (now != null) { now = null; editing = null; next() } else if (pages.isEmpty()) close() else leaving = true
    }
    private fun next() { if (now == null) now = queue.removeFirstOrNull() }
    fun change(i: Int) { now = pages[i]; editing = i }

    private fun doing(words: String, work: suspend () -> Unit) {
        if (busy != null) return
        val mine = turn
        busy = words
        m.later {
            m.guarded(work)
            if (mine == turn) { busy = null; saving = null; next() }
        }
    }

    /** Null, on the made-up account: a made-up page. */
    fun add(from: List<Uri?>, own: File? = null) {
        val mine = turn
        if (from.isNotEmpty()) doing("Opening…") {
            for (uri in from) m.guarded {
                val a = try {
                    val fd = uri?.let { withContext(Dispatchers.IO) { runCatching { m.outside.open(it) }.getOrNull() } ?: throw Engine.Problem("", "SCAN_PICTURE", false) }
                    Engine.ask("scanAdd", "fd" to fd)
                } catch (e: Engine.Problem) {
                    if (e.code != "SCAN_PICTURE" || uri == null) throw e
                    // Android knows more kinds, like HEIC, and photos that are still online.
                    val copy = withContext(Dispatchers.IO) { m.outside.drawn(uri) } ?: throw Engine.Problem("That photo can't be opened.", e.code, false)
                    try { Engine.ask("scanAdd", "path" to copy.path) } finally { copy.delete() }
                } as JSONObject
                if (mine != turn) return@guarded
                if (name.isEmpty()) name = a.getString("name")
                queue.add(Paper(a))
            }
            own?.delete()
        } else own?.delete()
    }
    fun turn() {
        val p = now ?: return
        doing("Turning…") {
            val a = Engine.ask("scanTurn", "id" to p.id, "corners" to parts(p.corners)) as JSONObject
            if (now === p) now = Paper(a).also { it.look = p.look }
        }
    }
    /** The engine says where the corner may go. */
    fun put(p: Paper, i: Int, to: Offset) {
        p.corners = points(Engine.now("scanCorner", "corners" to parts(p.corners), "at" to i, "to" to JSONArray(listOf(to.x.toDouble(), to.y.toDouble()))) as JSONArray)
    }
    fun keep() {
        val p = now ?: return
        doing("Making the page…") {
            val a = Engine.ask("scanPage", "id" to p.id, "corners" to parts(p.corners), "look" to p.look) as JSONObject
            if (now !== p) return@doing
            p.made = a
            // The next ones look the same, until another look is picked.
            queue.forEach { it.look = p.look }
            val i = editing
            // Put in anew, so that its picture is too.
            if (i == null) pages.add(p) else { pages.removeAt(i); pages.add(i, p) }
            now = null; editing = null
        }
    }
    fun save() {
        val op = "scan${++ops}"
        val mine = turn
        doing("Saving…") {
            saving = op
            Engine.ask("scanSave", "pages" to JSONArray(pages.mapNotNull { it.made }), "name" to name, "folder" to folder, "op" to op)
            if (mine != turn) return@doing
            close()
            m.said = Said("The scan is saved")
            m.reload()
        }
    }
    fun stop() { saving?.let { op -> m.later { runCatching { Engine.ask("cancel", "op" to op) } } } }
}

@Composable
private fun picture(file: File, most: Int): ImageBitmap? = produceState<ImageBitmap?>(null, file.path) { value = Pictures.whole(file, most) }.value

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScanPage(m: Model) {
    val s = m.scanner
    val app = LocalContext.current.applicationContext
    BackHandler { s.back() }
    // Where the camera puts its photo. Only the camera app is let in, and only while it's open.
    var shot by remember { mutableStateOf<File?>(null) }
    fun where(f: File): Uri = FileProvider.getUriForFile(app, "${app.packageName}.files", f)
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        shot?.let { if (taken) s.add(listOf(where(it)), it) else it.delete() }
        shot = null
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { s.add(it) }
    val take = {
        val f = File(app.cacheDir, "open/scan-${System.currentTimeMillis()}.jpg").also { it.parentFile?.mkdirs() }
        shot = f
        try { camera.launch(where(f)) } catch (e: android.content.ActivityNotFoundException) { shot = null; m.trouble = Trouble("There's no camera app on this device.", "CAMERA") }
    }
    val choose = { if (m.demo) s.add(listOf(null)) else pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    val p = s.now
    val title = when { p == null -> "Scan a document"; s.editing != null -> "Edit page"; s.queue.isNotEmpty() -> "Check the edges (${s.queue.size + 1} to go)"; else -> "Check the edges" }
    Scaffold(topBar = {
        TopAppBar(
            { Text(title, style = MaterialTheme.typography.titleLarge) },
            navigationIcon = { IconButton(s::back, enabled = s.busy == null) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
            actions = {
                if (s.busy == null && p != null) Button(s::keep, Modifier.padding(horizontal = 8.dp)) { Text("Done") }
                else if (s.busy == null && s.pages.isNotEmpty()) Button(s::save, Modifier.padding(horizontal = 8.dp)) { Text("Save") }
            },
        )
    }) { inset ->
        Box(Modifier.padding(inset).consumeWindowInsets(inset).imePadding().fillMaxSize(), Alignment.Center) {
            val busy = s.busy
            if (busy != null) Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
                CircularProgressIndicator()
                Text(busy)
                if (s.saving != null) TextButton(s::stop) { Text("Cancel") }
            } else if (p != null) key(p) { Edges(s, p) } else if (s.pages.isEmpty()) Column(Modifier.padding(32.dp).widthIn(max = 420.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
                Icon(painterResource(R.drawable.ic_scan), null, Modifier.size(64.dp), MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    "Take a photo of each page. The edges are found and straightened, and the pages become one PDF. It all happens on this device.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
                )
                Button(take, Modifier.padding(top = 8.dp)) { Text("Take a photo") }
                TextButton(choose) { Text("Choose photos") }
            } else Pages(s, take, choose)
        }
    }
    if (s.leaving) AlertDialog(
        { s.leaving = false }, { TextButton(s::close) { Text("Leave") } }, dismissButton = { TextButton({ s.leaving = false }) { Text("Cancel") } },
        title = { Text("Leave the scanner?") }, text = { Text("The pages you scanned haven't been saved.") },
    )
}

/** The photo with its four corners, and what the page should look like. */
@Composable
private fun Edges(s: Scanner, p: Paper) = Column(horizontalAlignment = Alignment.CenterHorizontally) {
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(24.dp), Alignment.Center) {
        val photo = picture(p.photo, 1400)
        if (photo == null) CircularProgressIndicator() else {
            val shape = photo.width.toFloat() / photo.height
            val wide = minOf(maxWidth, maxHeight * shape)
            val reach = with(LocalDensity.current) { 48.dp.toPx() }
            var held by remember { mutableIntStateOf(-1) }
            Box(Modifier.size(wide, wide / shape)) {
                Image(photo, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
                Canvas(Modifier.fillMaxSize().pointerInput(p) {
                    var at = Offset.Zero
                    detectDragGestures(
                        onDragStart = { from ->
                            fun place(i: Int) = p.corners[i].let { Offset(it.x * size.width, it.y * size.height) }
                            held = (0..3).minBy { (place(it) - from).getDistance() }
                            if ((place(held) - from).getDistance() > reach) held = -1 else at = place(held)
                        },
                        onDragEnd = { held = -1 }, onDragCancel = { held = -1 },
                    ) { e, d ->
                        e.consume(); at += d
                        if (held >= 0) s.put(p, held, Offset(at.x / size.width, at.y / size.height))
                    }
                }.semantics { contentDescription = "The page's corners" }) {
                    val at = p.corners.map { Offset(it.x * size.width, it.y * size.height) }
                    val page = Path().apply { moveTo(at[0].x, at[0].y); at.drop(1).forEach { lineTo(it.x, it.y) }; close() }
                    clipPath(page, ClipOp.Difference) { drawRect(Color.Black.copy(alpha = .5f)) }
                    drawPath(page, Color(0xFF5B9DFF), style = Stroke(2.dp.toPx()))
                    at.forEachIndexed { i, c ->
                        // Larger while it's moved, so it shows around the finger.
                        val r = (if (i == held) 20 else 11).dp.toPx()
                        if (i != held) drawCircle(Color.White, r, c)
                        drawCircle(Color(0xFF2F6FE0), r, c, style = Stroke(3.dp.toPx()))
                    }
                }
            }
        }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        looks.forEach { (id, words) -> FilterChip(p.look == id, { p.look = id }, { Text(words) }) }
    }
    Row(Modifier.navigationBarsPadding().padding(8.dp), Arrangement.spacedBy(8.dp)) {
        TextButton(s::turn) { Icon(painterResource(R.drawable.ic_turn), null); Spacer(Modifier.width(8.dp)); Text("Turn") }
        TextButton({ p.corners = all }) { Icon(painterResource(R.drawable.ic_full), null); Spacer(Modifier.width(8.dp)); Text("Whole photo") }
    }
}

@Composable
private fun Pages(s: Scanner, take: () -> Unit, choose: () -> Unit) = Column(Modifier.fillMaxSize()) {
    LazyVerticalGrid(GridCells.Adaptive(140.dp), Modifier.weight(1f), contentPadding = PaddingValues(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        itemsIndexed(s.pages) { i, p ->
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Surface({ s.change(i) }, Modifier.fillMaxWidth().height(180.dp).semantics { contentDescription = "Change page ${i + 1}" }, shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
                    p.made?.let { picture(File(it.getString("path")), 600) }?.let { Image(it, null, Modifier.fillMaxSize().padding(8.dp)) }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton({ s.pages.add(i - 1, s.pages.removeAt(i)) }, Modifier.size(40.dp), enabled = i > 0) { Icon(Icons.AutoMirrored.Default.KeyboardArrowLeft, "Move page ${i + 1} earlier") }
                    Text("${i + 1}")
                    IconButton({ s.pages.add(i + 1, s.pages.removeAt(i)) }, Modifier.size(40.dp), enabled = i < s.pages.lastIndex) { Icon(Icons.AutoMirrored.Default.KeyboardArrowRight, "Move page ${i + 1} later") }
                    IconButton({ s.pages.removeAt(i) }, Modifier.size(40.dp)) { Icon(Icons.Default.Close, "Remove page ${i + 1}") }
                }
            }
        }
    }
    Column(Modifier.navigationBarsPadding().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(s.name, { s.name = it }, Modifier.fillMaxWidth(), label = { Text("Name") }, singleLine = true)
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
            FilledTonalButton(take) { Text("Take a photo") }
            TextButton(choose) { Text("Choose photos") }
        }
    }
}

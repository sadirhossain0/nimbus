package app.nimbus.preview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nimbus.core.Engine
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import org.json.JSONObject

private val ratios = listOf("Free" to 0.0, "Original" to -1.0, "Square" to 1.0, "4:3" to 4 / 3.0, "3:4" to 0.75, "16:9" to 16 / 9.0)
private val whole = Rect(0f, 0f, 1f, 1f)
private fun parts(r: Rect) = JSONObject().put("x", r.left.toDouble()).put("y", r.top.toDouble()).put("w", r.width.toDouble()).put("h", r.height.toDouble())

/** Crop, turn, straighten, light, contrast and colour. The engine draws it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Editor(f: Item, m: Model) {
    var turn by remember { mutableIntStateOf(f.turn) }
    var straighten by remember { mutableFloatStateOf(0f) }
    var light by remember { mutableFloatStateOf(0f) }
    var contrast by remember { mutableFloatStateOf(0f) }
    var colour by remember { mutableFloatStateOf(0f) }
    var part by remember { mutableStateOf(whole) }
    var ratio by remember { mutableDoubleStateOf(0.0) }
    var cropping by remember { mutableStateOf(true) }
    var drawn by remember { mutableStateOf<ImageBitmap?>(null) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val close = { if (!saving) m.editing = null }
    val changed = turn != f.turn || part != whole || straighten != 0f || light != 0f || contrast != 0f || colour != 0f
    /** Everything but the crop, which is only a frame over it. */
    fun look() = JSONObject().put("turn", turn).put("straighten", straighten.toDouble()).put("light", light.toDouble()).put("contrast", contrast.toDouble()).put("colour", colour.toDouble())
    BackHandler { close() }
    // While one is being drawn, only the last change waits, so it never falls behind.
    LaunchedEffect(f.key) {
        snapshotFlow { look().toString() }.conflate().collect { edit ->
            val file = m.preview(f, JSONObject(edit))
            if (file == null) m.editing = null else Pictures.whole(file)?.let { drawn = it }
        }
    }
    val shape = drawn?.let { it.width.toDouble() / it.height } ?: 1.0
    fun crop(from: Rect?, grip: String, dx: Float, dy: Float, shape: Double) {
        val keep = if (ratio < 0) shape else ratio.takeIf { it > 0 }
        val c = Engine.now("crop", "shape" to shape, "ratio" to keep, "from" to from?.let(::parts), "grip" to grip, "dx" to dx.toDouble(), "dy" to dy.toDouble()) as JSONObject
        fun n(k: String) = c.getDouble(k).toFloat()
        part = Rect(Offset(n("x"), n("y")), Size(n("w"), n("h"))).let { if (it.width > .9999f && it.height > .9999f) whole else it }
    }
    Scaffold(
        topBar = {
            TopAppBar(
                { Text("Edit") }, navigationIcon = { IconButton(close, enabled = !saving) { Icon(Icons.Default.Close, "Cancel") } },
                actions = {
                    TextButton({ turn = f.turn; straighten = 0f; light = 0f; contrast = 0f; colour = 0f; ratio = 0.0; part = whole }, enabled = changed && !saving) { Text("Reset") }
                    Button({ saving = true; scope.launch { m.saveEdit(f, look().put("crop", parts(part))); saving = false } }, Modifier.padding(horizontal = 8.dp), enabled = changed && !saving && drawn != null) { Text(if (saving) "Saving…" else "Save") }
                },
            )
        },
    ) { inset ->
        Column(Modifier.padding(inset).fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(24.dp), Alignment.Center) {
                val picture = drawn
                if (picture == null) CircularProgressIndicator() else {
                    val wide = minOf(maxWidth, maxHeight * shape.toFloat())
                    val now by rememberUpdatedState(part)
                    val move by rememberUpdatedState { from: Rect, grip: String, d: Offset -> crop(from, grip, d.x, d.y, shape) }
                    val reach = with(LocalDensity.current) { 32.dp.toPx() }
                    Box(Modifier.size(wide, wide / shape.toFloat())) {
                        Image(picture, f.name, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
                        if (cropping) Canvas(
                            // Wider than the photo, so a corner at its edge can be caught from outside.
                            Modifier.fillMaxSize().pointerInput(saving) {
                                if (saving) return@pointerInput
                                var from = whole; var grip: String? = null; var gone = Offset.Zero
                                detectDragGestures(onDragStart = { p ->
                                    from = now; gone = Offset.Zero
                                    val r = Rect(from.left * size.width, from.top * size.height, from.right * size.width, from.bottom * size.height)
                                    val near = listOf(r.topLeft to "topLeft", r.topRight to "topRight", r.bottomLeft to "bottomLeft", r.bottomRight to "bottomRight").minBy { (it.first - p).getDistance() }
                                    grip = if ((near.first - p).getDistance() < reach) near.second else if (r.contains(p)) "inside" else null
                                }) { e, d ->
                                    e.consume(); gone += d
                                    grip?.let { move(from, it, Offset(gone.x / size.width, gone.y / size.height)) }
                                }
                            }.semantics { contentDescription = "Crop" },
                        ) {
                            val r = Rect(part.left * size.width, part.top * size.height, part.right * size.width, part.bottom * size.height)
                            clipRect(r.left, r.top, r.right, r.bottom, ClipOp.Difference) { drawRect(Color.Black.copy(alpha = .6f)) }
                            for (i in 1..2) {
                                drawLine(Color.White.copy(alpha = .45f), Offset(r.left + r.width * i / 3, r.top), Offset(r.left + r.width * i / 3, r.bottom), 1.dp.toPx())
                                drawLine(Color.White.copy(alpha = .45f), Offset(r.left, r.top + r.height * i / 3), Offset(r.right, r.top + r.height * i / 3), 1.dp.toPx())
                            }
                            drawRect(Color.White, r.topLeft, r.size, style = Stroke(1.5.dp.toPx()))
                            val (long, thick) = 22.dp.toPx() to 4.dp.toPx()
                            for ((c, sx, sy) in listOf(Triple(r.topLeft, 1, 1), Triple(r.topRight, -1, 1), Triple(r.bottomLeft, 1, -1), Triple(r.bottomRight, -1, -1))) {
                                drawLine(Color.White, c - Offset(sx * thick / 2, 0f), c + Offset(sx * long, 0f), thick)
                                drawLine(Color.White, c - Offset(0f, sy * thick / 2), c + Offset(0f, sy * long), thick)
                            }
                        }
                    }
                }
            }
            Column(Modifier.widthIn(max = 520.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
                @Composable fun Line(words: String, value: Float, most: Float, set: (Float) -> Unit) = Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(words, Modifier.width(80.dp), style = MaterialTheme.typography.bodyMedium)
                    Slider(value, { set(if (most == 45f) Math.round(it * 2) / 2f else Math.round(it).toFloat()) }, Modifier.weight(1f).semantics { contentDescription = words }, enabled = !saving, valueRange = -most..most)
                    Text(if (most == 45f) "%.1f°".format(value) else "%.0f".format(value + 0f), Modifier.width(52.dp), textAlign = TextAlign.End, style = MaterialTheme.typography.bodyMedium)
                }
                // Both are as high as the higher one, so the photo doesn't jump.
                Box(Modifier.height(150.dp), Alignment.Center) {
                    if (cropping) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                            IconButton({
                                turn = (turn + 270) % 360
                                if (part != whole || ratio != 0.0) crop(null, "inside", 0f, 0f, 1 / shape)
                            }, enabled = !saving) { Icon(painterResource(R.drawable.ic_turn), "Turn left", Modifier.scale(-1f, 1f)) }
                            ratios.forEach { (words, r) -> FilterChip(ratio == r, { ratio = r; crop(null, "inside", 0f, 0f, shape) }, { Text(words) }, enabled = !saving) }
                        }
                        Line("Straighten", straighten, 45f) { straighten = it }
                    } else Column {
                        Line("Light", light, 100f) { light = it }
                        Line("Contrast", contrast, 100f) { contrast = it }
                        Line("Colour", colour, 100f) { colour = it }
                    }
                }
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    SegmentedButton(cropping, { cropping = true }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("Crop") }
                    SegmentedButton(!cropping, { cropping = false }, SegmentedButtonDefaults.itemShape(1, 2)) { Text("Adjust") }
                }
                Text("The photo as it is now stays under Details → Earlier versions.", Modifier.padding(vertical = 8.dp), MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

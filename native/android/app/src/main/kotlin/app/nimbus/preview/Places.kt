package app.nimbus.preview

import android.graphics.PointF
import android.text.format.Formatter
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.nimbus.core.Engine
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.offline.OfflineManager

/** Photos taken near each other: either `bounds` to go closer to, or the `keys` of what to open. */
class Pin(a: JSONObject) {
    val at = LatLng(a.getDouble("lat"), a.getDouble("lon"))
    val count = a.getInt("count")
    val cover = item(a.getJSONObject("cover"))
    val bounds = a.optJSONArray("bounds")?.let(::bounds)
    val keys: JSONArray = a.getJSONArray("keys")
}
private fun bounds(a: JSONArray) = LatLngBounds.from(a.getDouble(2), a.getDouble(3), a.getDouble(0), a.getDouble(1))

/** What the map shows, and reading older photos for where they were taken. */
class Atlas(private val m: Model) {
    var pins by mutableStateOf<List<Pin>>(emptyList()); private set
    var count by mutableIntStateOf(0); private set
    var waiting by mutableIntStateOf(0); private set
    var bytes by mutableLongStateOf(0L); private set
    /** All of the photos, for the first look. */
    var all by mutableStateOf<LatLngBounds?>(null); private set
    var asked by mutableStateOf(false); private set
    /** The name to stop it by, and how far it is. */
    var finding by mutableStateOf<String?>(null); private set
    var far by mutableStateOf(""); private set
    private var stopped = false
    private var turn = 0
    private var ops = 0
    private var zoom = 1

    fun near(zoom: Int) { if (zoom != this.zoom) { this.zoom = zoom; load() } }
    fun load() {
        val mine = ++turn
        m.later { m.guarded {
            val a = Engine.ask("places", "zoom" to zoom) as JSONObject
            if (mine != turn) return@guarded
            val found = a.getJSONArray("pins")
            pins = List(found.length()) { Pin(found.getJSONObject(it)) }
            all = a.optJSONArray("bounds")?.let(::bounds)
            count = a.getInt("count"); waiting = a.getInt("waiting"); bytes = a.getLong("bytes")
            asked = true
            // Many of them: the person is asked first.
            if (waiting in 1..40 && finding == null && !stopped) find()
        } }
    }

    fun find() {
        if (finding != null) return
        val op = "map${++ops}"
        finding = op; far = "Finding places in your photos…"
        m.later {
            val watch = launch {
                var i = 0
                while (true) {
                    delay(400)
                    (runCatching { Engine.ask("progress", "op" to op) }.getOrNull() as? JSONObject)?.let { p ->
                        if (p.getLong("total") > 0 && finding == op) far = "Finding places in your photos… ${p.getLong("done")} of ${p.getLong("total")}"
                    }
                    // Those found so far, now and then.
                    if (++i % 12 == 0) load()
                }
            }
            val fine = m.guarded { Engine.ask("findPlaces", "op" to op) }
            watch.cancel()
            if (finding != op) return@later
            finding = null
            // Not over and over by itself.
            if (!fine) stopped = true
            load()
        }
    }
    fun stop() { stopped = true; cancel() }
    private fun cancel() { finding?.let { op -> m.later { runCatching { Engine.ask("cancel", "op" to op) } } } }
    /** Another screen: reading photos stops. */
    fun leave() { turn++; cancel(); finding = null; stopped = false }
    /** Nothing of the last account stays. */
    fun forget() { leave(); pins = emptyList(); count = 0; waiting = 0; all = null; asked = false; zoom = 1 }

    fun open(p: Pin) = m.later { m.guarded {
        val a = Engine.ask("look", "keys" to p.keys) as JSONArray
        val files = List(a.length()) { item(a.getJSONObject(it)) }
        files.firstOrNull()?.let { m.look(it, files) }
    } }
}

/** Photos on a map by where they were taken: OpenFreeMap's, drawn by MapLibre. */
@Composable
fun PlacesPage(m: Model) {
    val a = m.atlas
    val context = LocalContext.current
    DisposableEffect(Unit) { onDispose { a.leave() } }
    LaunchedEffect(m.listed) { a.load() }
    if (a.asked && a.count == 0 && a.waiting == 0 && a.finding == null) {
        Message(painterResource(R.drawable.ic_place), "No photos with a location yet", "Photos taken with location turned on (most phones do this) show up here.")
        return
    }
    Column(Modifier.fillMaxSize()) {
        AnimatedVisibility(a.waiting > 0 || a.finding != null) {
            Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    val busy = a.finding != null
                    Text(
                        if (busy) a.far else "${a.waiting} older photo${if (a.waiting == 1) "" else "s"} may have a location. Finding it reads the start of each one (about ${Formatter.formatShortFileSize(context, a.bytes)}).",
                        Modifier.weight(1f).padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium,
                    )
                    TextButton({ if (busy) a.stop() else a.find() }) { Text(if (busy) "Stop" else "Find places") }
                }
            }
        }
        TheMap(a, Modifier.weight(1f).fillMaxWidth())
        Text(
            "Map from OpenFreeMap, which sees the area you look at, never your photos.", Modifier.padding(16.dp, 8.dp),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun TheMap(a: Atlas, modifier: Modifier) {
    val context = LocalContext.current
    val dark = MaterialTheme.colorScheme.surface.luminance() < .5f
    var map by remember { mutableStateOf<MapLibreMap?>(null) }
    var drawn by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var fitted by remember { mutableStateOf(false) }
    /** Moves with the map, so the pins do too. */
    var moved by remember { mutableIntStateOf(0) }
    val edge = with(LocalDensity.current) { 64.dp.roundToPx() }

    val view = remember {
        MapLibre.getInstance(context)
        // Nothing about what was looked at stays on the phone.
        OfflineManager.getInstance(context).setMaximumAmbientCacheSize(0, object : OfflineManager.FileSourceCallback {
            override fun onSuccess() {}
            override fun onError(message: String) {}
        })
        // Drawn together with the rest of the screen: else the pins would trail behind it.
        MapView(context, MapLibreMapOptions.createFromAttributes(context).textureMode(true).rotateGesturesEnabled(false).tiltGesturesEnabled(false).logoEnabled(false).maxZoomPreference(18.0)).apply {
            onCreate(null); onStart(); onResume()
            addOnDidFailLoadingMapListener { if (!drawn) failed = true }
            getMapAsync { got ->
                got.addOnCameraMoveListener { moved++ }
                got.addOnCameraIdleListener { moved++; if (fitted) a.near(got.cameraPosition.zoom.roundToInt()) }
                map = got
            }
        }
    }
    DisposableEffect(Unit) { onDispose { view.onPause(); view.onStop(); view.onDestroy() } }
    LaunchedEffect(map, dark, failed) {
        if (!failed) map?.setStyle(Style.Builder().fromUri("https://tiles.openfreemap.org/styles/${if (dark) "dark" else "positron"}")) { drawn = true }
    }
    LaunchedEffect(drawn, a.all) {
        val (got, all) = (map ?: return@LaunchedEffect) to (a.all ?: return@LaunchedEffect)
        if (drawn && !fitted) { fitted = true; got.moveCamera(close(got, all, edge, 12.0)); a.near(got.cameraPosition.zoom.roundToInt()); moved++ }
    }
    Box(modifier.clipToBounds()) {
        AndroidView({ view }, Modifier.fillMaxSize())
        val got = map
        if (failed) Surface(Modifier.fillMaxSize()) {
            Message(painterResource(R.drawable.ic_place), "The map needs internet", null) { Button({ failed = false }) { Text("Try again") } }
        } else if (got == null || !drawn) Surface(Modifier.fillMaxSize()) { Box(contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        else if (fitted) a.pins.forEach { p ->
            key(p.cover.key, p.count) {
                val words = if (p.count == 1) p.cover.name else "${p.count} photos"
                Box(Modifier.offset {
                    moved
                    val to: PointF = got.projection.toScreenLocation(p.at)
                    IntOffset(to.x.roundToInt() - 32.dp.roundToPx(), to.y.roundToInt() - 32.dp.roundToPx())
                }.size(64.dp)) {
                    val shape = RoundedCornerShape(16.dp)
                    Picture(p.cover, Modifier.padding(2.dp).fillMaxSize().shadow(4.dp, shape).clip(shape).background(MaterialTheme.colorScheme.surfaceVariant).border(3.dp, Color.White, shape)
                        .clickable(role = Role.Button) { p.bounds?.let { got.animateCamera(close(got, it, edge, 17.0)) } ?: a.open(p) }.semantics { contentDescription = words })
                    if (p.count > 1) Text(
                        if (p.count > 999) "999+" else "${p.count}", Modifier.align(Alignment.TopEnd).background(MaterialTheme.colorScheme.primary, CircleShape).padding(horizontal = 7.dp, vertical = 1.dp),
                        color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
        }
    }
}

/** So that all of it is on screen, but no nearer than this. One place has no size to fit. */
private fun close(map: MapLibreMap, all: LatLngBounds, edge: Int, most: Double) =
    map.getCameraForLatLngBounds(all, intArrayOf(edge, edge, edge, edge))?.takeIf { it.zoom < most }?.let(CameraUpdateFactory::newCameraPosition) ?: CameraUpdateFactory.newLatLngZoom(all.center, most)

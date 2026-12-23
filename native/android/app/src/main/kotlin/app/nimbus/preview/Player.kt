package app.nimbus.preview

import android.app.Activity
import android.app.Application
import android.content.pm.ActivityInfo
import android.view.SurfaceView
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.delay

/** Where it is, and a bar to pull to somewhere else. */
@Composable
private fun Where(d: Deck, colour: Color, colours: SliderColors = SliderDefaults.colors()) {
    var pulled by remember(d) { mutableStateOf<Float?>(null) }
    val long = d.long.toFloat().coerceAtLeast(1f)
    Column {
        Slider(
            (pulled ?: d.at.toFloat()).coerceIn(0f, long), { pulled = it }, Modifier.fillMaxWidth().semantics { contentDescription = "Position" },
            onValueChangeFinished = { pulled?.let { d.jump(it.toDouble()) }; pulled = null }, valueRange = 0f..long, enabled = d.long > 0, colors = colours,
        )
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            Text(clock(pulled?.toDouble() ?: d.at), color = colour, style = MaterialTheme.typography.labelMedium)
            Text(clock(d.long), color = colour, style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun Speed(now: Float, colour: Color, act: (Float) -> Unit) = Box {
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }, Modifier.semantics { contentDescription = "Speed" }, colors = ButtonDefaults.textButtonColors(contentColor = colour)) { Text(speedWords(now)) }
    DropdownMenu(open, { open = false }) { speeds.forEach { r -> Pick(speedWords(r), r == now) { open = false; act(r) } } }
}
@Composable
private fun Pick(words: String, on: Boolean, act: () -> Unit) = DropdownMenuItem({ Text(words, maxLines = 1, overflow = TextOverflow.Ellipsis) }, act, leadingIcon = { if (on) Icon(Icons.Default.Check, "Chosen") else Spacer(Modifier.size(24.dp)) })

@Composable
private fun Press(words: String, icon: Painter, colour: Color, size: Int = 48, enabled: Boolean = true, act: () -> Unit) =
    IconButton(act, Modifier.size(size.dp), enabled, IconButtonDefaults.iconButtonColors(contentColor = colour, disabledContentColor = colour.copy(alpha = .35f))) { Icon(icon, words, Modifier.size((size * .58f).dp)) }
@Composable
private fun play(on: Boolean): Painter = if (on) painterResource(R.drawable.ic_pause) else rememberVectorPainter(Icons.Default.PlayArrow)

// ---- films -------------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FilmPage(m: Model, tiny: Boolean, more: (Item) -> Unit) {
    val (v, white) = m.films to Color.White
    val d = v.deck ?: return
    val now = v.now ?: return
    val view = LocalView.current
    val app = LocalContext.current.applicationContext as Application
    val screen = view.context as? Activity
    var bars by remember { mutableStateOf(true) }
    /** Counts touches: each keeps the bars for three more seconds. */
    var used by remember { mutableIntStateOf(0) }
    var wide by remember { mutableStateOf(false) }
    var titles by remember { mutableStateOf(false) }
    /** Which way a double tap went, for a moment. */
    var skipped by remember { mutableIntStateOf(0) }
    val own = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let { m.subtitles(app, it) } }
    BackHandler { v.close() }
    DisposableEffect(Unit) {
        val bar = screen?.window?.let { WindowCompat.getInsetsController(it, view) }
        bar?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bar?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { bar?.show(WindowInsetsCompat.Type.systemBars()); screen?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    }
    DisposableEffect(d.on) { view.keepScreenOn = d.on; onDispose { view.keepScreenOn = false } }
    LaunchedEffect(wide) { screen?.requestedOrientation = if (wide) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    LaunchedEffect(bars, used, d.on, d.filling, titles, d.trouble) { if (bars && d.on && !d.filling && !titles && d.trouble == null) { delay(3000); bars = false } }
    LaunchedEffect(v.from) { if (v.from != null) { delay(7000); v.from = null } }
    LaunchedEffect(skipped) { if (skipped != 0) { delay(600); skipped = 0 } }

    Box(
        Modifier.fillMaxSize().background(Color.Black).pointerInput(d) {
            detectTapGestures(onTap = { bars = !bars; used++ }, onDoubleTap = { p ->
                val by = when { p.x < size.width * .4f -> -10; p.x > size.width * .6f -> 10; else -> 0 }
                // Paused, the bars stay: a still picture alone doesn't say why.
                if (by == 0) { d.toggle(); bars = true; used++ } else { d.jump(d.at + by); skipped = by }
            })
        },
        Alignment.Center,
    ) {
        AndroidView(::SurfaceView, Modifier.aspectRatio(d.shape.coerceIn(.2f, 5f)), onRelease = { d.player.clearVideoSurfaceView(it) }) { d.player.setVideoSurfaceView(it) }
        val shown = bars && !tiny
        val said = v.lines.filter { d.at >= it.from && d.at < it.to }.joinToString("\n") { it.text }
        if (said != "") Text(
            said, Modifier.align(Alignment.BottomCenter).padding(horizontal = 24.dp).padding(bottom = if (shown) 130.dp else if (tiny) 4.dp else 28.dp).background(Color.Black.copy(alpha = .6f), RoundedCornerShape(6.dp)).padding(horizontal = 10.dp, vertical = 4.dp),
            white, if (tiny) 10.sp else 20.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center, lineHeight = if (tiny) 12.sp else 26.sp,
        )
        if (skipped != 0) Text(if (skipped > 0) "+10 s" else "−10 s", Modifier.align(if (skipped > 0) Alignment.CenterEnd else Alignment.CenterStart).padding(36.dp).background(Color.Black.copy(alpha = .6f), RoundedCornerShape(20.dp)).padding(14.dp, 8.dp), white)
        if (d.filling && d.trouble == null && !shown) CircularProgressIndicator(color = white)
        if (tiny) return@Box

        AnimatedVisibility(shown, Modifier.matchParentSize(), enter = fadeIn(), exit = fadeOut()) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = .35f))) {
                TopAppBar(
                    {
                        Column {
                            Text(now.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                            if (v.list.size > 1) Text("${v.at + 1} of ${v.list.size}", style = MaterialTheme.typography.bodySmall)
                        }
                    },
                    navigationIcon = { IconButton(v::close) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
                    actions = { IconButton({ d.player.pause(); more(now) }) { Icon(Icons.Default.MoreVert, "More") } },
                    windowInsets = WindowInsets.displayCutout,
                    colors = TopAppBarDefaults.topAppBarColors(Color.Transparent, titleContentColor = white, navigationIconContentColor = white, actionIconContentColor = white),
                )
                Row(Modifier.align(Alignment.Center), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    if (d.trouble == null) {
                        if (v.list.size > 1) Press("Previous video", painterResource(R.drawable.ic_previous), white, enabled = v.at > 0) { used++; v.move(-1) }
                        Press("Back 10 seconds", painterResource(R.drawable.ic_back10), white, 56) { used++; d.jump(d.at - 10) }
                        Box(Modifier.size(76.dp), Alignment.Center) { if (d.filling) CircularProgressIndicator(color = white) else Press(if (d.on) "Pause" else "Play", play(d.on), white, 76) { used++; d.toggle() } }
                        Press("On 10 seconds", painterResource(R.drawable.ic_forward), white, 56) { used++; d.jump(d.at + 10) }
                        if (v.list.size > 1) Press("Next video", painterResource(R.drawable.ic_next), white, enabled = v.at + 1 < v.list.size) { used++; v.move(1) }
                    }
                }
                Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = .7f)))).windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)).padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Where(d, white, SliderDefaults.colors(thumbColor = white, activeTrackColor = white, inactiveTrackColor = white.copy(alpha = .3f)))
                    Row(Modifier.fillMaxWidth(), Arrangement.End, Alignment.CenterVertically) {
                        if (d.silent) Text("This phone can't play this video's sound.", Modifier.weight(1f), white, style = MaterialTheme.typography.bodySmall)
                        Speed(v.speed, white) { used++; v.fast(it) }
                        Box {
                            Press("Subtitles", painterResource(R.drawable.ic_subtitles), white) { titles = true }
                            DropdownMenu(titles, { titles = false }) {
                                Pick("Off", v.using == "") { titles = false; v.use("") }
                                v.known.forEach { (key, name) -> Pick(name, v.using == key) { titles = false; v.use(key) } }
                                HorizontalDivider()
                                Pick("From this phone…", v.using == "file") { titles = false; own.launch(arrayOf("*/*")) }
                            }
                        }
                        Press("Full screen", painterResource(R.drawable.ic_full), white) { used++; wide = !wide }
                    }
                }
            }
        }
        v.from?.let {
            Row(Modifier.align(Alignment.TopCenter).padding(top = 76.dp).background(Color(0xFF2B2B2B), RoundedCornerShape(8.dp)).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Continuing from ${clock(it)}", color = white, style = MaterialTheme.typography.bodyMedium)
                TextButton({ v.from = null; d.jump(0.0) }, colors = ButtonDefaults.textButtonColors(contentColor = Color(0xFF9CC8FF))) { Text("Start over") }
            }
        }
        d.trouble?.let { why ->
            Column(Modifier.padding(32.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
                Text(why, color = white, textAlign = TextAlign.Center)
                Button({ v.show() }) { Text("Try again") }
                OutlinedButton({ v.close(); m.hand(now, After.Open) }, colors = ButtonDefaults.outlinedButtonColors(contentColor = white)) { Text("Open in another app") }
            }
        }
    }
}

// ---- music -------------------------------------------------------------------------------------

@Composable
private fun Art(f: Item, size: Modifier) {
    val picture by smallPicture(f)
    Box(size.clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.secondaryContainer), Alignment.Center) {
        picture?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
            ?: Icon(painterResource(R.drawable.ic_audio), null, Modifier.fillMaxSize(.45f), MaterialTheme.colorScheme.onSecondaryContainer)
    }
}

/** Over the tabs, while there's music. */
@Composable
fun MusicBar(m: Model, last: Boolean) {
    val v = m.music
    AnimatedVisibility(v.deck != null) {
        val d = v.deck ?: return@AnimatedVisibility
        val now = v.now ?: return@AnimatedVisibility
        Surface({ v.whole = true }, color = MaterialTheme.colorScheme.surfaceContainerHigh) {
            Column(if (last) Modifier.navigationBarsPadding() else Modifier) {
                // Moves all the time: nothing to read out each time.
                LinearProgressIndicator({ if (d.long > 0) (d.at / d.long).toFloat() else 0f }, Modifier.fillMaxWidth().height(2.dp).clearAndSetSemantics {}, drawStopIndicator = {}, gapSize = 0.dp)
                Row(Modifier.padding(start = 12.dp, end = 4.dp).height(60.dp), verticalAlignment = Alignment.CenterVertically) {
                    Art(now, Modifier.size(44.dp))
                    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                        Text(now.name.substringBeforeLast('.'), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
                        Text(d.trouble ?: now.folder.trim('/').ifEmpty { "Files" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Press(if (d.on) "Pause" else "Play", play(d.on), LocalContentColor.current) { d.toggle() }
                    Press("Next song", painterResource(R.drawable.ic_next), LocalContentColor.current) { v.step("next") }
                    Press("Stop", rememberVectorPainter(Icons.Default.Close), LocalContentColor.current) { v.stop() }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NowPlaying(m: Model) {
    val v = m.music
    val d = v.deck ?: return
    val now = v.now ?: return
    ModalBottomSheet({ v.whole = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        val (plain, on) = LocalContentColor.current to MaterialTheme.colorScheme.primary
        Column(Modifier.padding(horizontal = 24.dp).navigationBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
            Art(now, Modifier.size(180.dp))
            Text(now.name.substringBeforeLast('.'), Modifier.padding(top = 16.dp), maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            Text(d.trouble ?: now.folder.trim('/').ifEmpty { "Files" }, Modifier.padding(bottom = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Where(d, MaterialTheme.colorScheme.onSurfaceVariant)
            Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.SpaceEvenly, Alignment.CenterVertically) {
                Press(if (v.shuffle) "Shuffle is on" else "Shuffle is off", painterResource(R.drawable.ic_shuffle), if (v.shuffle) on else plain) { v.shuffle = !v.shuffle }
                Press("Previous song", painterResource(R.drawable.ic_previous), plain, 56) { v.step("back") }
                FilledIconButton(d::toggle, Modifier.size(68.dp)) { if (d.filling && d.trouble == null) CircularProgressIndicator(Modifier.size(28.dp), LocalContentColor.current) else Icon(play(d.on), if (d.on) "Pause" else "Play", Modifier.size(34.dp)) }
                Press("Next song", painterResource(R.drawable.ic_next), plain, 56) { v.step("next") }
                Press(when (v.repeat) { "all" -> "Repeats all"; "one" -> "Repeats this one"; else -> "Repeat is off" }, painterResource(if (v.repeat == "one") R.drawable.ic_repeat_one else R.drawable.ic_repeat), if (v.repeat == "off") plain else on) {
                    v.repeat = when (v.repeat) { "off" -> "all"; "all" -> "one"; else -> "off" }
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Text("Queue", style = MaterialTheme.typography.titleSmall)
                Speed(v.speed, on, v::fast)
            }
            LazyColumn(Modifier.weight(1f, false).fillMaxWidth(), rememberLazyListState(v.at)) {
                itemsIndexed(v.list, { _, f -> f.key }) { i, f ->
                    Row(Modifier.fillMaxWidth().clickable { v.play(i) }.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(f.name.substringBeforeLast('.'), Modifier.weight(1f), if (i == v.at) on else plain, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (i == v.at) FontWeight.SemiBold else null)
                        if (f.seconds > 0) Text(clock(f.seconds.toDouble()), Modifier.padding(start = 12.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

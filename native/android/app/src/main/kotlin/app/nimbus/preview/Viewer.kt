package app.nimbus.preview

import android.app.Activity
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.*
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** One photo at a time, over everything: swipe to the next, pinch or double-tap to look closer. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Viewer(m: Model, photos: List<Item>, first: Int, snack: SnackbarHostState, more: (Item) -> Unit) {
    val pager = rememberPagerState(first) { photos.size }
    var bars by remember { mutableStateOf(true) }
    var close by remember { mutableStateOf(false) }
    var slides by remember { mutableStateOf(false) }
    val full = remember { mutableStateMapOf<String, Boolean>() }
    // It comes out of its place among the others, and goes back into the place of the one that's shown by then.
    val scope = rememberCoroutineScope()
    val start = remember { Spots.of(photos[first].key) }
    var spot by remember { mutableStateOf(start) }
    val part = remember { Animatable(if (start == null) .999f else 0f) }
    var flying by remember { mutableStateOf(start != null) }
    var leaving by remember { mutableStateOf(false) }
    /** How far it was pulled down, or up. */
    val pull = remember { Animatable(0f) }
    var high by remember { mutableIntStateOf(1) }
    fun gone() = (kotlin.math.abs(pull.value) / high).coerceIn(0f, 1f)
    val now = photos[pager.currentPage.coerceAtMost(photos.lastIndex)]
    val small by smallPicture(now)
    LaunchedEffect(Unit) {
        if (start != null) Spots.away = now.key
        part.animateTo(1f, Flies)
        flying = false
    }
    LaunchedEffect(now.key) { if (!leaving) Spots.away = now.key }
    DisposableEffect(Unit) { onDispose { Spots.away = null } }
    fun leave() {
        if (leaving) return
        leaving = true
        scope.launch {
            spot = Spots.of(now.key)
            flying = spot != null && small != null
            Spots.away = if (flying) now.key else null
            part.animateTo(0f, if (flying) Flies else tween(160))
            m.viewing = null
        }
    }
    BackHandler { if (slides) slides = false else leave() }
    val view = LocalView.current
    // A slideshow has the whole screen, and it stays on.
    DisposableEffect(slides) {
        val bar = (view.context as? Activity)?.window?.let { WindowCompat.getInsetsController(it, view) }
        // What it was then: by the end it's off already.
        val on = slides
        if (on) {
            bars = false
            view.keepScreenOn = true
            bar?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bar?.hide(WindowInsetsCompat.Type.systemBars())
        }
        onDispose { if (on) { view.keepScreenOn = false; bar?.show(WindowInsetsCompat.Type.systemBars()); bars = true } }
    }
    LaunchedEffect(slides) {
        while (slides && photos.size > 1) {
            delay(4000)
            // Until then the one before stays, however long it takes.
            snapshotFlow { photos.getOrNull(pager.currentPage)?.let { it.key in full } != false }.first { it }
            pager.animateScrollToPage((pager.currentPage + 1) % photos.size, animationSpec = tween(700))
        }
    }
    Box(Modifier.fillMaxSize().onSizeChanged { high = it.height.coerceAtLeast(1) }.drawBehind { drawRect(Color.Black, alpha = part.value.coerceIn(0f, 1f) * (1 - gone())) }.pointerInput(Unit) {
        awaitEachGesture {
            // A touch ends the slideshow, and does nothing else.
            awaitFirstDown(false, PointerEventPass.Initial).let { if (slides) { it.consume(); slides = false } }
        }
    }) {
        val pulls = Modifier.draggable(
            rememberDraggableState { scope.launch { pull.snapTo(pull.value + it) } }, Orientation.Vertical, enabled = !close && !slides && !leaving,
            onDragStopped = { speed -> if (kotlin.math.abs(pull.value) > high / 7f || kotlin.math.abs(speed) > 1800) leave() else scope.launch { pull.animateTo(0f, spring(stiffness = Spring.StiffnessMediumLow)) } },
        )
        HorizontalPager(pager, Modifier.fillMaxSize().then(pulls).graphicsLayer {
            alpha = if (flying && small != null) 0f else if (leaving) part.value else 1f
            translationY = pull.value
            scaleX = 1 - gone() * .3f; scaleY = scaleX
        }, key = { photos[it].key }, pageSpacing = 16.dp, userScrollEnabled = !close) { i ->
            Photo(m, photos[i], here = pager.currentPage == i, { bars = !bars }, { full[photos[i].key] = true }) { close = it }
        }
        val picture = small
        val place = spot
        if (flying && picture != null && place != null) Flying(picture, place, { all ->
            val r = fitting(IntSize(picture.width, picture.height), all)
            val k = 1 - gone() * .3f
            Rect(Offset(all.width / 2 + (r.left - all.width / 2) * k, all.height / 2 + (r.top - all.height / 2) * k + pull.value), r.size * k)
        }) { part.value }
        val still = !flying && !leaving && pull.value == 0f
        AnimatedVisibility(bars && still, enter = fadeIn(), exit = fadeOut()) {
            TopAppBar(
                { Text(now.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium) },
                navigationIcon = { IconButton({ leave() }) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
                actions = {
                    if (!now.chat) IconButton({ m.favorite(listOf(now)) }) { if (now.favorite) Icon(Icons.Default.Star, "Remove from favorites") else Icon(painterResource(R.drawable.ic_star_border), "Add to favorites") }
                    if (photos.size > 1) IconButton({ slides = true }) { Icon(Icons.Default.PlayArrow, "Slideshow") }
                    IconButton({ more(now) }, enabled = m.turning == 0) { Icon(Icons.Default.MoreVert, "More") }
                },
                colors = TopAppBarDefaults.topAppBarColors(Color.Black.copy(alpha = .5f), titleContentColor = Color.White, navigationIconContentColor = Color.White, actionIconContentColor = Color.White),
            )
        }
        Column(Modifier.align(Alignment.BottomCenter)) {
            SnackbarHost(snack)
            AnimatedVisibility(bars && still, enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.fillMaxWidth().background(Color.Black.copy(alpha = .5f)).navigationBarsPadding(), Arrangement.SpaceEvenly) {
                    @Composable fun Act(words: String, icon: Painter, act: () -> Unit) = Column(
                        Modifier.weight(1f).clickable(role = Role.Button, onClick = act).padding(vertical = 10.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
                    ) {
                        Icon(icon, null, tint = Color.White)
                        Text(words, color = Color.White, style = MaterialTheme.typography.labelMedium)
                    }
                    if (!now.vault) Act("Share", rememberVectorPainter(Icons.Default.Share)) { m.hand(now, After.Share) }
                    if (!now.vault && !now.chat) Act("Edit", rememberVectorPainter(Icons.Default.Edit)) { m.editing = now }
                    if (now.chat) Act("Copy to Nimbus", painterResource(R.drawable.ic_copy)) { m.asking = Asking.Take(listOf(now)) }
                    else Act("Turn", painterResource(R.drawable.ic_turn)) { m.turn(now) }
                    if (!now.chat) Act("Delete", rememberVectorPainter(Icons.Default.Delete)) { m.trash(listOf(now)) }
                }
            }
        }
    }
}

@Composable
private fun Photo(m: Model, f: Item, here: Boolean, tap: () -> Unit, there: () -> Unit, closer: (Boolean) -> Unit) {
    // The small one at once, the whole one as soon as it's there.
    val small by smallPicture(remember(f.key) { f })
    val whole by produceState<Any?>(null, f.key) { value = m.picture(f)?.let { Pictures.whole(it) } ?: false; there() }
    var scale by remember { mutableFloatStateOf(1f) }
    var move by remember { mutableStateOf(Offset.Zero) }
    LaunchedEffect(here, f.turn) { if (!here) { scale = 1f; move = Offset.Zero } }
    LaunchedEffect(scale > 1f, here) { if (here) closer(scale > 1f) }
    Box(
        Modifier.fillMaxSize()
            .pointerInput(f.key) {
                detectTapGestures(onTap = { tap() }, onDoubleTap = { at ->
                    if (scale > 1f) { scale = 1f; move = Offset.Zero } else { scale = 2.5f; move = (Offset(size.width / 2f, size.height / 2f) - at) * 1.5f }
                })
            }
            .pointerInput(f.key) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val e = awaitPointerEvent()
                        // One finger on a photo that isn't zoomed belongs to the pager.
                        if (scale > 1f || e.changes.count { it.pressed } > 1) {
                            val to = (scale * e.calculateZoom()).coerceIn(1f, 6f)
                            val most = Offset(size.width * (to - 1) / 2, size.height * (to - 1) / 2)
                            val next = move * (to / scale) + e.calculatePan()
                            move = Offset(next.x.coerceIn(-most.x, most.x), next.y.coerceIn(-most.y, most.y))
                            scale = to
                            e.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    } while (e.changes.any { it.pressed })
                }
            },
        Alignment.Center,
    ) {
        val ready = whole as? androidx.compose.ui.graphics.ImageBitmap
        val picture = ready ?: small
        // The small one is turned already.
        val turn = if (ready != null) f.turn else 0
        picture?.let {
            Image(it, f.name, Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = move.x; translationY = move.y }.turned(turn), contentScale = ContentScale.Fit)
        }
        when (whole) {
            null -> CircularProgressIndicator(color = Color.White)
            false -> Text("This photo couldn't be loaded.", Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(24.dp), Color.White)
        }
    }
}

/** Laid out turned, so it fits the screen either way. */
private fun Modifier.turned(by: Int) = layout { what, c ->
    val p = what.measure(if (by % 180 == 0) c else Constraints.fixed(c.maxHeight, c.maxWidth))
    layout(c.maxWidth, c.maxHeight) { p.placeWithLayer((c.maxWidth - p.width) / 2, (c.maxHeight - p.height) / 2) { rotationZ = by.toFloat() } }
}

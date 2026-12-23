package app.nimbus.preview

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** One photo at a time, over everything: swipe to the next, pinch or double-tap to look closer. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Viewer(m: Model, photos: List<Item>, first: Int, more: (Item) -> Unit) {
    val pager = rememberPagerState(first) { photos.size }
    var bars by remember { mutableStateOf(true) }
    var close by remember { mutableStateOf(false) }
    BackHandler { m.viewing = null }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        HorizontalPager(pager, Modifier.fillMaxSize(), key = { photos[it].key }, pageSpacing = 16.dp, userScrollEnabled = !close) { i ->
            Photo(m, photos[i], here = pager.currentPage == i, { bars = !bars }) { close = it }
        }
        val now = photos[pager.currentPage]
        AnimatedVisibility(bars, enter = fadeIn(), exit = fadeOut()) {
            TopAppBar(
                { Text(now.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium) },
                navigationIcon = { IconButton({ m.viewing = null }) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
                actions = {
                    IconButton({ m.hand(now, After.Share) }) { Icon(Icons.Default.Share, "Share") }
                    IconButton({ more(now) }) { Icon(Icons.Default.MoreVert, "More") }
                },
                colors = TopAppBarDefaults.topAppBarColors(Color.Black.copy(alpha = .5f), titleContentColor = Color.White, navigationIconContentColor = Color.White, actionIconContentColor = Color.White),
            )
        }
    }
}

@Composable
private fun Photo(m: Model, f: Item, here: Boolean, tap: () -> Unit, closer: (Boolean) -> Unit) {
    // The small one at once, the whole one as soon as it's there.
    val small by smallPicture(f)
    val whole by produceState<Any?>(null, f.key) { value = m.picture(f)?.let { Pictures.whole(it) } ?: false }
    var scale by remember { mutableFloatStateOf(1f) }
    var move by remember { mutableStateOf(Offset.Zero) }
    LaunchedEffect(here) { if (!here) { scale = 1f; move = Offset.Zero } }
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
        val picture = whole as? androidx.compose.ui.graphics.ImageBitmap ?: small
        picture?.let {
            Image(it, f.name, Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = move.x; translationY = move.y }, contentScale = ContentScale.Fit)
        }
        when (whole) {
            null -> CircularProgressIndicator(color = Color.White)
            false -> Text("This photo couldn't be loaded.", Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(24.dp), Color.White)
        }
    }
}

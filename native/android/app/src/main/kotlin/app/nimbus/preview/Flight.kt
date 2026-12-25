package app.nimbus.preview

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.layout.*
import androidx.compose.ui.unit.*
import kotlin.math.max
import kotlin.math.min

/** Where the files' pictures are on screen: a photo grows out of its own, and goes back into it. */
object Spots {
    private val all = HashMap<String, MutableList<LayoutCoordinates>>()
    /** The one that's in the air: it isn't in its place meanwhile. */
    var away by mutableStateOf<String?>(null)
    /** Where the screen was touched last: the same photo can be there twice. */
    var touched = Offset.Unspecified

    fun of(key: String): Rect? = all[key].orEmpty().filter { it.isAttached }.map { it.boundsInWindow() to it.size }
        // One that's mostly scrolled away is no place to go to.
        .filter { (r, s) -> r.width > s.width * .6f && r.height > s.height * .6f }.map { it.first }.let { l -> l.firstOrNull { touched in it } ?: l.firstOrNull() }
    fun place(key: String, at: LayoutCoordinates) { all.getOrPut(key) { mutableListOf() }.add(at) }
    fun gone(key: String, at: LayoutCoordinates?) { all[key]?.let { it.remove(at); if (it.isEmpty()) all.remove(key) } }
}
private operator fun Rect.contains(p: Offset) = p.isSpecified && contains(p)

/** This is where that file's picture is. */
fun Modifier.spot(key: String) = composed {
    val at = remember(key) { arrayOfNulls<LayoutCoordinates>(1) }
    DisposableEffect(key) { onDispose { Spots.gone(key, at[0]) } }
    onPlaced { if (at[0] !== it) { Spots.gone(key, at[0]); at[0] = it; Spots.place(key, it) } }.graphicsLayer { alpha = if (Spots.away == key) 0f else 1f }
}

val Flies = tween<Float>(340, easing = CubicBezierEasing(.2f, .8f, .2f, 1f))

/** All of a picture this size, as large as it fits in here. */
fun fitting(picture: IntSize, inside: Size): Rect {
    val k = min(inside.width / picture.width, inside.height / picture.height)
    return Rect(Offset((inside.width - picture.width * k) / 2, (inside.height - picture.height * k) / 2), Size(picture.width * k, picture.height * k))
}

/** The picture on its way between its place among the others and the whole screen. What doesn't fit its shape is cut off, less and less. */
@Composable
fun Flying(picture: ImageBitmap, from: Rect, to: (Size) -> Rect, part: () -> Float) = Canvas(Modifier.fillMaxSize()) {
    val r = lerp(from, to(size), part())
    val round = 12.dp.toPx() * (1 - part()).coerceIn(0f, 1f)
    val k = max(r.width / picture.width, r.height / picture.height)
    val (w, h) = picture.width * k to picture.height * k
    clipPath(Path().apply { addRoundRect(RoundRect(r, CornerRadius(round))) }) {
        drawImage(
            picture, dstOffset = IntOffset((r.center.x - w / 2).toInt(), (r.center.y - h / 2).toInt()), dstSize = IntSize(w.toInt() + 1, h.toInt() + 1), filterQuality = FilterQuality.Medium,
        )
    }
}

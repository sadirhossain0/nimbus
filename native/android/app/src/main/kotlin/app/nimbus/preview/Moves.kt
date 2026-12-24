package app.nimbus.preview

import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Small answers to a finger, a mouse or a keyboard. With animations off in Android's settings they're all there at once.
// What moves is read while drawing: nothing is laid out or composed again for it.

private val Out = CubicBezierEasing(.3f, .7f, .2f, 1f)

/** A finger is on it, a mouse over it, or the keyboard at it. */
@Composable
fun InteractionSource.met(): Boolean {
    val (down, over) = collectIsPressedAsState() to collectIsHoveredAsState()
    val at by collectIsFocusedAsState()
    return down.value || over.value || at
}
@Composable
private fun far(on: Boolean, spec: AnimationSpec<Float> = tween(240, easing = Out)) = animateFloatAsState(if (on) 1f else 0f, spec, label = "far")

/** A card comes up, a little aslant. */
@Composable
fun Modifier.lifts(on: Boolean): Modifier {
    val far = far(on, tween(180, easing = Out))
    return graphicsLayer {
        val f = far.value
        scaleX = 1 + .025f * f; scaleY = 1 + .025f * f; rotationX = -5f * f; translationY = -3.dp.toPx() * f; cameraDistance = 12f * density
    }
}
/** The line around it, drawn round. */
@Composable
fun Modifier.traced(on: Boolean, shape: Shape): Modifier {
    val far = far(on)
    val ink = MaterialTheme.colorScheme.primary
    return drawWithCache {
        val stroke = Stroke(2.dp.toPx(), cap = StrokeCap.Round)
        val whole = Path().apply { addOutline(shape.createOutline(size, layoutDirection, this@drawWithCache)) }
        val measure = PathMeasure().apply { setPath(whole, false) }
        val part = Path()
        onDrawWithContent {
            drawContent()
            val f = far.value
            if (f > 0f) { part.reset(); measure.getSegment(0f, measure.length * f, part, true); drawPath(part, ink, style = stroke) }
        }
    }
}
/** Only its corners, which open. */
@Composable
fun Modifier.brackets(on: Boolean): Modifier {
    val far = far(on, tween(180, easing = Out))
    val ink = MaterialTheme.colorScheme.primary
    return drawWithCache {
        val wide = 3.dp.toPx()
        onDrawWithContent {
            drawContent()
            val l = 18.dp.toPx() * far.value
            if (l > 0f) for ((x, h) in arrayOf(wide / 2 to l, size.width - wide / 2 to -l)) for ((y, v) in arrayOf(wide / 2 to l, size.height - wide / 2 to -l)) {
                drawLine(ink, Offset(x, y), Offset(x + h, y), wide, StrokeCap.Round)
                drawLine(ink, Offset(x, y), Offset(x, y + v), wide, StrokeCap.Round)
            }
        }
    }
}
/** Letters that roll over, one after the other. */
@Composable
fun Roll(words: String, on: Boolean) {
    val far = List(words.length) { n -> far(on, tween(240, n * 16, Out)) }
    val measurer = rememberTextMeasurer()
    val style = LocalTextStyle.current.copy(color = LocalContentColor.current)
    // One line of text, seen through a gap for each letter: they stay as far apart as in any other words.
    val text = remember(words, style) { measurer.measure(words, style, softWrap = false, maxLines = 1) }
    val density = LocalDensity.current
    Spacer(Modifier.size(with(density) { text.size.width.toDp() }, with(density) { text.size.height.toDp() }).semantics { contentDescription = words }.drawBehind {
        if (far.all { it.value == 0f }) { drawText(text); return@drawBehind }
        val high = this.size.height
        words.indices.forEach { n ->
            val at = text.getBoundingBox(n)
            clipRect(at.left, 0f, at.right, high) {
                translate(top = -high * far[n].value) { drawText(text) }
                translate(top = high * (1 - far[n].value)) { drawText(text) }
            }
        }
    })
}
/** An arrow that leaves while the next one comes. */
@Composable
fun Relay(on: Boolean, size: Dp = 16.dp, ink: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    val far = far(on)
    Box(Modifier.size(size).clipToBounds()) {
        Icon(Icons.AutoMirrored.Filled.ArrowForward, null, Modifier.fillMaxSize().graphicsLayer { translationX = this.size.width * 1.3f * far.value }, ink)
        Icon(Icons.AutoMirrored.Filled.ArrowForward, null, Modifier.fillMaxSize().graphicsLayer { translationX = this.size.width * 1.3f * (far.value - 1) }, ink)
    }
}
/** A line drawn under a name, as with a pen. */
@Composable
fun Modifier.penned(on: Boolean): Modifier {
    val far = far(on)
    val ink = MaterialTheme.colorScheme.primary
    return drawWithCache {
        val high = 2.dp.toPx()
        onDrawWithContent { drawContent(); if (far.value > 0f) drawLine(ink, Offset(0f, size.height - high / 2), Offset(size.width * far.value, size.height - high / 2), high, StrokeCap.Round) }
    }
}
/** A plus turns, and is a cross while what it opened is there. */
@Composable
fun Modifier.turns(on: Boolean, open: Boolean): Modifier {
    val turn = animateFloatAsState(if (open) 135f else if (on) 90f else 0f, spring(.6f, Spring.StiffnessMediumLow), label = "turn")
    return graphicsLayer { rotationZ = turn.value }
}
/** The icon of the place that's open hops when it's chosen. */
@Composable
fun Modifier.hops(on: Boolean): Modifier {
    val up = remember { Animatable(0f) }
    var was by remember { mutableStateOf(on) }
    LaunchedEffect(on) {
        val now = on && !was
        was = on
        if (now) { up.animateTo(-5f, tween(110, easing = Out)); up.animateTo(0f, spring(.45f, Spring.StiffnessMedium)) } else up.snapTo(0f)
    }
    return graphicsLayer { translationY = up.value.dp.toPx() }
}
/** Fills from the middle. */
@Composable
fun Filling(modifier: Modifier, ink: Color, shape: Shape, what: @Composable () -> Unit) {
    val far = remember { Animatable(0f) }
    LaunchedEffect(Unit) { far.animateTo(1f, tween(180, easing = Out)) }
    Box(modifier, Alignment.Center) {
        Box(Modifier.fillMaxSize().graphicsLayer { scaleX = far.value; scaleY = far.value }.background(ink, shape))
        Box(Modifier.graphicsLayer { alpha = far.value }) { what() }
    }
}
/** All of it is in Telegram: a tick where it could be stopped. */
@Composable
fun Arrived() {
    val far = remember { Animatable(0f) }
    LaunchedEffect(Unit) { far.animateTo(1f, spring(.55f, Spring.StiffnessMediumLow)) }
    Box(Modifier.size(48.dp), Alignment.Center) {
        Box(Modifier.size(26.dp).graphicsLayer { val f = far.value; scaleX = .4f + .6f * f; scaleY = .4f + .6f * f; translationY = 12.dp.toPx() * (1 - f); alpha = f.coerceIn(0f, 1f) }.background(MaterialTheme.colorScheme.primary, CircleShape), Alignment.Center) {
            Icon(Icons.Default.Check, "Uploaded", Modifier.size(18.dp), MaterialTheme.colorScheme.onPrimary)
        }
    }
}

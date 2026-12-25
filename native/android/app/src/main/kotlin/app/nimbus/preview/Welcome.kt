package app.nimbus.preview

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

// The first page: the logo waits in the middle, then the rest opens under it, which takes the logo to its place. Between the steps
// only what differs comes and goes. With animations off in Android's settings all of it is there at once.
private val Settles = CubicBezierEasing(.2f, .8f, .2f, 1f)
/** Opens and closes downwards. */
@Composable
fun ColumnScope.Folds(open: Boolean, long: Boolean = false, content: @Composable ColumnScope.() -> Unit) = AnimatedVisibility(
    open, Modifier, expandVertically(tween(if (long) 460 else 320, easing = Settles), Alignment.Top) + fadeIn(tween(260, 90)),
    shrinkVertically(tween(if (long) 380 else 320, easing = Settles), Alignment.Top) + fadeOut(tween(110)),
) { Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, content = content) }
/** Words that take turns: the old ones are gone when the new ones come. */
@Composable
fun <T> Turns(of: T, content: @Composable (T) -> Unit) = AnimatedContent(
    of, transitionSpec = { fadeIn(tween(240, 100)) + slideInVertically(tween(300, 60, Settles)) { it / 6 } togetherWith fadeOut(tween(100)) using SizeTransform(false) { _, _ -> tween(320, easing = Settles) } }, label = "words",
) { content(it) }
/** Something that takes a while: only then there's a spinner. */
@Composable
fun Waiting(modifier: Modifier) {
    var late by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { kotlinx.coroutines.delay(1200); late = true }
    AnimatedVisibility(late, modifier, fadeIn(tween(400)), fadeOut()) { CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 3.dp) }
}
/** The next page comes up a little, and the one before is out of its way. */
val Arrives: ContentTransform get() = fadeIn(tween(300, 90)) + slideInVertically(tween(420, 60, Settles)) { it / 16 } togetherWith fadeOut(tween(130)) + scaleOut(tween(200), 1.05f)

/** The page's main button. While something is on its way it's a small round one, in the same place. */
@Composable
fun SendButton(words: String, busy: Boolean, able: Boolean, go: () -> Unit) = BoxWithConstraints(Modifier.fillMaxWidth(), Alignment.Center) {
    val wide by animateDpAsState(if (busy) 40.dp else maxWidth, tween(340, easing = Settles), label = "button")
    val none = PaddingValues(0.dp)
    Button({ if (!busy) go() }, Modifier.width(wide).height(40.dp).semantics { if (busy) contentDescription = "One moment…" }, enabled = able || busy, contentPadding = none) {
        AnimatedContent(busy, transitionSpec = { fadeIn(tween(180, 120)) togetherWith fadeOut(tween(90)) }, contentAlignment = Alignment.Center, label = "button") {
            if (it) CircularProgressIndicator(Modifier.size(20.dp), LocalContentColor.current, 2.5.dp) else Text(words, maxLines = 1, softWrap = false)
        }
    }
}

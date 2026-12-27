package app.nimbus.preview

import android.content.ClipData
import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.core.content.IntentCompat
import androidx.compose.foundation.Image
import android.app.PictureInPictureParams
import android.content.res.Configuration
import android.util.Rational
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider

class MainActivity : ComponentActivity() {
    private val model: Model by viewModels()
    /** In a small window over other apps. */
    private var tiny by mutableStateOf(false)

    /** Going home during a film leaves it in a corner. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        val film = model.films.deck ?: return
        if (film.on) runCatching { if (Build.VERSION.SDK_INT >= 26) enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational((film.shape.coerceIn(.45f, 2.3f) * 1000).toInt(), 1000)).build()) }
    }
    override fun onPictureInPictureModeChanged(on: Boolean, c: Configuration) { super.onPictureInPictureModeChanged(on, c); tiny = on }
    override fun onStop() { super.onStop(); model.films.away = true; model.films.deck?.player?.pause(); model.away(true); Going.screen(this, false) }
    override fun onStart() { super.onStart(); model.films.away = false; model.away(false); Going.screen(this, true) }
    /** Closed in the middle of something. */
    override fun onDestroy() {
        if (isFinishing && Going.mine() != null) Notices.finished(this, "Nimbus was closed", "What was still uploading or downloading has stopped. Open Nimbus to carry on.")
        super.onDestroy()
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        enableEdgeToEdge()
        // Only test builds of the engine have the demo account; others answer with an error.
        model.start(demo = intent.getBooleanExtra("demo", false))
        if (state == null) { takeShared(intent); openPage(intent) }
        setContent {
            val film = model.films.deck?.on == true
            LaunchedEffect(film) { smooth(film) }
            val dark = when (model.wear.theme) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
            // The clock and the battery on top have to be readable on the chosen theme too.
            LaunchedEffect(dark) { SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT) { dark }.let { enableEdgeToEdge(it, it) } }
            val colors = when {
                Build.VERSION.SDK_INT >= 31 -> if (dark) dynamicDarkColorScheme(this) else dynamicLightColorScheme(this)
                else -> if (dark) darkColorScheme() else lightColorScheme()
            }
            MaterialTheme(model.wear.on(colors, dark)) {
                Surface(Modifier.fillMaxSize()) {
                    AnimatedContent(when (model.step) { Step.Files -> 2; Step.Lock -> 3; else -> 1 }, transitionSpec = { Arrives }, label = "screen") {
                        when (it) {
                            1 -> SignIn(model)
                            3 -> LockPage(model)
                            else -> Files(model, tiny)
                        }
                    }
                    model.trouble?.let { TroubleDialog(it) { model.trouble = null } }
                }
            }
            LaunchedEffect(model.ready) {
                model.ready?.let { (file, mime, after) ->
                    model.ready = null
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", file)
                    val intent = when (after) {
                        After.Open -> Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
                        After.Share -> Intent.createChooser(Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).apply { clipData = ClipData.newRawUri(null, uri) }.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null)
                    }
                    try {
                        startActivity(intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    } catch (e: ActivityNotFoundException) {
                        model.trouble = Trouble("No app on this device can open this kind of file.", "NO_APP $mime")
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeShared(intent); openPage(intent)
    }
    /** From a notification or the widget. */
    private fun openPage(i: Intent) {
        when (val to = i.getStringExtra("open")) {
            "camera" -> if (Page.Camera !in model.pages) model.pages.add(Page.Camera)
            "upload", "search", "photos" -> model.wants = to
        }
    }

    private fun takeShared(i: Intent) {
        val uris = when (i.action) {
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> return
        }
        // Only what the other app hands over, never this app's own files by their address.
        model.shareIn(uris.filter { it.scheme == "content" && it.authority != "$packageName.files" })
    }
}

@Composable
private fun TroubleDialog(t: Trouble, close: () -> Unit) {
    val clipboard = LocalClipboardManager.current
    AlertDialog(
        onDismissRequest = close,
        text = { Text(t.text) },
        confirmButton = { TextButton(close) { Text("OK") } },
        dismissButton = { TextButton({ clipboard.setText(AnnotatedString("${t.text}\n${t.details}")) }) { Text("Copy details") } },
    )
}

@Composable
private fun SignIn(m: Model) {
    var phone by rememberSaveable { mutableStateOf("") }
    // Not saved: the system would write a password to disk.
    var secret by remember(m.step) { mutableStateOf("") }
    // While this page goes, it stays as it was.
    var step by remember { mutableStateOf(Step.Phone) }
    var open by remember { mutableStateOf(false) }
    if (m.step != Step.Files && m.step != Step.Lock) { open = m.step != Step.Loading; if (open) step = m.step }
    fun words(s: Step) = when (s) {
        Step.Qr -> Triple("Sign in with your phone", "In Telegram on your phone, open Settings, Devices, Link Desktop Device, and point it at this code.", "")
        Step.Code -> Triple("Enter the code", "Telegram sent a code to your Telegram app.", "Code")
        Step.Password -> Triple("Enter your password", "Your account has two-step verification." + (m.hint?.let { " Hint: $it" } ?: ""), "Telegram password")
        else -> Triple("Sign in to Nimbus", "Use the phone number of your Telegram account.", "Phone number, like +1 555 0100")
    }
    val value = if (step == Step.Phone) phone else secret
    val next = {
        if (value.isNotBlank()) when (m.step) {
            Step.Phone -> m.sendCode(phone)
            Step.Code -> m.code(secret)
            else -> m.password(secret)
        }
    }
    BackHandler(open && step != Step.Phone) { m.otherNumber() }
    // Signed in: some keyboards stay over the files otherwise.
    val keyboard = LocalSoftwareKeyboardController.current
    DisposableEffect(keyboard) { onDispose { keyboard?.hide() } }
    Box(Modifier.fillMaxSize().safeDrawingPadding(), Alignment.Center) {
        if (!open) Waiting(Modifier.padding(top = 190.dp))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), Arrangement.Center, Alignment.CenterHorizontally) {
            Logo(Modifier.size(96.dp))
            Folds(open, long = true) {
                Column(Modifier.widthIn(max = 420.dp).padding(top = 16.dp)) {
                    Turns(step) { s ->
                        val (title, text) = words(s)
                        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
                            Text(title, style = MaterialTheme.typography.headlineSmall)
                            Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Folds(step == Step.Qr) {
                        // The screen stays on: whoever scans it doesn't touch this one.
                        val view = LocalView.current
                        DisposableEffect(view) { view.keepScreenOn = true; onDispose { view.keepScreenOn = false } }
                        Dots(m.dots, Modifier.padding(top = 16.dp).widthIn(max = 280.dp).fillMaxWidth())
                    }
                    Folds(step != Step.Qr) {
                        OutlinedTextField(
                            value, { if (step == Step.Phone) phone = it else secret = it }, Modifier.fillMaxWidth().padding(top = 16.dp), readOnly = m.busy, singleLine = true, label = { Text(words(step).third) },
                            visualTransformation = if (step == Step.Password) PasswordVisualTransformation() else VisualTransformation.None,
                            keyboardOptions = KeyboardOptions(keyboardType = when (step) { Step.Phone -> KeyboardType.Phone; Step.Code -> KeyboardType.Number; else -> KeyboardType.Password }, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { next() }),
                        )
                        Spacer(Modifier.height(16.dp))
                        SendButton(if (step == Step.Phone || step == Step.Qr) "Next" else "Sign in", m.busy, value.isNotBlank()) { next() }
                    }
                    TextButton(if (step == Step.Phone) m::useQr else m::otherNumber, Modifier.fillMaxWidth().padding(top = 8.dp), enabled = !m.busy || step == Step.Qr) {
                        Text(when (step) { Step.Phone -> "Use a QR code"; Step.Qr -> "Use a phone number"; else -> "Use another number" })
                    }
                }
            }
        }
    }
}

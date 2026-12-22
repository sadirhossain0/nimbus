package app.nimbus.preview

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider

class MainActivity : ComponentActivity() {
    private val model: Model by viewModels()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        enableEdgeToEdge()
        // Only test builds of the engine have the demo account; others answer with an error.
        model.start(demo = intent.getBooleanExtra("demo", false))
        setContent {
            val dark = isSystemInDarkTheme()
            val colors = when {
                Build.VERSION.SDK_INT >= 31 -> if (dark) dynamicDarkColorScheme(this) else dynamicLightColorScheme(this)
                else -> if (dark) darkColorScheme() else lightColorScheme()
            }
            MaterialTheme(colors) {
                Surface(Modifier.fillMaxSize()) {
                    when (model.step) {
                        Step.Loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
                        Step.Files -> Files(model)
                        else -> SignIn(model)
                    }
                    model.trouble?.let { TroubleDialog(it) { model.trouble = null } }
                }
            }
            LaunchedEffect(model.toOpen) {
                model.toOpen?.let { (file, mime) ->
                    model.toOpen = null
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", file)
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    } catch (e: ActivityNotFoundException) {
                        model.trouble = Trouble("No app on this device can open this kind of file.", "NO_APP $mime")
                    }
                }
            }
        }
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
    val (title, text, label) = when (m.step) {
        Step.Code -> Triple("Enter the code", "Telegram sent a code to your Telegram app.", "Code")
        Step.Password -> Triple("Enter your password", "Your account has two-step verification." + (m.hint?.let { " Hint: $it" } ?: ""), "Telegram password")
        else -> Triple("Sign in to Nimbus", "Use the phone number of your Telegram account.", "Phone number, like +1 555 0100")
    }
    val value = if (m.step == Step.Phone) phone else secret
    val next = {
        if (value.isNotBlank()) when (m.step) {
            Step.Phone -> m.sendCode(phone)
            Step.Code -> m.code(secret)
            else -> m.password(secret)
        }
    }
    BackHandler(m.step != Step.Phone) { m.otherNumber() }
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 420.dp), Arrangement.spacedBy(16.dp)) {
            Text(title, style = MaterialTheme.typography.headlineSmall)
            Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(
                value, { if (m.step == Step.Phone) phone = it else secret = it }, Modifier.fillMaxWidth(), enabled = !m.busy, singleLine = true, label = { Text(label) },
                visualTransformation = if (m.step == Step.Password) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(keyboardType = when (m.step) { Step.Phone -> KeyboardType.Phone; Step.Code -> KeyboardType.Number; else -> KeyboardType.Password }, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { next() }),
            )
            Button(next, Modifier.fillMaxWidth(), enabled = !m.busy && value.isNotBlank()) { Text(if (m.busy) "One moment…" else if (m.step == Step.Phone) "Next" else "Sign in") }
            if (m.step != Step.Phone) TextButton(m::otherNumber, Modifier.fillMaxWidth(), enabled = !m.busy) { Text("Use another number") }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Files(m: Model) {
    val list = m.listing
    val context = LocalContext.current
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let(m::upload) }
    var menu by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    BackHandler(list.parent != null) { m.go(list.parent!!) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (list.parent == null) "My files" else list.path.substringAfterLast('/'), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { if (list.parent != null) IconButton({ m.go(list.parent) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                actions = {
                    IconButton(m::refresh, enabled = !m.refreshing) { Icon(Icons.Default.Refresh, "Refresh") }
                    IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "More") }
                    DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text("Sign out") }, { menu = false; leaving = true }) }
                },
            )
        },
        floatingActionButton = {
            if (m.loaded && m.moving == null) ExtendedFloatingActionButton({ Text("Upload") }, { Icon(Icons.Default.Add, null) }, { pick.launch(arrayOf("*/*")) })
        },
        bottomBar = { m.moving?.let { Progress(it, m::cancel) } },
    ) { inside ->
        Column(Modifier.fillMaxSize().padding(inside)) {
            if (m.refreshing) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (m.loaded && list.folders.isEmpty() && list.files.isEmpty()) Message("This folder is empty.")
            if (!m.loaded && !m.refreshing) Message("Your files couldn't be loaded.") { Button(m::refresh) { Text("Try again") } }
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 88.dp)) {
                items(list.folders, { "d" + it.path }) { f ->
                    ListItem(
                        { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable { m.go(f.path) },
                        supportingContent = { Text(if (f.files == 1) "1 file" else "${f.files} files") },
                        leadingContent = { Icon(painterResource(R.drawable.ic_folder), null, tint = MaterialTheme.colorScheme.primary) },
                    )
                }
                items(list.files, { it.key }) { f ->
                    val date = DateUtils.formatDateTime(context, f.date, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)
                    ListItem(
                        { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable(m.moving == null) { m.open(f) },
                        supportingContent = { Text(if (f.complete) "${Formatter.formatShortFileSize(context, f.size)} · $date" else "Parts of this file are missing") },
                        leadingContent = { Icon(painterResource(R.drawable.ic_file), null) },
                    )
                }
            }
        }
    }
    if (leaving) AlertDialog(
        { leaving = false }, { TextButton({ leaving = false; m.signOut() }) { Text("Sign out") } },
        dismissButton = { TextButton({ leaving = false }) { Text("Cancel") } },
        title = { Text("Sign out of this device?") }, text = { Text("Your files stay in Telegram.") },
    )
}

@Composable
private fun Message(text: String, more: @Composable () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(32.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
        more()
    }
}

@Composable
private fun Progress(p: Moving, cancel: () -> Unit) {
    Surface(tonalElevation = 3.dp) {
        Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
                Text(p.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                if (p.total > 0) LinearProgressIndicator({ p.done.toFloat() / p.total }, Modifier.fillMaxWidth()) else LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            TextButton(cancel) { Text("Cancel") }
        }
    }
}

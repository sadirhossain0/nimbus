package app.nimbus.preview

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch

fun digits(t: String) = t.length in 4..8 && t.all { it in '0'..'9' }
fun longEnough(t: List<String>) = t[0].codePointCount(0, t[0].length) >= 8 && t[0] == t[1]

// ---- the vault ---------------------------------------------------------------------------------

/** In place of the files while the vault isn't open. */
@Composable
fun VaultDoor(m: Model) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
) {
    val new = m.vault == "none"
    Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Icon(Icons.Default.Lock, null, Modifier.size(48.dp), MaterialTheme.colorScheme.primary)
        Text(if (new) "Your private vault" else "Vault is locked", style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Text(if (new) "A locked space for files only you can open." else "Enter your vault password to see your private files.", color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        if (new) {
            listOf("Encrypted on this phone before anything is uploaded", "Not even Telegram can see the names or what's inside", "Opens with a password only you know", "Without the password or the recovery key, nobody can open it").forEach {
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
                    Icon(Icons.Default.Check, null, Modifier.size(20.dp), MaterialTheme.colorScheme.primary)
                    Text(it, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Button({ m.asking = Asking.Secret("Choose a vault password", "At least 8 characters. Use something you don't use anywhere else.", listOf("Password", "Password again"), "Set up vault", fits = ::longEnough) { m.makeVault(it[0]) } },
                Modifier.fillMaxWidth(), enabled = !m.unlocking) { Text("Set up vault") }
        } else {
            var password by remember { mutableStateOf("") }
            val go = { if (password.isNotEmpty() && !m.unlocking) m.openVault("password" to password) }
            // A wrong one stays for correcting, except once the vault was opened.
            // Not disabled while it opens: the keyboard would go to another button.
            OutlinedTextField(
                password, { password = it; m.wrong = null }, Modifier.fillMaxWidth(), readOnly = m.unlocking, label = { Text("Vault password") }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
                isError = m.wrong != null, supportingText = m.wrong?.let { { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }) } },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { go() }),
            )
            Button(go, Modifier.fillMaxWidth(), enabled = password.isNotEmpty() && !m.unlocking) { Text(if (m.unlocking) "One moment…" else "Unlock") }
            TextButton({ m.asking = Asking.Secret("Use your recovery key", "The key you saved when you set up the vault.", listOf("Recovery key"), "Open vault", fits = { it[0].isNotBlank() }) { m.openVault("code" to it[0].trim()) } }, enabled = !m.unlocking) { Text("Forgot password? Use recovery key") }
        }
    }
}

/** It's shown this one time, so it doesn't close by accident. */
@Composable
fun RecoveryDialog(code: String, close: () -> Unit) {
    var saved by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    val context = LocalContext.current
    AlertDialog(
        {}, properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false), title = { Text("Save your recovery key") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Text("If you forget the password, this key is the only other way in. Nimbus can't show it again.")
                Surface(Modifier.fillMaxWidth(), RoundedCornerShape(12.dp), MaterialTheme.colorScheme.surfaceContainerHighest) {
                    SelectionContainer { Text(code, Modifier.padding(12.dp), fontFamily = FontFamily.Monospace, textAlign = TextAlign.Center) }
                }
                Row(Modifier.fillMaxWidth().toggleable(saved, role = Role.Checkbox) { saved = it }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Checkbox(saved, null)
                    Text("I saved my recovery key somewhere safe")
                }
            }
        },
        confirmButton = { TextButton(close, enabled = saved) { Text("Done") } },
        dismissButton = {
            TextButton({
                // Android shows what's copied on screen, unless it's told that it's secret.
                val clip = ClipData.newPlainText("Recovery key", code)
                if (Build.VERSION.SDK_INT >= 33) clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
                (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
                copied = true
            }) { Text(if (copied) "Copied" else "Copy") }
        },
    )
}

/** Fields for passwords or PINs. The button works once they fit. */
@Composable
fun SecretDialog(a: Asking.Secret, close: () -> Unit) {
    val all = remember(a) { mutableStateListOf(*Array(a.fields.size) { "" }) }
    val focus = remember { FocusRequester() }
    val fine = a.fits(all)
    val go = { if (fine) { close(); a.act(all.toList()) } }
    AlertDialog(
        close, title = { Text(a.title) },
        text = {
            // This window's own: outside it, the page behind would answer.
            val move = LocalFocusManager.current
            LaunchedEffect(a) { focus.requestFocus() }
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                Text(a.about)
                a.fields.forEachIndexed { i, name ->
                    val last = i == a.fields.lastIndex
                    OutlinedTextField(
                        all[i], { t -> all[i] = if (a.pin) t.filter { it in '0'..'9' }.take(8) else t }, Modifier.fillMaxWidth().then(if (i == 0) Modifier.focusRequester(focus) else Modifier), label = { Text(name) }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = if (a.pin) KeyboardType.NumberPassword else KeyboardType.Password, imeAction = if (last) ImeAction.Done else ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = { move.moveFocus(FocusDirection.Next) }, onDone = { go() }),
                    )
                }
            }
        },
        confirmButton = { TextButton(go, enabled = fine) { Text(a.yes) } }, dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}

// ---- the PIN -----------------------------------------------------------------------------------

/** Whether this phone has a finger or a face to ask for. */
fun hasBiometric(c: Context): Boolean = when {
    Build.VERSION.SDK_INT >= 30 -> c.getSystemService(BiometricManager::class.java)?.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) == BiometricManager.BIOMETRIC_SUCCESS
    Build.VERSION.SDK_INT == 29 -> @Suppress("DEPRECATION") (c.getSystemService(BiometricManager::class.java)?.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS)
    else -> false
}

private fun askBiometric(c: Context, why: String, stop: CancellationSignal, yes: () -> Unit) {
    if (Build.VERSION.SDK_INT < 29) return
    BiometricPrompt.Builder(c).setTitle(why).setNegativeButton("Use PIN", c.mainExecutor) { _, _ -> }.setConfirmationRequired(false).build()
        .authenticate(stop, c.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = yes()
        })
}

/** Dots, keys and what went wrong. Asks for a finger or a face first, where that's wanted. */
@Composable
private fun PinPad(m: Model, why: String, yes: String, right: () -> Unit) {
    var pin by remember { mutableStateOf("") }
    var wrong by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val biometric = m.wear.biometric && remember { hasBiometric(context) }
    var asked by remember { mutableStateOf(0) }
    if (biometric) DisposableEffect(asked) {
        val stop = CancellationSignal()
        askBiometric(context, why, stop, right)
        onDispose { stop.cancel() }
    }
    Column(Modifier.widthIn(max = 280.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
        Row(Modifier.height(28.dp).semantics { contentDescription = "${pin.length} digits typed" }, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            repeat(maxOf(4, pin.length)) { Box(Modifier.size(12.dp).background(if (it < pin.length) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, CircleShape)) }
        }
        Text(wrong.orEmpty(), Modifier.heightIn(min = 20.dp).semantics { liveRegion = LiveRegionMode.Assertive }, MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
        @Composable fun Key(words: String, name: String = words, on: Boolean = true, act: () -> Unit) = Box(
            Modifier.padding(4.dp).size(76.dp, 52.dp).clip(RoundedCornerShape(26.dp)).background(if (words.length == 1 && words[0].isDigit()) MaterialTheme.colorScheme.surfaceContainerHighest else androidx.compose.ui.graphics.Color.Transparent)
                .clickable(on, name, Role.Button, act), Alignment.Center,
        ) { Text(words, Modifier.semantics { contentDescription = name }, style = if (words.length == 1) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.labelLarge, color = if (words.length == 1) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.primary) }
        fun add(d: Char) { wrong = null; if (pin.length < 8) pin += d }
        listOf("123", "456", "789").forEach { row -> Row { row.forEach { d -> Key("$d") { add(d) } } } }
        Row {
            if (biometric) Key("Finger", "Use fingerprint or face") { asked++ } else Spacer(Modifier.size(84.dp, 60.dp))
            Key("0") { add('0') }
            Key("⌫", "Delete the last digit", pin.isNotEmpty()) { pin = pin.dropLast(1) }
        }
        Button({
            busy = true
            scope.launch {
                wrong = m.checkPin(pin)
                pin = ""; busy = false
                if (wrong == null) right()
            }
        }, Modifier.fillMaxWidth().padding(top = 8.dp), enabled = pin.length >= 4 && !busy) { Text(yes) }
    }
}

@Composable
fun PinDialog(a: Asking.Pin, m: Model, close: () -> Unit) = AlertDialog(
    close, title = { Text("Enter your PIN") }, confirmButton = {}, dismissButton = { TextButton(close) { Text("Cancel") } },
    text = {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
            Text(a.why)
            PinPad(m, a.why, "OK") { close(); a.then() }
        }
    },
)

/** In front of the files until the PIN is right. */
@Composable
fun LockPage(m: Model) {
    var leaving by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Icon(Icons.Default.Lock, null, Modifier.size(40.dp), MaterialTheme.colorScheme.primary)
        Text("Nimbus is locked", style = MaterialTheme.typography.headlineSmall)
        PinPad(m, "Open Nimbus", "Unlock", m::unlocked)
        TextButton({ leaving = true }) { Text("Forgot your PIN? Sign out") }
    }
    if (leaving) Leaving(m, false) { leaving = false }
}

// ---- its settings ------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Protection(m: Model) = Scaffold(topBar = { TopAppBar({ Text("Protection") }, navigationIcon = { IconButton({ m.pages.removeLastOrNull() }) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } }) }) { inset ->
    val w = m.wear
    val biometric = hasBiometric(LocalContext.current)
    @Composable fun Turn(title: String, about: String?, on: Boolean, can: Boolean, set: (Boolean) -> Unit) = ListItem(
        { Text(title) }, Modifier.toggleable(on, can, Role.Switch, set), supportingContent = about?.let { { Text(it) } }, trailingContent = { Switch(on, null, enabled = can) },
        colors = if (can) ListItemDefaults.colors() else ListItemDefaults.colors(headlineColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .5f)),
    )
    Column(Modifier.padding(inset).verticalScroll(rememberScrollState())) {
        Text("The PIN protects this app on this phone. Your files are still visible in Telegram itself.", Modifier.padding(16.dp, 8.dp), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        ListItem({ Text("PIN") }, supportingContent = { Text(if (w.pin) "Set" else "None") }, trailingContent = {
            Row {
                if (w.pin) TextButton({ m.asking = Asking.Secret("Remove your PIN?", "Nimbus won't ask for it any more, anywhere.", listOf("The PIN now"), "Remove", true, { it[0].isNotEmpty() }) { m.setPin(it[0], null) } }) { Text("Remove") }
                TextButton({
                    m.asking = if (w.pin) Asking.Secret("Change your PIN", "4 to 8 digits", listOf("The PIN now", "New PIN", "New PIN again"), "Save", true, { digits(it[1]) && it[1] == it[2] }) { m.setPin(it[0], it[1]) }
                    else Asking.Secret("Choose a PIN", "4 to 8 digits", listOf("PIN", "PIN again"), "Save", true, { digits(it[0]) && it[0] == it[1] }) { m.setPin(null, it[0]) }
                }) { Text(if (w.pin) "Change" else "Set a PIN") }
            }
        })
        // Whoever holds the phone could turn these off otherwise.
        fun guarded(name: String, on: Boolean) = m.allowed("Change protection", always = true) { m.set(name, on) }
        Turn("Ask for the PIN when Nimbus opens", null, w.lockOnOpen, w.pin) { guarded("lockOnOpen", it) }
        Turn("Ask for the PIN before changes", "Deleting, renaming and signing out", w.protect, w.pin) { guarded("protect", it) }
        if (biometric) Turn("Fingerprint or face instead", "The PIN keeps working", w.biometric, w.pin) { guarded("biometric", it) }
        Turn("Ask before moving to the trash", null, w.confirmDelete, true) { m.set("confirmDelete", it) }
        if (m.vault == "open") ListItem({ Text("Private vault") }, supportingContent = { Text("Open. It locks a minute after you leave Nimbus.") }, trailingContent = { TextButton({ m.asking = m.newVaultPassword(false) }) { Text("Change password") } })
    }
}

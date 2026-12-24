package app.nimbus.preview

import android.net.Uri
import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private class Tab(val name: String, val to: Place, val icon: @Composable () -> Painter)
private val tabs = listOf(
    Tab("Home", Place("home")) { rememberVectorPainter(Icons.Default.Home) },
    Tab("Files", Place("folder")) { painterResource(R.drawable.ic_folder) },
    Tab("Photos", Place("photos")) { painterResource(R.drawable.ic_photo) },
    Tab("Favorites", Place("favorites")) { rememberVectorPainter(Icons.Default.Star) },
)
private val sorts = listOf("newest" to "Newest first", "oldest" to "Oldest first", "name" to "Name", "largest" to "Largest first")

/** What a press on something does: open it, or show what can be done with it. */
private class Touch(val open: (Item) -> Unit, val hold: (Item) -> Unit, val more: (Item) -> Unit, val go: (Place) -> Unit, val folder: (Folder) -> Unit, val chosen: () -> Map<String, Item>)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Files(m: Model, tiny: Boolean = false) {
    val snack = remember { SnackbarHostState() }
    LaunchedEffect(m.said) { m.said?.let {
        val r = snack.showSnackbar(it.text, it.undo?.let { "Undo" }, duration = if (it.undo != null) SnackbarDuration.Long else SnackbarDuration.Short)
        if (m.said === it) m.said = null
        if (r == SnackbarResult.ActionPerformed) it.undo?.invoke()
    } }
    BackHandler(m.query != null || m.canGoBack) { m.back() }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { m.upload(it) }
    val pickFolder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { m.upload(listOfNotNull(it)) }
    // Pressed on the widget. It waits until the files are there, and for the PIN.
    LaunchedEffect(m.wants, m.loaded) {
        val to = m.wants.takeIf { m.loaded } ?: return@LaunchedEffect
        m.wants = null
        if (m.toFiles(if (to == "photos") "photos" else "home")) when (to) { "upload" -> pick.launch(arrayOf("*/*")); "search" -> m.search("") }
    }
    var filtering by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<Item?>(null) }
    var saving by remember { mutableStateOf<Item?>(null) }
    val save = rememberLauncherForActivityResult(SaveAs()) { to -> saving?.let { f -> to?.let { m.saveCopy(f, it) } }; saving = null }
    val keepCopy = { f: Item -> saving = f; save.launch(f.name to f.mime) }
    val haptic = LocalHapticFeedback.current
    var about by remember { mutableStateOf<Folder?>(null) }
    var adding by remember { mutableStateOf(false) }
    val touch = remember(m) {
        Touch(
            // In the trash nothing opens: a tap shows what can be done with the file.
            { if (m.chosen.isNotEmpty()) m.choose(it) else if (m.place.view == "trash") sheet = it else m.open(it) },
            { haptic.performHapticFeedback(HapticFeedbackType.LongPress); m.choose(it) }, { sheet = it }, m::go, { haptic.performHapticFeedback(HapticFeedbackType.LongPress); about = it }, m::chosen,
        )
    }
    // Beside the files instead of below them where there's room for it.
    val wide = LocalConfiguration.current.screenWidthDp >= 600
    val at = tabs.indexOfFirst { it.to.view == m.place.view }.takeIf { it >= 0 } ?: 0

    Row(Modifier.fillMaxSize()) {
        if (wide) NavigationRail {
            tabs.forEachIndexed { i, t -> NavigationRailItem(i == at, { m.tab(t.to) }, { Icon(t.icon(), null) }, label = { Text(t.name) }) }
        }
        Scaffold(
            Modifier.weight(1f),
            topBar = { if (m.chosen.isNotEmpty()) ChosenBar(m) else Bar(m) { filtering = true } },
            snackbarHost = { if (m.viewing == null && m.reader.levels.isEmpty()) SnackbarHost(snack) },
            floatingActionButton = {
                if (m.loaded && m.query == null && m.chosen.isEmpty() && (m.place.view in listOf("home", "folder") || m.place.view == "space" && m.spaces.now?.add == true || m.place.view == "vault" && m.vault == "open"))
                    ExtendedFloatingActionButton({ Text("New") }, { Icon(Icons.Default.Add, "New") }, { adding = true })
            },
            bottomBar = {
                Column {
                    Transfers(m, last = wide && m.music.deck == null)
                    MusicBar(m, last = wide)
                    if (!wide) NavigationBar {
                        tabs.forEachIndexed { i, t -> NavigationBarItem(i == at, { m.tab(t.to) }, { Icon(t.icon(), null) }, label = { Text(t.name) }) }
                    }
                }
            },
        ) { inset ->
            Column(Modifier.padding(inset).consumeWindowInsets(inset).imePadding()) {
                AnimatedVisibility(m.offline) {
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("You're offline. These are your files from last time.", Modifier.weight(1f).padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium)
                            TextButton(m::refresh, enabled = !m.refreshing) { Text("Try again") }
                        }
                    }
                }
                val left = m.unfinished.size + m.vaultLeft.size
                AnimatedVisibility(left > 0) {
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(if (left == 1) "An upload didn't finish." else "$left uploads didn't finish.", Modifier.weight(1f).padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium)
                            TextButton({ m.asking = Asking.Unfinished }) { Text("Show") }
                        }
                    }
                }
                AnimatedVisibility(m.newer != null) {
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(m.newer?.let { "Nimbus ${it.version} is available." }.orEmpty(), Modifier.weight(1f).padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium)
                            TextButton({ m.pages.add(Page.Newer) }) { Text("What's new") }
                        }
                    }
                }
                Chips(m)
                CopiesBar(m)
                ChatBar(m)
                PullToRefreshBox(m.refreshing && m.loaded, m::refresh, Modifier.fillMaxSize()) { Body(m, touch) }
            }
        }
    }
    if (filtering) FilterSheet(m) { filtering = false }
    about?.let { d -> FolderSheet(d, m) { about = null } }
    if (adding) ModalBottomSheet({ adding = false }) {
        Column(Modifier.navigationBarsPadding()) {
            Choice("Upload files", painterResource(R.drawable.ic_file)) { adding = false; pick.launch(arrayOf("*/*")) }
            Choice("Upload a folder", painterResource(R.drawable.ic_folder)) { adding = false; pickFolder.launch(null) }
            if (m.place.view != "vault") Choice("Scan a document", painterResource(R.drawable.ic_scan)) { adding = false; m.scanner.start(m.place.folder) }
            Choice("Paste", painterResource(R.drawable.ic_paste)) { adding = false; m.paste() }
            if (m.place.view != "vault") Choice("New folder", painterResource(R.drawable.ic_new_folder)) { adding = false; m.asking = Asking.NewFolder(m.place.folder) }
        }
    }
    // From a search, the keyboard would stay in front of what's opened, and "back" would only close that.
    val typing = LocalFocusManager.current
    val covered = m.viewing != null || m.films.deck != null || m.reader.levels.isNotEmpty() || m.scanner.open
    // What others put in the space on screen shows up by itself.
    LaunchedEffect(m.place.space) { while (m.place.space != null) { kotlinx.coroutines.delay(30_000); if (Going.shown) m.spaces.read() } }
    LaunchedEffect(covered) { if (covered) typing.clearFocus() }
    m.viewing?.let { (photos, first) -> Viewer(m, photos, first, snack, more = { sheet = it }) }
    m.editing?.let { Editor(it, m) }
    if (m.scanner.open) ScanPage(m)
    if (m.reader.levels.isNotEmpty()) ReadPage(m, snack) { sheet = it }
    if (m.music.whole) NowPlaying(m)
    if (m.films.deck != null) FilmPage(m, tiny) { sheet = it }
    // Also over a photo or a film.
    sheet?.takeIf { !it.vault || m.vault == "open" }?.let { f -> ItemSheet(f, m, { sheet = null }) { keepCopy(f) } }
    m.details?.let { DetailsSheet(it, m, { m.details = null }, keepCopy) }
    // Back from a page behind the settings, they're where they were.
    val settings = rememberSaveableStateHolder()
    if (m.pages.isEmpty()) SideEffect { settings.removeState("settings") }
    AnimatedContent(m.pages.lastOrNull(), transitionSpec = { fadeIn() + slideInVertically { it / 12 } togetherWith fadeOut() }, label = "page") {
        if (it == Page.Settings) settings.SaveableStateProvider("settings") { Pages(m, it) } else if (it != null) Pages(m, it)
    }
    m.asking?.let { Ask(it, m) }
}

/** "Save as", with the file's own kind, so Android keeps the name's ending. */
private class SaveAs : androidx.activity.result.contract.ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: android.content.Context, input: Pair<String, String>) =
        ActivityResultContracts.CreateDocument(input.second.ifEmpty { "application/octet-stream" }).createIntent(context, input.first)
    override fun parseResult(resultCode: Int, intent: android.content.Intent?) = intent.takeIf { resultCode == android.app.Activity.RESULT_OK }?.data
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Bar(m: Model, filter: () -> Unit) {
    val query = m.query
    if (query != null) {
        val focus = remember { FocusRequester() }
        val keyboard = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.requestFocus() }
        TopAppBar(
            title = {
                TextField(
                    query, m::search, Modifier.fillMaxWidth().focusRequester(focus), singleLine = true, placeholder = { Text(when (m.place.view) { "chat" -> "Search this chat"; "chats" -> "Find a chat"; "space" -> "Search this space"; "spaces" -> "Find a space"; else -> "Search names and tags" }, maxLines = 1) },
                    colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { keyboard.clearFocus() }),
                    trailingIcon = { if (query.isNotEmpty()) IconButton({ m.search("") }) { Icon(Icons.Default.Close, "Clear") } },
                )
            },
            navigationIcon = { IconButton(m::back) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Close search") } },
            actions = { if (m.place.view !in listOf("chat", "chats", "spaces")) IconButton(filter) { Icon(painterResource(R.drawable.ic_filter), "Filters", tint = if (m.picks.any) MaterialTheme.colorScheme.primary else LocalContentColor.current) } },
        )
        return
    }
    val shut = m.place.view == "vault" && m.vault != "open"
    var menu by remember { mutableStateOf(false) }
    var sorting by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    TopAppBar(
        title = {
            if (m.place.view == "space") Column {
                Text(m.spaces.title(m.place), maxLines = 1, overflow = TextOverflow.Ellipsis)
                m.spaces.about(m.place).takeIf { it.isNotEmpty() }?.let { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            } else Text(if (m.place.view == "person") m.person?.title ?: "No name yet" else if (m.place.view == "chat") m.chats.name(m.place.folder) else m.place.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
        },
        navigationIcon = { if (tabs.none { it.to == m.place }) IconButton(m::back) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
        actions = {
            IconButton({ m.search("") }, enabled = m.loaded && !shut) { Icon(Icons.Default.Search, "Search") }
            if (m.place.view == "vault" && !shut) IconButton({ m.lockVault() }) { Icon(Icons.Default.Lock, "Lock the vault") }
            if (m.place.view == "photos") IconButton({ m.go(Place("places")) }) { Icon(painterResource(R.drawable.ic_place), "Places") }
            if (m.place.view == "photos") IconButton({ m.go(Place("people")) }) { Icon(painterResource(R.drawable.ic_people), "People") }
            // Photos are always a grid in order of time, and the first page has neither.
            if (!shut && m.place.view !in listOf("home", "photos", "person", "chats", "spaces") && (m.place.view !in listOf("places", "people", "storage") || m.query != null)) {
                IconButton({ m.look(!m.grid) }) { Icon(painterResource(if (m.grid) R.drawable.ic_document else R.drawable.ic_grid), if (m.grid) "Show as a list" else "Show as tiles") }
                if (m.place.view != "chat") Box {
                    IconButton({ sorting = true }) { Icon(painterResource(R.drawable.ic_sort), "Sort") }
                    DropdownMenu(sorting, { sorting = false }) {
                        sorts.forEach { (id, name) ->
                            DropdownMenuItem({ Text(name) }, { sorting = false; m.sortBy(id) }, trailingIcon = { if (m.sort == id) Icon(Icons.Default.Check, "Chosen") })
                        }
                    }
                }
            }
            Box {
                IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "Menu") }
                DropdownMenu(menu, { menu = false }) {
                    if (m.account.isNotEmpty()) DropdownMenuItem({ Text(m.account) }, {}, enabled = false)
                    m.person?.takeIf { m.place.view == "person" }?.let { p ->
                        DropdownMenuItem({ Text(if (p.name.isEmpty()) "Add a name" else "Rename person") }, { menu = false; m.asking = Asking.NamePerson(p) })
                        DropdownMenuItem({ Text("Same person as…") }, { menu = false; m.askSame(p) })
                        DropdownMenuItem({ Text(if (p.hidden) "Show in People" else "Hide from People") }, { menu = false; if (p.hidden) m.hidePerson(p, false) else m.asking = Asking.HidePerson(p) })
                        HorizontalDivider()
                    }
                    if (m.place.view == "space") SpaceMenu(m) { menu = false }
                    if (m.place.view == "folder" && m.place.folder != "/") {
                        val d = Folder(m.place.folder, m.place.title, 0, 0, "#000000")
                        DropdownMenuItem({ Text("Rename folder") }, { menu = false; m.asking = Asking.RenameFolder(d) })
                        DropdownMenuItem({ Text("Upload link") }, { menu = false; m.pages.add(Page.Upload(d)) })
                        DropdownMenuItem({ Text("Album link") }, { menu = false; m.pages.add(Page.Album(d.path, d.name)) })
                        DropdownMenuItem({ Text("Delete folder") }, { menu = false; m.asking = Asking.DeleteFolder(d) })
                    }
                    if (m.place.view == "trash") DropdownMenuItem({ Text("Empty trash") }, { menu = false; m.asking = Asking.DeleteForever(null) }, enabled = m.listing.files.isNotEmpty())
                    if (m.place.view !in listOf("home", "places", "people", "storage", "chats", "spaces")) DropdownMenuItem({ Text("Choose all") }, { menu = false; m.chooseAll() }, enabled = m.listing.files.isNotEmpty())
                    DropdownMenuItem({ Text("Refresh") }, { menu = false; m.refresh() })
                    DropdownMenuItem({ Text("Settings") }, { menu = false; m.pages.add(Page.Settings) })
                    DropdownMenuItem({ Text("Report a problem") }, { menu = false; m.pages.add(Page.Report) })
                    DropdownMenuItem({ Text("Sign out") }, { menu = false; leaving = true })
                }
            }
        },
    )
    if (leaving) Leaving(m) { leaving = false }
}

/** What can be done with the chosen files. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChosenBar(m: Model) {
    val files = m.chosen.values.toList()
    var menu by remember { mutableStateOf(false) }
    val saveIn = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { to -> to?.let { m.saveCopies(files, it) } }
    @Composable fun Entry(words: String, act: () -> Unit) = DropdownMenuItem({ Text(words) }, { menu = false; act() })
    TopAppBar(
        { Text("${files.size}") }, colors = TopAppBarDefaults.topAppBarColors(MaterialTheme.colorScheme.secondaryContainer),
        navigationIcon = { IconButton(m::chooseNone) { Icon(Icons.Default.Close, "Choose none") } },
        actions = {
            if (m.place.view == "trash") {
                IconButton({ m.restore(files) }) { Icon(painterResource(R.drawable.ic_restore), "Restore") }
                IconButton({ m.asking = Asking.DeleteForever(files) }) { Icon(Icons.Default.Delete, "Delete for good") }
            } else if (m.place.view == "chat") {
                IconButton({ saveIn.launch(null) }) { Icon(painterResource(R.drawable.ic_save), "Save copies") }
                IconButton({ m.asking = Asking.Take(files) }) { Icon(painterResource(R.drawable.ic_copy), "Copy to Nimbus") }
            } else if (m.place.view == "space") {
                IconButton({ m.asking = Asking.Take(files) }) { Icon(painterResource(R.drawable.ic_copy), "Copy to my files") }
                if (files.all { it.mine }) IconButton({ m.asking = Asking.Put(files, false) }) { Icon(painterResource(R.drawable.ic_move), "Move") }
                if (files.all { it.canRemove }) IconButton({ m.asking = Asking.RemoveShared(files) }) { Icon(Icons.Default.Delete, "Delete") }
            } else {
                val all = files.all { it.favorite }
                IconButton({ m.favorite(files) }) { Icon(star(all), if (all) "Remove from favorites" else "Add to favorites") }
                if (m.place.view != "vault") IconButton({ m.asking = Asking.Put(files, false) }) { Icon(painterResource(R.drawable.ic_move), "Move") }
                IconButton({ m.trash(files) }) { Icon(Icons.Default.Delete, if (m.place.view == "vault") "Delete for good" else "Move to trash") }
            }
            Box {
                IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "More") }
                DropdownMenu(menu, { menu = false }) {
                    if (m.place.view == "space") {
                        if (files.all { it.complete }) Entry("Save copies…") { saveIn.launch(null) }
                        files.singleOrNull()?.takeIf { it.mine }?.let { f -> Entry("Rename…") { m.asking = Asking.Rename(f) } }
                    } else if (m.place.view !in listOf("trash", "chat")) {
                        if (files.all { it.complete }) Entry("Save copies…") { saveIn.launch(null) }
                        m.person?.takeIf { m.place.view == "person" }?.let { p -> Entry(notWords(p)) { m.notPerson(p, files) } }
                        if (files.all { it.complete }) Entry(offlineWords(files)) { m.keepOffline(files) }
                        if (m.place.view != "vault") {
                            Entry("Copy to…") { m.asking = Asking.Put(files, true) }
                            Entry("Send to a chat…") { m.chats.sending(files) }
                            Entry("Add to a space…") { m.spaces.adding(files) }
                            Entry("Make a ZIP…") { m.asking = Asking.Zip(files) }
                        }
                        Entry("Rename…") { m.asking = files.singleOrNull()?.let { Asking.Rename(it) } ?: Asking.RenameMany(files) }
                        Entry(if (files.size == 1) "Tags and note…" else "Add tags…") { m.asking = Asking.Tags(files) }
                    }
                    Entry("Choose all") { m.chooseAll() }
                }
            }
        },
    )
}

@Composable
private fun Transfers(m: Model, last: Boolean) {
    val context = LocalContext.current
    val permission = android.Manifest.permission.POST_NOTIFICATIONS
    val asked = remember { context.getSharedPreferences("notices", android.content.Context.MODE_PRIVATE) }
    // Android asks once or twice at most, so after that there's no button for it.
    var may by remember { mutableStateOf(android.os.Build.VERSION.SDK_INT < 33 || asked.getBoolean("asked", false) || context.checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { may = true; asked.edit().putBoolean("asked", true).apply() }
    val going = m.transfers.filter { it.visible }
    AnimatedVisibility(going.isNotEmpty()) {
        Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
            Column((if (last) Modifier.navigationBarsPadding() else Modifier).padding(vertical = 4.dp)) {
                going.forEach { t ->
                    Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(6.dp)) {
                            Text(t.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            if (t.about.isNotEmpty()) Text(t.about, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            val part = t.part
                            if (part == null) LinearProgressIndicator(Modifier.fillMaxWidth()) else LinearProgressIndicator({ part }, Modifier.fillMaxWidth())
                        }
                        IconButton({ m.cancel(t) }) { Icon(Icons.Default.Close, "Cancel") }
                    }
                }
                if (!may && going.any { it.long }) TextButton({ ask.launch(permission) }, Modifier.padding(start = 4.dp)) { Text("Tell me when it's done") }
            }
        }
    }
}

// ---- the files ---------------------------------------------------------------------------------

@Composable
private fun Body(m: Model, touch: Touch) {
    val shown = m.listed
    // Keeps where each place was scrolled to, for coming back to it.
    val places = rememberSaveableStateHolder()
    when {
        !m.loaded && !m.refreshing -> Message(painterResource(R.drawable.ic_file), "Your files couldn't be loaded", null) { Button(m::refresh) { Text("Try again") } }
        m.place.view == "chats" -> ChatsPage(m)
        m.place.view == "spaces" -> SpacesPage(m)
        m.place.view == "space" && m.spaces.failed -> Message(painterResource(R.drawable.ic_space), "This space couldn't be loaded", null) { Button({ m.reload() }) { Text("Try again") } }
        m.place.view == "chat" && m.chats.failed -> Message(painterResource(R.drawable.ic_chats), "This chat couldn't be loaded", null) { Button({ m.reload() }) { Text("Try again") } }
        shown == null || m.place.view == "space" && shown.place != m.place || m.place.view == "chat" && (m.chats.loading || shown.place != m.place) -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        else -> places.SaveableStateProvider("${shown.place.view} ${shown.place.folder} ${shown.words} ${shown.picks}") {
            val (place, words) = shown
            val none = if (shown.start) m.overview.files == 0 && m.overview.folders.isEmpty() else m.listing.files.isEmpty() && m.listing.folders.isEmpty()
            when {
                place.view == "places" && !shown.looking -> PlacesPage(m)
                place.view == "people" && !shown.looking -> PeoplePage(m)
                place.view == "storage" && !shown.looking -> m.room?.let { StoragePage(m, it, touch.more) }
                place.view == "vault" && m.vault != "open" -> VaultDoor(m)
                none && place.view == "chat" -> if (words.isEmpty()) Message(painterResource(R.drawable.ic_chats), "Nothing here yet", "There are no files of this kind in this chat.") else Message(rememberVectorPainter(Icons.Default.Search), "Nothing found", "No file in this chat fits “$words”.")
                none && shown.looking && m.inside?.any == true -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    InsideStrips(m.inside!!, m)
                    Text("No names match", Modifier.padding(16.dp), MaterialTheme.colorScheme.onSurfaceVariant)
                }
                none && place.view == "person" -> Message(painterResource(R.drawable.ic_people), "Nobody here", "This person isn't in your photos any more.")
                none && shown.looking -> Message(rememberVectorPainter(Icons.Default.Search), "Nothing found", if (shown.picks.any || m.understood.isNotEmpty()) "No file here is like that." else "No file here is called “$words”.")
                none && place.view == "space" -> Message(painterResource(R.drawable.ic_space), if (place.folder.count { it == '/' } == 1) "Nothing here yet" else "This folder is empty", if (m.spaces.now?.add == true) "Press New to add files, or choose “Add to a space” in a file's menu." else "Files the owner adds show up here.")
                none && place.view in listOf("home", "folder") -> Message(painterResource(R.drawable.ic_folder), if (place.view == "home") "No files yet" else "This folder is empty", "Press New to add files.")
                none && place.view == "vault" -> Message(rememberVectorPainter(Icons.Default.Lock), "Your vault is empty", "Files you add here are encrypted on this phone before they're uploaded.")
                none && place.view == "offline" -> Message(painterResource(R.drawable.ic_offline), "No offline files", "Open a file's menu and choose “Keep offline” to use it without internet.")
                none && place.view in listOf("duplicates", "missing") -> Message(rememberVectorPainter(Icons.Default.CheckCircle), if (place.view == "missing") "Every file is complete" else "Nothing is stored twice", null)
                none && place.view == "trash" -> Message(rememberVectorPainter(Icons.Default.Delete), "The trash is empty", null)
                none -> Message(painterResource(R.drawable.ic_file), "No ${place.title.lowercase()} yet", null)
                shown.start -> Home(m, touch)
                place.view in listOf("photos", "person") && !shown.looking -> Photos(m.listing.files, touch)
                else -> Listed(m.listing, m.grid && !shown.looking, place.view !in listOf("vault", "chat", "space") && (place.view != "folder" || shown.looking), touch, m)
            }
        }
    }
}

/** In a scrolling page, so pulling down refreshes here too. */
@Composable
internal fun Message(icon: Painter, title: String, text: String?, more: @Composable () -> Unit = {}) = BoxWithConstraints {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).padding(32.dp),
        Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
    ) {
        Icon(icon, null, Modifier.size(56.dp), MaterialTheme.colorScheme.onSurfaceVariant)
        Text(title, style = MaterialTheme.typography.titleLarge)
        if (text != null) Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
        more()
    }
}

private val room = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp)
private fun LazyGridScope.heading(words: String) = item(words, { GridItemSpan(maxLineSpan) }, "heading") {
    Text(words, Modifier.padding(top = 12.dp, bottom = 4.dp), style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun Home(m: Model, touch: Touch) = LazyVerticalGrid(
    GridCells.Adaptive(132.dp), Modifier.fillMaxSize(), contentPadding = room, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
) {
    val o = m.overview
    val (day, years) = m.memories
    item("kinds", { GridItemSpan(maxLineSpan) }) {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(listOf("recent" to R.drawable.ic_recent, "places" to R.drawable.ic_place, "people" to R.drawable.ic_people, "videos" to R.drawable.ic_video, "music" to R.drawable.ic_audio, "documents" to R.drawable.ic_document, "vault" to R.drawable.ic_lock, "offline" to R.drawable.ic_offline, "trash" to R.drawable.ic_restore, "storage" to R.drawable.ic_storage, "chats" to R.drawable.ic_chats, "spaces" to R.drawable.ic_space)) { (view, icon) ->
                val to = Place(view)
                AssistChip({ touch.go(to) }, { Text(to.title) }, leadingIcon = { Icon(painterResource(icon), null, Modifier.size(AssistChipDefaults.IconSize)) })
            }
        }
    }
    if (o.folders.isNotEmpty()) heading("Folders")
    items(o.folders, { "folder ${it.path}" }, contentType = { "folder" }) { FolderCard(it, touch) }
    if (years.isNotEmpty()) {
        heading(day)
        item("years", { GridItemSpan(maxLineSpan) }) { LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) { items(years, { it.title }) { MemoryCard(it) { f -> if (f.kind == "photo") m.look(f, it.files) else touch.open(f) } } } }
    }
    if (o.recent.isNotEmpty()) heading("Recent")
    items(o.recent, { it.key }, contentType = { "tile" }) { Tile(it, touch) }
    item("total", { GridItemSpan(maxLineSpan) }) {
        Text("${size(o.bytes)} · ${count(o.files)}", Modifier.clickable(role = Role.Button) { touch.go(Place("storage")) }.padding(top = 8.dp, bottom = 8.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** One earlier year, with its first photo. */
@Composable
private fun MemoryCard(y: Memory, open: (Item) -> Unit) {
    val cover = y.files.firstOrNull { it.kind == "photo" } ?: y.files[0]
    Box(Modifier.size(200.dp, 130.dp).clip(RoundedCornerShape(16.dp)).clickable { open(cover) }) {
        Picture(cover, Modifier.fillMaxSize())
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = .75f)))).padding(14.dp, 28.dp, 14.dp, 10.dp)) {
            Text(y.title, color = Color.White, style = MaterialTheme.typography.titleMedium)
            Text("${DateUtils.formatDateTime(LocalContext.current, y.date, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR)} · ${count(y.files.size)}", color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** Like every gallery: small squares, by month. */
@Composable
private fun Photos(files: List<Item>, touch: Touch) {
    val context = LocalContext.current
    val months = remember(files) {
        files.groupBy { DateUtils.formatDateTime(context, it.date, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_NO_MONTH_DAY or DateUtils.FORMAT_SHOW_YEAR) }.toList()
    }
    LazyVerticalGrid(
        GridCells.Adaptive(110.dp), Modifier.fillMaxSize(), staysOnTop(files), contentPadding = PaddingValues(bottom = 24.dp), horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        months.forEach { (month, photos) ->
            item(month, { GridItemSpan(maxLineSpan) }, "heading") { Text(month, Modifier.padding(16.dp, 16.dp, 16.dp, 8.dp), style = MaterialTheme.typography.titleMedium) }
            items(photos, { it.key }, contentType = { "photo" }) { f -> Mark(f, touch) { Picture(f, Modifier.aspectRatio(1f).press(f, touch).semantics { contentDescription = f.name }) } }
        }
    }
}

@Composable
private fun Listed(l: Listing, grid: Boolean, places: Boolean, touch: Touch, m: Model) = LazyVerticalGrid(
    if (grid) GridCells.Adaptive(132.dp) else GridCells.Fixed(1), Modifier.fillMaxSize(), staysOnTop(remember(l, m.inside) { Any() }),
    contentPadding = if (grid) room else PaddingValues(top = 4.dp, bottom = 96.dp),
    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(if (grid) 12.dp else 0.dp),
) {
    m.inside?.takeIf { it.any }?.let { item("inside", { GridItemSpan(maxLineSpan) }) { InsideStrips(it, m) } }
    items(l.folders, { "folder ${it.path}" }, contentType = { "folder" }) { d ->
        if (grid) FolderCard(d, touch) else ListItem(
            { Text(d.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.press(d, touch),
            supportingContent = { Text("${count(d.files)} · ${size(d.bytes)}") },
            leadingContent = { Box(Modifier.size(48.dp), Alignment.Center) { Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(32.dp), tint(d)) } },
        )
    }
    items(l.files, { it.key }, contentType = { "file" }) { f ->
        if (grid) Tile(f, touch) else ListItem(
            { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.press(f, touch),
            colors = if (f.key in touch.chosen()) ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.secondaryContainer) else ListItemDefaults.colors(),
            supportingContent = { Text(about(f) + if (places && f.folder != "/") " · ${f.folder.trim('/')}" else "", maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingContent = { Mark(f, touch) { Picture(f, Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)), small = true) } },
            trailingContent = { IconButton({ touch.more(f) }) { Icon(Icons.Default.MoreVert, "More for ${f.name}") } },
        )
    }
    if (m.place.view == "chat" && m.chats.more) item("more", { GridItemSpan(maxLineSpan) }) {
        LaunchedEffect(l.files.size) { m.chats.loadMore() }
        Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { CircularProgressIndicator(Modifier.size(28.dp)) }
    }
}

/** Lists hold on to their first line, so what comes in above it (after "Undo", or a new upload) would be out of sight. At the top it's shown instead. */
@Composable
private fun staysOnTop(shown: Any): LazyGridState {
    val state = rememberLazyGridState()
    val last = remember { arrayOf(shown) }
    SideEffect {
        if (last[0] !== shown && state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset == 0) state.requestScrollToItem(0)
        last[0] = shown
    }
    return state
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.press(f: Item, touch: Touch) = combinedClickable(onLongClickLabel = "Choose", onLongClick = { touch.hold(f) }, onClick = { touch.open(f) })
@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.press(d: Folder, touch: Touch) = combinedClickable(onLongClickLabel = "More", onLongClick = { touch.folder(d) }, onClick = { touch.go(placeAt(d.path)) })

/** A tick over what's chosen. */
@Composable
private fun Mark(f: Item, touch: Touch, what: @Composable () -> Unit) = Box {
    what()
    if (f.key in touch.chosen()) Box(Modifier.matchParentSize().clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = .45f)), Alignment.Center) {
        Icon(Icons.Default.CheckCircle, "Chosen", tint = MaterialTheme.colorScheme.onPrimary)
    }
}

@Composable
private fun FolderCard(d: Folder, touch: Touch) = Card(Modifier.clip(CardDefaults.shape).press(d, touch)) {
    Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(2.dp)) {
        Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(36.dp), tint(d))
        Spacer(Modifier.height(4.dp))
        Text(d.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
        Text("${count(d.files)} · ${size(d.bytes)}", maxLines = 1, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Tile(f: Item, touch: Touch) = Column(Modifier.clip(RoundedCornerShape(12.dp)).press(f, touch)) {
    Mark(f, touch) { Picture(f, Modifier.fillMaxWidth().aspectRatio(4 / 3f).clip(RoundedCornerShape(12.dp))) }
    Column(Modifier.padding(4.dp, 6.dp)) {
        Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        Text(about(f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The file's picture, or an icon for its kind. */
@Composable
fun Picture(f: Item, modifier: Modifier, small: Boolean = false) = Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh), Alignment.Center) {
    val picture by smallPicture(f)
    val icon = when (f.kind) { "photo" -> R.drawable.ic_photo; "video" -> R.drawable.ic_video; "audio" -> R.drawable.ic_audio; "document" -> R.drawable.ic_document; else -> R.drawable.ic_file }
    if (picture == null) Icon(painterResource(icon), null, Modifier.size(if (small) 24.dp else 36.dp), MaterialTheme.colorScheme.onSurfaceVariant)
    AnimatedVisibility(picture != null, enter = fadeIn(), exit = ExitTransition.None) {
        picture?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
    }
    if (f.seconds > 0 && !small) Text(
        DateUtils.formatElapsedTime(f.seconds.toLong()), Modifier.align(Alignment.BottomEnd).padding(6.dp).background(Color.Black.copy(alpha = .65f), CircleShape).padding(horizontal = 8.dp, vertical = 2.dp),
        Color.White, style = MaterialTheme.typography.labelSmall,
    )
}

@Composable
private fun star(full: Boolean) = if (full) rememberVectorPainter(Icons.Default.Star) else painterResource(R.drawable.ic_star_border)

@Composable
private fun Choice(words: String, icon: Painter, act: () -> Unit) =
    ListItem({ Text(words) }, Modifier.clickable(role = Role.Button, onClick = act), leadingContent = { Icon(icon, null) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent))

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FolderSheet(d: Folder, m: Model, close: () -> Unit) = ModalBottomSheet(close) {
    Column(Modifier.navigationBarsPadding()) {
        ListItem(
            { Text(d.name, maxLines = 2, overflow = TextOverflow.Ellipsis) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            leadingContent = { Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(40.dp), tint(d)) }, supportingContent = { Text("${count(d.files)} · ${size(d.bytes)}") },
        )
        HorizontalDivider()
        Choice("Open", painterResource(R.drawable.ic_folder)) { close(); m.go(placeAt(d.path)) }
        // In a shared space, folders are only names on files.
        if (d.path.startsWith("/space:")) return@Column
        Choice("Rename", rememberVectorPainter(Icons.Default.Edit)) { close(); m.asking = Asking.RenameFolder(d) }
        Choice("Upload link", painterResource(R.drawable.ic_link)) { close(); m.pages.add(Page.Upload(d)) }
        Choice("Album link", painterResource(R.drawable.ic_photo)) { close(); m.pages.add(Page.Album(d.path, d.name)) }
        Choice("Delete", rememberVectorPainter(Icons.Default.Delete)) { close(); m.asking = Asking.DeleteFolder(d) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ItemSheet(f: Item, m: Model, close: () -> Unit, save: () -> Unit) = ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    @Composable fun Do(words: String, icon: Painter, act: () -> Unit) = Choice(words, icon) { close(); act() }
    val one = listOf(f)
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        ListItem(
            { Text(f.name, maxLines = 2, overflow = TextOverflow.Ellipsis) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent), leadingContent = { Picture(f, Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)), small = true) },
            supportingContent = {
                Text(listOfNotNull(about(f), if (f.vault) "In your private vault" else if (f.by.isNotEmpty()) "In a shared space" else if (f.chat) "In a Telegram chat" else if (f.folder == "/") "Not in a folder" else "In ${f.folder.trim('/')}", f.tags.joinToString(" ") { "#$it" }.ifEmpty { null }, f.note).joinToString("\n"))
            },
        )
        HorizontalDivider()
        if (m.place.view == "trash") {
            Do("Restore", painterResource(R.drawable.ic_restore)) { m.restore(one) }
            Do("Delete for good", rememberVectorPainter(Icons.Default.Delete)) { m.asking = Asking.DeleteForever(one) }
            Do("Details", rememberVectorPainter(Icons.Default.Info)) { m.details(f) }
            return@Column
        }
        val over = m.viewing != null || m.films.deck != null || m.reader.levels.isNotEmpty()
        if (!over) Do("Open", painterResource(R.drawable.ic_file)) { m.open(f) }
        if (f.chat) Do(if (f.by.isEmpty()) "Copy to Nimbus" else "Copy to my files", painterResource(R.drawable.ic_copy)) { m.asking = Asking.Take(one) }
        if (over || f.opens != null) Do("Open in another app", painterResource(R.drawable.ic_file)) { m.films.deck?.player?.pause(); m.hand(f, After.Open) }
        if (!f.chat) Do("Details", rememberVectorPainter(Icons.Default.Info)) { m.details(f) }
        if (f.complete) {
            if (!f.vault) Do("Share", rememberVectorPainter(Icons.Default.Share)) { m.hand(f, After.Share) }
            Do("Save a copy", painterResource(R.drawable.ic_save), save)
            if (!f.chat) Do(offlineWords(one), painterResource(R.drawable.ic_offline)) { m.keepOffline(one) }
        }
        if (f.chat) {
            if (f.mine) Do("Rename", rememberVectorPainter(Icons.Default.Edit)) { m.asking = Asking.Rename(f) }
            if (f.mine) Do("Move to…", painterResource(R.drawable.ic_move)) { m.asking = Asking.Put(one, false) }
            if (f.canRemove) Do("Delete", rememberVectorPainter(Icons.Default.Delete)) { m.asking = Asking.RemoveShared(one) }
            return@Column
        }
        Do(if (f.favorite) "Remove from favorites" else "Add to favorites", star(f.favorite)) { m.favorite(one) }
        m.person?.takeIf { m.place.view == "person" }?.let { p -> Do(notWords(p), painterResource(R.drawable.ic_people)) { m.viewing = null; m.notPerson(p, one) } }
        Do("Rename", rememberVectorPainter(Icons.Default.Edit)) { m.asking = Asking.Rename(f) }
        if (!f.vault) Do("Move to…", painterResource(R.drawable.ic_move)) { m.asking = Asking.Put(one, false) }
        if (f.complete && !f.vault) Do("Copy to…", painterResource(R.drawable.ic_copy)) { m.asking = Asking.Put(one, true) }
        if (f.complete && !f.vault) Do("Send to a chat", painterResource(R.drawable.ic_chats)) { m.chats.sending(one) }
        if (f.complete && !f.vault) Do("Add to a space", painterResource(R.drawable.ic_space)) { m.spaces.adding(one) }
        if (f.complete && !f.vault) Do("Make a ZIP", painterResource(R.drawable.ic_file)) { m.asking = Asking.Zip(one) }
        Do("Tags and note", painterResource(R.drawable.ic_tag)) { m.asking = Asking.Tags(one) }
        if (!f.vault && m.place != Place("folder", f.folder)) Do("Show in its folder", painterResource(R.drawable.ic_folder)) { m.viewing = null; m.films.close(); m.reader.close(); m.go(Place("folder", f.folder)) }
        Do(if (f.vault) "Delete for good" else "Move to trash", rememberVectorPainter(Icons.Default.Delete)) { m.trash(one) }
    }
}

// ---- words -------------------------------------------------------------------------------------

private fun offlineWords(files: List<Item>) = if (!files.all { it.offline }) "Keep offline" else if (files.size == 1) "Remove offline copy" else "Remove offline copies"
private fun tint(d: Folder) = Color(android.graphics.Color.parseColor(d.colour))
@Composable fun size(bytes: Long): String = Formatter.formatShortFileSize(LocalContext.current, bytes)
@Composable private fun about(f: Item) =
    (if (f.favorite) "★ " else if (f.by.isNotEmpty()) "${f.by} · " else "") + size(f.size) + " · " + if (f.copy) "Extra copy" else if (f.offline) "Offline" else DateUtils.formatDateTime(LocalContext.current, f.date, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR or DateUtils.FORMAT_ABBREV_MONTH)

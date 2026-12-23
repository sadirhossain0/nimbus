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
private class Touch(val open: (Item) -> Unit, val more: (Item) -> Unit, val go: (Place) -> Unit)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Files(m: Model) {
    val snack = remember { SnackbarHostState() }
    LaunchedEffect(m.said) { m.said?.let { snack.showSnackbar(it); m.said = null } }
    BackHandler(m.query != null || m.canGoBack) { m.back() }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { m.upload(it) }
    var sheet by remember { mutableStateOf<Item?>(null) }
    var saving by remember { mutableStateOf<Item?>(null) }
    val save = rememberLauncherForActivityResult(SaveAs()) { to -> saving?.let { f -> to?.let { m.saveCopy(f, it) } }; saving = null }
    val haptic = LocalHapticFeedback.current
    val touch = remember(m) { Touch(m::open, { haptic.performHapticFeedback(HapticFeedbackType.LongPress); sheet = it }, m::go) }
    // Beside the files instead of below them where there's room for it.
    val wide = LocalConfiguration.current.screenWidthDp >= 600
    val at = tabs.indexOfFirst { it.to.view == m.place.view }.takeIf { it >= 0 } ?: 0

    Row(Modifier.fillMaxSize()) {
        if (wide) NavigationRail {
            tabs.forEachIndexed { i, t -> NavigationRailItem(i == at, { m.tab(t.to) }, { Icon(t.icon(), null) }, label = { Text(t.name) }) }
        }
        Scaffold(
            Modifier.weight(1f),
            topBar = { Bar(m) },
            snackbarHost = { SnackbarHost(snack) },
            floatingActionButton = {
                if (m.loaded && m.query == null && m.place.view in listOf("home", "folder"))
                    ExtendedFloatingActionButton({ Text("Upload") }, { Icon(Icons.Default.Add, null) }, { pick.launch(arrayOf("*/*")) })
            },
            bottomBar = {
                Column {
                    Transfers(m, last = wide)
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
                PullToRefreshBox(m.refreshing && m.loaded, m::refresh, Modifier.fillMaxSize()) { Body(m, touch) }
            }
        }
    }
    sheet?.let { f -> ItemSheet(f, m, { sheet = null }) { saving = f; save.launch(f.name to f.mime) } }
    m.viewing?.let { (photos, first) -> Viewer(m, photos, first, more = { sheet = it }) }
}

/** "Save as", with the file's own kind, so Android keeps the name's ending. */
private class SaveAs : androidx.activity.result.contract.ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: android.content.Context, input: Pair<String, String>) =
        ActivityResultContracts.CreateDocument(input.second.ifEmpty { "application/octet-stream" }).createIntent(context, input.first)
    override fun parseResult(resultCode: Int, intent: android.content.Intent?) = intent.takeIf { resultCode == android.app.Activity.RESULT_OK }?.data
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Bar(m: Model) {
    val query = m.query
    if (query != null) {
        val focus = remember { FocusRequester() }
        val keyboard = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.requestFocus() }
        TopAppBar(
            title = {
                TextField(
                    query, m::search, Modifier.fillMaxWidth().focusRequester(focus), singleLine = true, placeholder = { Text("Search names and tags") },
                    colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { keyboard.clearFocus() }),
                    trailingIcon = { if (query.isNotEmpty()) IconButton({ m.search("") }) { Icon(Icons.Default.Close, "Clear") } },
                )
            },
            navigationIcon = { IconButton(m::back) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Close search") } },
        )
        return
    }
    var menu by remember { mutableStateOf(false) }
    var sorting by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    TopAppBar(
        title = { Text(m.place.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = { if (tabs.none { it.to == m.place }) IconButton(m::back) { Icon(Icons.AutoMirrored.Default.ArrowBack, "Back") } },
        actions = {
            IconButton({ m.search("") }, enabled = m.loaded) { Icon(Icons.Default.Search, "Search") }
            // Photos are always a grid in order of time, and the first page has neither.
            if (m.place.view !in listOf("home", "photos")) {
                IconButton({ m.look(!m.grid) }) { Icon(painterResource(if (m.grid) R.drawable.ic_document else R.drawable.ic_grid), if (m.grid) "Show as a list" else "Show as tiles") }
                Box {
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
                    DropdownMenuItem({ Text("Refresh") }, { menu = false; m.refresh() })
                    DropdownMenuItem({ Text("Sign out") }, { menu = false; leaving = true })
                }
            }
        },
    )
    if (leaving) AlertDialog(
        { leaving = false }, title = { Text("Sign out of this device?") }, text = { Text("Your files stay in Telegram.") },
        confirmButton = { TextButton({ leaving = false; m.signOut() }) { Text("Sign out") } }, dismissButton = { TextButton({ leaving = false }) { Text("Cancel") } },
    )
}

@Composable
private fun Transfers(m: Model, last: Boolean) {
    val going = m.transfers.filter { it.visible }
    AnimatedVisibility(going.isNotEmpty()) {
        Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
            Column((if (last) Modifier.navigationBarsPadding() else Modifier).padding(vertical = 4.dp)) {
                going.forEach { t ->
                    Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(6.dp)) {
                            Text(t.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            val part = t.part
                            if (part == null) LinearProgressIndicator(Modifier.fillMaxWidth()) else LinearProgressIndicator({ part }, Modifier.fillMaxWidth())
                        }
                        IconButton({ m.cancel(t) }) { Icon(Icons.Default.Close, "Cancel") }
                    }
                }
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
        shown == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        else -> places.SaveableStateProvider("${shown.first.view} ${shown.first.folder} ${shown.second}") {
            val (place, words) = shown
            val none = if (place.view == "home" && words.isEmpty()) m.overview.files == 0 && m.overview.folders.isEmpty() else m.listing.files.isEmpty() && m.listing.folders.isEmpty()
            when {
                none && words.isNotEmpty() -> Message(rememberVectorPainter(Icons.Default.Search), "Nothing found", "No file here is called “$words”.")
                none && place.view in listOf("home", "folder") -> Message(painterResource(R.drawable.ic_folder), if (place.view == "home") "No files yet" else "This folder is empty", "Press Upload to add files.")
                none -> Message(painterResource(R.drawable.ic_file), "No ${place.title.lowercase()} yet", null)
                place.view == "home" && words.isEmpty() -> Home(m.overview, touch)
                place.view == "photos" && words.isEmpty() -> Photos(m.listing.files, touch)
                else -> Listed(m.listing, m.grid && words.isEmpty(), place.view != "folder" || words.isNotEmpty(), touch)
            }
        }
    }
}

/** In a scrolling page, so pulling down refreshes here too. */
@Composable
private fun Message(icon: Painter, title: String, text: String?, more: @Composable () -> Unit = {}) = BoxWithConstraints {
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
private fun Home(o: Overview, touch: Touch) = LazyVerticalGrid(
    GridCells.Adaptive(132.dp), Modifier.fillMaxSize(), contentPadding = room, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
) {
    item("kinds", { GridItemSpan(maxLineSpan) }) {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(listOf("recent" to R.drawable.ic_recent, "videos" to R.drawable.ic_video, "music" to R.drawable.ic_audio, "documents" to R.drawable.ic_document)) { (view, icon) ->
                val to = Place(view)
                AssistChip({ touch.go(to) }, { Text(to.title) }, leadingIcon = { Icon(painterResource(icon), null, Modifier.size(AssistChipDefaults.IconSize)) })
            }
        }
    }
    if (o.folders.isNotEmpty()) heading("Folders")
    items(o.folders, { "folder ${it.path}" }, contentType = { "folder" }) { FolderCard(it, touch) }
    if (o.recent.isNotEmpty()) heading("Recent")
    items(o.recent, { it.key }, contentType = { "tile" }) { Tile(it, touch) }
    item("total", { GridItemSpan(maxLineSpan) }) {
        Text("${size(o.bytes)} · ${count(o.files)}", Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
        GridCells.Adaptive(110.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp), horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        months.forEach { (month, photos) ->
            item(month, { GridItemSpan(maxLineSpan) }, "heading") { Text(month, Modifier.padding(16.dp, 16.dp, 16.dp, 8.dp), style = MaterialTheme.typography.titleMedium) }
            items(photos, { it.key }, contentType = { "photo" }) { f -> Picture(f, Modifier.aspectRatio(1f).press(f, touch).semantics { contentDescription = f.name }) }
        }
    }
}

@Composable
private fun Listed(l: Listing, grid: Boolean, places: Boolean, touch: Touch) = LazyVerticalGrid(
    if (grid) GridCells.Adaptive(132.dp) else GridCells.Fixed(1), Modifier.fillMaxSize(),
    contentPadding = if (grid) room else PaddingValues(top = 4.dp, bottom = 96.dp),
    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(if (grid) 12.dp else 0.dp),
) {
    items(l.folders, { "folder ${it.path}" }, contentType = { "folder" }) { d ->
        if (grid) FolderCard(d, touch) else ListItem(
            { Text(d.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.clickable { touch.go(Place("folder", d.path)) },
            supportingContent = { Text("${count(d.files)} · ${size(d.bytes)}") },
            leadingContent = { Box(Modifier.size(48.dp), Alignment.Center) { Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(32.dp), tint(d)) } },
        )
    }
    items(l.files, { it.key }, contentType = { "file" }) { f ->
        if (grid) Tile(f, touch) else ListItem(
            { Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }, Modifier.press(f, touch),
            supportingContent = { Text(about(f) + if (places && f.folder != "/") " · ${f.folder.trim('/')}" else "", maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingContent = { Picture(f, Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)), small = true) },
            trailingContent = { IconButton({ touch.more(f) }) { Icon(Icons.Default.MoreVert, "More for ${f.name}") } },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.press(f: Item, touch: Touch) = combinedClickable(onLongClickLabel = "More", onLongClick = { touch.more(f) }, onClick = { touch.open(f) })

@Composable
private fun FolderCard(d: Folder, touch: Touch) = Card({ touch.go(Place("folder", d.path)) }) {
    Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(2.dp)) {
        Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(36.dp), tint(d))
        Spacer(Modifier.height(4.dp))
        Text(d.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
        Text("${count(d.files)} · ${size(d.bytes)}", maxLines = 1, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Tile(f: Item, touch: Touch) = Column(Modifier.clip(RoundedCornerShape(12.dp)).press(f, touch)) {
    Picture(f, Modifier.fillMaxWidth().aspectRatio(4 / 3f).clip(RoundedCornerShape(12.dp)))
    Column(Modifier.padding(4.dp, 6.dp)) {
        Text(f.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        Text(about(f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The file's picture, or an icon for its kind. */
@Composable
private fun Picture(f: Item, modifier: Modifier, small: Boolean = false) = Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh), Alignment.Center) {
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ItemSheet(f: Item, m: Model, close: () -> Unit, save: () -> Unit) = ModalBottomSheet(close) {
    val clear = ListItemDefaults.colors(containerColor = Color.Transparent)
    @Composable fun Choice(words: String, icon: Painter, act: () -> Unit) =
        ListItem({ Text(words) }, Modifier.clickable(role = Role.Button) { close(); act() }, leadingContent = { Icon(icon, null) }, colors = clear)
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        ListItem(
            { Text(f.name, maxLines = 2, overflow = TextOverflow.Ellipsis) }, colors = clear, leadingContent = { Picture(f, Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)), small = true) },
            supportingContent = { Text("${about(f)}\n${if (f.folder == "/") "Not in a folder" else "In ${f.folder.trim('/')}"}") },
        )
        HorizontalDivider()
        if (m.viewing == null) Choice("Open", painterResource(R.drawable.ic_file)) { m.open(f) }
        if (f.complete) {
            Choice("Share", rememberVectorPainter(Icons.Default.Share)) { m.hand(f, After.Share) }
            Choice("Save a copy", painterResource(R.drawable.ic_save), save)
        }
        if (m.place != Place("folder", f.folder)) Choice("Show in its folder", painterResource(R.drawable.ic_folder)) { m.viewing = null; m.go(Place("folder", f.folder)) }
    }
}

// ---- words -------------------------------------------------------------------------------------

private fun tint(d: Folder) = Color(android.graphics.Color.parseColor(d.colour))
private fun count(n: Int) = if (n == 1) "1 file" else "$n files"
@Composable private fun size(bytes: Long): String = Formatter.formatShortFileSize(LocalContext.current, bytes)
@Composable private fun about(f: Item) =
    (if (f.favorite) "★ " else "") + size(f.size) + " · " + DateUtils.formatDateTime(LocalContext.current, f.date, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR or DateUtils.FORMAT_ABBREV_MONTH)

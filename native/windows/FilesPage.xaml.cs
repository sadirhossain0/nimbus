using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace Nimbus;

/// <summary>The files: the side list, the first page, tiles and lines, search, and what's being moved.</summary>
public partial class FilesPage : UserControl
{
    /// <summary>Name for the engine ("home" is only here), icon, and its number in the overview.</summary>
    private static readonly (string View, string Icon)[] Views =
        [("home", "\uE80F"), ("recent", "\uE81C"), ("favorites", "\uE734"), ("all", "\uE8FD"), ("photos", "\uE91B"), ("videos", "\uE714"), ("places", "\uE707"), ("people", "\uE716"), ("music", "\uE8D6"), ("documents", "\uE8A5"), ("vault", "\uE72E"), ("offline", "\uE896"), ("trash", "\uE74D"), ("storage", "\uEDA2"), ("chats", "\uE8F2"), ("spaces", "\uE902")];
    private static readonly (string Id, string Words)[] Orders = [("newest", "Newest first"), ("oldest", "Oldest first"), ("name", "Name"), ("largest", "Largest first")];

    public MainWindow Main { get; set; } = null!;
    /// <summary>What's on screen now: the place, and what was searched for.</summary>
    public (Place Place, string Words)? Shown { get; private set; }
    public IReadOnlyList<Entry> Entries { get; private set; } = [];

    /// <summary>What lies over the files while it's open.</summary>
    public PhotoPage Photo { get; }
    public FilmPage Films { get; }
    public MusicBar Music { get; }
    public Outside Outside { get; }
    private readonly EditPage editor;
    public EditPage Editor => editor;
    private Memories? memories;
    private string remembered = "";
    public ReadPage Read { get; }
    public MapPage Map { get; }
    public ScanPage Scan { get; }
    public bool Covered => Viewing;
    private bool Viewing => Scan.IsVisible || Read.IsVisible || Photo.IsVisible || Films.IsVisible || editor.IsVisible;

    private Place place = new("home");
    private readonly Stack<Place> before = new();
    private readonly ObservableCollection<Job> jobs = [];
    private readonly Likes likes = Likes.Read();
    private bool loaded, refreshing, listingSide;
    /// <summary>Whether what's on screen now was picked with filters.</summary>
    private bool filtered;
    /// <summary>Which listing was asked for last: a slow earlier answer must not replace a later one.</summary>
    private int turn, ops, saying, across = 4;
    private string side = "";
    /// <summary>Tags used before.</summary>
    private string[] known = [];

    public FilesPage()
    {
        InitializeComponent();
        (Photo, editor) = (new(this) { Visibility = Visibility.Collapsed }, new(this) { Visibility = Visibility.Collapsed });
        Outside = new(this);
        Films = new(this) { Visibility = Visibility.Collapsed };
        Read = new(this) { Visibility = Visibility.Collapsed };
        Scan = new(this) { Visibility = Visibility.Collapsed };
        Music = new(this);
        MapPlace.Content = Map = new(this) { Visibility = Visibility.Collapsed };
        Music.Panel.IsVisibleChanged += (_, _) => Map.Margin = new(0, 0, Music.Panel.IsVisible ? Music.Panel.Width : 0, 0);
        MusicPlace.Child = Music.Bar;
        Grid.SetColumn(Music.Panel, 1);
        Music.Panel.HorizontalAlignment = HorizontalAlignment.Right;
        All.Children.Add(Music.Panel);
        foreach (UIElement x in new UIElement[] { Photo, Photo.Air, editor, Films, Read, Scan })
        {
            Grid.SetColumnSpan(x, 2);
            Panel.SetZIndex(x, 1);
            All.Children.Add(x);
            x.IsVisibleChanged += (_, _) => Map.Cover(Viewing);
        }
        Jobs.ItemsSource = jobs;
        var (rolls, go) = Moves.Roll("Upload", c => new TextBlock { Text = c });
        UploadWords.Content = rolls;
        Upload.Pointed(go);
        ConnectChats();
        ConnectSpaces();
        foreach (var (id, words) in Orders)
        {
            var item = new MenuItem { Header = words, IsCheckable = true, IsChecked = id == likes.Sort };
            item.Click += async (_, _) =>
            {
                foreach (MenuItem x in Sorts.Items) x.IsChecked = x == item;
                likes.Sort = id;
                likes.Write();
                await List(true);
            };
            Sorts.Items.Add(item);
        }
        Loaded += (_, _) => { Main.Closed += (_, _) => { if (Films.IsSmall) Films.Close(); }; Window.GetWindow(this).PreviewKeyDown += OnWindowKey; Window.GetWindow(this).PreviewMouseDown += (_, e) => { if (e.ChangedButton == MouseButton.XButton1 && IsVisible) { if (editor.IsVisible) return; if (Scan.IsVisible) _ = Scan.Back(); else if (Read.IsVisible) Read.Back(); else if (Photo.IsVisible) Photo.Close(); else if (Films.IsVisible) Films.Close(); else GoBack(); } }; };
    }

    private string Words => SearchBox.Text.Trim();
    /// <summary>On the first page, with nothing being looked for.</summary>
    private bool OnMap => place.View == "places" && Words == "" && !picks.Any;
    private bool AtStart => place.View == "home" && Words == "" && !picks.Any;

    // ---- loading ---------------------------------------------------------------------------------

    /// <summary>With a list from last time it's on screen at once, and only changes if something did.</summary>
    public async void Enter(bool known)
    {
        loaded = known;
        Update();
        if (known) await List(true);
        Opened();
        await Refresh();
    }

    /// <summary>Nothing of the last account stays on screen.</summary>
    public void Reset()
    {
        turn++;
        place = new("home");
        before.Clear();
        editor.Leave();
        if (Photo.IsVisible) Photo.Close();
        if (Films.Now != null) Films.Close();
        if (Read.IsVisible) Read.Close();
        vault = "";
        if (word != null) word.Password = "";
        shut?.Say("");
        ShowDoor(false);
        Scan.Forget();
        Music.Stop();
        Map.Forget();
        LeavePeople();
        LeaveStorage();
        ForgetChats();
        ForgetSpaces();
        ClearFound();
        person = null;
        memories = null;
        SearchBox.Text = "";
        picks = new();
        Left.Visibility = Chips.Visibility = Visibility.Collapsed;
        (loaded, Shown, Entries, side) = (false, null, [], "");
        Pick([]);
        TrashNote.Visibility = CopiesNote.Visibility = Visibility.Collapsed;
        Rows.ItemsSource = null;
        Side.ItemsSource = null;
        AccountName.Text = Total.Text = "";
        Offline.Visibility = Visibility.Collapsed;
        Thumb.Forget();
        Update();
    }

    private async Task Refresh()
    {
        if (refreshing) return;
        refreshing = true;
        Update();
        await Main.Guarded(async () =>
        {
            try
            {
                var a = (await Engine.Ask("ready"))!;
                Main.Save(a["saved"]);
                AccountName.Text = (string?)a["account"]!["name"] ?? "";
                var changed = (bool)(await Engine.Ask("refresh"))!["changed"]!;
                Offline.Visibility = Visibility.Collapsed;
                if (changed || !loaded)
                {
                    loaded = true;
                    await List(false);
                }
            }
            catch (Problem p) when (p.Code == "OFFLINE" && loaded) { Offline.Visibility = Visibility.Visible; }
        });
        refreshing = false;
        Update();
        if (loaded) await LookForUnfinished();
    }

    private void Update()
    {
        PageTitle.Text = InChat ? ChatName(place.Folder) : place.View != "person" ? place.Title : PersonName == "" ? "No name yet" : PersonName;
        PersonButton.Visibility = place.View == "person" && person != null ? Visibility.Visible : Visibility.Collapsed;
        Back.Visibility = before.Count > 0 || Words != "" || picks.Any ? Visibility.Visible : Visibility.Collapsed;
        UploadMore.IsEnabled = FilterButton.IsEnabled = Upload.IsEnabled = SearchBox.IsEnabled = loaded;
        Busy.Visibility = refreshing ? Visibility.Visible : Visibility.Hidden;
        SearchHint.Visibility = SearchBox.Text == "" ? Visibility.Visible : Visibility.Collapsed;
        ShowSpaceBar();
        FilterButton.Visibility = WithChats || place.View == "spaces" ? Visibility.Collapsed : Visibility.Visible;
        SearchHint.Text = InChat ? "Search this chat" : WithChats ? "Find a chat" : InSpace ? "Search this space" : WithSpaces ? "Find a space" : "Search names and tags";
        LookButton.Visibility = Sort.Visibility = place.View is "chats" or "spaces" || AtStart || OnMap || OnPeople || OnStorage || InVault && !VaultOpen ? Visibility.Collapsed : Visibility.Visible;
        if (InChat) Sort.Visibility = Visibility.Collapsed;
        FilterButton.SetResourceReference(ForegroundProperty, picks.Any ? "AccentTextFillColorPrimaryBrush" : "TextFillColorPrimaryBrush");
        FolderButton.Visibility = Takes ? Visibility.Visible : Visibility.Collapsed;
        LockButton.Visibility = InVault && VaultOpen ? Visibility.Visible : Visibility.Collapsed;
        Upload.Visibility = UploadMore.Visibility = Takes || InVault && VaultOpen ? Visibility.Visible : Visibility.Collapsed;
        FolderButton.IsEnabled = loaded;
        LookButton.Content = likes.Grid ? "\uE8FD" : "\uE80A";
        LookButton.ToolTip = likes.Grid ? "Show as a list (Ctrl+2)" : "Show as tiles (Ctrl+1)";
        System.Windows.Automation.AutomationProperties.SetName(LookButton, likes.Grid ? "Show as a list" : "Show as tiles");
        if (!loaded && !refreshing) Say("\uE774", "Your files couldn't be loaded", "", again: true);
        else if (!loaded) Say("", "Loading your files…", "");
    }

    private void Say(string icon, string title, string text, bool again = false)
    {
        (NoteIcon.Text, NoteTitle.Text, NoteText.Text) = (icon, title, text);
        Again.Visibility = again ? Visibility.Visible : Visibility.Collapsed;
        Note.Visibility = Visibility.Visible;
    }

    // ---- going around ----------------------------------------------------------------------------

    public async void Go(Place to)
    {
        if (to == place) return;
        before.Push(place);
        await Move(to);
    }

    public async void GoBack()
    {
        if (Words != "" || picks.Any)
        {
            picks = new();
            if (Words != "") SearchBox.Text = "";
            else { Update(); await List(true); }
        }
        else if (before.TryPop(out var p)) await Move(p);
    }

    private async Task Move(Place to)
    {
        place = to;
        Map.Leave();
        // What was looked for belongs to the place before.
        SearchBox.TextChanged -= OnSearch;
        SearchBox.Text = "";
        SearchBox.TextChanged += OnSearch;
        picks = new();
        Update();
        await List(true);
    }

    public void Look(bool grid)
    {
        likes.Grid = grid;
        likes.Write();
        Update();
        Lay(false);
    }

    // ---- showing ---------------------------------------------------------------------------------

    /// <summary>top: a new place or order, so from the start of the list.</summary>
    private async Task List(bool top)
    {
        if (!loaded) return;
        var mine = ++turn;
        var (at, words, filters) = (place, Words, picks);
        await Main.Guarded(async () =>
        {
            var over = (await Engine.Ask("overview"))!;
            if (mine != turn) return;
            if (!OnStorage) LeaveStorage();
            CopiesNote.Visibility = Visibility.Collapsed;
            if (!WithChats && place.View != "spaces") LeaveChats();
            vault = (string?)over["vault"] ?? "none";
            Update();
            ShowDoor(at.View == "vault" && !VaultOpen);
            if (at.View == "vault" && !VaultOpen)
            {
                ShowSide(over);
                ShowChips(null);
                (Entries, Shown, filtered) = ([], (at, words), false);
                Pick([]);
                TrashNote.Visibility = Note.Visibility = Visibility.Collapsed;
                Map.Leave();
                LeavePeople();
                ClearFound();
                Lay(true);
                return;
            }
            var home = at.View == "home" && words == "" && !filters.Any;
            ClearFound();
            if (at.View is "chats" or "chat") { await ListChats(over, at, words, top, mine); return; }
            if (at.View == "spaces") { await ListSpaces(over, at, words, top, mine); return; }
            if (at.View is "places" or "people" or "storage" && words == "" && !filters.Any)
            {
                if (mine != turn) return;
                ShowSide(over);
                ShowChips(null);
                (Entries, Shown, filtered) = ([], (at, words), false);
                Pick([]);
                TrashNote.Visibility = Note.Visibility = Visibility.Collapsed;
                Lay(true);
                if (at.View == "people") { Map.Leave(); await ShowPeople(); return; }
                LeavePeople();
                if (at.View == "storage")
                {
                    Map.Leave();
                    var room = (await Engine.Ask("storage"))!;
                    if (mine == turn) DrawStorage(room);
                    return;
                }
                await Map.Show();
                return;
            }
            Map.Leave();
            LeavePeople();
            var request = new { view = at.View switch { "home" or "storage" => "all", "places" or "people" => "photos", var v => v }, folder = at.Folder, query = words, filters = filters.Request(), sort = likes.Sort };
            var list = home ? over : at.View == "space" ? await SpaceFiles(request, at, mine) : await Engine.Ask("list", request);
            if (list == null) return;
            var page = home ? (await Engine.Ask("home"))! : null;
            var old = page?["parts"]!.AsArray().Any(p => (string)p!["is"]! == "memories") == true ? await Engine.Ask("memories") : null;
            var entries = await Task.Run(() => page != null ? OnHome(page) : list["folders"]!.AsArray().Select(f => (Entry)FolderEntry.From(f!)).Concat(list["files"]!.AsArray().Select(f => FileEntry.From(f!))).ToList());
            if (mine != turn) return;
            ShowSide(over);
            first = page;
            if (old != null)
            {
                memories = new([.. old["years"]!.AsArray().Select(y => Memory.From(y!)).OfType<Memory>()]);
                remembered = (string)old["title"]!;
            }
            (Entries, Shown, filtered) = (entries, (at, words), filters.Any);
            if (at.View == "person") { person = list["person"]; Update(); }
            if (at.View == "space") { space = list["space"]; Update(); }
            ShowChips(list["understood"]);
            exts = [.. over["exts"]?.AsArray().Select(t => (string)t!) ?? []];
            known = [.. over["tags"]?.AsArray().Select(t => (string)t!) ?? []];
            Pick(top || home ? [] : Chosen.Ids.Intersect(entries.Select(e => e.Id)).ToList());
            TrashNote.Visibility = at.View == "trash" && entries.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            if (at.View == "duplicates" && entries.Count > 0)
            {
                CopiesText.Text = $"Deleting extra copies frees {Nimbus.Words.Size((long)list["freed"]!)}";
                CopiesNote.Visibility = Visibility.Visible;
            }
            if (entries.Count > 0) Note.Visibility = Visibility.Collapsed;
            else if (words != "" || filters.Any) Say("\uE721", "Nothing found", filters.Any || list["understood"]?.AsArray().Count > 0 ? "No file here is like that." : $"No file here is called “{words}”.");
            else if (at.View == "space") Say("\uE902", at.Folder.Count(c => c == '/') == 1 ? "Nothing here yet" : "This folder is empty", Takes ? "Drop files here, press Upload, or choose “Add to a space” for files you have." : "Files the owner adds show up here.");
            else if (at.View is "home" or "folder") Say("\uE8B7", home ? "No files yet" : "This folder is empty", "Drop files here, or press Upload.");
            else if (at.View == "vault") Say("\uE72E", "Your vault is empty", "Files you add here are encrypted on this computer before they're uploaded.");
            else if (at.View == "offline") Say("\uE896", "No offline files", "Right-click a file and choose “Keep offline” to use it without internet.");
            else if (at.View == "person") Say("\uE716", "Nobody here", "This person isn't in your photos any more.");
            else if (at.View is "duplicates" or "missing") Say("\uE73E", at.View == "missing" ? "Every file is complete" : "Nothing is stored twice", "");
            else if (at.View == "trash") Say("\uE74D", "The trash is empty", "");
            else Say(Views.First(v => v.View == at.View).Icon, $"No {at.Title.ToLower()} yet", "");
            Lay(top);
            if (words != "" && at.View != "space") await LookInside(request, words, mine);
        });
    }

    /// <summary>Puts the entries into rows, as many across as fit.</summary>
    private void Lay(bool top)
    {
        if (Shown is not var (at, words)) return;
        var rows = new List<object>();
        var home = !Listing;
        void Bands(IEnumerable<Entry> all) => rows.AddRange(all.Chunk(across).Select(b => new Band(b, across)));
        if (home) LayHome(rows, Bands);
        else if (likes.Grid)
        {
            Bands(Entries.OfType<FolderEntry>());
            Bands(Entries.OfType<FileEntry>());
        }
        else rows.AddRange(Entries.Select(e => e is FolderEntry f ? (object)new FolderLine(f) : new FileLine((FileEntry)e, at.View == "space" || at.View is not ("vault" or "chat") && (at.View != "folder" || words != "" || filtered))));
        var scroll = Rows.Template.FindName("Scroll", Rows) as ScrollViewer;
        var was = top ? 0 : scroll?.VerticalOffset ?? 0;
        Rows.ItemsSource = rows;
        scroll?.ScrollToVerticalOffset(was);
    }

    private void OnRowsSize(object sender, SizeChangedEventArgs e)
    {
        var fit = Math.Max(2, (int)((e.NewSize.Width - 32) / 180));
        if (fit == across) return;
        across = fit;
        Lay(false);
    }

    private int sideAt = -1;
    private void ShowSide(JsonNode over)
    {
        listingSide = true;
        // A click has chosen it already, so where it was is kept.
        var (list, from) = (Side.ItemsSource, sideAt);
        var now = over["counts"]!.ToJsonString() + over["files"] + over["folders"]!.ToJsonString();
        if (now != side)
        {
            side = now;
            static string N(int n) => n == 0 ? "" : n.ToString();
            var items = new List<SideItem>();
            foreach (var (view, icon) in Views)
            {
                if (view is "all" or "chats") items.Add(new("", view == "all" ? "Library" : "Sharing", "", null));
                items.Add(new(icon, new Place(view).Title, N(view == "all" ? (int)over["files"]! : (int?)over["counts"]![view] ?? 0), new(view)));
            }
            var folders = over["folders"]!.AsArray();
            if (folders.Count > 0) items.Add(new("", "Folders", "", null));
            items.AddRange(folders.Select(f => FolderEntry.From(f!)).Select(f => new SideItem("\uE8D5", f.Name, N(f.Files), new("folder", f.Id), f.Tint)));
            Side.ItemsSource = items;
            Total.Text = $"{Words_(over)}";
        }
        Side.SelectedItem = Side.Items.Cast<SideItem>().FirstOrDefault(i => i.Place == place || place.View == "person" && i.Place?.View == "people" || InChat && i.Place?.View == "chats" || InSpace && i.Place?.View == "spaces" || place.View is "duplicates" or "missing" && i.Place?.View == "storage");
        listingSide = false;
        // (A list that's new has nothing it came from.)
        if (list == Side.ItemsSource && from >= 0) Hopped(from);
        sideAt = Side.SelectedIndex;
    }
    private void Hopped(int from)
    {
        if (Side.SelectedIndex < 0 || Side.SelectedIndex == from || Side.ItemContainerGenerator.ContainerFromIndex(Side.SelectedIndex) is not ListBoxItem item) return;
// One that's scrolled far away isn't there to come from.
        var far = Side.ItemContainerGenerator.ContainerFromIndex(from) is ListBoxItem { IsVisible: true } was ? was.TranslatePoint(new(), item).Y : Side.SelectedIndex > from ? -40 : 40;
        if (item.Template.FindName("Pill", item) is FrameworkElement pill && item.Template.FindName("Mark", item) is FrameworkElement mark && item.Template.FindName("Sign", item) is FrameworkElement sign) Moves.Slide(pill, mark, sign, far);
    }
    private static string Words_(JsonNode over) => $"{Nimbus.Words.Size((long)over["bytes"]!)} · {Nimbus.Words.Count((int)over["files"]!)}";

    // ---- photos ----------------------------------------------------------------------------------

    private void OnMemory(object sender, RoutedEventArgs e)
    {
        if (((Button)sender).DataContext is not Memory m) return;
        if (m.Cover.Kind == "photo") Photo.Open(m.Cover, m.Files); else _ = Open(m.Cover);
    }
    public void Star(FileEntry f) => _ = Favorite([f]);
    public void Edit(FileEntry f) => editor.Open(f);
    public void EditClosed() => Photo.Focus();
    /// <summary>Where the person was before looking at a photo.</summary>
    public void PhotoClosed() => Rows.MoveFocus(new(FocusNavigationDirection.First));
    public async Task Changed()
    {
        await List(false);
        await Main.Guarded(Photo.Follow);
    }
    public async void Edited(string key, FileEntry f)
    {
        Photo.Replace(key, f);
        Toast("Saved. The one before is under Details.");
        await List(false);
    }

    // ---- uploads and downloads -------------------------------------------------------------------

    public async Task Run(string title, Func<Job, Task> work)
    {
        var job = new Job($"job{++ops}", title);
        var done = false;
        async Task Watch()
        {
            while (true)
            {
                await Task.Delay(250);
                if (done) return;
                // Not at once: files that are already here open without anything flashing up.
                if (!jobs.Contains(job)) jobs.Add(job);
                try
                {
                    var p = await Engine.Ask("progress", new { op = job.Op, before = job.Batch.Before, whole = job.Batch.Whole });
                    job.About = (string?)p?["words"] ?? job.About;
                    if (p != null && (double)p["total"]! > 0) job.Part = Math.Min(1, (double)p["done"]! / (double)p["total"]!);
                }
                catch (Problem) { }
            }
        }
        var watch = Watch();
        var began = DateTime.UtcNow;
        var fine = await Main.Guarded(() => work(job));
        done = true;
        // It took a while: what's said about it is also said outside the window.
        if (DateTime.UtcNow - began > TimeSpan.FromSeconds(10))
        {
            if (!fine && Main.LastTrouble is Problem p && p.Code != "CANCELLED") Notice(p.Message);
            else if (saidAt > began) Notice(SaidText.Text);
            else longAt = DateTime.UtcNow;
        }
        if (fine && job.Up && jobs.Contains(job)) Arrive(job); else jobs.Remove(job);
        await watch;
    }

    /// <summary>All of it is in Telegram: a tick for a moment, and it goes.</summary>
    private async void Arrive(Job job)
    {
        (job.About, job.Sent) = ("", true);
        Jobs.UpdateLayout();
        if (Jobs.ItemContainerGenerator.ContainerFromItem(job) is DependencyObject row && Moves.Named<TextBlock>(row, "Tick") is { } tick) Moves.Sent(tick);
        await Task.Delay(1100);
        jobs.Remove(job);
    }

    private async Task<string> Fetch(FileEntry f, Job job)
    {
        if (!f.Complete) throw new Problem("Parts of this file are missing in Telegram, so it can't be opened.", "MISSING");
        return (string)(await Engine.Ask("open", new { key = f.Id, op = job.Op }))!["path"]!;
    }

    public async Task Open(Entry e)
    {
        if (e is not FileEntry f) { Go(Place.In(e.Id)); return; }
        // In the trash nothing opens.
        if (InTrash) return;
        if (f is { Complete: true, Older: false }) _ = Engine.Ask("opened", new { key = f.Id });
        if (f is { Kind: "photo", Complete: true, Older: false }) Photo.Open(f, Entries);
        else if (f is { Kind: "video", Complete: true, Older: false }) { Music.Pause(); Films.Open(f, Entries); }
        else if (f is { Kind: "audio", Complete: true, Older: false }) Music.Open(f, Entries);
        else if (!f.Complete || !Read.Open(f)) await OpenOutside(f);
    }
    /// <summary>In the app Windows opens this kind of file with.</summary>
    public async Task OpenOutside(FileEntry f)
    {
        await Run($"Opening {f.Name}", async job =>
        {
            var path = await Fetch(f, job);
            if (Main.Walking) return;
            try { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { throw new Problem("No app on this computer opened this file.", "NO_APP"); }
        });
    }

    public async Task SaveCopy(FileEntry f)
    {
        var name = string.Join("_", f.Name.Split(Path.GetInvalidFileNameChars()));
        var d = new Microsoft.Win32.SaveFileDialog { FileName = name, Title = "Save a copy", Filter = "All files|*.*", InitialDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads") };
        if (d.ShowDialog(Main) != true) return;
        await Run($"Saving {f.Name}", async job =>
        {
            await Engine.Ask("download", new { key = f.Id, to = d.FileName, op = job.Op });
            Toast($"Saved {f.Name}");
        });
    }

    /// <summary>When something was said last, and when something long ended without a word yet.</summary>
    private DateTime saidAt, longAt;
    /// <summary>Said by Windows when nobody is looking at Nimbus.</summary>
    private void Notice(string words)
    {
        if (!Main.IsActive && !Main.Walking) Main.Desk.Say(words);
    }
    public async void Toast(string words, (string, object)? back = null)
    {
        saidAt = DateTime.UtcNow;
        if (saidAt - longAt < TimeSpan.FromSeconds(1)) Notice(words);
        longAt = default;
        undo = back;
        Undo.Visibility = back == null ? Visibility.Collapsed : Visibility.Visible;
        var mine = ++saying;
        SaidText.Text = words;
        Said.Visibility = Visibility.Visible;
        await Task.Delay(back == null ? 3000 : 8000);
        if (mine == saying) Said.Visibility = Visibility.Collapsed;
    }

    // ---- buttons, keys and the mouse -------------------------------------------------------------

    private async void OnCell(object sender, RoutedEventArgs e)
    {
        var c = (Cell)sender;
        // On the first page a click opens; in a folder it chooses, like in File Explorer.
        if (c.ByMouse && Listing)
        {
            c.Focus();
            if (c.DataContext is Entry picked) Pick(picked, Keyboard.Modifiers);
        }
        else if (c.DataContext is Entry x) await Open(x);
    }
    private async void OnCellTwice(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left && Listing && Keyboard.Modifiers == ModifierKeys.None && ((Cell)sender).DataContext is Entry x) await Open(x);
    }
    private void OnCellMenu(object sender, ContextMenuEventArgs e)
    {
        var c = (Cell)sender;
        if (c.DataContext is not Entry x) return;
        c.Focus();
        // On something that's chosen it's for everything chosen. Else for this one.
        if (Listing && !Chosen.Ids.Contains(x.Id)) Pick(x, ModifierKeys.None);
        IReadOnlyList<Entry> all = Listing ? Picked : [x];
        var menu = new ContextMenu { PlacementTarget = c };
        void Add(string words, string icon, Action act)
        {
            var m = new MenuItem { Header = words, Icon = new TextBlock { Text = icon, FontFamily = (System.Windows.Media.FontFamily)Resources["Icons"] } };
            m.Click += (_, _) => act();
            menu.Items.Add(m);
        }
        if (all.Count == 1 && !InTrash) Add("Open", "\uE8E5", async () => await Open(x));
        if (all.Count == 1 && !InTrash && x is FileEntry f)
        {
            Add("Save a copy…", "\uE792", async () => await SaveCopy(f));
            if (!f.Vault && !f.Chat && place != new Place("folder", f.Folder)) Add("Show in its folder", "\uE8B7", () => Go(new("folder", f.Folder)));
        }
        if (menu.Items.Count > 0) menu.Items.Add(new Separator());
        foreach (var (words, icon, act) in Acts(all))
        {
            // The key goes to the right, where menus have it.
            var key = words.IndexOf(" (");
            Add(key < 0 ? words : words[..key], icon, act);
            if (key >= 0) ((MenuItem)menu.Items[^1]!).InputGestureText = words[(key + 2)..^1];
        }
        if (all is [FileEntry { Chat: false } about])
        {
            menu.Items.Add(new Separator());
            Add("Details", "\uE946", async () => await ShowDetails(about));
            ((MenuItem)menu.Items[^1]!).InputGestureText = "Alt+Enter";
        }
        // A folder of a shared space only opens.
        if (menu.Items is [.., Separator end]) menu.Items.Remove(end);
        menu.IsOpen = true;
        e.Handled = true;
    }

    private void OnSide(object sender, SelectionChangedEventArgs e)
    {
        if (listingSide || Side.SelectedItem is not SideItem { Place: Place p }) return;
        if (e.RemovedItems is [SideItem was]) Hopped(Side.Items.IndexOf(was));
        Go(p);
    }
    private void OnBack(object sender, RoutedEventArgs e) => GoBack();
    private void OnLook(object sender, RoutedEventArgs e) => Look(!likes.Grid);
    private async void OnRefresh(object sender, RoutedEventArgs e)
    {
        if (InSpace) await ReadSpace(true);
        else if (WithSpaces) await List(true);
        else if (WithChats) { chatNow = null; await List(true); }
        else await Refresh();
    }
    private void OnMore(object sender, RoutedEventArgs e)
    {
        var b = (Button)sender;
        b.ContextMenu!.PlacementTarget = b;
        b.ContextMenu.IsOpen = true;
    }
    private async void OnSignOut(object sender, RoutedEventArgs e) => await ConfirmSignOut();
    private async Task ConfirmSignOut() { if (await Allowed("Sign out")) await SignOutWindow(); }
    public async Task SignOutWindow()
    {
        if (MessageBox.Show(Main, "Sign out of this computer?\n\nYour files stay in Telegram.", "Nimbus", MessageBoxButton.OKCancel) == MessageBoxResult.OK) await Main.SignOut();
    }
    private async void OnCancel(object sender, RoutedEventArgs e)
    {
        if (((Button)sender).DataContext is Job j) await Main.Guarded(() => Engine.Ask("cancel", new { op = j.Op }));
    }
    private async void OnSearch(object sender, TextChangedEventArgs e)
    {
        Update();
        var mine = ++turn;
        await Task.Delay(InChat ? 500 : 120);
        if (mine == turn) await List(true);
    }
    private void OnSearchKey(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) { if (Words != "" || picks.Any) GoBack(); }
        else if (e.Key is Key.Down or Key.Enter) Rows.MoveFocus(new TraversalRequest(FocusNavigationDirection.First));
        else return;
        e.Handled = true;
    }

    /// <summary>After the key itself is done with, so that it doesn't land in the window that opens.</summary>
    private void Later(Func<Task> act) => Dispatcher.InvokeAsync(async () => await act());

    private void OnWindowKey(object sender, KeyEventArgs e)
    {
        if (!IsVisible) return;
        var (key, held) = (e.Key == Key.System ? e.SystemKey : e.Key, Keyboard.Modifiers);
        if (Viewing)
        {
            if (Keyboard.FocusedElement is (System.Windows.Controls.MenuItem or System.Windows.Controls.ContextMenu)) return;
            if (Scan.IsVisible) e.Handled = Scan.Press(key, held);
            else if (Read.IsVisible) e.Handled = Read.Press(key, held);
            else if (editor.IsVisible) { if (key == Key.Escape) { editor.Leave(); e.Handled = true; } }
            else if ((held, key) is (ModifierKeys.Alt, Key.Left)) { if (Films.IsVisible) Films.Close(); else Photo.Close(); e.Handled = true; }
            else if (held is ModifierKeys.None or ModifierKeys.Shift) e.Handled = Films.IsVisible ? Films.Press(key) : Photo.Press(key);
            return;
        }
        switch (held, key)
        {
            case (ModifierKeys.None, Key.F5) or (ModifierKeys.Control, Key.R): OnRefresh(this, e); break;
            case (ModifierKeys.Control, Key.F): SearchBox.Focus(); SearchBox.SelectAll(); break;
            case (ModifierKeys.Control | ModifierKeys.Shift, Key.N): if (loaded && FolderButton.IsVisible) OnNewFolder(this, e); break;
            case (ModifierKeys.Control, Key.A) when Listing && Keyboard.FocusedElement is not TextBox: Pick(Entries.Select(x => x.Id)); break;
            case (ModifierKeys.None, Key.Escape) when Chosen.Ids.Count > 0 && Keyboard.FocusedElement is not (TextBox or MenuItem): Pick([]); break;
            case (ModifierKeys.None, Key.F2) when InSpace: if (Picked is [FileEntry { Mine: true }]) Later(() => Rename(Picked)); break;
            case (ModifierKeys.None, Key.Delete) when InSpace && Keyboard.FocusedElement is not TextBox: if (Picked.All(x => x is FileEntry)) Later(() => RemoveShared(FilesOf(Picked))); break;
            case (ModifierKeys.None, Key.F2) when !InTrash && !InChat && Picked.Count > 0: Later(() => Rename(Picked)); break;
            case (ModifierKeys.None, Key.Delete) when !InChat && Picked.Count > 0 && Keyboard.FocusedElement is not TextBox: Later(() => InTrash ? DeleteForever(FilesOf(Picked)) : Trash(Picked)); break;
            case (ModifierKeys.Control, Key.O): if (loaded && Upload.IsVisible) OnUpload(this, e); break;
            case (ModifierKeys.Control | ModifierKeys.Shift, Key.O): if (loaded && Upload.IsVisible) OnUploadFolder(this, e); break;
            case (ModifierKeys.Control, Key.V) when Keyboard.FocusedElement is not TextBox: Later(Paste); break;
            case (ModifierKeys.Control | ModifierKeys.Shift, Key.F): if (loaded && FilterButton.IsVisible) Later(PickFilters); break;
            case (ModifierKeys.Control, Key.OemComma): Later(ShowSettings); break;
            case (ModifierKeys.Alt, Key.Enter) when Picked is [FileEntry { Chat: false } one]: Later(() => ShowDetails(one)); break;
            case (ModifierKeys.Control, Key.D1): Look(true); break;
            case (ModifierKeys.Control, Key.D2): Look(false); break;
            case (ModifierKeys.Alt, Key.Left): GoBack(); break;
            case (ModifierKeys.None, Key.Back) when Keyboard.FocusedElement is not TextBox: GoBack(); break;
            case (ModifierKeys.Alt, Key.Up) when place.View is "folder" or "space":
                var up = place.Folder[..Math.Max(0, place.Folder.LastIndexOf('/'))];
                Go(up == "" && InSpace ? new("spaces") : Place.In(up));
                break;
            default: return;
        }
        e.Handled = true;
    }
}

/// <summary>Tiles or a list, and in which order. Remembered for next time.</summary>
public sealed class Likes
{
    private static readonly string At = Path.Combine(Keep.Folder, "likes.json");
    public bool Grid { get; set; } = true;
    public string Sort { get; set; } = "newest";

    public static Likes Read()
    {
        try { return System.Text.Json.JsonSerializer.Deserialize<Likes>(File.ReadAllText(At)) ?? new(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Text.Json.JsonException) { return new(); }
    }
    public void Write()
    {
        try { Directory.CreateDirectory(Keep.Folder); File.WriteAllText(At, System.Text.Json.JsonSerializer.Serialize(this)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}

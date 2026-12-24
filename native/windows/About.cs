using System.Diagnostics;
using System.Globalization;
using System.Net.Http;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace Nimbus;

/// <summary>The theme and colour someone chose.</summary>
public static class Theme
{
    /// <summary>What Windows' own look paints in the accent colour, and what's written on it.</summary>
    private static readonly string[] Fills =
    [
        "AccentFillColorDefaultBrush", "AccentButtonBackground", "CheckBoxCheckBackgroundFillChecked", "CheckBoxCheckBackgroundStrokeChecked", "ComboBoxItemPillFillBrush", "TextControlFocusedBorderBrush", "ProgressBarForeground", "ListBoxItemSelectedBackgroundThemeBrush",
    ], Softer =
    [
        "AccentFillColorSecondaryBrush", "AccentFillColorTertiaryBrush", "AccentButtonBackgroundPointerOver", "AccentButtonBackgroundPressed", "CheckBoxCheckBackgroundFillCheckedPointerOver", "CheckBoxCheckBackgroundFillCheckedPressed",
        "CheckBoxCheckBackgroundStrokeCheckedPointerOver", "CheckBoxCheckBackgroundStrokeCheckedPressed", "ListBoxItemSelectedBackgroundPointerOverThemeBrush",
    ], On = ["TextOnAccentFillColorPrimaryBrush", "AccentButtonForeground", "AccentButtonForegroundPointerOver", "AccentButtonForegroundPressed", "CheckBoxCheckGlyphForeground"];

    public static Brush Brush(string colour, double opacity = 1)
    {
        var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(colour)!) { Opacity = opacity };
        b.Freeze();
        return b;
    }

    public static void Wear(JsonNode s)
    {
        var app = Application.Current;
        app.ThemeMode = (string?)s["theme"] switch { "light" => ThemeMode.Light, "dark" => ThemeMode.Dark, _ => ThemeMode.System };
        var mine = s["accents"]!.AsArray().FirstOrDefault(a => (string?)a!["id"] == (string?)s["accent"]);
        void Put(IEnumerable<string> names, Func<Brush> brush)
        {
            foreach (var n in names) if (mine == null) app.Resources.Remove(n); else app.Resources[n] = brush();
        }
        Put(Fills, () => Brush((string)mine!["fill"]!));
        Put(Softer, () => Brush((string)mine!["fill"]!, 0.9));
        Put(On, () => Brushes.White);
        Put(["AccentTextFillColorPrimaryBrush"], () => Brush((string)mine![IsDark(app.ThemeMode) ? "dark" : "light"]!));
        Logo.Wear();
    }

    public static bool Dark => IsDark(Application.Current.ThemeMode);
    /// <summary>For the map, which isn't drawn by Windows' own look.</summary>
    public static string Accent
    {
        get
        {
            var c = Application.Current.TryFindResource("AccentFillColorDefaultBrush") is SolidColorBrush b ? b.Color : SystemParameters.WindowGlassColor;
            return $"#{c.R:x2}{c.G:x2}{c.B:x2}";
        }
    }
    private static bool IsDark(ThemeMode now) => now == ThemeMode.Dark || now == ThemeMode.System
        && Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) is 0;
}

/// <summary>Settings, what's new, newer versions and "Report a problem".</summary>
public partial class FilesPage
{
    /// <summary>The first page's looks: the engine's name, ours, and what it's like.</summary>
    private static readonly (string Id, string Words, string About)[] Looks =
    [
        ("drive", "Drive", "Folders, and the files you're likely to open next"), ("dashboard", "Dashboard", "Storage, backups and quick actions at a glance"),
        ("types", "Browse by type", "Documents, photos, videos, PDFs and more, with counts"), ("search", "Search first", "A big search box, and where you left off"),
    ];
    private static int Look(JsonNode s) => Math.Max(0, Array.FindIndex(Looks, l => l.Id == (string?)s["layout"]));

    /// <summary>Files go somewhere else in Telegram from now on.</summary>
    public async Task KeepIn(bool saved)
    {
        var about = saved ? "New files will be stored in Saved Messages, and your library shows those instead of the private channel. What's in the channel stays there: switch back to see it." : "New files will be stored in a private channel made for Nimbus. Your library shows the channel, and what Nimbus put in Saved Messages.";
        if (await Ask(new Asking(Main, "Switch storage?", about + " Offline files, backups and the drive on this computer have to be set up again.", "Switch", wide: 440))) await OtherLibrary("keepIn", new { saved });
    }

    private static readonly (int MB, string Words)[] Splits = [(100, "100 MB"), (500, "500 MB"), (1024, "1 GB"), (1536, "1.5 GB"), (1990, "1.9 GB"), (3990, "3.9 GB (Telegram Premium)")];
    private static readonly (string Id, string Words)[] Themes = [("system", "Like Windows"), ("light", "Light"), ("dark", "Dark")];
    private static readonly (string Words, string Keys)[] Shortcuts =
    [
        ("Search", "Ctrl+F"), ("Filters", "Ctrl+Shift+F"), ("Upload files", "Ctrl+O"), ("Upload a folder", "Ctrl+Shift+O"), ("Paste files or a picture", "Ctrl+V"), ("New folder", "Ctrl+Shift+N"), ("Details", "Alt+Enter"), ("Rename", "F2"),
        ("Move to trash", "Delete"), ("Choose all", "Ctrl+A"), ("Tiles", "Ctrl+1"), ("List", "Ctrl+2"), ("Back", "Alt+Left"), ("Up to the folder around", "Alt+Up"), ("Refresh", "F5"), ("Settings", "Ctrl+,"),
    ];
    private JsonNode? newer;
    /// <summary>The newest version, once it's here.</summary>
    private string? fetched;

    /// <summary>Once the files are on screen: the notes after an update, and a look for a newer version twice a day.</summary>
    private void Opened()
    {
        FollowBackups();
        Main.WhenSeen(News);
    }
    private async void News()
    {
        try
        {
            var a = (await Engine.Ask("about", new { opened = true }))!;
            if ((bool)a["updated"]! && !Main.Walking) await WhatsNew(a);
            // Nobody asked for this one, so a problem with it isn't shown.
            if ((bool)a["due"]! && await LookForNewer(false) && (bool)newer!["quietly"]! && Newer.Visibility == Visibility.Visible) Fetched((await Engine.Ask("update"))!);
        }
        catch (Problem) { }
    }

    private async Task<bool> LookForNewer(bool asked)
    {
        var about = (await Engine.Ask("about"))!;
        var answer = "demo";
        if (!Main.Demo)
        {
            try
            {
                using var web = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
                web.DefaultRequestHeaders.Add("User-Agent", "Nimbus");
                web.DefaultRequestHeaders.Add("Accept", "application/vnd.github+json");
                answer = await web.GetStringAsync((string)about["ask"]!);
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { throw new Problem("Couldn't check for a new version. Try again later.", $"UPDATE {(e as HttpRequestException)?.StatusCode} {(e as HttpRequestException)?.HttpRequestError}"); }
        }
        newer = (await Engine.Ask("releases", new { answer }))!;
        var there = (bool)newer["newer"]!;
        if (there && fetched == (string)newer["version"]!) return true;
        fetched = null;
        NewerButton.Content = "What's new";
        NewerText.Text = there ? $"Nimbus {newer["version"]} is available" : "";
        Newer.Visibility = there && (asked || !(bool)newer["skipped"]!) ? Visibility.Visible : Visibility.Collapsed;
        return there;
    }

    private static ScrollViewer Scroll(UIElement body) => new() { Content = body, MaxHeight = 480, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };

    private static StackPanel Notes(JsonNode? blocks)
    {
        var all = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        foreach (var b in blocks!.AsArray())
        {
            var words = new TextBlock { TextWrapping = TextWrapping.Wrap };
            foreach (var p in b!["parts"]!.AsArray())
            {
                var run = new Run((string)p!["text"]!);
                if (p["bold"] != null) run.FontWeight = FontWeights.SemiBold;
                if (p["slanted"] != null) run.FontStyle = FontStyles.Italic;
                if (p["code"] != null) run.FontFamily = new FontFamily("Cascadia Mono, Consolas");
                if ((string?)p["link"] is string to)
                {
                    var link = new Hyperlink(run);
                    link.Click += (_, _) => Web(to);
                    words.Inlines.Add(link);
                }
                else words.Inlines.Add(run);
            }
            var line = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            if ((bool)b["item"]!)
            {
                var dot = new TextBlock { Text = "•", Opacity = 0.7, Margin = new Thickness(0, 0, 10, 0) };
                DockPanel.SetDock(dot, Dock.Left);
                line.Children.Add(dot);
            }
            line.Children.Add(words);
            all.Children.Add(line);
        }
        return all;
    }

    /// <summary>Opens it in the browser.</summary>
    private static void Web(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { }
    }

    public Task WhatsNew(JsonNode about) => Ask(new Asking(Main, $"What's new in Nimbus {about["version"]}", "", "Close", Scroll(Notes(about["notes"])), no: null, wide: 480));

    public async Task ShowNewer()
    {
        if (newer == null) return;
        var body = new StackPanel();
        foreach (var c in newer["changes"]!.AsArray())
        {
            body.Children.Add(new TextBlock { Text = $"Nimbus {c!["version"]}", FontWeight = FontWeights.SemiBold, FontSize = 15 });
            body.Children.Add(new TextBlock { Text = Moment(c["date"], "D"), FontSize = 12, Opacity = 0.7, Margin = new Thickness(0, 2, 0, 8) });
            body.Children.Add(Notes(c["notes"]));
        }
        var skip = new Button { Content = "Skip this version" };
        var w = new Asking(Main, $"Nimbus {newer["version"]} is available", "", (bool)newer["installs"]! ? "Update" : "Download", Scroll(body), skip, "Not now", 480);
        skip.Click += async (_, _) =>
        {
            w.Close();
            await Set(new { skipped = (string?)newer["version"] });
            Newer.Visibility = Visibility.Collapsed;
        };
        if (!await Ask(w)) return;
        if ((bool)newer["installs"]!) await Run("Getting the new version", async job => Fetched((await Engine.Ask("update", new { op = job.Op }))!));
        else if (!Main.Walking) Web((string?)newer["download"] ?? (string)newer["page"]!);
    }
    /// <summary>It's installed when Nimbus is closed; "Restart" does that at once.</summary>
    private void Fetched(JsonNode a)
    {
        fetched = (string)a["version"]!;
        App.Installer = (string?)a["file"];
        NewerText.Text = $"Nimbus {fetched} is ready";
        NewerButton.Content = "Restart";
        Newer.Visibility = Visibility.Visible;
    }
    private async void OnNewer(object sender, RoutedEventArgs e)
    {
        if (fetched == null) { await ShowNewer(); return; }
        App.Again = true;
        Main.Desk.Quit();
    }

    // ---- settings ----------------------------------------------------------------------------------

    private Task<bool> Set(object set) => Main.Guarded(async () => Theme.Wear((await Engine.Ask("settings", new { set }))!));

    public async Task ShowSettings()
    {
        JsonNode? s = null, about = null;
        if (!await Main.Guarded(async () => (s, about) = (await Engine.Ask("settings"), await Engine.Ask("about")))) return;
        var body = new StackPanel { Margin = new Thickness(0, 0, 14, 0) };
        var w = new Asking(Main, "Settings", "", "Close", Scroll(body), no: null, wide: 520);
        Func<Task>? then = null;
        void Heading(string words) => body.Children.Add(new TextBlock { Text = words, FontWeight = FontWeights.SemiBold, Margin = new Thickness(2, body.Children.Count == 0 ? 0 : 16, 0, 6) });
        // One line on a card: what it is, and the control for it.
        TextBlock Row(string title, string words, FrameworkElement control)
        {
            var small = new TextBlock { Text = words, FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Visibility = words == "" ? Visibility.Collapsed : Visibility.Visible };
            var line = new DockPanel();
            control.VerticalAlignment = VerticalAlignment.Center;
            control.Margin = new Thickness(12, 0, 0, 0);
            AutomationProperties.SetName(control, title);
            DockPanel.SetDock(control, Dock.Right);
            line.Children.Add(control);
            line.Children.Add(new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { new TextBlock { Text = title, TextWrapping = TextWrapping.Wrap }, small } });
            var card = new Border { Child = line, Padding = new Thickness(14, 10, 14, 10), MinHeight = 56, CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 4) };
            card.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
            card.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
            body.Children.Add(card);
            return small;
        }
        Button Press(string words, Action act)
        {
            var b = new Button { Content = words, MinWidth = 90 };
            b.Click += (_, _) => act();
            return b;
        }
        // Closes the settings first: two windows on top of each other are one too many.
        Button Leave(string words, Func<Task> act) => Press(words, () => { then = act; w.Finish(); });
        ComboBox Pick(IEnumerable<string> all, int now, Action<int> act)
        {
            var c = new ComboBox { ItemsSource = all.ToList(), SelectedIndex = now, MinWidth = 170 };
            c.SelectionChanged += (_, _) => act(c.SelectedIndex);
            return c;
        }
        CheckBox Tick(string name, Func<bool, object> set)
        {
            var c = new CheckBox { IsChecked = (bool)s![name]!, MinWidth = 0 };
            c.Click += async (_, _) => await Set(set(c.IsChecked == true));
            return c;
        }

        Heading("Account");
        Row(AccountName.Text == "" ? "Telegram account" : AccountName.Text, "Your files are kept in your own Telegram account.", Leave("Sign out", ConfirmSignOut));

        Heading("Appearance");
        Row("Theme", "", Pick(Themes.Select(t => t.Words), Math.Max(0, Array.FindIndex(Themes, t => t.Id == (string?)s!["theme"])), async i => await Set(new { theme = Themes[i].Id })));
        var colours = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var (id, name, fill) in s!["accents"]!.AsArray().Select(a => ((string)a!["id"]!, (string)a["name"]!, Theme.Brush((string)a["fill"]!))).Prepend(("system", "Like Windows", SystemParameters.WindowGlassBrush ?? Brushes.Gray)))
        {
            var c = new RadioButton { GroupName = "accent", IsChecked = id == (string?)s["accent"], ToolTip = name, MinWidth = 0, Margin = new Thickness(0, 0, 0, 0), Padding = new Thickness(0), Content = new Border { Width = 20, Height = 20, CornerRadius = new CornerRadius(10), Background = fill, Margin = new Thickness(0, 0, 8, 0) } };
            AutomationProperties.SetName(c, name);
            c.Checked += async (_, _) => await Set(new { accent = id });
            colours.Children.Add(c);
        }
        Row("Colour", "The first is the one Windows uses", colours);

        TextBlock? like = null;
        like = Row("Home screen", Looks[Look(s)].About, Pick(Looks.Select(l => l.Words), Look(s), async i => { if (like != null) like.Text = Looks[i].About; await Set(new { layout = Looks[i].Id }); await List(true); }));

        Heading("Protection");
        Protection(s, Row, Leave, Tick);

        Heading("Uploads");
        if ((bool?)(await Engine.Ask("secondCopy"))!["open"] != true)
        {
            var saved = (bool)(await Engine.Ask("keptIn"))!["saved"]!;
            Row("Files are kept in", saved ? "Saved Messages, mixed with your other saved messages" : "A private channel only you can see", Leave("Switch…", () => KeepIn(!saved)));
        }
        Row("Upload at once", "More can be faster on a good connection", Pick(["1 file", "2 files", "3 files", "4 files"], Math.Clamp((int)s["uploads"]!, 1, 4) - 1, async i => await Set(new { uploads = i + 1 })));
        Row("Split files larger than", "Bigger files are stored in parts and joined when you open them", Pick(Splits.Select(x => x.Words), Math.Max(0, Array.FindIndex(Splits, x => x.MB == (int)s["splitMB"]!)), async i => await Set(new { splitMB = Splits[i].MB })));
        Row("Make small pictures", "For photos and videos", Tick("thumbnails", on => new { thumbnails = on }));
        Row("Keep a checksum", "Shows later whether a file is still the same", Tick("checksums", on => new { checksums = on }));

        Heading("Playing");
        Row("Go on where I stopped", "For videos", Tick("rememberPosition", on => new { rememberPosition = on }));
        Row("Play the next video", "When one ends, the one after it in the list starts", Tick("autoplayNext", on => new { autoplayNext = on }));

        Heading("Search inside files");
        await SmartRows(Row, Leave, w);

        Heading("Backup");
        Row("Backup and import", "Folders on this computer, copies of your library, Google Photos, and these settings", Leave("Open", ShowBackup));

        Row("Nimbus as a drive", "Your folders in File Explorer and other apps", Leave("Open", ShowDrive));

        Row("Links and bots", "Upload links, album links, and your downloader bot", Leave("Open", ShowSharing));

        Heading("Running in the background");
        Running(Row);

        Heading("This computer");
        TextBlock kept = null!;
        async Task Count(bool clear)
        {
            await Main.Guarded(async () => kept.Text = $"{Nimbus.Words.Size((long)(await Engine.Ask("kept", new { clear }))!["bytes"]!)}, kept here so they show at once");
        }
        kept = Row("Pictures and opened files", "Kept here so they show at once", Press("Clear", async () => await Count(true)));
        var here = (await Engine.Ask("overview"))?["offline"];
        var many = (int?)here?["files"] ?? 0;
        TextBlock offline = null!;
        Button? none = null;
        if (many > 0) none = Press("Remove all", async () =>
        {
            if (!await Main.Guarded(() => Engine.Ask("dropOffline"))) return;
            none!.Visibility = Visibility.Collapsed;
            offline.Text = "Removed from this computer. The files are still in Telegram.";
            await List(false);
        });
        offline = Row("Offline files", many == 0 ? "None yet. Right-click a file and choose “Keep offline”." : $"{Nimbus.Words.Count(many)}, {Nimbus.Words.Size((long)here!["bytes"]!)}", none ?? new FrameworkElement());

        Heading("About");
        TextBlock state = null!;
        var check = Press("Check now", () => { });
        check.Click += async (_, _) =>
        {
            check.IsEnabled = false;
            state.Text = "Checking…";
            var found = false;
            var fine = await Main.Guarded(async () => found = await LookForNewer(true));
            check.IsEnabled = true;
            state.Text = fine && !found ? $"Nimbus {about!["version"]} is the newest version" : $"This is Nimbus {about!["version"]}";
            if (found) { then = ShowNewer; w.Finish(); }
        };
        state = Row("New versions", $"This is Nimbus {about!["version"]}", check);
        Row("Look for new versions", "When Nimbus starts", Tick("autoUpdate", on => new { autoUpdate = on }));
        Row("What's new", "In the version you're using", Leave("Show", () => WhatsNew(about)));
        Row("Keyboard shortcuts", "", Leave("Show", ShowShortcuts));
        Row("Report a problem", "You see everything before it's sent", Leave("Report", Report));

        var counted = Count(false);
        await Ask(w);
        await counted;
        if (then != null) await then();
    }
    private async void OnSettings(object sender, RoutedEventArgs e) => await ShowSettings();
    private async void OnReport(object sender, RoutedEventArgs e) => await Report();

    private async Task ShowShortcuts()
    {
        var body = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        foreach (var (words, keys) in Shortcuts)
        {
            var key = new TextBlock { Text = keys, Opacity = 0.7 };
            DockPanel.SetDock(key, Dock.Right);
            body.Children.Add(new DockPanel { Margin = new Thickness(0, 5, 0, 5), Children = { key, new TextBlock { Text = words } } });
        }
        await Ask(new Asking(Main, "Keyboard shortcuts", "", "Close", Scroll(body), no: null));
    }

    // ---- report a problem --------------------------------------------------------------------------

    public async Task Report()
    {
        var body = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        var note = Asking.Field(body, "What were you doing?");
        (note.AcceptsReturn, note.TextWrapping, note.MinHeight, note.VerticalContentAlignment, note.MaxLength) = (true, TextWrapping.Wrap, 90, VerticalAlignment.Top, 1500);
        var inside = new TextBlock { TextWrapping = TextWrapping.Wrap, FontFamily = new FontFamily("Cascadia Mono, Consolas"), FontSize = 12, Margin = new Thickness(8) };
        body.Children.Add(new Expander { Header = "What's in the report", Content = inside, Margin = new Thickness(0, 12, 0, 0) });
        var copy = new Button { Content = "Copy" };
        var w = new Asking(Main, "Report a problem", "This opens a report on GitHub with the details filled in. You can read and change it there, and nothing is sent until you press Submit.", "Open on GitHub", Scroll(body), copy, wide: 480);
        JsonNode? r = null;
        async Task Make()
        {
            var text = note.Text;
            var made = await Engine.Ask("report", new { note = text, system = $"Windows {Environment.OSVersion.Version}", language = CultureInfo.CurrentUICulture.Name });
            if (note.Text == text) (r, inside.Text) = (made, (string)made!["text"]!);
        }
        static void Take(JsonNode? r) { try { Clipboard.SetText((string)r!["text"]!); } catch (System.Runtime.InteropServices.COMException) { } }
        note.TextChanged += async (_, _) => await Make();
        copy.Click += (_, _) => { Take(r); copy.Content = "Copied"; };
        w.Loaded += (_, _) => note.Focus();
        await Make();
        if (!await Ask(w) || Main.Walking) return;
        await Make();
        if ((bool)r!["trimmed"]!)
        {
            Take(r);
            Toast("The report is copied. Paste it on GitHub: it didn't fit in the link.");
        }
        Web((string)r["url"]!);
    }
}

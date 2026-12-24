using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Windows.Data.Pdf;
using Windows.Storage.Streams;

namespace Nimbus;

/// <summary>Reading inside files: PDFs, text, and what's in ZIP and RAR archives. Over everything, with the way back in the corner.</summary>
public sealed class ReadPage : Grid
{
    /// <summary>One thing that's open. What's opened from an archive lies on top of it.</summary>
    private sealed record Level(string Name, FileEntry? File)
    {
        public string Title = Name;
        public string About = "";
        public UIElement? Page;
        public List<Button> Tools = [];
        public Func<Key, ModifierKeys, bool>? Press;
        /// <summary>Back, when it isn't closed by that.</summary>
        public Func<bool>? Up;
        public string Op = $"read{++ops}";
    }
    private static int ops;
    private readonly FilesPage page;
    private readonly Stack<Level> levels = new();
    private readonly TextBlock title = new() { FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis }, about = new() { FontSize = 12, Opacity = 0.7 };
    private readonly StackPanel tools = new() { Orientation = Orientation.Horizontal };
    private readonly ContentControl middle = new() { Focusable = false };
    private readonly ProgressBar wait = new() { Width = 220, Maximum = 1, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };

    /// <summary>What's shown, for the walk through the screens.</summary>
    public UIElement? Page => levels.TryPeek(out var l) ? l.Page : null;
    public string About => about.Text;

    public ReadPage(FilesPage page)
    {
        this.page = page;
        SetResourceReference(BackgroundProperty, "SolidBackgroundFillColorBaseBrush");
        RowDefinitions.Add(new() { Height = GridLength.Auto });
        RowDefinitions.Add(new());
        var bar = new DockPanel { Margin = new(8, 6, 8, 6) };
        var back = Act("\uE72B", "Back (Esc)", Back);
        DockPanel.SetDock(back, Dock.Left);
        DockPanel.SetDock(tools, Dock.Right);
        bar.Children.Add(back);
        bar.Children.Add(tools);
        bar.Children.Add(new StackPanel { Children = { title, about }, VerticalAlignment = VerticalAlignment.Center, Margin = new(12, 0, 12, 0), MinHeight = 36 });
        Children.Add(bar);
        SetRow(middle, 1);
        Children.Add(middle);
    }
    private Button Act(string icon, string tip, Action act)
    {
        var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Margin = new(2, 0, 2, 0) };
        AutomationProperties.SetName(b, tip.Split(" (")[0]);
        b.Click += (_, _) => act();
        return b;
    }

    // ---- what's open -----------------------------------------------------------------------------

    /// <summary>Shows it here if this app can. False: another app has to.</summary>
    public bool Open(FileEntry f) => Open(f.Name, f.Opens, f, null);
    private bool Open(string name, string opens, FileEntry? f, string? path)
    {
        var l = new Level(name, f);
        Func<Level, Task> read = opens switch
        {
            "pdf" => l => Pdf(l, path),
            "text" => l => Text(l, path),
            "archive" when f != null => l => Archive(l, f, ""),
            "photo" when path != null => l => { l.Page = new Image { Source = Picture(path), Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly }; return Task.CompletedTask; },
            _ => null!,
        };
        if (read == null) return false;
        if (f != null) l.Tools.Add(Act("\uE896", "Save a copy", async () => await page.SaveCopy(f)));
        levels.Push(l);
        Visibility = Visibility.Visible;
        Draw();
        _ = Go();
        async Task Go()
        {
            _ = Watch(l);
            var ok = await page.Main.Guarded(() => read(l));
            if (!levels.Contains(l)) return;
            if (ok && l.Page != null) Draw();
            else if (levels.Peek() == l) Back();
        }
        return true;
    }
    private static BitmapImage Picture(string path)
    {
        var b = new BitmapImage();
        b.BeginInit();
        b.CacheOption = BitmapCacheOption.OnLoad;
        b.UriSource = new Uri(path);
        b.EndInit();
        return b;
    }
    private async Task Watch(Level l)
    {
        wait.IsIndeterminate = true;
        while (levels.Contains(l) && l.Page == null)
        {
            await Task.Delay(250);
            try
            {
                var p = await Engine.Ask("progress", new { op = l.Op });
                if (p == null || (double)p["total"]! <= 0 || !levels.TryPeek(out var top) || top != l) continue;
                (wait.IsIndeterminate, wait.Value) = (false, Math.Min(1, (double)p["done"]! / (double)p["total"]!));
            }
            catch (Problem) { }
        }
    }
    private void Draw()
    {
        if (!levels.TryPeek(out var l)) return;
        (title.Text, about.Text) = (l.Title, l.About);
        about.Visibility = l.About == "" ? Visibility.Collapsed : Visibility.Visible;
        tools.Children.Clear();
        foreach (var b in l.Tools) tools.Children.Add(b);
        middle.Content = l.Page ?? wait;
        if (l.Page != null) Dispatcher.InvokeAsync(() => l.Page.MoveFocus(new(FocusNavigationDirection.First)), System.Windows.Threading.DispatcherPriority.Loaded);
    }
    public void Back()
    {
        if (levels.TryPeek(out var l) && l.Up?.Invoke() == true) return;
        if (levels.TryPop(out l) && l.Page == null) _ = Engine.Ask("cancel", new { op = l.Op }).ContinueWith(t => t.Exception);
        if (levels.Count > 0) { Draw(); return; }
        Close();
    }
    public void Close()
    {
        levels.Clear();
        middle.Content = null;
        Visibility = Visibility.Collapsed;
        page.PhotoClosed();
    }
    /// <summary>Whether this key meant something here.</summary>
    public bool Press(Key key, ModifierKeys held)
    {
        if (held == ModifierKeys.None && key is Key.Escape or Key.BrowserBack || held == ModifierKeys.Alt && key == Key.Left) { Back(); return true; }
        return levels.TryPeek(out var l) && l.Press?.Invoke(key, held) == true;
    }

    // ---- text ------------------------------------------------------------------------------------

    private static async Task Text(Level l, string? path)
    {
        var a = await Engine.Ask("text", new { key = l.File?.Id, path, op = l.Op });
        var t = new TextBox
        {
            Text = (string)a!["text"]!, IsReadOnly = true, TextWrapping = TextWrapping.Wrap, FontFamily = new("Cascadia Mono, Consolas"), Padding = new(24, 8, 24, 24), BorderThickness = new(0), Background = Brushes.Transparent,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Top,
        };
        AutomationProperties.SetName(t, l.Name);
        l.Page = t;
    }

    // ---- PDF -------------------------------------------------------------------------------------

    private async Task Pdf(Level l, string? path)
    {
        path ??= (string)(await Engine.Ask("open", new { key = l.File!.Id, op = l.Op }))!["path"]!;
        var bytes = await File.ReadAllBytesAsync(path);
        var room = new InMemoryRandomAccessStream();
        await room.WriteAsync(System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions.AsBuffer(bytes));
        PdfDocument? doc = null;
        for (string? password = null; doc == null;)
        {
            room.Seek(0);
            try { doc = password == null ? await PdfDocument.LoadFromStreamAsync(room) : await PdfDocument.LoadFromStreamAsync(room, password); }
            // "The password isn't right" is also what it says without one.
            catch (Exception e) when ((uint)e.HResult is 0x8007052B or 0x80070056)
            {
                password = await page.AskPassword("This PDF needs a password", password != null);
                if (password == null) return;
            }
            catch (Exception e) when (e is not Problem) { throw new Problem("This PDF is damaged, or of a kind Windows can't show.", $"PDF {e.HResult:X}"); }
        }
        if (levels.Contains(l)) new Sheets(this, l, doc);
    }

    /// <summary>The pages of a PDF under each other. Only those on the screen and next to it are drawn.</summary>
    private sealed class Sheets
    {
        private const double Gap = 12;
        private readonly PdfDocument doc;
        private readonly List<(Border At, Image Picture, double Wide, double High)> all = [];
        private readonly Dictionary<int, double> drawn = [];
        private readonly ScrollViewer at;
        private double zoom = 1;
        private bool drawing;

        public Sheets(ReadPage page, Level l, PdfDocument doc)
        {
            this.doc = doc;
            var stack = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Margin = new(Gap, 0, Gap, 0) };
            for (uint i = 0; i < doc.PageCount; i++)
            {
                using var p = doc.GetPage(i);
                var picture = new Image { Stretch = Stretch.Fill };
                RenderOptions.SetBitmapScalingMode(picture, BitmapScalingMode.HighQuality);
                AutomationProperties.SetName(picture, $"Page {i + 1}");
                var b = new Border { Background = Brushes.White, Child = picture, Margin = new(0, 0, 0, Gap), HorizontalAlignment = HorizontalAlignment.Center };
                stack.Children.Add(b);
                all.Add((b, picture, Math.Max(1, p.Size.Width), Math.Max(1, p.Size.Height)));
            }
            at = new() { Content = stack, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = true, FocusVisualStyle = null };
            at.SizeChanged += (_, _) => Lay();
            at.ScrollChanged += (_, _) => Show();
            at.PreviewMouseWheel += (_, e) => { if (Keyboard.Modifiers == ModifierKeys.Control) { Closer(e.Delta > 0 ? 0.25 : -0.25); e.Handled = true; } };
            at.Loaded += (_, _) => Lay();
            at.Unloaded += (_, _) => { foreach (var n in drawn.Keys) all[n].Picture.Source = null; drawn.Clear(); };
            l.About = doc.PageCount == 1 ? "1 page" : $"{doc.PageCount} pages";
            l.Tools.InsertRange(0, [page.Act("\uE71F", "Smaller (Ctrl+-)", () => Closer(-0.25)), page.Act("\uE8A3", "Larger (Ctrl++)", () => Closer(0.25))]);
            l.Press = (key, held) =>
            {
                switch (held, key)
                {
                    case (ModifierKeys.Control, Key.OemPlus or Key.Add): Closer(0.25); break;
                    case (ModifierKeys.Control, Key.OemMinus or Key.Subtract): Closer(-0.25); break;
                    case (ModifierKeys.Control, Key.D0 or Key.NumPad0): Closer(1 - zoom); break;
                    case (ModifierKeys.None, Key.PageDown or Key.Space): at.PageDown(); break;
                    case (ModifierKeys.None, Key.PageUp): at.PageUp(); break;
                    case (ModifierKeys.None, Key.Down): at.ScrollToVerticalOffset(at.VerticalOffset + 60); break;
                    case (ModifierKeys.None, Key.Up): at.ScrollToVerticalOffset(at.VerticalOffset - 60); break;
                    case (ModifierKeys.None, Key.Home): at.ScrollToTop(); break;
                    case (ModifierKeys.None, Key.End): at.ScrollToEnd(); break;
                    default: return false;
                }
                return true;
            };
            l.Page = at;
        }
        private double Scale(int n) => Math.Clamp(at.ActualWidth - 2 * Gap - 18, 100, 900) * zoom / all[n].Wide;
        private void Closer(double by)
        {
            var middle = (at.VerticalOffset + at.ViewportHeight / 2) / Math.Max(1, at.ExtentHeight);
            zoom = Math.Clamp(zoom + by, 0.5, 3);
            Lay();
            at.UpdateLayout();
            // The same place stays in the middle.
            at.ScrollToVerticalOffset(middle * at.ExtentHeight - at.ViewportHeight / 2);
        }
        private void Lay()
        {
            for (var n = 0; n < all.Count; n++) (all[n].At.Width, all[n].At.Height) = (all[n].Wide * Scale(n), all[n].High * Scale(n));
            Show();
        }
        private async void Show()
        {
            if (drawing) return;
            drawing = true;
            try
            {
                // One after the other, looking again each time: what was wanted may have scrolled away.
                while (at.IsVisible && at.ViewportHeight > 0 && Next() is (int n, double wide))
                {
                    drawn[n] = wide;
                    // A page Windows can't draw stays white; the others are still there.
                    try { await Draw(n, wide); } catch (Exception) { }
                }
            }
            finally { drawing = false; }
        }
        private async Task Draw(int n, double wide)
        {
            using var p = doc.GetPage((uint)n);
            using var to = new InMemoryRandomAccessStream();
            await p.RenderToStreamAsync(to, new() { DestinationWidth = (uint)wide, DestinationHeight = (uint)Math.Max(1, wide * all[n].High / all[n].Wide) });
            to.Seek(0);
            var b = new BitmapImage();
            b.BeginInit();
            b.CacheOption = BitmapCacheOption.OnLoad;
            b.StreamSource = to.AsStreamForRead();
            b.EndInit();
            all[n].Picture.Source = b;
        }
        private (int, double)? Next()
        {
            var dpi = VisualTreeHelper.GetDpi(at).DpiScaleX;
            var (y, high) = (0.0, at.ViewportHeight);
            (int, double)? next = null;
            var nearest = high;
            for (var n = 0; n < all.Count; n++)
            {
                var h = all[n].High * Scale(n);
                var away = Math.Max(0, Math.Max(y - at.VerticalOffset - high, at.VerticalOffset - y - h));
                var wide = Math.Max(1, Math.Round(Math.Min(all[n].Wide * Scale(n) * dpi, 6000 * Math.Min(1, all[n].Wide / all[n].High))));
                if (away < nearest && (!drawn.TryGetValue(n, out var was) || was != wide)) (next, nearest) = ((n, wide), away);
                else if (away > high * 4 && drawn.Remove(n)) all[n].Picture.Source = null;
                y += h + Gap;
            }
            return next;
        }
    }
    /// <summary>For the walk: whether the first page of a PDF has a picture.</summary>
    public bool PdfDrawn => Page is ScrollViewer { Content: StackPanel s } && s.Children[0] is Border { Child: Image { Source: not null } };

    // ---- archives --------------------------------------------------------------------------------

    private readonly Dictionary<string, string> passwords = [];

    /// <summary>Asks the engine, and for a password when it needs one. Null: the person didn't give one.</summary>
    private async Task<JsonNode?> Unlocked(string call, string key, Func<string?, object> fields)
    {
        while (true)
        {
            try { return await Engine.Ask(call, fields(passwords.GetValueOrDefault(key))); }
            catch (Problem p) when (p.Code.StartsWith("ARCHIVE_PASSWORD"))
            {
                if (await page.AskPassword("This archive needs a password", p.Code.EndsWith("WRONG")) is not string w) return null;
                passwords[key] = w;
            }
        }
    }

    private async Task Archive(Level l, FileEntry f, string folder)
    {
        var a = await Unlocked("archive", f.Id, password => new { key = f.Id, folder, password, op = l.Op });
        if (a == null || !levels.Contains(l)) return;
        var files = a["files"]!.AsArray();
        var folders = a["folders"]!.AsArray();
        var chosen = new HashSet<string>();
        l.Title = folder == "" ? f.Name : folder[(folder.LastIndexOf('/') + 1)..];
        var count = folder == "" ? (int)a["count"]! : files.Count + folders.Sum(x => (int)x!["files"]!);
        l.About = Words.Count(count) + ((bool)a["locked"]! ? ", with a password" : "");
        l.Up = folder == "" ? null : () => { _ = page.Main.Guarded(() => Archive(l, f, folder.Contains('/') ? folder[..folder.LastIndexOf('/')] : "")); return true; };

        var list = new StackPanel { MaxWidth = 760, Margin = new(24, 4, 24, 16) };
        var nimbus = new Button { MinWidth = 150 };
        nimbus.SetResourceReference(StyleProperty, "AccentButtonStyle");
        var here = new Button { MinWidth = 150 };
        void Count()
        {
            var n = chosen.Count > 0 ? $"{chosen.Count}" : "all";
            (nimbus.Content, here.Content) = ($"Put {n} in Nimbus…", $"Save {n} on this PC…");
            nimbus.IsEnabled = here.IsEnabled = count > 0;
        }
        Count();
        // Out of the vault nothing goes back unencrypted.
        if (f.Vault) nimbus.Visibility = Visibility.Collapsed;
        void Add(JsonNode x, bool isFolder)
        {
            var (path, name) = ((string)x["path"]!, (string)x["name"]!);
            var check = new CheckBox { VerticalAlignment = VerticalAlignment.Center, MinWidth = 0, Margin = new(10, 0, 4, 0) };
            AutomationProperties.SetName(check, $"Choose {name}");
            check.Click += (_, _) => { if (check.IsChecked == true) chosen.Add(path); else chosen.Remove(path); Count(); };
            var icon = isFolder ? "\uE8B7" : (string?)x["opens"] switch { "photo" => "\uEB9F", "video" => "\uE714", "audio" => "\uE8D6", _ => "\uE7C3" };
            var line = new DockPanel();
            var sign = new TextBlock { Text = icon, FontFamily = (FontFamily)page.Resources["Icons"], FontSize = 18, Margin = new(4, 0, 14, 0), VerticalAlignment = VerticalAlignment.Center };
            var size = new TextBlock { Text = isFolder ? Words.Count((int)x["files"]!) : Words.Size((long)x["size"]!), Opacity = 0.7, FontSize = 12, Margin = new(12, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(sign, Dock.Left);
            DockPanel.SetDock(size, Dock.Right);
            line.Children.Add(sign);
            line.Children.Add(size);
            if ((bool?)x["locked"] == true)
            {
                var closed = new TextBlock { Text = "\uE72E", FontFamily = (FontFamily)page.Resources["Icons"], Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center };
                DockPanel.SetDock(closed, Dock.Right);
                line.Children.Add(closed);
            }
            line.Children.Add(new TextBlock { Text = name, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center });
            var open = new Button { Content = line, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Background = Brushes.Transparent, BorderBrush = Brushes.Transparent, Padding = new(6, 10, 6, 10) };
            AutomationProperties.SetName(open, name);
            open.Click += async (_, _) => await page.Main.Guarded(async () => { if (isFolder) await Archive(l, f, path); else await Take(l, f, path, name, (string?)x["opens"] ?? ""); });
            var row = new DockPanel();
            DockPanel.SetDock(check, Dock.Left);
            row.Children.Add(check);
            row.Children.Add(open);
            list.Children.Add(row);
        }
        foreach (var x in folders) Add(x!, true);
        foreach (var x in files) Add(x!, false);
        if (list.Children.Count == 0) list.Children.Add(new TextBlock { Text = "There's nothing in here.", Opacity = 0.7, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 60, 0, 0) });
        nimbus.Click += async (_, _) =>
        {
            if (await page.PickFolder("Put in…", "Put here", null, true) is string to) await TakeAll(f, chosen, to, null);
        };
        here.Click += async (_, _) =>
        {
            var d = new Microsoft.Win32.OpenFolderDialog { Title = "Save in this folder", InitialDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads") };
            if (d.ShowDialog(page.Main) == true) await TakeAll(f, chosen, null, d.FolderName);
        };
        var acts = new Border { Padding = new(24, 10, 24, 10), BorderThickness = new(0, 1, 0, 0), Child = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Children = { here, nimbus } } };
        nimbus.Margin = new(8, 0, 0, 0);
        acts.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
        DockPanel.SetDock(acts, Dock.Bottom);
        l.Page = new DockPanel { Children = { acts, new ScrollViewer { Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false } } };
        if (levels.Peek() == l) Draw();
    }
    /// <summary>One file out of an archive, to look at.</summary>
    private async Task Take(Level l, FileEntry f, string path, string name, string opens)
    {
        middle.Content = wait;
        wait.IsIndeterminate = true;
        JsonNode? a;
        try { a = await Unlocked("unpack", f.Id, password => new { key = f.Id, password, paths = new[] { path }, op = l.Op }); }
        finally { if (levels.TryPeek(out var top) && top == l) Draw(); }
        if (a == null || !levels.Contains(l)) return;
        var at = (string)a["paths"]![0]!;
        if (Open(name, opens, null, at) || page.Main.Walking) return;
        try { Process.Start(new ProcessStartInfo(at) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { throw new Problem("No app on this computer opened this file.", "NO_APP"); }
    }
    /// <summary>What's chosen, or everything. This page closes, so the progress can be seen.</summary>
    public async Task TakeAll(FileEntry f, ICollection<string> chosen, string? folder, string? to)
    {
        var paths = chosen.Count > 0 ? chosen.ToArray() : null;
        Close();
        await page.Run($"Taking files out of {f.Name}", async job =>
        {
            var a = await Unlocked("unpack", f.Id, password => new { key = f.Id, password, paths, folder, to, op = job.Op });
            if (a == null) return;
            page.Toast(folder != null ? $"{Words.Count((int)a)} put in Nimbus" : $"{Words.Count(a["paths"]!.AsArray().Count)} saved");
        });
        if (folder != null) await page.Changed();
    }
}

/// <summary>Making a ZIP, passwords, and checking a file.</summary>
public partial class FilesPage
{
    public async Task<string?> AskPassword(string title, bool wrong)
    {
        var field = new PasswordBox();
        AutomationProperties.SetName(field, "Password");
        var w = new Asking(Main, title, wrong ? "That password isn't right. Try again." : "", "Open", field);
        w.Loaded += (_, _) => field.Focus();
        return await Ask(w) ? field.Password : null;
    }

    public async Task MakeZip(IReadOnlyList<FileEntry> files)
    {
        var body = new StackPanel();
        var name = Asking.Field(body, "Name", files.Count == 1 ? Path.GetFileNameWithoutExtension(files[0].Name) + ".zip" : "Archive.zip");
        var label = Asking.Label("Password, if you want one");
        var password = new PasswordBox();
        AutomationProperties.SetLabeledBy(password, label);
        body.Children.Add(label);
        body.Children.Add(password);
        body.Children.Add(new TextBlock { Text = "Nobody can open it without the password, if you give it one.", FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0) });
        var here = new Button { Content = "Save on this PC…" };
        var save = false;
        var w = new Asking(Main, $"Make a ZIP of {Of(files)}", "", "Put in Nimbus", body, here, wide: 420);
        here.Click += (_, _) => { save = true; w.Finish(); };
        name.TextChanged += (_, _) => w.Yes.IsEnabled = here.IsEnabled = name.Text.Trim() != "";
        w.Loaded += (_, _) => { name.Focus(); name.Select(0, Math.Max(0, name.Text.LastIndexOf('.'))); };
        if (!await Ask(w)) return;
        var called = name.Text.Trim();
        if (!called.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) called += ".zip";
        string? to = null;
        if (save)
        {
            var d = new Microsoft.Win32.SaveFileDialog { FileName = string.Join("_", called.Split(Path.GetInvalidFileNameChars())), Title = "Save", Filter = "ZIP|*.zip", InitialDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads") };
            if (d.ShowDialog(Main) != true) return;
            to = d.FileName;
        }
        var folder = to != null ? null : place.View == "folder" ? place.Folder : files[0].Folder;
        await Change($"Making {called}", "pack", new { keys = Keys(files), name = called, password = password.Password, folder, to }, _ => Toast(to == null ? $"{called} made" : $"{called} saved"));
    }

    /// <summary>A line in the details that reads the whole file again, and says if it's still what was stored.</summary>
    private static StackPanel CheckLine(FileEntry f)
    {
        var words = new TextBlock { Text = "Reads all of it again, to see that nothing is damaged.", FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 0) };
        var b = new Button { Content = "Check this file" };
        var op = $"check{f.Id}";
        var on = false;
        b.Click += async (_, _) =>
        {
            b.IsEnabled = false;
            on = true;
            var going = Watch();
            string said;
            try
            {
                var a = await Engine.Ask("check", new { key = f.Id, op });
                said = (bool?)a!["same"] switch { true => "It's intact: exactly what was stored.", false => "It's damaged: not what was stored. Upload the original again.", _ => "All of it can be read. No checksum was kept to compare it with." };
            }
            catch (Problem p) { said = p.Message; }
            on = false;
            await going;
            (words.Text, b.IsEnabled) = (said, true);
        };
        async Task Watch()
        {
            while (on)
            {
                try
                {
                    var p = await Engine.Ask("progress", new { op });
                    if (on && p != null) words.Text = $"Checking… {(double)p["done"]! / Math.Max(1, (double)p["total"]!):0%}";
                }
                catch (Problem) { }
                await Task.Delay(250);
            }
        }
        b.Unloaded += (_, _) => { if (on) _ = Engine.Ask("cancel", new { op }).ContinueWith(t => t.Exception); };
        return new() { Margin = new Thickness(0, 14, 0, 0), Children = { b, words } };
    }
}

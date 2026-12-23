using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>Scanning paper: photos of pages, their edges checked by the person, become one PDF. The engine does the drawing.</summary>
public sealed class ScanPage : Grid
{
    private static readonly (string Id, string Words)[] Looks = [("color", "Color"), ("gray", "Grayscale"), ("bw", "Black & white"), ("photo", "As photographed")];
    private static readonly string[] Names = ["Top left", "Top right", "Bottom right", "Bottom left"];
    private static Point[] All => [new(0, 0), new(1, 0), new(1, 1), new(0, 1)];

    /// <summary>One photo of a page, and the finished page once it's made.</summary>
    private sealed class Sheet(JsonNode a)
    {
        public readonly string Id = (string)a["id"]!, Photo = (string)a["photo"]!;
        public Point[] Corners = Points(a["corners"]!);
        public string Look = (string)a["look"]!;
        public JsonNode? Made;
    }
    private static Point[] Points(JsonNode a) => [.. a.AsArray().Select(p => new Point((double)p![0]!, (double)p[1]!))];
    private static double[][] Parts(Point[] q) => [.. q.Select(p => new[] { p.X, p.Y })];

    /// <summary>The photo with the corners over it.</summary>
    private sealed class Edges : FrameworkElement
    {
        public BitmapSource? Picture;
        public Point[] Corners = All;
        public int Chosen = -1;
        public Edges() { Focusable = true; FocusVisualStyle = null; RenderOptions.SetBitmapScalingMode(this, BitmapScalingMode.HighQuality); }
        public Rect Around
        {
            get
            {
                if (Picture == null) return Rect.Empty;
                var (w, h) = (Math.Max(1, ActualWidth - 48), Math.Max(1, ActualHeight - 48));
                var k = Math.Min(w / Picture.PixelWidth, h / Picture.PixelHeight);
                var size = new Size(Picture.PixelWidth * k, Picture.PixelHeight * k);
                return new(new Point((ActualWidth - size.Width) / 2, (ActualHeight - size.Height) / 2), size);
            }
        }
        public Point Place(Point p) => new(Around.X + p.X * Around.Width, Around.Y + p.Y * Around.Height);
        protected override void OnRender(DrawingContext d)
        {
            d.DrawRectangle(Brushes.Transparent, null, new(RenderSize));
            if (Picture == null) return;
            d.DrawImage(Picture, Around);
            var at = Corners.Select(Place).ToArray();
            var page = new StreamGeometry();
            using (var g = page.Open()) { g.BeginFigure(at[0], true, true); g.PolyLineTo(at[1..], true, true); }
            d.DrawGeometry(new SolidColorBrush(Color.FromArgb(128, 0, 0, 0)), null, new CombinedGeometry(GeometryCombineMode.Exclude, new RectangleGeometry(Around), page));
            d.DrawGeometry(null, new Pen(new SolidColorBrush(Color.FromRgb(0x5b, 0x9d, 0xff)), 2), page);
            var edge = new Pen(new SolidColorBrush(Color.FromRgb(0x2f, 0x6f, 0xe0)), 3);
            for (var i = 0; i < 4; i++) d.DrawEllipse(Brushes.White, edge, at[i], i == Chosen ? 12 : 9, i == Chosen ? 12 : 9);
        }
        protected override System.Windows.Automation.Peers.AutomationPeer OnCreateAutomationPeer() => new System.Windows.Automation.Peers.FrameworkElementAutomationPeer(this);
    }

    private readonly FilesPage page;
    private readonly TextBlock title = new() { FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, Margin = new(12, 0, 12, 0) }, waiting = new() { HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 0, 0, 12) };
    private readonly Button done = new() { MinWidth = 90 }, stop = new() { Content = "Cancel", HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 16, 0, 0) };
    private readonly StackPanel start, wait;
    private readonly DockPanel edges = new(), made = new();
    private readonly Edges photo = new();
    private readonly List<RadioButton> looks = [];
    private readonly WrapPanel list = new() { Margin = new(24, 8, 24, 8) };
    private readonly TextBox name;
    private readonly List<Sheet> pages = [];
    /// <summary>Photos still to be checked.</summary>
    private readonly List<Sheet> queue = [];
    /// <summary>The one on screen, and its place among the pages when it was there already.</summary>
    private Sheet? now;
    private int? editing;
    private string folder = "/";
    private string? saving;
    /// <summary>Goes up when the scanner closes: answers that come later are for nobody.</summary>
    private int turn;
    private static int ops;
    private (int Corner, Vector Off)? drag;

    /// <summary>For the walk through the screens.</summary>
    public bool Checking => edges.IsVisible && photo.Picture != null;
    public int Pages => made.IsVisible ? pages.Count : 0;

    public ScanPage(FilesPage page)
    {
        this.page = page;
        SetResourceReference(BackgroundProperty, "SolidBackgroundFillColorBaseBrush");
        RowDefinitions.Add(new() { Height = GridLength.Auto });
        RowDefinitions.Add(new());
        Button Icon(string icon, string tip, Action act)
        {
            var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Margin = new(2, 0, 2, 0) };
            AutomationProperties.SetName(b, tip.Split(" (")[0]);
            b.Click += (_, _) => act();
            return b;
        }
        Button Choose(string words, bool main)
        {
            var b = new Button { Content = words, HorizontalAlignment = HorizontalAlignment.Center };
            if (main) b.SetResourceReference(StyleProperty, "AccentButtonStyle");
            b.Click += async (_, _) => await Choose_();
            return b;
        }
        var bar = new DockPanel { Margin = new(8, 6, 12, 6), MinHeight = 36 };
        var back = Icon("\uE72B", "Back (Esc)", () => _ = Back());
        done.SetResourceReference(StyleProperty, "AccentButtonStyle");
        done.Click += async (_, _) => { if (now != null) await KeepPage(); else await Save(); };
        DockPanel.SetDock(back, Dock.Left);
        DockPanel.SetDock(done, Dock.Right);
        foreach (UIElement x in new UIElement[] { back, done, title }) bar.Children.Add(x);
        Children.Add(bar);

        start = new()
        {
            VerticalAlignment = VerticalAlignment.Center, MaxWidth = 420,
            Children =
            {
                new TextBlock { Text = "\uE8FE", FontFamily = (FontFamily)page.Resources["Icons"], FontSize = 56, Opacity = 0.6, HorizontalAlignment = HorizontalAlignment.Center },
                new TextBlock { Text = "Scan a document", FontSize = 20, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 12, 0, 6) },
                new TextBlock { Text = "Choose a photo of each page. The edges are found and straightened, and the pages become one PDF. It all happens on this computer.", TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, Opacity = 0.7, Margin = new(0, 0, 0, 16) },
                Choose("Choose photos…", true),
            },
        };
        var tools = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 8, 0, 16) };
        tools.Children.Add(Icon("\uE7AD", "Turn (R)", () => _ = Turn()));
        foreach (var (id, words) in Looks)
        {
            var b = new RadioButton { Content = words, GroupName = "scan look", Margin = new(14, 0, 0, 0), MinWidth = 0 };
            b.Checked += (_, _) => { if (now != null) now.Look = id; };
            looks.Add(b);
            tools.Children.Add(b);
        }
        var whole = Icon("\uE740", "Use the whole photo", () => { if (now != null) { now.Corners = All; Corners(-1); } });
        whole.Margin = new(14, 0, 0, 0);
        tools.Children.Add(whole);
        DockPanel.SetDock(tools, Dock.Bottom);
        edges.Children.Add(tools);
        edges.Children.Add(photo);
        AutomationProperties.SetName(photo, "The page's corners. Tab picks a corner, the arrows move it.");

        var foot = new StackPanel { Width = 480, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 0, 0, 20) };
        name = Asking.Field(foot, "Name");
        var more = Choose("Add photos…", false);
        more.Margin = new(0, 14, 0, 0);
        foot.Children.Add(more);
        DockPanel.SetDock(foot, Dock.Bottom);
        made.Children.Add(foot);
        made.Children.Add(new ScrollViewer { Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false });

        stop.Click += (_, _) => { if (saving is string op) _ = Engine.Ask("cancel", new { op }); };
        wait = new() { VerticalAlignment = VerticalAlignment.Center, Children = { waiting, new ProgressBar { IsIndeterminate = true, Width = 200, HorizontalAlignment = HorizontalAlignment.Center }, stop } };
        foreach (UIElement x in new UIElement[] { start, edges, made, wait }) { SetRow(x, 1); Children.Add(x); }

        photo.SizeChanged += (_, _) => photo.InvalidateVisual();
        photo.MouseLeftButtonDown += (_, e) =>
        {
            photo.Focus();
            if (now == null || photo.Picture == null) return;
            var p = e.GetPosition(photo);
            var i = Enumerable.Range(0, 4).MinBy(i => (photo.Place(now.Corners[i]) - p).Length);
            var off = photo.Place(now.Corners[i]) - p;
            if (off.Length > 40) return;
            drag = (i, off);
            Corners(i);
            photo.CaptureMouse();
        };
        photo.MouseMove += (_, e) =>
        {
            if (drag is not var (i, off)) return;
            var p = e.GetPosition(photo) + off;
            Put(i, (p.X - photo.Around.X) / photo.Around.Width, (p.Y - photo.Around.Y) / photo.Around.Height);
        };
        photo.MouseLeftButtonUp += (_, _) => photo.ReleaseMouseCapture();
        photo.LostMouseCapture += (_, _) => drag = null;
    }

    private void Corners(int chosen)
    {
        if (now == null) return;
        (photo.Corners, photo.Chosen) = (now.Corners, chosen);
        AutomationProperties.SetItemStatus(photo, chosen < 0 ? "" : $"{Names[chosen]}: {now.Corners[chosen].X:0%} across, {now.Corners[chosen].Y:0%} down");
        photo.InvalidateVisual();
    }
    /// <summary>The engine says where the corner may go.</summary>
    private void Put(int i, double x, double y)
    {
        if (now == null) return;
        now.Corners = Points(Engine.Now("scanCorner", new { corners = Parts(now.Corners), at = i, to = new[] { x, y } })!);
        Corners(i);
    }
    /// <summary>Whether this key meant something here.</summary>
    public bool Press(Key key, ModifierKeys held)
    {
        if ((held, key) is (ModifierKeys.None, Key.Escape) or (ModifierKeys.Alt, Key.Left)) { _ = Back(); return true; }
        if (held != ModifierKeys.None || !photo.IsKeyboardFocused || now == null) return false;
        var i = photo.Chosen;
        var by = key switch { Key.Left => new Vector(-0.005, 0), Key.Right => new(0.005, 0), Key.Up => new(0, -0.005), Key.Down => new(0, 0.005), _ => default };
        if (by != default) { if (i >= 0) Put(i, now.Corners[i].X + by.X, now.Corners[i].Y + by.Y); return true; }
        switch (key)
        {
            case Key.Tab when i < 3: Corners(i + 1); return true;
            case Key.R: _ = Turn(); return true;
            case Key.Enter: _ = KeepPage(); return true;
        }
        Corners(-1);
        return false;
    }

    public void Open(string folder)
    {
        Forget();
        this.folder = folder;
        Visibility = Visibility.Visible;
        Draw();
    }
    /// <summary>Nothing of the last scan stays.</summary>
    public void Forget()
    {
        turn++;
        pages.Clear();
        queue.Clear();
        list.Children.Clear();
        (now, editing, saving, photo.Picture, name.Text) = (null, null, null, null, "");
        Visibility = Visibility.Collapsed;
    }
    private void Close()
    {
        Forget();
        _ = Engine.Ask("scanClose");
    }
    public async Task Back()
    {
        if (wait.IsVisible) return;
        // This photo isn't used; a page that was opened again stays as it was.
        if (now != null) { (now, editing) = (null, null); Draw(); }
        else if (pages.Count == 0 || await page.Ask(new Asking(page.Main, "Leave the scanner?", "The pages you scanned haven't been saved.", "Leave"))) Close();
    }

    private void On(UIElement what)
    {
        foreach (UIElement x in new UIElement[] { start, edges, made, wait }) x.Visibility = x == what ? Visibility.Visible : Visibility.Collapsed;
        done.Visibility = what == edges || what == made ? Visibility.Visible : Visibility.Collapsed;
    }
    private void Wait(string words)
    {
        waiting.Text = words;
        stop.Visibility = saving != null ? Visibility.Visible : Visibility.Collapsed;
        On(wait);
    }
    /// <summary>The next photo to check, the pages, or the start.</summary>
    private async void Draw()
    {
        if (now == null && queue.Count > 0) { now = queue[0]; queue.RemoveAt(0); }
        title.Text = now == null ? "Scan a document" : editing != null ? "Edit page" : queue.Count > 0 ? $"Check the edges ({queue.Count + 1} to go)" : "Check the edges";
        done.Content = now != null ? "Done" : "Save";
        if (now is not Sheet s)
        {
            On(pages.Count > 0 ? made : start);
            List();
            return;
        }
        On(edges);
        looks[Math.Max(0, Array.FindIndex(Looks, l => l.Id == s.Look))].IsChecked = true;
        photo.Picture = null;
        Corners(-1);
        var picture = await Pictures.Read(s.Photo);
        if (now != s) return;
        photo.Picture = picture;
        photo.InvalidateVisual();
        photo.Focus();
    }
    private void List()
    {
        list.Children.Clear();
        for (var n = 0; n < pages.Count; n++)
        {
            var i = n;
            var picture = new Image { Height = 200, MaxWidth = 170, Stretch = Stretch.Uniform };
            async void Fill(string at) => picture.Source = await Pictures.Read(at);
            Fill((string)pages[i].Made!["path"]!);
            var open = new Button { Content = picture, Padding = new(8), ToolTip = "Change this page", HorizontalAlignment = HorizontalAlignment.Center };
            AutomationProperties.SetName(open, $"Change page {i + 1}");
            open.Click += (_, _) => { (now, editing) = (pages[i], i); Draw(); };
            Button Act(string icon, string tip, bool on, Action act)
            {
                var b = new Button { Content = icon, ToolTip = tip, IsEnabled = on, Style = (Style)page.Resources["IconButton"] };
                AutomationProperties.SetName(b, $"{tip}, page {i + 1}");
                b.Click += (_, _) => { act(); Draw(); };
                return b;
            }
            void Swap(int a, int b) => (pages[a], pages[b]) = (pages[b], pages[a]);
            var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center };
            row.Children.Add(Act("\uE76B", "Move earlier", i > 0, () => Swap(i, i - 1)));
            row.Children.Add(new TextBlock { Text = $"{i + 1}", MinWidth = 24, TextAlignment = TextAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            row.Children.Add(Act("\uE76C", "Move later", i + 1 < pages.Count, () => Swap(i, i + 1)));
            row.Children.Add(Act("\uE74D", "Remove", true, () => pages.RemoveAt(i)));
            list.Children.Add(new StackPanel { Width = 196, Margin = new(6), Children = { open, row } });
        }
    }

    private async Task Choose_()
    {
        var d = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Title = "Choose photos", Filter = "Photos|*.jpg;*.jpeg;*.png;*.heic;*.heif;*.webp;*.bmp;*.gif;*.tif;*.tiff;*.avif|All files|*.*" };
        if (d.ShowDialog(page.Main) == true) await Add(d.FileNames);
    }
    /// <summary>Null instead of a path, on the made-up account: a made-up page.</summary>
    public async Task Add(IEnumerable<string?> paths)
    {
        var mine = turn;
        Wait("Opening…");
        foreach (var path in paths)
        {
            JsonNode? a = null;
            await page.Main.Guarded(async () =>
            {
                try { a = await Engine.Ask("scanAdd", new { path }); }
                catch (Problem p) when (p.Code == "SCAN_PICTURE" && path != null)
                {
                    // Windows knows more kinds, like HEIC.
                    var at = await Drawn(path) ?? throw new Problem($"{Path.GetFileName(path)} can't be opened as a picture here.", p.Code);
                    try { a = await Engine.Ask("scanAdd", new { path = at }); }
                    finally { try { File.Delete(at); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
                }
            });
            if (mine != turn) return;
            if (a == null) continue;
            if (name.Text == "") name.Text = (string)a["name"]!;
            queue.Add(new(a));
        }
        Draw();
    }
    private static async Task<string?> Drawn(string from)
    {
        if (await Pictures.Read(from) is not { } picture) return null;
        var to = Path.Combine(Keep.Cache, $"scan-{Guid.NewGuid():N}.jpg");
        return await Task.Run(() =>
        {
            try
            {
                var jpeg = new JpegBitmapEncoder { QualityLevel = 95 };
                jpeg.Frames.Add(BitmapFrame.Create(picture));
                Directory.CreateDirectory(Keep.Cache);
                using var f = File.Create(to);
                jpeg.Save(f);
                return to;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or NotSupportedException) { return null; }
        });
    }

    /// <summary>Does something with the page on screen while the bar runs.</summary>
    private async Task OnPage(string words, Func<Sheet, Task> act)
    {
        if (now is not Sheet s || !edges.IsVisible) return;
        var mine = turn;
        Wait(words);
        await page.Main.Guarded(() => act(s));
        if (mine == turn) Draw();
    }
    public Task Turn() => OnPage("Turning…", async s =>
    {
        var a = (await Engine.Ask("scanTurn", new { id = s.Id, corners = Parts(s.Corners) }))!;
        if (now == s) now = new(a) { Look = s.Look };
    });
    public Task KeepPage() => OnPage("Making the page…", async s =>
    {
        var a = await Engine.Ask("scanPage", new { id = s.Id, corners = Parts(s.Corners), look = s.Look });
        if (now != s) return;
        s.Made = a;
        // The next ones look the same, until another look is picked.
        foreach (var q in queue) q.Look = s.Look;
        if (editing is not int) pages.Add(s);
        else if (editing is int i && i < pages.Count) pages[i] = s;
        (now, editing) = (null, null);
    });
    /// <summary>For the walk through the screens.</summary>
    public void Pick(int look) => looks[look].IsChecked = true;

    public async Task Save()
    {
        if (pages.Count == 0 || saving != null) return;
        var (mine, op) = (turn, saving = $"scan{++ops}");
        Wait("Saving…");
        Problem? wrong = null;
        try { await Engine.Ask("scanSave", new { pages = pages.Select(p => p.Made!.DeepClone()).ToArray(), name = name.Text, folder, op }); }
        catch (Problem p) { wrong = p; }
        if (mine != turn) return;
        saving = null;
        if (wrong != null)
        {
            // The pages are still there for another try.
            Draw();
            if (wrong.Code != "CANCELLED") await page.Main.Guarded(() => throw wrong);
            return;
        }
        Close();
        await page.Scanned();
    }
}

using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Nimbus;

public static class Pictures
{
    /// <summary>The right way up, read away from the thread that draws. Null: Windows can't read this kind.</summary>
    public static Task<BitmapSource?> Read(string path) => Task.Run(() =>
    {
        try
        {
            using var file = File.OpenRead(path);
            var d = BitmapDecoder.Create(file, BitmapCreateOptions.PreservePixelFormat | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
            var frame = d.Frames[0];
            ushort way = 1;
            try { way = (frame.Metadata as BitmapMetadata)?.GetQuery("System.Photo.Orientation") as ushort? ?? 1; }
            catch (Exception e) when (e is NotSupportedException or ArgumentException or InvalidOperationException or IOException) { }
            var (turn, mirror) = way switch { 2 => (0, true), 3 => (180, false), 4 => (180, true), 5 => (270, true), 6 => (90, false), 7 => (90, true), 8 => (270, false), _ => (0, false) };
            BitmapSource image = frame;
            if (turn != 0 || mirror)
            {
                var all = new TransformGroup();
                if (mirror) all.Children.Add(new ScaleTransform(-1, 1));
                if (turn != 0) all.Children.Add(new RotateTransform(turn));
                // Drawn once here, not again for each picture on screen.
                image = new CachedBitmap(new TransformedBitmap(frame, all), BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            }
            image.Freeze();
            return image;
        }
        catch (Exception e) when (e is NotSupportedException or IOException or UnauthorizedAccessException or ArgumentException or InvalidOperationException or OverflowException or System.Runtime.InteropServices.COMException) { return null; }
    });
}

/// <summary>Photos, one at a time over everything: looking closer, turning, a slideshow, and the way to editing.</summary>
public sealed class PhotoPage : Grid
{
    private readonly FilesPage page;
    private readonly Image picture = new() { Stretch = Stretch.Uniform, RenderTransformOrigin = new(0.5, 0.5) }, last = new() { Stretch = Stretch.Uniform, Opacity = 0 };
    private readonly ScaleTransform zoom = new(1, 1);
    private readonly TranslateTransform moved = new();
    private readonly Grid space = new() { ClipToBounds = true, Background = Brushes.Black, Focusable = true, FocusVisualStyle = null };
    private readonly DockPanel bar = new() { Background = Brushes.Black, Height = 48 };
    private readonly TextBlock title = new() { FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis }, number = new() { FontSize = 12, Opacity = 0.7 }, sorry = new() { TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, MaxWidth = 420, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly ProgressBar wait = new() { IsIndeterminate = true, Width = 160, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly Button star, edit, turner, before, after;
    private readonly DispatcherTimer slides = new() { Interval = TimeSpan.FromSeconds(4) };
    private List<FileEntry> list = [];
    private int at, turn, turns;
    private string? job;
    private Point? from;
    private Point was;
    /// <summary>When the slideshow started.</summary>
    private DateTime since;
    private FullScreen? screen;
    private bool Full => screen is { On: true };

    /// <summary>What carries a photo here, and back.</summary>
    public Flight Air { get; } = new();

    public FileEntry? Now => at < list.Count ? list[at] : null;
    public bool IsReady => wait.Visibility != Visibility.Visible;
    public bool Showing => slides.IsEnabled;

    public PhotoPage(FilesPage page)
    {
        this.page = page;
        Background = Brushes.Black;
        System.Windows.Documents.TextElement.SetForeground(this, Brushes.White);
        title.Foreground = number.Foreground = sorry.Foreground = Brushes.White;
        RowDefinitions.Add(new() { Height = GridLength.Auto });
        RowDefinitions.Add(new());
        Button Act(string icon, string tip, Action act)
        {
            var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Foreground = Brushes.White, Focusable = false, Margin = new(2, 0, 2, 0) };
            AutomationProperties.SetName(b, tip.Split(" (")[0]);
            b.Click += (_, _) => { StopSlides(); act(); };
            return b;
        }
        void Side(UIElement x, Dock d) { DockPanel.SetDock(x, d); bar.Children.Add(x); }
        Side(Act("\uE72B", "Back (Esc)", Close), Dock.Left);
        var more = Act("\uE712", "More", () => { });
        more.Click += (_, _) => More(more);
        Side(more, Dock.Right);
        Side(edit = Act("\uE70F", "Edit (E)", () => page.Edit(Now!)), Dock.Right);
        Side(turner = Act("\uE7AD", "Turn (R)", Turn), Dock.Right);
        star = Act("\uE734", "Add to favorites (S)", () => page.Star(Now!));
        Side(star, Dock.Right);
        bar.Children.Add(new StackPanel { Children = { title, number }, VerticalAlignment = VerticalAlignment.Center, Margin = new(12, 0, 12, 0) });
        Children.Add(bar);

        Button Go(string icon, string tip, HorizontalAlignment side, int by)
        {
            var b = Act(icon, tip, () => Move(by));
            (b.HorizontalAlignment, b.VerticalAlignment, b.Margin, b.Background) = (side, VerticalAlignment.Center, new(12), new SolidColorBrush(Color.FromArgb(110, 0, 0, 0)));
            return b;
        }
        (before, after) = (Go("\uE76B", "Previous (Left)", HorizontalAlignment.Left, -1), Go("\uE76C", "Next (Right)", HorizontalAlignment.Right, 1));
        RenderOptions.SetBitmapScalingMode(picture, BitmapScalingMode.HighQuality);
        RenderOptions.SetBitmapScalingMode(last, BitmapScalingMode.HighQuality);
        picture.RenderTransform = new TransformGroup { Children = { zoom, moved } };
        foreach (UIElement x in new UIElement[] { picture, last, wait, sorry, before, after }) space.Children.Add(x);
        SetRow(space, 1);
        Children.Add(space);

        slides.Tick += (_, _) => { if (IsReady && list.Count > 0) { at = (at + 1) % list.Count; Show(); } };
        space.MouseWheel += (_, e) => Closer(e.Delta > 0 ? 1.15 : 1 / 1.15, e.GetPosition(space));
        space.MouseLeftButtonDown += (_, e) =>
        {
            space.Focus();
            if (e.ClickCount == 2) { from = null; if (zoom.ScaleX > 1) Whole(); else Closer(2.5, e.GetPosition(space)); return; }
            from = e.GetPosition(space);
            was = new(moved.X, moved.Y);
            space.CaptureMouse();
        };
        var seen = new Point(double.NaN, 0);
        space.MouseMove += (_, e) =>
        {
            var p = e.GetPosition(space);
            // Moving the mouse brings the bar back in a slideshow. Not at its start: when the bar goes, a mouse that lies still is somewhere else in the photo.
            if (Showing && DateTime.UtcNow - since > TimeSpan.FromSeconds(1.5) && !double.IsNaN(seen.X) && (p - seen).Length > 8) StopSlides();
            seen = p;
            if (from is Point f && zoom.ScaleX > 1) MoveTo(was.X + p.X - f.X, was.Y + p.Y - f.Y);
        };
        space.MouseLeftButtonUp += (_, e) =>
        {
            space.ReleaseMouseCapture();
            if (from is not Point f) return;
            from = null;
            var d = e.GetPosition(space) - f;
            if (zoom.ScaleX <= 1 && Math.Abs(d.X) > 70 && Math.Abs(d.X) > 2 * Math.Abs(d.Y)) Move(d.X < 0 ? 1 : -1);
        };
        space.LostMouseCapture += (_, _) => from = null;
        // Two fingers on a touch screen.
        space.IsManipulationEnabled = true;
        space.ManipulationStarting += (_, e) => { e.ManipulationContainer = space; e.Handled = true; };
        space.ManipulationDelta += (_, e) =>
        {
            if (e.DeltaManipulation.Scale.X != 1) Closer(e.DeltaManipulation.Scale.X, e.ManipulationOrigin);
            if (zoom.ScaleX > 1) MoveTo(moved.X + e.DeltaManipulation.Translation.X, moved.Y + e.DeltaManipulation.Translation.Y);
            e.Handled = true;
        };
        space.ManipulationCompleted += (_, e) => { if (zoom.ScaleX <= 1 && Math.Abs(e.TotalManipulation.Translation.X) > 70) Move(e.TotalManipulation.Translation.X < 0 ? 1 : -1); };
    }

    private void More(Button at)
    {
        var menu = new ContextMenu { PlacementTarget = at, Placement = PlacementMode.Bottom };
        void Add(string words, string key, Action act)
        {
            var m = new MenuItem { Header = words, InputGestureText = key };
            m.Click += (_, _) => act();
            menu.Items.Add(m);
        }
        if (Now is not FileEntry f) return;
        Add("Slideshow", "F5", Slides);
        Add("Full screen", "F11", () => Fill(!Full));
        menu.Items.Add(new Separator());
        Add("Save a copy…", "", async () => await page.SaveCopy(f));
        Add("Open in another app", "", async () => await page.OpenOutside(f));
        if (!f.Chat) Add("Details", "", async () => await page.ShowDetails(f));
        menu.Items.Add(new Separator());
        if (f.Chat)
        {
            Add("Copy to Nimbus…", "", async () => await page.Take([f]));
            menu.IsOpen = true;
            return;
        }
        Add("Tags and note…", "", async () => await page.EditTags([f]));
        if (!f.Vault) Add("Move to…", "", async () => await page.Put([f], false));
        if (!f.Vault) Add("Send to a chat…", "", async () => await page.Send([f]));
        Add(f.Vault ? "Delete for good…" : "Move to trash", "Delete", async () => await page.Trash([f]));
        menu.IsOpen = true;
    }

    // ---- which one -------------------------------------------------------------------------------

    /// <summary>With the others from where it was opened to go on to.</summary>
    public void Open(FileEntry f, IEnumerable<Entry> all)
    {
        list = [.. all.OfType<FileEntry>().Where(x => x is { Kind: "photo", Complete: true })];
        if (!list.Any(x => x.Id == f.Id)) list = [f];
        at = list.FindIndex(x => x.Id == f.Id);
        picture.Source = null;
        Air.Land();
        // It grows out of its place among the others, and this page fades in under it.
        var (spot, image) = (IsVisible || !SystemParameters.ClientAreaAnimation ? null : Thumb.Of(f, page), Thumb.Known(f));
        var start = spot == null ? null : Flight.Place(spot, page);
        Visibility = Visibility.Visible;
        Show();
        space.Focus();
        if (start is not Rect r || image == null) return;
        picture.Opacity = 0;
        BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220)));
        Air.Go(image, r, () => Room is Rect all ? Flight.Fitting(image, all) : null, (spot!.Radius, 0), false, () => { picture.Opacity = 1; BeginAnimation(OpacityProperty, null); });
    }
    private Rect? Room => space.ActualWidth < 1 || !IsVisible ? null : space.TransformToAncestor(page).TransformBounds(new(space.RenderSize));
    public void Close()
    {
        Air.Land();
        var (f, room, full) = (Now, Room, Full);
        // Its small picture is turned already.
        var image = zoom.ScaleX <= 1 && Degrees == 0 && picture.Source is BitmapSource b ? b : f == null ? null : Thumb.Known(f);
        StopSlides();
        Fill(false);
        Stop();
        (list, at) = ([], 0);
        picture.Source = last.Source = null;
        Visibility = Visibility.Collapsed;
        page.PhotoClosed();
        // It goes back into its place, if that's on screen. From a full screen everything moves already.
        if (f == null || image == null || full || room is not Rect all || !SystemParameters.ClientAreaAnimation || Thumb.Of(f, page) is not Thumb spot) return;
        spot.Opacity = 0;
        Air.Go(image, Flight.Fitting(image, all), () => Flight.Place(spot, page), (0, spot.Radius), true, () => spot.Opacity = 1);
    }
    private void Stop()
    {
        turn++;
        if (job != null) _ = Cancel(job);
        job = null;
        static async Task Cancel(string op) { try { await Engine.Ask("cancel", new { op }); } catch (Problem) { } }
    }
    public void Move(int by)
    {
        if (at + by < 0 || at + by >= list.Count) return;
        at += by;
        Show();
    }

    /// <summary>What the bar says about the one on screen.</summary>
    private void Caption()
    {
        if (Now is not FileEntry f) return;
        title.Text = f.Name;
        number.Text = $"{at + 1} of {list.Count}";
        number.Visibility = list.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        star.Content = f.Favorite ? "\uE735" : "\uE734";
        star.Visibility = turner.Visibility = f.Chat ? Visibility.Collapsed : Visibility.Visible;
        edit.Visibility = f.Vault || f.Chat ? Visibility.Collapsed : Visibility.Visible;
        star.ToolTip = f.Favorite ? "Remove from favorites (S)" : "Add to favorites (S)";
        AutomationProperties.SetName(star, f.Favorite ? "Remove from favorites" : "Add to favorites");
        AutomationProperties.SetName(picture, f.Name);
        before.Visibility = after.Visibility = list.Count > 1 && !Showing ? Visibility.Visible : Visibility.Collapsed;
        (before.IsEnabled, after.IsEnabled) = (at > 0, at + 1 < list.Count);
    }

    private async void Show()
    {
        if (Now is not FileEntry f) { Close(); return; }
        Stop();
        var mine = turn;
        var op = job = $"photo{mine}";
        Caption();
        sorry.Text = "";
        wait.Visibility = Visibility.Visible;
        wait.Opacity = Showing ? 0 : 1;
        // The small one at once, the whole one as soon as it's there. In a slideshow the one before stays till then.
        if (!Showing) { Whole(); Put(Thumb.Known(f), 0); }
        BitmapSource? whole = null;
        Problem? problem = null;
        try { whole = await Pictures.Read((string)(await Engine.Ask("open", new { key = f.Id, op }))!["path"]!); }
        catch (Problem p) { problem = p; }
        if (mine != turn) return;
        job = null;
        wait.Visibility = Visibility.Collapsed;
        if (whole != null)
        {
            if (Showing) Fade();
            Whole();
            // Turned while it was on its way.
            Put(whole, Now?.Turn ?? 0);
        }
        else if (problem is { SignedOut: true }) await page.Main.Guarded(() => throw problem);
        else sorry.Text = problem?.Message ?? "Windows can't show this photo's format. Try “Open in another app”.";
        // The next one is there before it's asked for.
        if (whole == null || at + 1 >= list.Count) return;
        job = op;
        try { await Engine.Ask("open", new { key = list[at + 1].Id, op }); } catch (Problem) { }
        if (mine == turn) job = null;
    }
    private void Put(BitmapSource? image, int degrees)
    {
        picture.Source = image;
        // Laid out turned, so it fits the window either way.
        picture.LayoutTransform = new RotateTransform(degrees);
    }

    /// <summary>After a change: renamed, turned or edited ones stay, ones that are gone go.</summary>
    public async Task Follow()
    {
        if (list.Count == 0 || turns > 0) return;
        var a = await Engine.Ask("look", new { keys = list.Select(f => f.Id) });
        if (Now is not FileEntry then) return;
        list = [.. a!.AsArray().Select(f => FileEntry.From(f!))];
        var there = list.FindIndex(f => f.Id == then.Id);
        at = there >= 0 ? there : Math.Max(0, Math.Min(at, list.Count - 1));
        if (there < 0) { Show(); return; }
        Caption();
        if (IsReady && turns == 0 && Now is FileEntry f && Degrees != f.Turn) { Whole(); Put((BitmapSource?)picture.Source, f.Turn); }
    }
    private int Degrees => (int)((picture.LayoutTransform as RotateTransform)?.Angle ?? 0);
    /// <summary>An edited one takes the place of the one before.</summary>
    public void Replace(string key, FileEntry f)
    {
        var i = list.FindIndex(x => x.Id == key);
        if (i >= 0) list[i] = f;
        Show();
        space.Focus();
    }
    public async void Turn()
    {
        if (Now is not FileEntry f) return;
        // On screen at once, if the photo itself is there already.
        if (IsReady) { Whole(); Put((BitmapSource?)picture.Source, (Degrees + 90) % 360); }
        turns++;
        await page.Main.Guarded(async () => await Engine.Ask("turn", new { keys = new[] { f.Id }, by = 90 }));
        if (--turns == 0) await page.Changed();
    }

    // ---- looking closer --------------------------------------------------------------------------

    private void Whole() => (zoom.ScaleX, zoom.ScaleY, moved.X, moved.Y) = (1, 1, 0, 0);
    /// <summary>Closer by this much, with what's under this point staying there.</summary>
    private void Closer(double by, Point p)
    {
        var (was, to) = (zoom.ScaleX, Math.Clamp(zoom.ScaleX * by, 1, 8));
        var (x, y) = (p.X - space.ActualWidth / 2, p.Y - space.ActualHeight / 2);
        zoom.ScaleX = zoom.ScaleY = to;
        MoveTo(x - (x - moved.X) * to / was, y - (y - moved.Y) * to / was);
    }
    /// <summary>Never further than its edges.</summary>
    private void MoveTo(double x, double y)
    {
        var size = picture.LayoutTransform.TransformBounds(new(0, 0, picture.ActualWidth, picture.ActualHeight));
        var (w, h) = (Math.Max(0, (size.Width * zoom.ScaleX - space.ActualWidth) / 2), Math.Max(0, (size.Height * zoom.ScaleY - space.ActualHeight) / 2));
        (moved.X, moved.Y) = (Math.Clamp(x, -w, w), Math.Clamp(y, -h, h));
    }

    // ---- slideshow, full screen, keys ------------------------------------------------------------

    public void Slides()
    {
        if (list.Count < 2) return;
        slides.Start();
        since = DateTime.UtcNow;
        bar.Visibility = Visibility.Collapsed;
        Whole();
        Caption();
        Fill(true);
        space.Cursor = Cursors.None;
    }
    /// <summary>Whether there was one.</summary>
    public bool StopSlides()
    {
        if (!Showing) return false;
        slides.Stop();
        bar.Visibility = Visibility.Visible;
        space.Cursor = null;
        Fill(false);
        Caption();
        return true;
    }
    private void Fade()
    {
        (last.Source, last.LayoutTransform) = (picture.Source, picture.LayoutTransform);
        var away = new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(600));
        away.Completed += (_, _) => last.Source = null;
        last.BeginAnimation(OpacityProperty, away);
    }
    private void Fill(bool on) => (screen ??= new(page.Main)).Set(on);
    /// <summary>Whether this key meant something here.</summary>
    public bool Press(Key key)
    {
        if (StopSlides()) return true;
        var middle = new Point(space.ActualWidth / 2, space.ActualHeight / 2);
        switch (key)
        {
            case Key.Left or Key.PageUp: Move(-1); break;
            case Key.Right or Key.PageDown: Move(1); break;
            case Key.Escape when Full: Fill(false); break;
            case Key.Escape or Key.BrowserBack: Close(); break;
            case Key.Delete when Now is FileEntry { Chat: false } f: _ = page.Trash([f]); break;
            case Key.F5: Slides(); break;
            case Key.F11 or Key.F: Fill(!Full); break;
            case Key.R when Now is FileEntry { Chat: false }: Turn(); break;
            case Key.E when Now is FileEntry { Vault: false, Chat: false } f: page.Edit(f); break;
            case Key.S when Now is FileEntry { Chat: false } f: page.Star(f); break;
            case Key.Add or Key.OemPlus: Closer(1.4, middle); break;
            case Key.Subtract or Key.OemMinus: Closer(1 / 1.4, middle); break;
            case Key.D0 or Key.NumPad0: Whole(); break;
            default: return false;
        }
        return true;
    }
}

/// <summary>Editing a photo: crop, turn, straighten, light, contrast and colour. The engine draws it.</summary>
public sealed class EditPage : DockPanel
{
    private static readonly (string Words, double Ratio)[] Ratios = [("Free", 0), ("Original", -1), ("Square", 1), ("4:3", 4 / 3.0), ("3:4", 0.75), ("16:9", 16 / 9.0)];
    private readonly FilesPage page;
    private readonly Image picture = new() { Stretch = Stretch.Uniform };
    private readonly Grid space = new() { Margin = new(24), Background = Brushes.Transparent };
    private readonly Box box = new() { IsHitTestVisible = false };
    private readonly TextBlock title = new() { FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly Button cancel, reset, save;
    private readonly Slider[] sliders;
    private readonly List<RadioButton> ratios = [];
    private readonly RadioButton cropping = new() { Content = "Crop", IsChecked = true, GroupName = "part", Margin = new(0, 0, 24, 0) }, adjusting = new() { Content = "Adjust", GroupName = "part" };
    private readonly StackPanel tools = new() { Width = 520, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 0, 0, 16) }, crop = new(), adjust = new() { Visibility = Visibility.Hidden };
    private readonly ProgressBar wait = new() { IsIndeterminate = true, Width = 160, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private FileEntry? file;
    private int turned;
    private Rect part = Whole;
    private double ratio;
    private bool drawing, again, setting;
    private (Rect Part, string Grip, Point At)? drag;
    private static Rect Whole => new(0, 0, 1, 1);

    public bool IsReady => file != null && !drawing && wait.Visibility != Visibility.Visible;

    /// <summary>The crop's box over the picture.</summary>
    private sealed class Box : FrameworkElement
    {
        public Rect Around, Part = Whole;
        public bool On = true;
        protected override void OnRender(DrawingContext d)
        {
            if (!On || Around.IsEmpty || Around.Width < 1) return;
            var r = new Rect(Around.X + Part.X * Around.Width, Around.Y + Part.Y * Around.Height, Part.Width * Around.Width, Part.Height * Around.Height);
            d.DrawGeometry(new SolidColorBrush(Color.FromArgb(150, 0, 0, 0)), null, new CombinedGeometry(GeometryCombineMode.Exclude, new RectangleGeometry(Around), new RectangleGeometry(r)));
            var thin = new Pen(new SolidColorBrush(Color.FromArgb(115, 255, 255, 255)), 1);
            for (var i = 1; i < 3; i++)
            {
                d.DrawLine(thin, new(r.X + r.Width * i / 3, r.Y), new(r.X + r.Width * i / 3, r.Bottom));
                d.DrawLine(thin, new(r.X, r.Y + r.Height * i / 3), new(r.Right, r.Y + r.Height * i / 3));
            }
            d.DrawRectangle(null, new Pen(Brushes.White, 1), r);
            foreach (var (x, y, sx, sy) in new[] { (r.X, r.Y, 1, 1), (r.Right, r.Y, -1, 1), (r.X, r.Bottom, 1, -1), (r.Right, r.Bottom, -1, -1) })
            {
                var thick = new Pen(Brushes.White, 4);
                d.DrawLine(thick, new(x - sx * 2, y), new(x + sx * 20, y));
                d.DrawLine(thick, new(x, y - sy * 2), new(x, y + sy * 20));
            }
        }
    }

    public EditPage(FilesPage page)
    {
        this.page = page;
        LastChildFill = true;
        SetResourceReference(BackgroundProperty, "SolidBackgroundFillColorBaseBrush");
        Button Act(string words, Action act)
        {
            var b = new Button { Content = words, MinWidth = 80, Margin = new(4, 0, 4, 0) };
            b.Click += (_, _) => act();
            return b;
        }
        (cancel, reset, save) = (Act("Cancel", Leave), Act("Reset", () => { Clear(); Draw(); }), Act("Save", async () => await Save()));
        save.SetResourceReference(StyleProperty, "AccentButtonStyle");
        var bar = new DockPanel { Margin = new(12, 10, 12, 0), Height = 36 };
        foreach (var (x, d) in new[] { (cancel, Dock.Left), (save, Dock.Right), (reset, Dock.Right) }) { SetDock(x, d); bar.Children.Add(x); }
        bar.Children.Add(title);
        SetDock(bar, Dock.Top);
        Children.Add(bar);

        var shapes = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 0, 0, 10) };
        foreach (var (words, r) in Ratios)
        {
            var b = new RadioButton { Content = words, GroupName = "ratio", Margin = new(0, 0, 14, 0), MinWidth = 0 };
            b.Checked += (_, _) => { if (setting) return; ratio = r; Crop(null, "inside", 0, 0, Shape); };
            ratios.Add(b);
            shapes.Children.Add(b);
        }
        crop.Children.Add(shapes);
        Slider Line(StackPanel on, string words, double most, double step, UIElement? first = null)
        {
            var s = new Slider { Minimum = -most, Maximum = most, SmallChange = step, LargeChange = step * 10, TickFrequency = step, IsSnapToTickEnabled = true, VerticalAlignment = VerticalAlignment.Center };
            var value = new TextBlock { Width = 48, TextAlignment = TextAlignment.Right, VerticalAlignment = VerticalAlignment.Center, Opacity = 0.7, Text = "0" };
            s.ValueChanged += (_, e) => { value.Text = most == 45 ? $"{e.NewValue:0.0}°" : $"{e.NewValue:0}"; if (!setting) Draw(); };
            AutomationProperties.SetName(s, words);
            var line = new DockPanel { Height = 36 };
            if (first != null) line.Children.Add(first);
            line.Children.Add(new TextBlock { Text = words, Width = 80, VerticalAlignment = VerticalAlignment.Center });
            SetDock(value, Dock.Right);
            line.Children.Add(value);
            line.Children.Add(s);
            on.Children.Add(line);
            return s;
        }
        var left = new Button { Content = "\uE7A7", ToolTip = "Turn left", Style = (Style)page.Resources["IconButton"], Margin = new(0, 0, 8, 0) };
        AutomationProperties.SetName(left, "Turn left");
        left.Click += (_, _) => { var shape = 1 / Shape; turned = (turned + 270) % 360; Crop(null, "inside", 0, 0, shape); Draw(); };
        sliders = [Line(crop, "Straighten", 45, 0.5, left), Line(adjust, "Light", 100, 1), Line(adjust, "Contrast", 100, 1), Line(adjust, "Colour", 100, 1)];
        tools.Children.Add(new Grid { Children = { crop, adjust } });
        cropping.Checked += (_, _) => Part(true);
        adjusting.Checked += (_, _) => Part(false);
        tools.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 8, 0, 8), Children = { cropping, adjusting } });
        tools.Children.Add(new TextBlock { Text = "The photo as it is now stays under Details → Earlier versions.", FontSize = 12, Opacity = 0.7, HorizontalAlignment = HorizontalAlignment.Center });
        SetDock(tools, Dock.Bottom);
        Children.Add(tools);
        foreach (UIElement x in new UIElement[] { picture, box, wait }) space.Children.Add(x);
        Children.Add(space);
        space.SizeChanged += (_, _) => Place();
        // A corner is caught from a little around it; anywhere else inside moves the box.
        space.MouseLeftButtonDown += (_, e) =>
        {
            if (cropping.IsChecked != true) return;
            var (p, a) = (e.GetPosition(space), box.Around);
            var r = new Rect(a.X + part.X * a.Width, a.Y + part.Y * a.Height, part.Width * a.Width, part.Height * a.Height);
            var near = new[] { (r.TopLeft, "topLeft"), (r.TopRight, "topRight"), (r.BottomLeft, "bottomLeft"), (r.BottomRight, "bottomRight") }.MinBy(c => (c.Item1 - p).Length);
            var grip = (near.Item1 - p).Length < 32 ? near.Item2 : r.Contains(p) ? "inside" : null;
            if (grip == null) return;
            drag = (part, grip, p);
            space.CaptureMouse();
        };
        space.MouseMove += (_, e) => { if (drag is var (was, grip, start)) { var d = e.GetPosition(space) - start; Crop(was, grip, d.X / box.Around.Width, d.Y / box.Around.Height, Shape); } };
        space.MouseLeftButtonUp += (_, _) => space.ReleaseMouseCapture();
        space.LostMouseCapture += (_, _) => drag = null;
    }

    private void Part(bool on)
    {
        crop.Visibility = on ? Visibility.Visible : Visibility.Hidden;
        adjust.Visibility = on ? Visibility.Hidden : Visibility.Visible;
        box.On = on;
        box.InvalidateVisual();
    }
    /// <summary>The turned picture's width divided by its height.</summary>
    private double Shape => picture.Source is BitmapSource s ? (double)s.PixelWidth / s.PixelHeight : 1;
    private void Place()
    {
        var (w, h) = (space.ActualWidth, space.ActualHeight);
        if (picture.Source == null || w <= 0 || h <= 0) return;
        var wide = Math.Min(w, h * Shape);
        box.Around = new((w - wide) / 2, (h - wide / Shape) / 2, wide, wide / Shape);
        box.InvalidateVisual();
    }

    public void Open(FileEntry f)
    {
        file = f;
        title.Text = f.Name;
        picture.Source = Thumb.Known(f);
        Clear();
        cropping.IsChecked = true;
        Busy(true);
        Visibility = Visibility.Visible;
        cancel.Focus();
        Place();
        Draw();
    }
    public void Leave()
    {
        if (!cancel.IsEnabled || file == null) return;
        file = null;
        picture.Source = null;
        Visibility = Visibility.Collapsed;
        page.EditClosed();
    }
    private void Clear()
    {
        setting = true;
        foreach (var s in sliders) s.Value = 0;
        (turned, ratio, part) = (file?.Turn ?? 0, 0, Whole);
        ratios[0].IsChecked = true;
        box.Part = part;
        box.InvalidateVisual();
        setting = false;
    }
    private bool IsChanged => turned != (file?.Turn ?? 0) || part != Whole || sliders.Any(s => s.Value != 0);
    private object Edit => new { turn = turned, straighten = sliders[0].Value, crop = Parts(part), light = sliders[1].Value, contrast = sliders[2].Value, colour = sliders[3].Value };
    private static object Parts(Rect r) => new { x = r.X, y = r.Y, w = r.Width, h = r.Height };
    private void Busy(bool on)
    {
        wait.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
        tools.IsEnabled = space.IsEnabled = save.IsEnabled = !on;
        reset.IsEnabled = !on && IsChanged;
    }
    private void Crop(Rect? was, string grip, double dx, double dy, double shape)
    {
        double? keep = ratio < 0 ? shape : ratio > 0 ? ratio : null;
        var c = Engine.Now("crop", new { shape, ratio = keep, from = was is Rect r ? Parts(r) : null, grip, dx, dy })!;
        part = new((double)c["x"]!, (double)c["y"]!, (double)c["w"]!, (double)c["h"]!);
        box.Part = part;
        box.InvalidateVisual();
        reset.IsEnabled = IsChanged;
    }
    /// <summary>For the walk through the screens: another look for each slider.</summary>
    public void Try(double straighten, double light)
    {
        (sliders[0].Value, sliders[1].Value) = (straighten, light);
        ratios[2].IsChecked = true;
    }

    /// <summary>While one is being drawn, only the last change is remembered, so it never falls behind.</summary>
    private async void Draw()
    {
        if (wait.Visibility != Visibility.Visible) reset.IsEnabled = IsChanged;
        again = true;
        if (drawing) return;
        drawing = true;
        while (again && file is FileEntry f)
        {
            again = false;
            BitmapSource? drawn = null;
            var fine = await page.Main.Guarded(async () => drawn = await Pictures.Read((string)(await Engine.Ask("preview", new { key = f.Id, edit = Edit }))!["path"]!));
            if (file?.Id != f.Id) continue;
            if (!fine) { Leave(); break; }
            if (drawn != null) { picture.Source = drawn; Place(); }
            if (cancel.IsEnabled) Busy(false);
        }
        drawing = false;
    }
    public async Task Save()
    {
        if (file is not FileEntry f) return;
        if (!IsChanged) { Leave(); return; }
        Busy(true);
        cancel.IsEnabled = false;
        FileEntry? made = null;
        var edit = Edit;
        await page.Run($"Saving {f.Name}", async job =>
        {
            var key = (string)(await Engine.Ask("saveEdit", new { key = f.Id, edit, op = job.Op }))!["key"]!;
            made = FileEntry.From((await Engine.Ask("look", new { keys = new[] { key } }))![0]!);
        });
        cancel.IsEnabled = true;
        Busy(false);
        // After a problem, what was changed stays here to try again.
        if (made == null) return;
        Leave();
        page.Edited(f.Id, made);
    }
}

using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>One file being played by Windows, from the address the engine gives.</summary>
public sealed class Deck
{
    [DllImport("kernel32.dll")] private static extern uint SetThreadExecutionState(uint flags);
    [DllImport("winmm.dll")] private static extern uint waveOutGetNumDevs();
    /// <summary>Without anything to hear it with, Windows doesn't start music at all.</summary>
    public static bool Silent => waveOutGetNumDevs() == 0;
    private readonly Reel player;
    private readonly DispatcherTimer clock = new() { Interval = TimeSpan.FromMilliseconds(200) };
    private readonly string key;
    private readonly bool film;
    private DateTime kept = DateTime.UtcNow;
    private double speed;
    private bool closed;

    /// <summary>The person wants it to play; it may still be waiting for more of the file.</summary>
    public bool On { get; private set; } = true;
    public bool Ready { get; private set; }
    public bool Filling { get; private set; }
    /// <summary>What a film is drawn with.</summary>
    public ImageSource? Picture => Ready ? player.Picture : null;
    /// <summary>It runs, but without the picture there should be: Windows can't show it.</summary>
    public bool Blind => film && Ready && !player.Seen;
    /// <summary>What a converted film's player says is wrong.</summary>
    public string? Why => (player as StreamReel)?.Trouble;
    public event Action? News, Ended, Broken;

    public Deck(string key, string url, bool film, double from, double speed, double loud)
    {
        (this.key, this.film, this.speed) = (key, film, speed);
        player = url.EndsWith(".m3u8") ? new StreamReel() : new PlainReel();
        player.Loud = loud;
        player.Opened = () =>
        {
            if (Ready) return;
            Ready = true;
            if (from > 0) player.At = from;
            player.Speed = this.speed;
            News?.Invoke();
        };
        player.Filling = on => { Filling = on; News?.Invoke(); };
        player.Ended = () => { On = false; Awake(false); Keep(0, 0); Ended?.Invoke(); };
        player.Failed = () => { On = false; Awake(false); Broken?.Invoke(); };
        clock.Tick += (_, _) =>
        {
            if (On && Ready && DateTime.UtcNow - kept > TimeSpan.FromSeconds(5)) Keep();
            News?.Invoke();
        };
        clock.Start();
        player.Open(url);
        player.Run(true);
        Awake(true);
    }
    public double Long => player.Long;
    public double At => player.At;
    public double Loud { set => player.Loud = value; }
    public double Speed { set { speed = value; if (Ready) player.Speed = value; } }
    public void Play(bool on)
    {
        // From its end it starts again.
        if (on && !On && Long > 0 && At >= Long - 0.3) Jump(0);
        On = on;
        player.Run(on);
        if (on && Ready) player.Speed = speed;
        Awake(on);
        Keep();
        News?.Invoke();
    }
    public void Jump(double to)
    {
        if (!Ready) return;
        player.At = Math.Clamp(to, 0, Math.Max(0, Long - 0.1));
        News?.Invoke();
    }
    /// <summary>Remembers where it is.</summary>
    public void Keep() { if (Ready && Long > 0) Keep(At, Long); }
    private void Keep(double at, double of)
    {
        kept = DateTime.UtcNow;
        try { Engine.Now("stopped", new { key, at, of }); } catch (Problem) { }
    }
    /// <summary>The screen doesn't go dark during a film.</summary>
    private void Awake(bool on) { if (film) SetThreadExecutionState(on ? 0x80000003 : 0x80000000); }
    public void Close()
    {
        if (closed) return;
        closed = true;
        clock.Stop();
        if (On || At > 0) Keep();
        (News, Ended, Broken) = (null, null, null);
        player.Close();
        Awake(false);
    }

    public static string Clock(double seconds)
    {
        var t = TimeSpan.FromSeconds(Math.Max(0, seconds));
        return t.TotalHours >= 1 ? $"{(int)t.TotalHours}:{t:mm\\:ss}" : $"{(int)t.TotalMinutes}:{t:ss}";
    }
    public static readonly double[] Speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    public static string SpeedWords(double r) => $"{r}×";
    /// <summary>A choice of speeds under a button.</summary>
    public static void PickSpeed(Button at, double now, Action<double> act)
    {
        var menu = new ContextMenu { PlacementTarget = at, Placement = PlacementMode.Top };
        foreach (var r in Speeds)
        {
            var m = new MenuItem { Header = SpeedWords(r), IsChecked = r == now };
            m.Click += (_, _) => act(r);
            menu.Items.Add(m);
        }
        menu.IsOpen = true;
    }
}

/// <summary>A window over the whole screen, and back to how it was.</summary>
public sealed class FullScreen(Window w)
{
    private (WindowState State, WindowStyle Style)? was;
    public bool On => was != null;
    public void Set(bool on)
    {
        if (on == On) return;
        if (on)
        {
            was = (w.WindowState, w.WindowStyle);
            // From a maximized window it wouldn't cover the taskbar.
            w.WindowState = WindowState.Normal;
            w.WindowStyle = WindowStyle.None;
            w.WindowState = WindowState.Maximized;
        }
        else if (was is var (state, style))
        {
            was = null;
            (w.WindowStyle, w.WindowState) = (style, state);
        }
    }
}

/// <summary>Films, over everything.</summary>
public sealed class FilmPage : Grid
{
    private readonly FilesPage page;
    private readonly Image picture = new() { Stretch = Stretch.Uniform };
    private readonly Grid space = new() { Background = Brushes.Black, Focusable = true, FocusVisualStyle = null };
    private readonly DockPanel bar = new() { Height = 56, VerticalAlignment = VerticalAlignment.Top, Background = Shade(true) };
    private readonly StackPanel tools = new() { VerticalAlignment = VerticalAlignment.Bottom, Background = Shade(false) };
    private readonly TextBlock title = Text(FontWeights.SemiBold), number = Text(size: 12), atWords = Text(size: 12), longWords = Text(size: 12), said = Text(FontWeights.SemiBold, 24), sorryWords = Text(), noteWords = Text();
    private readonly Border words, note;
    private readonly StackPanel sorry = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, MaxWidth = 460, Visibility = Visibility.Collapsed };
    private readonly ProgressBar wait = new() { IsIndeterminate = true, Width = 160, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly Slider where = new() { Minimum = 0, IsMoveToPointEnabled = true, Focusable = false }, loud = new() { Maximum = 1, Value = 1, Width = 90, Focusable = false, IsMoveToPointEnabled = true, VerticalAlignment = VerticalAlignment.Center };
    private readonly Button play, before, after, fast, subs, full, sound, tracks;
    private FullScreen? screen;
    private SmallFilm? small;
    private List<FileEntry> list = [];
    private List<(double From, double To, string Text)> lines = [];
    private (string Key, string Name)[] known = [];
    private string using_ = "";
    private int at, turn;
    private double speed = 1;
    private bool setting, goesOn, blind;
    /// <summary>For a film that's converted while it plays: what it is, the names of its sound tracks, and the one that's heard.</summary>
    public string? Converted { get; private set; }
    private string[] sounds = [];
    private int heard;
    private DateTime used = DateTime.UtcNow;

    public FileEntry? Now => at < list.Count ? list[at] : null;
    public Deck? Deck { get; private set; }
    public bool Before => at > 0;
    public bool After => at + 1 < list.Count;
    public bool IsSmall => small != null;
    public SmallFilm? Little => small;
    /// <summary>Why it isn't playing.</summary>
    public string Trouble => sorry.IsVisible ? sorryWords.Text : "";
    public string Said => words.IsVisible ? said.Text : "";

    private static LinearGradientBrush Shade(bool top) => new(Color.FromArgb(top ? (byte)190 : (byte)0, 0, 0, 0), Color.FromArgb(top ? (byte)0 : (byte)210, 0, 0, 0), 90);
    private static TextBlock Text(FontWeight? weight = null, double size = 14) => new() { Foreground = Brushes.White, FontSize = size, FontWeight = weight ?? FontWeights.Normal, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };

    public FilmPage(FilesPage page)
    {
        this.page = page;
        Background = Brushes.Black;
        System.Windows.Documents.TextElement.SetForeground(this, Brushes.White);
        Button Act(string icon, string tip, Action act)
        {
            var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Foreground = Brushes.White, Focusable = false, Margin = new(2, 0, 2, 0) };
            AutomationProperties.SetName(b, tip.Split(" (")[0]);
            b.Click += (_, _) => { Used(); act(); };
            return b;
        }
        static void Side(DockPanel p, UIElement x, Dock d) { DockPanel.SetDock(x, d); p.Children.Add(x); }
        Side(bar, Act("\uE72B", "Back (Esc)", Close), Dock.Left);
        Side(bar, Act("\uE896", "Save a copy", async () => { if (Now is FileEntry f) await page.SaveCopy(f); }), Dock.Right);
        bar.Children.Add(new StackPanel { Children = { title, number }, VerticalAlignment = VerticalAlignment.Center, Margin = new(12, 0, 12, 0) });

        play = Act("\uE769", "Pause (Space)", Toggle);
        play.FontSize = 22;
        (before, after) = (Act("\uE892", "Previous video (P)", () => Move(-1)), Act("\uE893", "Next video (N)", () => Move(1)));
        full = Act("\uE740", "Full screen (F)", Fill);
        fast = Act("1×", "Speed", () => Deck.PickSpeed(fast!, speed, async r => { Fast(r); await page.Main.Guarded(async () => await Engine.Ask("settings", new { set = new { speed = r } })); }));
        fast.FontFamily = SystemFonts.MessageFontFamily;
        subs = Act("\uED1E", "Subtitles", PickSubtitles);
        tracks = Act("\uE8D6", "Sound", PickSound);
        tracks.Visibility = Visibility.Collapsed;
        sound = Act("\uE767", "Mute (M)", Mute);
        AutomationProperties.SetName(where, "Position");
        AutomationProperties.SetName(loud, "Volume");
        where.ValueChanged += (_, _) => { if (!setting) { Used(); Deck?.Jump(where.Value); } };
        loud.ValueChanged += (_, _) => { if (Deck != null) Deck.Loud = loud.Value; sound.Content = loud.Value > 0 ? "\uE767" : "\uE74F"; };
        var first = new DockPanel { Margin = new(16, 26, 16, 0) };
        (atWords.Margin, longWords.Margin) = (new(0, 0, 10, 0), new(10, 0, 0, 0));
        Side(first, atWords, Dock.Left);
        Side(first, longWords, Dock.Right);
        first.Children.Add(where);
        static StackPanel Row(HorizontalAlignment side, params UIElement[] all) { var p = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = side }; foreach (var x in all) p.Children.Add(x); return p; }
        tools.Children.Add(first);
        tools.Children.Add(new Grid
        {
            Margin = new(10, 0, 10, 10),
            Children =
            {
                Row(HorizontalAlignment.Left, sound, loud),
                Row(HorizontalAlignment.Center, before, Act("\uEB9E", "Back 10 seconds (Left)", () => Skip(-10)), play, Act("\uEB9D", "On 10 seconds (Right)", () => Skip(10)), after),
                Row(HorizontalAlignment.Right, tracks, subs, fast, Act("\uE73F", "Small window (I)", Small), full),
            },
        });
        (said.TextWrapping, said.TextAlignment, said.TextTrimming) = (TextWrapping.Wrap, TextAlignment.Center, TextTrimming.None);
        words = new() { Child = said, Background = new SolidColorBrush(Color.FromArgb(160, 0, 0, 0)), CornerRadius = new(6), Padding = new(12, 4, 12, 6), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, MaxWidth = 900, Visibility = Visibility.Collapsed, IsHitTestVisible = false };
        var over = new Button { Content = "Start over", Foreground = Brushes.White, Background = new SolidColorBrush(Color.FromRgb(68, 68, 68)), Margin = new(16, 0, 0, 0), Focusable = false };
        over.Click += (_, _) => { note!.Visibility = Visibility.Collapsed; Deck?.Jump(0); };
        note = new() { Child = Row(HorizontalAlignment.Center, noteWords, over), Background = new SolidColorBrush(Color.FromRgb(43, 43, 43)), CornerRadius = new(8), Padding = new(16, 10, 10, 10), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 72, 0, 0), Visibility = Visibility.Collapsed };
        (sorryWords.TextWrapping, sorryWords.TextAlignment) = (TextWrapping.Wrap, TextAlignment.Center);
        var outside = new Button { Content = "Open in another app", HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 18, 0, 0), Foreground = Brushes.White, Background = new SolidColorBrush(Color.FromRgb(68, 68, 68)) };
        outside.Click += async (_, _) => { if (Now is not FileEntry f) return; Close(); await page.OpenOutside(f); };
        sorry.Children.Add(sorryWords);
        sorry.Children.Add(outside);
        space.Children.Add(picture);
        foreach (UIElement x in new UIElement[] { space, words, wait, sorry, note, bar, tools }) Children.Add(x);

        var seen = new Point();
        MouseMove += (_, e) => { var p = e.GetPosition(this); if ((p - seen).Length > 2) Used(); seen = p; };
        space.MouseLeftButtonDown += (_, e) =>
        {
            space.Focus();
            Used();
            Toggle();
            // The first click of two paused it; this one goes on with it.
            if (e.ClickCount == 2) Fill();
        };
    }

    // ---- which one -------------------------------------------------------------------------------

    public void Open(FileEntry f, IEnumerable<Entry> all)
    {
        list = [.. all.OfType<FileEntry>().Where(x => x is { Kind: "video", Complete: true })];
        if (!list.Any(x => x.Id == f.Id)) list = [f];
        at = list.FindIndex(x => x.Id == f.Id);
        Shrunk(false);
        Visibility = Visibility.Visible;
        Show();
        space.Focus();
    }
    public void Close()
    {
        var big = small == null;
        turn++;
        Stop();
        if (Converted != null) _ = Engine.Ask("convertStop");
        Shrunk(false);
        screen?.Set(false);
        (list, at) = ([], 0);
        picture.Source = null;
        Visibility = Visibility.Collapsed;
        page.Outside.Tell();
        if (big) page.PhotoClosed();
    }
    /// <summary>Out into a small window, or back.</summary>
    public void Small()
    {
        if (Now == null) return;
        var on = small == null;
        if (on) { screen?.Set(false); full.Content = "\uE740"; }
        Shrunk(on);
        Visibility = on ? Visibility.Collapsed : Visibility.Visible;
        Used();
        Draw();
        if (on) { page.PhotoClosed(); return; }
        page.Main.Show();
        if (page.Main.WindowState == WindowState.Minimized) page.Main.WindowState = WindowState.Normal;
        page.Main.Activate();
        space.Focus();
    }
    private void Shrunk(bool on)
    {
        if (on == (small != null)) return;
        if (on)
        {
            small = new(page, this);
            if (Deck?.Picture is { Width: > 0, Height: > 0 } p) small.Height = Math.Clamp(small.Width * p.Height / p.Width, 180, 420);
            small.Top = SystemParameters.WorkArea.Bottom - small.Height - 16;
            small.Show();
            return;
        }
        var gone = small;
        small = null;
        gone?.Close();
    }
    private void Stop()
    {
        Deck?.Close();
        Deck = null;
        lines = [];
        note.Visibility = words.Visibility = tracks.Visibility = Visibility.Collapsed;
    }
    public void Move(int by)
    {
        if (at + by < 0 || at + by >= list.Count) return;
        at += by;
        Show();
    }

    private async void Show()
    {
        if (Now is not FileEntry f) { Close(); return; }
        Stop();
        var mine = ++turn;
        title.Text = f.Name;
        number.Text = $"{at + 1} of {list.Count}";
        number.Visibility = before.Visibility = after.Visibility = list.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        (before.IsEnabled, after.IsEnabled) = (at > 0, at + 1 < list.Count);
        sorry.Visibility = Visibility.Collapsed;
        wait.Visibility = Visibility.Visible;
        picture.Source = Thumb.Known(f);
        AutomationProperties.SetName(picture, f.Name);
        (known, using_) = ([], "");
        (Converted, sounds, heard, blind) = (null, [], 0, false);
        Used();
        JsonNode a, set;
        JsonNode? made = null;
        try
        {
            (a, set) = ((await Engine.Ask("stream", new { key = f.Id }))!, (await Engine.Ask("settings"))!);
            // What Windows is good at starts at once. For the rest, a look inside says what has to be converted.
            if (mine == turn && Path.GetExtension(f.Name).ToLowerInvariant() is not (".mp4" or ".m4v" or ".mov" or ".wmv" or ".asf")) made = await Engine.Ask("convert", new { key = f.Id });
        }
        catch (Problem p)
        {
            if (mine != turn) return;
            if (p.SignedOut) await page.Main.Guarded(() => throw p);
            else Sorry(p.Message);
            return;
        }
        if (mine != turn) return;
        var from = (double?)a["from"] ?? 0;
        Fast((double)set["speed"]!);
        goesOn = (bool)set["autoplayNext"]!;
        Put(f, made, (string)a["url"]!, from);
        if (from > 0)
        {
            noteWords.Text = $"Continuing from {Deck.Clock(from)}";
            note.Visibility = Visibility.Visible;
            _ = Hide();
            async Task Hide() { await Task.Delay(6000); if (mine == turn) note.Visibility = Visibility.Collapsed; }
        }
        known = [.. a["subtitles"]!.AsArray().Select(s => ((string)s!["key"]!, (string)s["name"]!))];
        if (a["subtitles"]!.AsArray().FirstOrDefault(s => (bool)s!["fits"]!) is JsonNode fits)
        {
            using_ = (string)fits["key"]!;
            try { await Read(new { key = using_ }); } catch (Problem) { using_ = ""; }
        }
    }
    private void Put(FileEntry f, JsonNode? made, string url, double from)
    {
        if (made != null) (Converted, sounds) = ((string)made["why"]!, [.. made["sounds"]!.AsArray().Select(s => (string)s!)]);
        tracks.Visibility = sounds.Length > 1 ? Visibility.Visible : Visibility.Collapsed;
        var deck = Deck = new(f.Id, (string?)made?["url"] ?? url, true, from, speed, loud.Value);
        page.Outside.Watch();
        deck.News += () =>
        {
            Draw();
            // Only its sound plays. It stays that way if nothing better comes of it: some have no picture.
            if (deck.Blind && !blind) { blind = true; Mend(f, deck, from, false); }
        };
        deck.Ended += () => End(goesOn);
        deck.Broken += () => Mend(f, deck, from, true);
    }
    /// <summary>It doesn't play as it is: then it's converted, or more of it is.</summary>
    private async void Mend(FileEntry f, Deck was, double from, bool broken)
    {
        var mine = turn;
        JsonNode? made = null;
        try { made = await Engine.Ask("convert", new { key = f.Id, again = true }); } catch (Problem) { }
        if (mine != turn || Deck != was) return;
        if (made == null)
        {
            if (broken) Sorry("Windows can't play this video. It may be a kind it has no player parts for, or be damaged.");
            return;
        }
        var at = was.Ready && was.At > 1 ? was.At : from;
        was.Close();
        wait.Visibility = Visibility.Visible;
        Put(f, made, "", at);
    }
    /// <summary>Another sound track of a converted film: made anew from where it is.</summary>
    public async Task Hear(int n)
    {
        if (Now is not FileEntry f || Deck is not Deck d || Converted == null || n == heard || n < 0 || n >= sounds.Length) return;
        heard = n;
        var mine = turn;
        var at = d.At;
        d.Close();
        wait.Visibility = Visibility.Visible;
        await Engine.Ask("convertSound", new { track = n });
        var url = (string)(await Engine.Ask("stream", new { key = f.Id }))!["url"]!;
        if (mine == turn) Put(f, null, url[..url.LastIndexOf('/')] + "/play.m3u8", at);
    }
    private void PickSound()
    {
        var menu = new ContextMenu { PlacementTarget = tracks, Placement = PlacementMode.Top };
        for (var i = 0; i < sounds.Length; i++)
        {
            var n = i;
            var m = new MenuItem { Header = sounds[i].Replace("_", "__"), IsChecked = i == heard };
            m.Click += async (_, _) => await page.Main.Guarded(() => Hear(n));
            menu.Items.Add(m);
        }
        menu.IsOpen = true;
    }
    private void End(bool next)
    {
        if (next && at + 1 < list.Count) { Move(1); return; }
        Used();
        Draw();
    }
    private void Sorry(string why)
    {
        // It has to be read somewhere.
        if (small != null) Small();
        wait.Visibility = Visibility.Collapsed;
        sorryWords.Text = why;
        sorry.Visibility = Visibility.Visible;
        Bars(true);
    }

    /// <summary>The bars, the time and the line being said, as they are now.</summary>
    private void Draw()
    {
        if (Deck is not Deck d) return;
        if (d.Picture != null && picture.Source != d.Picture) picture.Source = d.Picture;
        setting = true;
        (where.Maximum, where.Value) = (Math.Max(1, d.Long), d.At);
        setting = false;
        (atWords.Text, longWords.Text) = (Deck.Clock(d.At), Deck.Clock(d.Long));
        play.Content = d.On ? "\uE769" : "\uE768";
        play.ToolTip = d.On ? "Pause (Space)" : "Play (Space)";
        AutomationProperties.SetName(play, d.On ? "Pause" : "Play");
        var waiting = !d.Ready || d.On && d.Filling;
        wait.Visibility = waiting && !sorry.IsVisible ? Visibility.Visible : Visibility.Collapsed;
        said.Text = string.Join("\n", lines.Where(l => l.From <= d.At && d.At < l.To).Select(l => l.Text));
        words.Visibility = said.Text == "" ? Visibility.Collapsed : Visibility.Visible;
        small?.Draw(d, picture.Source, said.Text);
        words.Margin = new(32, 0, 32, tools.IsVisible ? 116 : 40);
        if (d.On && !waiting && DateTime.UtcNow - used > TimeSpan.FromSeconds(3) && Mouse.Captured == null) Bars(false);
    }
    private void Used()
    {
        used = DateTime.UtcNow;
        Bars(true);
    }
    private void Bars(bool on)
    {
        bar.Visibility = tools.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
        Cursor = on ? null : Cursors.None;
    }

    // ---- buttons and keys ------------------------------------------------------------------------

    public void Toggle()
    {
        Deck?.Play(!Deck.On);
        if (Deck is { On: true }) page.Music.Pause();
    }
    public void Pause() { if (Deck is { On: true }) Deck.Play(false); }
    public void Skip(double by) { if (Deck != null) Deck.Jump(Deck.At + by); }
    private void Mute() => loud.Value = loud.Value > 0 ? 0 : 1;
    private void Fill()
    {
        if (small != null) Small();
        screen ??= new(page.Main);
        screen.Set(!screen.On);
        full.Content = screen.On ? "\uE73F" : "\uE740";
    }
    private void Fast(double r)
    {
        speed = r;
        fast.Content = Deck.SpeedWords(r);
        if (Deck != null) Deck.Speed = r;
    }
    private void PickSubtitles()
    {
        var menu = new ContextMenu { PlacementTarget = subs, Placement = PlacementMode.Top };
        void Add(string name, string key, Func<Task> act)
        {
            var m = new MenuItem { Header = name.Replace("_", "__"), IsChecked = key == using_ };
            m.Click += async (_, _) => await page.Main.Guarded(async () => { (using_, lines) = (key, []); await act(); });
            menu.Items.Add(m);
        }
        Add("Off", "", () => Task.CompletedTask);
        foreach (var (key, name) in known) Add(name, key, () => Read(new { key }));
        menu.Items.Add(new Separator());
        var file = new MenuItem { Header = "From this computer…" };
        file.Click += async (_, _) =>
        {
            var d = new Microsoft.Win32.OpenFileDialog { Title = "Subtitles", Filter = "Subtitles|*.srt;*.vtt" };
            if (d.ShowDialog(page.Main) == true) await page.Main.Guarded(async () => { await Read(new { path = d.FileName }); using_ = "file"; });
        };
        menu.Items.Add(file);
        menu.IsOpen = true;
    }
    private async Task Read(object which)
    {
        var mine = turn;
        var a = (await Engine.Ask("subtitles", which))!.AsArray();
        if (mine == turn) lines = [.. a.Select(l => ((double)l!["from"]!, (double)l["to"]!, (string)l["text"]!))];
    }
    /// <summary>Whether this key meant something here.</summary>
    public bool Press(Key key)
    {
        switch (key)
        {
            case Key.Space or Key.K: Toggle(); break;
            case Key.Left or Key.J: Skip(-10); break;
            case Key.Right or Key.L: Skip(10); break;
            case Key.N: Move(1); break;
            case Key.P: Move(-1); break;
            case Key.Up: loud.Value += 0.05; break;
            case Key.Down: loud.Value -= 0.05; break;
            case Key.M: Mute(); break;
            case Key.F or Key.F11: Fill(); break;
            case Key.I: Small(); break;
            case Key.Escape when screen is { On: true }: Fill(); break;
            case Key.Escape or Key.BrowserBack: Close(); return true;
            default: return false;
        }
        Used();
        Draw();
        return true;
    }
}

/// <summary>Music that goes on while you look around: a bar under the files, and a panel with the rest.</summary>
public sealed class MusicBar
{
    private static readonly (string Id, string Icon, string Tip)[] Repeats = [("off", "\uE8EE", "Repeat"), ("all", "\uE8EE", "Repeats all"), ("one", "\uE8ED", "Repeats this one")];
    private readonly FilesPage page;
    private readonly TextBlock name = Line(FontWeights.SemiBold), about = Line(size: 12), title = Line(FontWeights.SemiBold, 20), folder = Line(), atWords = Line(size: 12), longWords = Line(size: 12);
    private readonly ProgressBar far = new() { Height = 3, MinHeight = 3, Maximum = 1 };
    private readonly Slider where = new() { IsMoveToPointEnabled = true };
    private readonly ListBox queue = new() { BorderThickness = new(0), Background = Brushes.Transparent };
    private readonly Button play, bigPlay, again, fast;
    private readonly ToggleButton shuffle;
    private readonly Border art = Art(40), bigArt = Art(220);
    private List<FileEntry> list = [];
    private int at, turn, repeat;
    private double speed = 1;
    private bool setting, trouble;

    /// <summary>Under the files, and on their right side.</summary>
    public Border Bar { get; }
    public Border Panel { get; }
    public Deck? Deck { get; private set; }
    public FileEntry? Now => at < list.Count ? list[at] : null;
    public bool Trouble => trouble;

    private static TextBlock Line(FontWeight? weight = null, double size = 14) => new() { FontSize = size, FontWeight = weight ?? FontWeights.Normal, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
    private static Border Art(double size)
    {
        var b = new Border { Width = size, Height = size, CornerRadius = new(8), ClipToBounds = true, Child = new TextBlock { Text = "\uE8D6", FontFamily = new("Segoe Fluent Icons, Segoe MDL2 Assets"), FontSize = size / 2.4, Foreground = new SolidColorBrush(Color.FromRgb(0xe4, 0x5f, 0xa5)), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center } };
        b.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
        return b;
    }

    public MusicBar(FilesPage page)
    {
        this.page = page;
        about.Opacity = folder.Opacity = 0.7;
        Button Act(string icon, string tip, Action act)
        {
            var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Margin = new(2, 0, 2, 0) };
            AutomationProperties.SetName(b, tip);
            b.Click += (_, _) => act();
            return b;
        }
        static void Side(DockPanel p, UIElement x, Dock d) { DockPanel.SetDock(x, d); p.Children.Add(x); }
        play = Act("\uE769", "Pause", Toggle);
        var row = new DockPanel { Margin = new(18, 8, 14, 8) };
        Side(row, Act("\uE711", "Stop", Stop), Dock.Right);
        Side(row, Act("\uE893", "Next", () => Step("next")), Dock.Right);
        Side(row, play, Dock.Right);
        Side(row, Act("\uE892", "Previous", () => Step("back")), Dock.Right);
        var words = new DockPanel();
        art.Margin = new(0, 0, 12, 0);
        Side(words, art, Dock.Left);
        words.Children.Add(new StackPanel { Children = { name, about }, VerticalAlignment = VerticalAlignment.Center });
        var open = new Button { Content = words, HorizontalContentAlignment = HorizontalAlignment.Stretch, HorizontalAlignment = HorizontalAlignment.Stretch, Background = Brushes.Transparent, BorderBrush = Brushes.Transparent, Padding = new(6, 4, 6, 4), ToolTip = "Now playing" };
        AutomationProperties.SetName(open, "Now playing");
        open.Click += (_, _) => ShowPanel(!Panel!.IsVisible);
        row.Children.Add(open);
        Bar = new() { Visibility = Visibility.Collapsed, Child = new StackPanel { Children = { far, row } } };

        var top = new DockPanel { Margin = new(0, 0, 0, 12) };
        Side(top, Act("\uE711", "Close", () => ShowPanel(false)), Dock.Right);
        fast = Act("1×", "Speed", () => Deck.PickSpeed(fast!, speed, r => { speed = r; fast!.Content = Deck.SpeedWords(r); if (Deck != null) Deck.Speed = r; }));
        fast.FontFamily = SystemFonts.MessageFontFamily;
        Side(top, fast, Dock.Right);
        top.Children.Add(new TextBlock { Text = "Now playing", FontSize = 18, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
        bigPlay = Act("\uE769", "Pause", Toggle);
        bigPlay.Style = (Style)Application.Current.FindResource("AccentButtonStyle");
        (bigPlay.FontFamily, bigPlay.FontSize, bigPlay.Width, bigPlay.Height) = (new("Segoe Fluent Icons, Segoe MDL2 Assets"), 20, 52, 52);
        shuffle = new() { Content = "\uE8B1", FontFamily = bigPlay.FontFamily, FontSize = 16, Padding = new(9), ToolTip = "Shuffle", VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetName(shuffle, "Shuffle");
        again = Act(Repeats[0].Icon, Repeats[0].Tip, () => { repeat = (repeat + 1) % 3; Repeat(); });
        AutomationProperties.SetName(where, "Position");
        where.ValueChanged += (_, _) => { if (!setting) Deck?.Jump(where.Value); };
        var times = new DockPanel();
        Side(times, atWords, Dock.Left);
        longWords.HorizontalAlignment = HorizontalAlignment.Right;
        times.Children.Add(longWords);
        var acts = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 10, 0, 14), Children = { shuffle, Act("\uE892", "Previous", () => Step("back")), bigPlay, Act("\uE893", "Next", () => Step("next")), again } };
        title.TextAlignment = folder.TextAlignment = TextAlignment.Center;
        var head = new StackPanel { Children = { top, bigArt, title, folder, where, times, acts } };
        title.Margin = new(0, 14, 0, 2);
        folder.Margin = new(0, 0, 0, 10);
        var all = new DockPanel();
        Side(all, head, Dock.Top);
        all.Children.Add(queue);
        AutomationProperties.SetName(queue, "Queue");
        queue.SelectionChanged += (_, _) => { if (!setting && queue.SelectedIndex >= 0) Play(queue.SelectedIndex); };
        Panel = new() { Width = 340, Child = all, Padding = new(20, 16, 20, 16), BorderThickness = new(1, 0, 0, 0), Visibility = Visibility.Collapsed };
        Panel.SetResourceReference(Border.BackgroundProperty, "SolidBackgroundFillColorBaseBrush");
        foreach (var b in new[] { Bar, Panel }) b.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
        Bar.BorderThickness = new(0, 1, 0, 0);
    }
    public void ShowPanel(bool on) => Panel.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    private void Repeat()
    {
        (again.Content, again.ToolTip) = (Repeats[repeat].Icon, Repeats[repeat].Tip);
        AutomationProperties.SetName(again, Repeats[repeat].Tip);
        if (repeat == 0) again.ClearValue(Control.ForegroundProperty); else again.SetResourceReference(Control.ForegroundProperty, "AccentFillColorDefaultBrush");
    }

    public void Open(FileEntry f, IEnumerable<Entry> all)
    {
        list = [.. all.OfType<FileEntry>().Where(x => x is { Kind: "audio", Complete: true })];
        if (!list.Any(x => x.Id == f.Id)) list = [f];
        Play(list.FindIndex(x => x.Id == f.Id));
    }
    private async void Play(int n)
    {
        Deck?.Close();
        Deck = null;
        (at, trouble) = (n, false);
        if (Now is not FileEntry f) return;
        var mine = ++turn;
        name.Text = title.Text = Path.GetFileNameWithoutExtension(f.Name);
        folder.Text = f.Folder == "/" ? "My files" : f.Place;
        about.Text = "Loading…";
        far.Value = 0;
        foreach (var a in new[] { art, bigArt })
        {
            a.Child.Visibility = Thumb.Known(f) == null ? Visibility.Visible : Visibility.Hidden;
            if (Thumb.Known(f) is { } p) a.Background = new ImageBrush(p) { Stretch = Stretch.UniformToFill };
            else a.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
        }
        setting = true;
        queue.ItemsSource = list.Select(x => Path.GetFileNameWithoutExtension(x.Name)).ToList();
        queue.SelectedIndex = n;
        setting = false;
        Bar.Visibility = Visibility.Visible;
        await page.Main.Guarded(async () =>
        {
            var a = (await Engine.Ask("stream", new { key = f.Id }))!;
            if (mine != turn) return;
            page.Films.Pause();
            var d = Deck = new(f.Id, (string)a["url"]!, false, (double?)a["from"] ?? 0, speed, 1);
            page.Outside.Watch();
            d.News += Draw;
            d.Ended += () => Step("ended");
            d.Broken += () => { trouble = true; Draw(); };
        });
        if (mine == turn && Deck == null) Stop();
    }
    public void Toggle()
    {
        Deck?.Play(!Deck.On);
        if (Deck is { On: true }) page.Films.Pause();
    }
    public void Pause() { if (Deck is { On: true }) Deck.Play(false); }
    public void Step(string step)
    {
        if (list.Count == 0) return;
        var to = (int?)Engine.Now("queue", new { count = list.Count, index = at, shuffle = shuffle.IsChecked == true, repeat = Repeats[repeat].Id, step, at = Deck?.At ?? 0 });
        if (to == at && Deck is { Ready: true }) { Deck.Jump(0); Deck.Play(true); }
        else if (to is int n) Play(n);
        else Draw();
    }
    public void Stop()
    {
        turn++;
        Deck?.Close();
        (Deck, list, at) = (null, [], 0);
        Bar.Visibility = Panel.Visibility = Visibility.Collapsed;
        page.Outside.Tell();
    }
    private void Draw()
    {
        if (Deck is not Deck d) return;
        about.Text = trouble ? Deck.Silent ? "Connect speakers or headphones to play music" : "Windows can't play this file" : !d.Ready || d.On && d.Filling ? "Loading…" : $"{Deck.Clock(d.At)} / {Deck.Clock(d.Long)}";
        far.Value = d.Long > 0 ? d.At / d.Long : 0;
        setting = true;
        (where.Maximum, where.Value) = (Math.Max(1, d.Long), d.At);
        setting = false;
        (atWords.Text, longWords.Text) = (Deck.Clock(d.At), Deck.Clock(d.Long));
        foreach (var b in new[] { play, bigPlay })
        {
            b.Content = d.On ? "\uE769" : "\uE768";
            b.ToolTip = d.On ? "Pause" : "Play";
            AutomationProperties.SetName(b, d.On ? "Pause" : "Play");
        }
    }
}

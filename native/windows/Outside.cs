using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shell;
using System.Windows.Threading;
using Windows.Media;
using Windows.Storage.Streams;

namespace Nimbus;

/// <summary>What's playing, for the rest of Windows: play keys, headphone buttons, the volume panel and the lock screen.</summary>
public sealed class Outside
{
    private readonly FilesPage page;
    private readonly DispatcherTimer clock = new() { Interval = TimeSpan.FromMilliseconds(500) };
    private SystemMediaTransportControls? keys;
    private bool none;
    private (string Key, string Title, bool Film, bool Picture)? told;
    private DateTime timed;

    public Outside(FilesPage page)
    {
        this.page = page;
        clock.Tick += (_, _) => Tell();
    }
    /// <summary>The one that's heard, or was last: a film before music.</summary>
    private (FileEntry File, Deck Deck, bool Film)? Now()
    {
        (FileEntry, Deck, bool)? film = page.Films is { Now: { } f, Deck: { } a } ? (f, a, true) : null, song = page.Music is { Now: { } g, Deck: { } b } ? (g, b, false) : null;
        return film is { } x && song is { } y ? !x.Item2.On && y.Item2.On ? song : film : film ?? song;
    }
    /// <summary>Something started: from now on Windows knows, until nothing plays any more.</summary>
    public void Watch()
    {
        clock.Start();
        Tell();
    }
    private SystemMediaTransportControls? Keys()
    {
        if (keys != null || none) return keys;
        try
        {
            keys = SystemMediaTransportControlsInterop.GetForWindow(new WindowInteropHelper(page.Main).EnsureHandle());
            keys.IsPlayEnabled = keys.IsPauseEnabled = keys.IsStopEnabled = true;
            keys.ButtonPressed += (_, e) => { var b = e.Button; page.Dispatcher.InvokeAsync(() => Press(b)); };
            keys.PlaybackPositionChangeRequested += (_, e) => { var to = e.RequestedPlaybackPosition; page.Dispatcher.InvokeAsync(() => { Now()?.Deck.Jump(to.TotalSeconds); timed = default; Tell(); }); };
        }
        // A Windows without it (some server and "N" ones): then only the app's own buttons.
        catch (Exception e) when (e is COMException or InvalidCastException or TypeLoadException or NotImplementedException or UnauthorizedAccessException) { none = true; }
        return keys;
    }
    private void Press(SystemMediaTransportControlsButton b)
    {
        if (Now() is not var (_, deck, film)) return;
        switch (b)
        {
            case SystemMediaTransportControlsButton.Play: if (!deck.On) Toggle(); break;
            case SystemMediaTransportControlsButton.Pause: if (deck.On) Toggle(); break;
            case SystemMediaTransportControlsButton.Stop: if (film) page.Films.Close(); else page.Music.Stop(); break;
            case SystemMediaTransportControlsButton.Next: if (film) page.Films.Move(1); else page.Music.Step("next"); break;
            case SystemMediaTransportControlsButton.Previous: if (film) page.Films.Move(-1); else page.Music.Step("back"); break;
        }
        void Toggle() { if (film) page.Films.Toggle(); else page.Music.Toggle(); }
        Tell();
    }
    public void Tell()
    {
        if (Now() is not var (f, deck, film))
        {
            clock.Stop();
            told = null;
            if (keys == null) return;
            keys.DisplayUpdater.ClearAll();
            keys.DisplayUpdater.Update();
            keys.PlaybackStatus = MediaPlaybackStatus.Closed;
            keys.IsEnabled = false;
            return;
        }
        if (Keys() is not { } k) { clock.Stop(); return; }
        k.IsEnabled = true;
        k.PlaybackStatus = deck.On ? MediaPlaybackStatus.Playing : MediaPlaybackStatus.Paused;
        (k.IsPreviousEnabled, k.IsNextEnabled) = film ? (page.Films.Before, page.Films.After) : (true, true);
        // What's in the vault doesn't say its name out there.
        var picture = f.Vault ? null : Thumb.Known(f);
        var say = (f.Id, f.Vault ? "Private file" : Path.GetFileNameWithoutExtension(f.Name), film, picture != null);
        if (told != say)
        {
            told = say;
            timed = default;
            var d = k.DisplayUpdater;
            d.ClearAll();
            d.Type = film ? MediaPlaybackType.Video : MediaPlaybackType.Music;
            if (film) d.VideoProperties.Title = say.Item2; else d.MusicProperties.Title = say.Item2;
            // Handed over from memory: it's never on the disk.
            if (picture != null) d.Thumbnail = Handed(picture);
            d.Update();
        }
        if (deck.Long > 0 && DateTime.UtcNow - timed > TimeSpan.FromSeconds(4))
        {
            timed = DateTime.UtcNow;
            var end = TimeSpan.FromSeconds(deck.Long);
            k.UpdateTimelineProperties(new() { StartTime = default, MinSeekTime = default, EndTime = end, MaxSeekTime = end, Position = TimeSpan.FromSeconds(Math.Clamp(deck.At, 0, deck.Long)) });
        }
    }
    private static RandomAccessStreamReference Handed(BitmapSource picture)
    {
        var png = new PngBitmapEncoder { Frames = { BitmapFrame.Create(picture) } };
        using var bytes = new MemoryStream();
        png.Save(bytes);
        var there = new InMemoryRandomAccessStream();
        // (A .NET stream around it would close it with itself.)
        there.WriteAsync(bytes.ToArray().AsBuffer()).AsTask().Wait();
        there.Seek(0);
        return RandomAccessStreamReference.CreateFromStream(there);
    }
}

/// <summary>A film in a small window over all the others, while the rest of the app does something else.</summary>
public sealed class SmallFilm : Window
{
    private readonly Image picture = new() { Stretch = Stretch.Uniform };
    private readonly Grid tools = new() { Background = new SolidColorBrush(Color.FromArgb(115, 0, 0, 0)), Visibility = Visibility.Collapsed };
    private readonly TextBlock said = new() { Foreground = Brushes.White, FontSize = 14, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center };
    private readonly Border words;
    private readonly Button play;

    public SmallFilm(FilesPage page, FilmPage film)
    {
        (Title, Background, WindowStyle, ResizeMode, Topmost, ShowInTaskbar, ShowActivated) = ("Nimbus", Brushes.Black, WindowStyle.None, ResizeMode.CanResize, true, false, true);
        (Width, Height, MinWidth, MinHeight) = (420, 236, 260, 146);
        // Resized at its edges, moved by its picture.
        WindowChrome.SetWindowChrome(this, new() { CaptionHeight = 0, ResizeBorderThickness = new(6), GlassFrameThickness = new(0), CornerRadius = new(8) });
        var space = SystemParameters.WorkArea;
        (Left, Top) = (space.Right - Width - 16, space.Bottom - Height - 16);
        Button Act(string icon, string tip, Action act, double size = 16)
        {
            var b = new Button { Content = icon, ToolTip = tip, Style = (Style)page.Resources["IconButton"], Foreground = Brushes.White, Focusable = false, FontSize = size, Margin = new(4) };
            AutomationProperties.SetName(b, tip.Split(" (")[0]);
            b.Click += (_, _) => act();
            return b;
        }
        play = Act("\uE769", "Pause (Space)", film.Toggle, 24);
        var big = Act("\uE740", "Back to the big window (I)", film.Small);
        big.HorizontalAlignment = HorizontalAlignment.Left;
        var close = Act("\uE711", "Close (Esc)", film.Close);
        close.HorizontalAlignment = HorizontalAlignment.Right;
        foreach (var b in new[] { big, close }) { b.VerticalAlignment = VerticalAlignment.Top; tools.Children.Add(b); }
        tools.Children.Add(new StackPanel
        {
            Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            Children = { Act("\uEB9E", "Back 10 seconds (Left)", () => film.Skip(-10), 20), play, Act("\uEB9D", "On 10 seconds (Right)", () => film.Skip(10), 20) },
        });
        words = new() { Child = said, Background = new SolidColorBrush(Color.FromArgb(160, 0, 0, 0)), CornerRadius = new(6), Padding = new(8, 2, 8, 4), Margin = new(12), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Visibility = Visibility.Collapsed };
        Content = new Grid { Background = Brushes.Black, Children = { picture, words, tools } };
        MouseEnter += (_, _) => Buttons(true);
        MouseLeave += (_, _) => Buttons(false);
        MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2) film.Small(); else if (e.ButtonState == MouseButtonState.Pressed) DragMove(); };
        PreviewKeyDown += (_, e) => e.Handled = film.Press(e.Key);
        // Closed from outside (Alt+F4): the film ends with it.
        Closing += (_, _) => { if (film.IsSmall) Dispatcher.InvokeAsync(film.Close); };
    }
    public void Buttons(bool on) => tools.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    public void Draw(Deck d, ImageSource? shown, string line)
    {
        if (picture.Source != shown) picture.Source = shown;
        play.Content = d.On ? "\uE769" : "\uE768";
        play.ToolTip = d.On ? "Pause (Space)" : "Play (Space)";
        AutomationProperties.SetName(play, d.On ? "Pause" : "Play");
        said.Text = line;
        words.Visibility = line == "" || tools.IsVisible ? Visibility.Collapsed : Visibility.Visible;
    }
}

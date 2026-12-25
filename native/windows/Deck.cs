using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Threading;

// Nimbus TV plays with this same file.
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
    private readonly Action<double, double> keep;
    private readonly bool film;
    private DateTime kept = DateTime.UtcNow;
    private double speed;
    private bool closed, gone;
    /// <summary>Where it was last. A player that's opening or has failed says it's at the beginning.</summary>
    private double last;

    /// <summary>The person wants it to play; it may still be waiting for more of the file.</summary>
    public bool On { get; private set; } = true;
    /// <summary>They paused it: what plays on in its place waits, too.</summary>
    public bool Paused { get; private set; }
    public bool Ready { get; private set; }
    public bool Filling { get; private set; }
    /// <summary>What a film is drawn with.</summary>
    public ImageSource? Picture => Ready ? player.Picture : null;
    /// <summary>It runs, but without the picture there should be: Windows can't show it.</summary>
    public bool Blind => film && Ready && !player.Seen;
    /// <summary>What the player says is wrong.</summary>
    public string? Why => player.Trouble;
    public event Action? News, Ended, Broken;

    /// <param name="place">Is told where it is now and then, and that it's at 0 of 0 once it has ended.</param>
    public Deck(string url, bool film, double from, double speed, double loud, Action<double, double> place)
    {
        (keep, this.film, this.speed, last) = (place, film, speed, from);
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
        player.Failed = () => { (On, gone) = (false, true); Awake(false); Broken?.Invoke(); };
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
    public double At => Ready && !gone ? last = player.At : last;
    public double Loud { set => player.Loud = value; }
    public double Speed { set { speed = value; if (Ready) player.Speed = value; } }
    public void Play(bool on)
    {
        // From its end it starts again.
        if (on && !On && Long > 0 && At >= Long - 0.3) Jump(0);
        (On, Paused) = (on, !on);
        player.Run(on);
        if (on && Ready) player.Speed = speed;
        Awake(on);
        Keep();
        News?.Invoke();
    }
    public void Jump(double to)
    {
        // Without a length it would start again from the beginning.
        if (!Ready || Long <= 0) return;
        player.At = last = Math.Clamp(to, 0, Math.Max(0, Long - 0.1));
        News?.Invoke();
    }
    /// <summary>Remembers where it is.</summary>
    public void Keep() { if (Ready && Long > 0) Keep(At, Long); }
    private void Keep(double at, double of)
    {
        kept = DateTime.UtcNow;
        keep(at, of);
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

    /// <summary>For Nimbus' own files: the engine remembers where each was stopped.</summary>
    public static Action<double, double> Stopped(string key) => (at, of) => { try { Engine.Now("stopped", new { key, at, of }); } catch (Problem) { } };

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

using System.Runtime.InteropServices.WindowsRuntime;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Windows.Graphics.DirectX;
using Windows.Graphics.Imaging;
using Windows.Media;
using Windows.Media.Core;

namespace Nimbus;

/// <summary>What a <see cref="Deck"/> plays with.</summary>
public abstract class Reel
{
    public Action? Opened, Ended, Failed;
    public Action<bool>? Filling;
    public abstract double Long { get; }
    public abstract double At { get; set; }
    public abstract double Loud { set; }
    public abstract double Speed { set; }
    /// <summary>There's a picture in it, and it's one Windows can show.</summary>
    public abstract bool Seen { get; }
    public abstract ImageSource? Picture { get; }
    /// <summary>Why it failed, or why the last picture couldn't be taken.</summary>
    public string? Trouble { get; protected set; }
    public abstract void Open(string url);
    public abstract void Run(bool on);
    public abstract void Close();
}

/// <summary>The player that WPF comes with: for everything Windows can play by itself.</summary>
public sealed class PlainReel : Reel
{
    private readonly MediaPlayer player = new() { ScrubbingEnabled = true };
    private DrawingImage? picture;

    public PlainReel()
    {
        player.MediaOpened += (_, _) => Opened?.Invoke();
        player.BufferingStarted += (_, _) => Filling?.Invoke(true);
        player.BufferingEnded += (_, _) => Filling?.Invoke(false);
        player.MediaEnded += (_, _) => { player.Pause(); Ended?.Invoke(); };
        player.MediaFailed += (_, e) => { Trouble = e.ErrorException?.Message; Failed?.Invoke(); };
    }
    public override double Long => player.NaturalDuration.HasTimeSpan ? player.NaturalDuration.TimeSpan.TotalSeconds : 0;
    public override double At { get => player.Position.TotalSeconds; set => player.Position = TimeSpan.FromSeconds(value); }
    public override double Loud { set => player.Volume = value; }
    public override double Speed { set => player.SpeedRatio = value; }
    public override bool Seen => player.NaturalVideoWidth > 0;
    public override ImageSource? Picture => picture ??= Seen ? new(new VideoDrawing { Player = player, Rect = new(0, 0, player.NaturalVideoWidth, player.NaturalVideoHeight) }) : null;
    public override void Open(string url) => player.Open(new Uri(url));
    public override void Run(bool on) { if (on) player.Play(); else player.Pause(); }
    public override void Close() => player.Close();
}

/// <summary>Windows' newer player, for films that are converted while they play: the other one can't open a stream like that.
/// It hands over each picture, so that everything else can be drawn over the film as always.</summary>
public sealed class StreamReel : Reel
{
    private readonly Windows.Media.Playback.MediaPlayer player = new() { IsVideoFrameServerEnabled = true, AudioCategory = Windows.Media.Playback.MediaPlayerAudioCategory.Movie, AutoPlay = false };
    private readonly Dispatcher draws = Dispatcher.CurrentDispatcher;
    private readonly object one = new();
    private VideoFrame? frame;
    private byte[] bytes = [];
    private WriteableBitmap? picture;
    private volatile bool closed, busy;

    public StreamReel()
    {
        // The play keys are this app's own work (see Outside).
        player.CommandManager.IsEnabled = false;
        void Tell(Action act) => draws.InvokeAsync(() => { if (!closed) act(); });
        player.MediaOpened += (_, _) => Tell(() => Opened?.Invoke());
        player.MediaEnded += (_, _) => Tell(() => Ended?.Invoke());
        player.MediaFailed += (_, e) => { var why = $"{e.Error} {e.ErrorMessage}"; Tell(() => { Trouble = why; Failed?.Invoke(); }); };
        player.PlaybackSession.BufferingStarted += (_, _) => Tell(() => Filling?.Invoke(true));
        player.PlaybackSession.BufferingEnded += (_, _) => Tell(() => Filling?.Invoke(false));
        player.VideoFrameAvailable += (_, _) => Take();
    }
    /// <summary>Windows can stop its player at any moment, and then it answers nothing any more: that's a film that can't be played, not the end of the app.</summary>
    private T Ask<T>(Func<T> what, T last)
    {
        if (closed) return last;
        try { var a = what(); lost = 0; return a; }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or ObjectDisposedException or InvalidCastException or OperationCanceledException)
        {
            if (++lost == 4) draws.InvokeAsync(() => { if (!closed) Failed?.Invoke(); });
            return last;
        }
    }
    private int lost;
    private double length, at;
    public override double Long => length = Ask(() => player.PlaybackSession.NaturalDuration is { TotalDays: < 30 } d ? d.TotalSeconds : 0, length);
    public override double At { get => at = Ask(() => player.PlaybackSession.Position.TotalSeconds, at); set => Ask(() => player.PlaybackSession.Position = TimeSpan.FromSeconds(value), default); }
    public override double Loud { set => Ask(() => player.Volume = value, 0); }
    public override double Speed { set => Ask(() => player.PlaybackSession.PlaybackRate = value, 0); }
    public override bool Seen => true;
    public override ImageSource? Picture => picture;
    public override void Open(string url) => player.Source = MediaSource.CreateFromUri(new Uri(url));
    public override void Run(bool on) => Ask(() => { if (on) player.Play(); else player.Pause(); return on; }, on);
    public override void Close()
    {
        closed = true;
        lock (one)
        {
            player.Dispose();
            frame?.Dispose();
            frame = null;
        }
    }

    /// <summary>The picture that's due, on a thread of the player's own. When the window can't keep up, some are left out.</summary>
    private void Take()
    {
        if (busy) return;
        lock (one)
        {
            if (closed) return;
            try
            {
                var (w, h) = ((int)player.PlaybackSession.NaturalVideoWidth, (int)player.PlaybackSession.NaturalVideoHeight);
                if (w <= 0 || h <= 0) return;
                if (frame?.Direct3DSurface.Description is not { } size || size.Width != w || size.Height != h)
                {
                    frame?.Dispose();
                    frame = VideoFrame.CreateAsDirect3D11SurfaceBacked(DirectXPixelFormat.B8G8R8A8UIntNormalized, w, h);
                    bytes = new byte[w * h * 4];
                }
                player.CopyFrameToVideoSurface(frame.Direct3DSurface);
                using var copy = SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Direct3DSurface, BitmapAlphaMode.Ignore).AsTask().GetAwaiter().GetResult();
                copy.CopyToBuffer(bytes.AsBuffer());
                busy = true;
                var all = bytes;
                draws.InvokeAsync(() =>
                {
                    if (!closed)
                    {
                        if (picture?.PixelWidth != w || picture.PixelHeight != h) picture = new(w, h, 96, 96, PixelFormats.Bgr32, null);
                        picture.WritePixels(new Int32Rect(0, 0, w, h), all, w * 4, 0);
                    }
                    busy = false;
                }, DispatcherPriority.Render);
            }
            catch (Exception e)
            {
                // The graphics card can go away (a driver update, another screen): the next picture makes a new surface.
                Trouble = e.Message;
                frame?.Dispose();
                frame = null;
            }
        }
    }
}

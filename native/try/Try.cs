using System.IO;
using System.Windows.Media;
using System.Windows.Threading;
class Try
{
    [STAThread] static void Main()
    {
        while (!File.Exists("w/ready")) Thread.Sleep(500);
        Thread.Sleep(1000);
        foreach (var n in new[] { "all.mp4", "all.mkv", "all.ts", "ac3.mkv", "divx.avi", "hevc.mkv", "ten.mkv", "web.webm", "vod.m3u8", "event.m3u8", "live.mp4", "live.ts", "live.mkv", "live.wmv" })
        {
            One(n); Two(n);
        }
        Environment.Exit(0);
    }
    static void Pump(double s) { var f = new DispatcherFrame(); var t = new DispatcherTimer { Interval = TimeSpan.FromSeconds(s) }; t.Tick += (_, _) => { t.Stop(); f.Continue = false; }; t.Start(); Dispatcher.PushFrame(f); }
    // The one in the app now.
    static void One(string n)
    {
        var p = new MediaPlayer { Volume = 0 }; var said = "nothing"; var w = System.Diagnostics.Stopwatch.StartNew();
        p.MediaOpened += (_, _) => said = $"opened {w.Elapsed.TotalSeconds:0.0}s {p.NaturalVideoWidth}x{p.NaturalVideoHeight} sound {p.HasAudio} long {p.NaturalDuration}";
        p.MediaFailed += (_, e) => said = $"failed {w.Elapsed.TotalSeconds:0.0}s {e.ErrorException.Message}";
        p.Open(new Uri("http://127.0.0.1:8765/" + n)); p.Play(); Pump(9);
        var at = p.Position.TotalSeconds; p.Position = TimeSpan.FromSeconds(3); Pump(1);
        Console.WriteLine($"WPF   {n,-11} {said}; at {at:0.0}, after a jump to 3: {p.Position.TotalSeconds:0.0}"); p.Close();
    }
    // The newer one, which can draw into a picture.
    static void Two(string n)
    {
        var p = new Windows.Media.Playback.MediaPlayer { IsMuted = true, IsVideoFrameServerEnabled = true }; var said = "nothing"; var frames = 0; var w = System.Diagnostics.Stopwatch.StartNew();
        p.VideoFrameAvailable += (_, _) => Interlocked.Increment(ref frames);
        p.MediaOpened += (s, _) => said = $"opened {w.Elapsed.TotalSeconds:0.0}s {s.PlaybackSession.NaturalVideoWidth}x{s.PlaybackSession.NaturalVideoHeight} long {s.PlaybackSession.NaturalDuration}";
        p.MediaFailed += (_, e) => said = $"failed {w.Elapsed.TotalSeconds:0.0}s {e.Error} {e.ErrorMessage} {e.ExtendedErrorCode?.HResult:x}";
        p.Source = Windows.Media.Core.MediaSource.CreateFromUri(new Uri("http://127.0.0.1:8765/" + n)); p.Play(); Pump(9);
        var at = p.PlaybackSession.Position.TotalSeconds; p.PlaybackSession.Position = TimeSpan.FromSeconds(3); Pump(1);
        Console.WriteLine($"WinRT {n,-11} {said}; at {at:0.0}, frames {frames}, after a jump to 3: {p.PlaybackSession.Position.TotalSeconds:0.0}"); p.Dispose();
    }
}

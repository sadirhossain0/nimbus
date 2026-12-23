using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Nimbus;

/// <summary>Places: photos on a map by where they were taken. WPF has no map of its own, so this one lives in Windows' web view (map/map.js).</summary>
public sealed class MapPage : DockPanel
{
    private const string Home = "https://map.nimbus.invalid/";
    /// <summary>Reading more photos than this is asked about first.</summary>
    private const int AskAbove = 40;
    private readonly FilesPage page;
    private readonly Border note = new() { Visibility = Visibility.Collapsed, Margin = new(24, 0, 24, 8), Padding = new(14, 8, 14, 8), CornerRadius = new(6), BorderThickness = new(1) };
    private readonly TextBlock noteText = new() { VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
    private readonly Button noteButton = new() { Margin = new(12, 0, 0, 0) };
    private readonly Grid middle = new();
    private readonly TextBlock said = new() { FontSize = 20, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center }, saidMore = new() { Opacity = 0.7, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, Margin = new(0, 6, 0, 12) };
    private readonly Button again = new() { Content = "Try again", HorizontalAlignment = HorizontalAlignment.Center };
    private readonly StackPanel words;
    private WebView2? web;
    private bool starting, loaded, drawn, fitted, stopped;
    private bool? dark;
    private double zoom = 1;
    private int turn;
    private string? finding;
    private static int ops;

    /// <summary>For the walk through the screens: whether the map is there, its pins, and what failed.</summary>
    public bool Drawn => drawn;
    public int Pins { get; private set; }
    public bool Failed { get; private set; }
    public int Found { get; private set; }

    public MapPage(FilesPage page)
    {
        this.page = page;
        note.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
        note.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
        var row = new DockPanel();
        SetDock(noteButton, Dock.Right);
        row.Children.Add(noteButton);
        row.Children.Add(noteText);
        note.Child = row;
        SetDock(note, Dock.Top);
        Children.Add(note);
        var from = new TextBlock { Text = "Map from OpenFreeMap, which sees the area you look at, never your photos.", FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(24, 6, 24, 8) };
        SetDock(from, Dock.Bottom);
        Children.Add(from);
        words = new() { VerticalAlignment = VerticalAlignment.Center, MaxWidth = 420, Children = { said, saidMore, again } };
        middle.Children.Add(words);
        Children.Add(middle);
        noteButton.Click += async (_, _) =>
        {
            if (finding is not string op) { await Find(); return; }
            stopped = true;
            await Engine.Ask("cancel", new { op });
        };
        again.Click += async (_, _) => await Show();
    }

    private void Tell(string title, string more = "", bool retry = false)
    {
        (said.Text, saidMore.Text) = (title, more);
        again.Visibility = retry ? Visibility.Visible : Visibility.Collapsed;
        words.Visibility = Visibility.Visible;
        if (web != null) web.Visibility = Visibility.Hidden;
    }
    private void Post(object m) => web?.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(m));

    public async Task Show()
    {
        Visibility = Visibility.Visible;
        if (starting) return;
        var now = Theme.Dark;
        if (drawn && dark == now) { await Pin(); return; }
        if (web?.CoreWebView2 != null) { Wear(now); if (drawn) await Pin(); return; }
        starting = true;
        Failed = false;
        Tell("Loading the map…");
        try
        {
            // It can't be under anything of WPF's, so it's hidden while a viewer is open.
            web = new() { Visibility = Visibility.Hidden, DefaultBackgroundColor = System.Drawing.Color.Transparent };
            AutomationProperties.SetName(web, "Map");
            middle.Children.Add(web);
            // Nothing about what was looked at stays on this computer.
            // Computers without a graphics card draw it themselves; only this map's own page runs here.
            var around = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Keep.Folder, "map"), new("--enable-unsafe-swiftshader"));
            var how = around.CreateCoreWebView2ControllerOptions();
            how.IsInPrivateModeEnabled = true;
            await web.EnsureCoreWebView2Async(around, how);
            var core = web.CoreWebView2!;
            (core.Settings.AreDefaultContextMenusEnabled, core.Settings.AreDevToolsEnabled, core.Settings.IsStatusBarEnabled, core.Settings.AreBrowserAcceleratorKeysEnabled) = (false, false, false, false);
            core.AddWebResourceRequestedFilter(Home + "*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += Serve;
            core.WebMessageReceived += Hear;
            core.NavigationStarting += (_, e) => e.Cancel = !e.Uri.StartsWith(Home, StringComparison.Ordinal);
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) && u.Scheme == "https") System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
            };
            core.ProcessFailed += (_, _) => Dispatcher.BeginInvoke(() => { Gone(); Broken(); });
            core.Navigate(Home + "map.html");
        }
        catch (Exception e)
        {
            Gone();
            Failed = true;
            if (e is WebView2RuntimeNotFoundException) Tell("The map needs Microsoft Edge WebView2", "Windows usually has it. You can install it from Microsoft, then try again.", true);
            else Broken();
        }
        starting = false;
    }
    private void Broken() { Failed = true; Tell("The map couldn't be shown", "Check your connection, then try again.", true); }
    private void Gone()
    {
        if (web != null) { middle.Children.Remove(web); web.Dispose(); }
        (web, loaded, drawn, fitted, dark) = (null, false, false, false, null);
    }
    private void Wear(bool now)
    {
        dark = now;
        Post(new { dark = now, accent = Theme.Accent });
    }

    /// <summary>The page itself, and small pictures of the photos. Nothing else is there.</summary>
    private async void Serve(object? from, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var core = (CoreWebView2)from!;
        using var wait = e.GetDeferral();
        var asked = new Uri(e.Request.Uri);
        Stream? body = null;
        var type = "image/jpeg";
        try
        {
            if (asked.AbsolutePath == "/thumb")
            {
                if ((string?)await Engine.Ask("thumb", new { key = Uri.UnescapeDataString(asked.Query.TrimStart('?')) }) is string path) body = new MemoryStream(await File.ReadAllBytesAsync(path));
            }
            else if (typeof(MapPage).Assembly.GetManifestResourceStream("map" + asked.AbsolutePath) is { } s)
            {
                body = s;
                type = Path.GetExtension(asked.AbsolutePath) switch { ".js" => "text/javascript", ".css" => "text/css", _ => "text/html; charset=utf-8" };
            }
        }
        catch (Exception x) when (x is Problem or IOException) { }
        try { e.Response = body == null ? core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "") : core.Environment.CreateWebResourceResponse(body, 200, "OK", $"Content-Type: {type}"); }
        catch (Exception x) when (x is InvalidOperationException or ObjectDisposedException or System.Runtime.InteropServices.COMException) { }
    }

    private async void Hear(object? from, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var m = JsonNode.Parse(e.WebMessageAsJson)!;
        if (m is JsonValue)
        {
            switch ((string)m!)
            {
                case "loaded":
                    Wear(Theme.Dark);
                    // It only draws while it's on screen, so it's shown before it's done.
                    loaded = true;
                    words.Visibility = Visibility.Collapsed;
                    Cover(page.Covered);
                    break;
                case "unable": Gone(); Failed = true; Tell("The map couldn't be shown", "This computer can't draw it.", true); break;
                case "ready": drawn = true; Failed = false; await Pin(); break;
                case "failed" when !drawn: Gone(); Failed = true; Tell("The map needs internet", "", true); break;
            }
        }
        else if (m["zoom"] is { } z)
        {
            zoom = (double)z;
            if (fitted) await Pin();
        }
        else if (m["open"] is JsonArray keys)
        {
            await page.Main.Guarded(async () =>
            {
                var all = (await Engine.Ask("look", new { keys }))!.AsArray().Select(f => FileEntry.From(f!)).ToList();
                if (all.Count > 0 && IsVisible) page.Photo.Open(all[0], all);
            });
        }
    }

    /// <summary>The photos as they are now, on the map as it is now.</summary>
    private async Task Pin()
    {
        var mine = ++turn;
        await page.Main.Guarded(async () =>
        {
            var p = (await Engine.Ask("places", new { zoom }))!;
            if (mine != turn || Visibility != Visibility.Visible || !drawn) return;
            var (count, waiting) = ((int)p["count"]!, (int)p["waiting"]!);
            Found = count;
            if (!fitted && p["bounds"] is JsonArray all)
            {
                // Then it says how near that is, and the pins come for that.
                fitted = true;
                Post(new { fit = all, closest = 12 });
            }
            Post(new { pins = p["pins"] });
            Pins = p["pins"]!.AsArray().Count;
            if (finding == null)
            {
                note.Visibility = waiting > 0 ? Visibility.Visible : Visibility.Collapsed;
                noteText.Text = $"{waiting} older photo{(waiting == 1 ? "" : "s")} may have a location. Finding it reads the start of each one (about {Nimbus.Words.Size((long)p["bytes"]!)}).";
                noteButton.Content = "Find places";
                if (waiting is > 0 and <= AskAbove && !stopped) _ = Find();
            }
            if (count == 0 && waiting == 0) Tell("No photos with a location yet", "Photos taken with location turned on (most phones do this) show up here.");
            else
            {
                words.Visibility = Visibility.Collapsed;
                Cover(page.Covered);
            }
        });
    }
    /// <summary>A viewer lies over the files, or is gone again.</summary>
    public void Cover(bool on)
    {
        if (web != null && loaded && words.Visibility != Visibility.Visible) web.Visibility = on ? Visibility.Hidden : Visibility.Visible;
    }

    private async Task Find()
    {
        if (finding != null) return;
        var op = finding = $"map{++ops}";
        noteText.Text = "Finding places in your photos…";
        noteButton.Content = "Stop";
        note.Visibility = Visibility.Visible;
        var work = Engine.Ask("findPlaces", new { op });
        for (var i = 1; await Task.WhenAny(work, Task.Delay(400)) != work && finding == op; i++)
        {
            try
            {
                var p = await Engine.Ask("progress", new { op });
                if (finding == op && (long?)p?["total"] is > 0) noteText.Text = $"Finding places in your photos… {p!["done"]} of {p["total"]}";
            }
            catch (Problem) { }
            // Those found so far, now and then.
            if (i % 12 == 0 && finding == op) await Pin();
        }
        Problem? wrong = null;
        try { await work; } catch (Problem p) { wrong = p; }
        if (finding != op) return;
        finding = null;
        if (wrong != null)
        {
            // Not over and over by itself.
            stopped = true;
            if (wrong.Code != "CANCELLED") await page.Main.Guarded(() => throw wrong);
        }
        await Pin();
    }

    /// <summary>Another place: reading photos stops.</summary>
    public void Leave()
    {
        turn++;
        (stopped, Visibility) = (false, Visibility.Collapsed);
        if (finding is string op) { finding = null; _ = Engine.Ask("cancel", new { op }); }
    }
    /// <summary>Nothing of the last account stays.</summary>
    public void Forget() { Leave(); Gone(); }

    /// <summary>What the map draws itself, which a picture of the window doesn't have.</summary>
    public async Task Picture(Stream to) => await web!.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, to);
    public Task Press(int n) => web!.CoreWebView2.ExecuteScriptAsync($"press({n})");
}

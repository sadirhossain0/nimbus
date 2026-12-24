using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>Uploading: files, whole folders, what's pasted, and going on with what stopped.</summary>
public partial class FilesPage
{
    /// <summary>How many uploads run now.</summary>
    private int sending;

    public async Task Send(string[] paths)
    {
        if (paths.Length == 0 || !loaded) return;
        if (InVault && !VaultOpen) { Toast("Unlock the vault first"); return; }
        if (InSpace && !Takes) { Toast("Only the owner adds files to this space"); return; }
        JsonArray? plan = null;
        // Outside a folder they go to the top one.
        if (!await Main.Guarded(async () => plan = (await Engine.Ask("plan", new { paths, folder = Here, vault = InVault }))!.AsArray())) return;
        if (plan!.Count == 0) { Toast("There are no files in it"); return; }
        var taken = plan.Where(p => p!["existing"] != null).ToList();
        if (taken.Count > 0)
        {
            var title = taken.Count == 1 ? $"“{taken[0]!["name"]}” is already here" : $"{Nimbus.Words.Count(taken.Count)} are already here";
            var both = new Button { Content = "Keep both" };
            var w = new Asking(Main, title, "Replacing keeps the ones that are here as earlier versions.", "Replace", extra: both);
            var keep = false;
            both.Click += (_, _) => { keep = true; w.Finish(); };
            if (!await Ask(w)) return;
            if (keep) foreach (var p in plan) p!["existing"] = null;
        }
        await Upload_([.. plan.Select(p => p!)]);
    }

    /// <summary>Uploads them. Answers whether all of it is stored.</summary>
    private async Task<bool> Upload_(List<JsonNode> plan)
    {
        sending++;
        Left.Visibility = Visibility.Collapsed;
        var sent = 0;
        long? Bytes(JsonNode p) => (long?)p["size"];
        long? whole = plan.All(p => Bytes(p) != null) ? plan.Sum(p => Bytes(p)!.Value) : null;
        await Run("Uploading", async job =>
        {
            // As many at once as the settings say. To the person it's one job: the engine adds up what has the same name.
            var atOnce = Math.Clamp((int?)(await Engine.Ask("settings"))!["uploads"] ?? 1, 1, 4);
            var (next, before) = (0, 0L);
            Problem? wrong = null;
            var left = new List<object>();
            if (whole != null) job.Batch = (0, whole);
            async Task Work()
            {
                while (wrong == null && next < plan.Count)
                {
                    var p = plan[next++];
                    var (path, name) = ((string)p["path"]!, (string)p["name"]!);
                    // The vault can be locked while it's still going: then its names aren't for everyone.
                    var hidden = (bool?)p["vault"] ?? false;
                    var said = hidden ? "a private file" : name;
                    job.Title = plan.Count > 1 ? $"Uploading {said} ({next} of {plan.Count})" : $"Uploading {said}";
                    var film = await Film.Look(path);
                    try { await Engine.Ask("upload", new { path, name, folder = (string)p["folder"]!, replace = (string?)p["existing"], vault = hidden, thumb = film?.Picture, video = film?.Video, op = job.Op }); }
                    // Only this one can't go: the others do.
                    catch (Problem x) when (x.Code == "APP") { left.Add(new { name = said, text = x.Message }); continue; }
                    catch (Problem x) { wrong ??= x; return; }
                    finally { if (film?.Picture is string t) TryDelete(t); }
                    sent++;
                    before += Bytes(p) ?? 0;
                    if (whole != null) job.Batch = (before, whole);
                    await List(false);
                }
            }
            await Task.WhenAll(Enumerable.Range(0, Math.Min(atOnce, plan.Count)).Select(_ => Work()));
            if (wrong is { Code: "CANCELLED" }) { Toast("Upload stopped"); return; }
            if (wrong != null) throw wrong;
            if (left.Count > 0)
            {
                if (sent > 0) Toast($"Uploaded {Nimbus.Words.Count(sent)}");
                throw new Problem((string)Engine.Now("notSent", new { of = plan.Count, all = left })!, "APP");
            }
            job.Title = $"Uploaded {Nimbus.Words.Count(sent)}";
            job.Up = true;
            Toast(job.Title);
        });
        sending--;
        await LookForUnfinished();
        return sent == plan.Count;
    }

    private static void TryDelete(string path)
    {
        try { File.Delete(path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    /// <summary>Files copied in File Explorer, or a picture copied anywhere.</summary>
    private async Task Paste()
    {
        if (!loaded || InTrash) return;
        if (InVault && !VaultOpen) { Toast("Unlock the vault first"); return; }
        if (InSpace && !Takes) { Toast("Only the owner adds files to this space"); return; }
        try
        {
            if (Clipboard.ContainsFileDropList()) { await Send([.. Clipboard.GetFileDropList().Cast<string>()]); return; }
            var at = Path.Combine(Keep.Cache, "pasted", $"Pasted {DateTime.Now:yyyy-MM-dd HH.mm.ss}.png");
            // The PNG keeps see-through parts, which the plain picture loses.
            var png = Clipboard.ContainsData("PNG") ? Clipboard.GetData("PNG") as MemoryStream : null;
            var picture = png == null && Clipboard.ContainsImage() ? Clipboard.GetImage() : null;
            if (png == null && picture == null) { Toast("There's no file or picture to paste"); return; }
            Directory.CreateDirectory(Path.GetDirectoryName(at)!);
            if (png != null) await File.WriteAllBytesAsync(at, png.ToArray());
            else Film.Write(new FormatConvertedBitmap(picture, System.Windows.Media.PixelFormats.Bgr32, null, 0), at);
            JsonArray? plan = null;
            if (await Main.Guarded(async () => plan = (await Engine.Ask("plan", new { paths = new[] { at }, folder = Here, vault = InVault }))!.AsArray()) && await Upload_([.. plan!.Select(p => p!)])) TryDelete(at);
        }
        catch (Exception e) when (e is ExternalException or IOException or UnauthorizedAccessException) { Main.Tell(new("What was copied couldn't be read.", "PASTE")); }
    }

    // ---- what stopped ----------------------------------------------------------------------------

    /// <summary>Says so on top of the files. Not while something uploads: that one isn't finished either.</summary>
    private async Task LookForUnfinished()
    {
        try
        {
            var n = (await Engine.Ask("unfinished"))!.AsArray().Count + (await Unfinished()).Count;
            LeftText.Text = n == 1 ? "An upload didn't finish." : $"{n} uploads didn't finish.";
            Left.Visibility = n > 0 && sending == 0 ? Visibility.Visible : Visibility.Collapsed;
        }
        catch (Problem) { }
    }

    /// <summary>The vault's own uploads that stopped, while it's open.</summary>
    private static async Task<JsonArray> Unfinished() => (await Engine.Ask("vault")) is JsonNode v && (string?)v["state"] == "open" ? v["unfinished"]!.AsArray() : [];

    private async void OnUnfinished(object sender, RoutedEventArgs e)
    {
        JsonArray? all = null, hidden = null;
        if (!await Main.Guarded(async () => (all, hidden) = ((await Engine.Ask("unfinished"))!.AsArray(), await Unfinished()))) return;
        var body = new StackPanel();
        var w = new Asking(Main, "Unfinished uploads", "", "Close", new ScrollViewer { Content = body, MaxHeight = 360, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }, no: null);
        Func<Task>? then = null;
        foreach (var u in hidden!)
            body.Children.Add(Line("Private file", $"{Nimbus.Words.Size((long)u!["done"]!)} of {Nimbus.Words.Size((long)u["size"]!)} sent. Upload the same file to the vault again to go on.",
                [("Forget the vault's unfinished uploads", "\uE74D", async () => { await Main.Guarded(() => Engine.Ask("vaultDropUnfinished")); await LookForUnfinished(); })], act => { then = act; w.Finish(); }));
        foreach (var u in all!)
        {
            var there = (bool)u!["there"]!;
            var acts = new List<(string, string, Func<Task>)>();
            if (there) acts.Add(("Go on", "\uE768", async () => await Upload_([u])));
            acts.Add(("Forget it", "\uE74D", async () =>
            {
                await Main.Guarded(() => Engine.Ask("dropUnfinished", new { name = (string)u["name"]!, folder = (string)u["folder"]!, changed = u["changed"]?.DeepClone() }));
                await LookForUnfinished();
            }));
            body.Children.Add(Line((string)u["name"]!, there ? $"{Nimbus.Words.Size((long)u["done"]!)} of {Nimbus.Words.Size((long)u["size"]!)} sent" : "The file changed, or isn't where it was", acts, act => { then = act; w.Finish(); }));
        }
        await Ask(w);
        if (then != null) await then();
    }

    /// <summary>A line in a window: a name, something about it, and buttons that close the window first.</summary>
    private DockPanel Line(string name, string about, List<(string Name, string Icon, Func<Task> Act)> acts, Action<Func<Task>> chosen)
    {
        var line = new DockPanel { Margin = new Thickness(0, 6, 0, 6) };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var (words, icon, act) in acts)
        {
            var b = new Button { Content = icon, ToolTip = words, Style = (Style)Resources["IconButton"] };
            System.Windows.Automation.AutomationProperties.SetName(b, words);
            b.Click += (_, _) => chosen(act);
            buttons.Children.Add(b);
        }
        DockPanel.SetDock(buttons, Dock.Right);
        line.Children.Add(buttons);
        line.Children.Add(new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center,
            Children = { new TextBlock { Text = name, TextTrimming = TextTrimming.CharacterEllipsis, ToolTip = name }, new TextBlock { Text = about, FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap } },
        });
        return line;
    }

    // ---- buttons ---------------------------------------------------------------------------------

    private async void OnUpload(object sender, RoutedEventArgs e)
    {
        var d = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Title = "Upload files" };
        if (d.ShowDialog(Main) == true) await Send(d.FileNames);
    }
    private async void OnUploadFolder(object sender, RoutedEventArgs e)
    {
        var d = new Microsoft.Win32.OpenFolderDialog { Multiselect = true, Title = "Upload a folder" };
        if (d.ShowDialog(Main) == true) await Send(d.FolderNames);
    }
    private void OnScan(object sender, RoutedEventArgs e) { if (!loaded || InTrash) return; if (InVault) Toast("Scans can't go straight into the vault. Save it somewhere else first."); else if (InSpace && !Takes) Toast("Only the owner adds files to this space"); else Scan.Open(Here); }
    /// <summary>The scan is stored.</summary>
    public async Task Scanned()
    {
        Toast("The scan is saved");
        await List(false);
    }
    private async void OnPaste(object sender, RoutedEventArgs e) => await Paste();

    private void OnDragOver(object sender, DragEventArgs e)
    {
        var can = loaded && !InTrash && e.Data.GetDataPresent(DataFormats.FileDrop);
        e.Effects = can ? DragDropEffects.Copy : DragDropEffects.None;
        DropHere.Visibility = can ? Visibility.Visible : Visibility.Collapsed;
        e.Handled = true;
    }
    private void OnDragLeave(object sender, DragEventArgs e) => DropHere.Visibility = Visibility.Collapsed;
    private void OnDrop(object sender, DragEventArgs e)
    {
        DropHere.Visibility = Visibility.Collapsed;
        // Later: until this is done, File Explorer waits, also for the question about taken names.
        if (!InTrash && e.Data.GetData(DataFormats.FileDrop) is string[] files) Later(() => Send(files));
    }
}

/// <summary>A small picture of a film, its size and its length: what File Explorer knows about it.</summary>
public sealed record Film(string? Picture, double[]? Video)
{
    private static readonly HashSet<string> Films = new(StringComparer.OrdinalIgnoreCase) { ".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mpg", ".mpeg", ".3gp", ".ts", ".m2ts", ".mts" };
    /// <summary>Pictures the engine can't read by itself.</summary>
    private static readonly HashSet<string> Pictures = new(StringComparer.OrdinalIgnoreCase) { ".heic", ".heif", ".avif", ".tif", ".tiff" };

    public static Task<Film?> Look(string path)
    {
        var film = Films.Contains(Path.GetExtension(path));
        var answer = new TaskCompletionSource<Film?>();
        if (!film && !Pictures.Contains(Path.GetExtension(path))) return Task.FromResult<Film?>(null);
        // The parts of Windows that read films want a thread of this kind.
        var t = new Thread(() =>
        {
            string? picture = null;
            double[]? video = null;
            // Without a picture or a length it's uploaded all the same, whatever went wrong in there.
            try { picture = Small(path); } catch (Exception) { }
            try { if (film) video = About(path); } catch (Exception) { }
            answer.SetResult(new(picture, video));
        }) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        return answer.Task;
    }

    private static double[]? About(string path)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application")!)!;
        var item = shell.NameSpace(Path.GetDirectoryName(path)).ParseName(Path.GetFileName(path));
        double Of(string name) => item.ExtendedProperty(name) is object x ? Convert.ToDouble(x) : 0;
        var (w, h, seconds) = (Of("System.Video.FrameWidth"), Of("System.Video.FrameHeight"), Of("System.Media.Duration") / 1e7);
        if (Of("System.Video.Orientation") is 90 or 270) (w, h) = (h, w);
        return w > 0 && h > 0 ? [w, h, seconds] : null;
    }

    private static string Small(string path)
    {
        var id = typeof(IShellItemImageFactory).GUID;
        SHCreateItemFromParsingName(path, IntPtr.Zero, ref id, out var item);
        // Only a real picture: not the sign of the app that opens it.
        item.GetImage(new() { X = 320, Y = 320 }, 0x8 | 0x1, out var bitmap);
        try
        {
            var to = Path.Combine(Keep.Cache, $"film-{Guid.NewGuid():N}.png");
            Write(Imaging.CreateBitmapSourceFromHBitmap(bitmap, IntPtr.Zero, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions()), to);
            return to;
        }
        finally { DeleteObject(bitmap); }
    }

    public static void Write(BitmapSource picture, string to)
    {
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(picture));
        using var f = File.Create(to);
        png.Save(f);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Size { public int X, Y; }
    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItemImageFactory { void GetImage(Size size, int flags, out IntPtr bitmap); }
    [DllImport("shell32", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid id, out IShellItemImageFactory item);
    [DllImport("gdi32")]
    private static extern bool DeleteObject(IntPtr x);
}

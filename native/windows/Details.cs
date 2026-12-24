using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;

namespace Nimbus;

/// <summary>Everything there is to know about one file, and its earlier versions.</summary>
public partial class FilesPage
{
    internal static string? Moment(JsonNode? ms, string how = "f") => ms == null ? null : DateTimeOffset.FromUnixTimeMilliseconds((long)ms).LocalDateTime.ToString(how);

    public async Task ShowDetails(FileEntry f)
    {
        JsonNode? d = null;
        if (!await Main.Guarded(async () => d = await Engine.Ask("details", new { key = f.Id }))) return;
        f = FileEntry.From(d!);
        var body = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        body.Children.Add(new Thumb { File = f, Width = 260, Height = 180, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 14) });
        var table = new Grid { ColumnDefinitions = { new() { Width = new GridLength(110) }, new() } };
        void Row(string name, string? words)
        {
            if (string.IsNullOrEmpty(words)) return;
            var at = table.RowDefinitions.Count;
            table.RowDefinitions.Add(new() { Height = GridLength.Auto });
            var left = new TextBlock { Text = name, Opacity = 0.7, Margin = new Thickness(0, 5, 0, 5) };
            var right = new TextBlock { Text = words, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 5, 0, 5) };
            Grid.SetRow(left, at);
            Grid.SetRow(right, at);
            Grid.SetColumn(right, 1);
            table.Children.Add(left);
            table.Children.Add(right);
        }
        Row("Kind", Kind(f.Name));
        Row("Size", f.Size);
        if (d!["width"] is JsonNode wide && d["height"] is JsonNode high) Row("Dimensions", $"{wide} × {high}");
        if (f.Seconds > 0) Row("Length", TimeSpan.FromSeconds(f.Seconds).ToString(f.Seconds >= 3600 ? @"h\:mm\:ss" : @"m\:ss"));
        Row("Folder", f.Vault ? "Private vault" : f.Folder == "/" ? "My files" : f.Place);
        Row("Taken", Moment(d["taken"]));
        Row("Uploaded", Moment(d["uploaded"]));
        Row("In the trash since", Moment(d["trashed"]));
        Row("People", (string?)d["who"] ?? "");
        Row("Tags", string.Join(" ", f.Tags.Select(t => "#" + t)));
        Row("Note", f.Note);
        if ((int?)d["parts"] is > 1 and var parts) Row("Stored as", (int?)d["missing"] is > 0 and var gone ? $"{parts} parts, {gone} missing" : $"{parts} parts");
        body.Children.Add(table);
        if (f.Complete) body.Children.Add(CheckLine(f));

        var w = new Asking(Main, f.Name, "", "Close", new ScrollViewer { Content = body, MaxHeight = 480, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }, no: null);
        Func<Task>? then = null;
        var older = d["versions"]?.AsArray() ?? [];
        if (older.Count > 0)
        {
            body.Children.Add(new TextBlock { Text = "Earlier versions", FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 18, 0, 2) });
            body.Children.Add(new TextBlock { Text = "Kept when a file is replaced by one with the same name. The ten newest stay.", FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 4) });
        }
        foreach (var v in older)
        {
            var key = (string)v!["key"]!;
            var old = f with { Id = key, Complete = true, Older = true };
            body.Children.Add(Line($"Replaced {Moment(v["replaced"], "g")}", Nimbus.Words.Size((long)v["size"]!),
            [
                ("Open", "\uE8E5", () => Open(old)),
                ("Save a copy…", "\uE792", () => SaveCopy(old)),
                ("Make it the current one", "\uE7A7", () => Change("Restoring", "restoreVersion", new { key }, _ => Toast("The earlier version is the current one again"))),
                ("Delete for good…", "\uE74D", async () =>
                {
                    if (await Ask("Delete this version?", "This deletes from Telegram and can't be undone.", "Delete for good") && await Allowed("Delete forever")) await Change("Deleting", "deleteVersion", new { key }, _ => Toast("Version deleted"));
                }),
            ], act => { then = act; w.Finish(); }));
        }
        await Ask(w);
        if (then != null) await then();
    }

    /// <summary>What Windows calls this kind of file.</summary>
    private static string Kind(string name)
    {
        var about = new FileInfo_();
        return SHGetFileInfo(System.IO.Path.GetExtension(name) is "" ? "file" : System.IO.Path.GetExtension(name), 0x80, ref about, Marshal.SizeOf<FileInfo_>(), 0x400 | 0x10) == IntPtr.Zero ? "" : about.Kind;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FileInfo_
    {
        public IntPtr Icon;
        public int Number;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string Kind;
    }
    [DllImport("shell32", CharSet = CharSet.Unicode)]
    private static extern IntPtr SHGetFileInfo(string path, uint attributes, ref FileInfo_ info, int size, uint flags);
}

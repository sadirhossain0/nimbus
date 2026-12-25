using System.Collections.Concurrent;
using System.ComponentModel;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>Where the person is: the first page, a kind of file, or a folder. The engine knows every view but "home".</summary>
public sealed record Place(string View, string Folder = "/")
{
    public string Title => View switch
    {
        "folder" => Folder == "/" ? "My files" : Folder[(Folder.LastIndexOf('/') + 1)..],
        "all" => "All files",
        "vault" => "Private vault",
        "offline" => "Offline files",
        "duplicates" => "Stored twice",
        "missing" => "Missing parts",
        "chats" => "Telegram chats",
        "chat" => "Telegram chat",
        "spaces" => "Shared spaces",
        "space" => "Shared space",
        _ => char.ToUpperInvariant(View[0]) + View[1..],
    };
    /// <summary>A folder. A shared space's have its number in their path.</summary>
    public static Place In(string path) => path == "" ? new("home") : new(path.StartsWith("/space:") ? "space" : "folder", path);
    /// <summary>The number of the shared space it's in.</summary>
    public string? Space => Folder.StartsWith("/space:") ? Folder["/space:".Length..].Split('/')[0] : null;
}

public abstract record Entry(string Id, string Name, string About);

public sealed record FolderEntry(string Id, string Name, string About, Brush Tint, int Files, string Size) : Entry(Id, Name, About)
{
    public static FolderEntry From(JsonNode a)
    {
        var tint = (SolidColorBrush)new BrushConverter().ConvertFromInvariantString((string)a["colour"]!)!;
        tint.Freeze();
        var (n, size) = ((int)a["files"]!, Words.Size((long)a["bytes"]!));
        return new((string)a["path"]!, (string)a["name"]!, $"{Words.Count(n)} · {size}", tint, n, size);
    }
}

public sealed record FileEntry(string Id, string Name, string About, string Folder, string Kind, string Size, string Date, int Seconds, bool Favorite, bool HasThumb, bool Complete, string[] Tags, string Note, int Turn = 0) : Entry(Id, Name, About)
{
    /// <summary>In the private vault.</summary>
    public bool Vault { get; init; }
    /// <summary>In a Telegram chat, not stored.</summary>
    public bool Chat { get; init; }
    /// <summary>In a shared space: who added it, and whether this account may change it and delete it.</summary>
    public string By { get; init; } = "";
    public bool Mine { get; init; }
    public bool CanRemove { get; init; }
    /// <summary>There's a copy on this computer.</summary>
    public bool Offline { get; init; }
    /// <summary>An earlier version of a file.</summary>
    public bool Older { get; init; }
    /// <summary>Stored twice, and this isn't the one to keep.</summary>
    public bool Copy { get; init; }
    /// <summary>What it opens with in this app; nothing: another app.</summary>
    public string Opens { get; init; } = "";
    /// <summary>Turned, it's another small picture.</summary>
    public string Picture => $"{Id} {Turn}";
    public string Star => Favorite ? "\uE735" : "";
    public Thickness StarRoom => new(0, 0, Favorite ? 5 : 0, 0);
    /// <summary>The folder it's in, for lists of files from everywhere.</summary>
    public string Place => By != "" ? By : Folder.TrimStart('/');
    public static FileEntry From(JsonNode a)
    {
        var date = DateTimeOffset.FromUnixTimeMilliseconds((long)a["date"]!).LocalDateTime.ToString("d");
        var complete = (bool)a["complete"]!;
        var size = complete ? Words.Size((long)a["size"]!) : "Parts missing";
        var here = (bool?)a["offline"] ?? false;
        var by = (string?)a["space"]?["by"] ?? "";
        return new((string)a["key"]!, (string)a["name"]!, by != "" ? $"{by} · {size} · {date}" : $"{size} · {((bool?)a["copy"] == true ? "Extra copy" : here ? "Offline" : date)}", (string)a["folder"]!, (string)a["category"]!, (bool?)a["copy"] == true ? $"{size} · Extra copy" : here ? $"{size} · Offline" : size, date, (int?)a["seconds"] ?? 0, (bool)a["favorite"]!, (bool)a["hasThumb"]!, complete,
            [.. a["tags"]?.AsArray().Select(t => (string)t!) ?? []], (string?)a["note"] ?? (string?)a["text"] ?? "", (int?)a["turn"] ?? 0) { Opens = (string?)a["opens"] ?? "", Vault = (bool?)a["vault"] ?? false, Chat = (bool?)a["chat"] ?? false, By = by, Mine = (bool?)a["space"]?["mine"] ?? false, CanRemove = (bool?)a["space"]?["remove"] ?? false, Offline = here, Copy = (bool?)a["copy"] ?? false };
    }
}

public static class Words
{
    public static string Count(int n) => n == 1 ? "1 file" : $"{n} files";

    /// <summary>Counted and written the way Windows' own file list does.</summary>
    public static string Size(long n)
    {
        string[] units = ["bytes", "KB", "MB", "GB", "TB"];
        double v = n;
        var i = 0;
        for (; v >= 1024 && i < units.Length - 1; i++) v /= 1024;
        return i == 0 ? $"{n} bytes" : $"{v.ToString(v < 10 ? "0.0" : "0")} {units[i]}";
    }
}

// ---- the rows of the list: only those on screen are made ------------------------------------------

public sealed record Heading(string Text);
public sealed record Band(IReadOnlyList<Entry> Items, int Across);
/// <summary>This day in one earlier year.</summary>
public sealed record Memory(string Title, string About, FileEntry Cover, IReadOnlyList<FileEntry> Files)
{
    public string Name => $"{Title}, {About}";
    public static Memory? From(JsonNode a)
    {
        List<FileEntry> files = [.. a["files"]!.AsArray().Select(f => FileEntry.From(f!))];
        if (files.Count == 0) return null;
        var date = DateTimeOffset.FromUnixTimeMilliseconds((long)a["date"]!).LocalDateTime.ToString("D");
        return new((string)a["title"]!, $"{date} · {Words.Count(files.Count)}", files.FirstOrDefault(f => f.Kind == "photo") ?? files[0], files);
    }
}
public sealed record Memories(IReadOnlyList<Memory> Items);
public sealed record FolderLine(FolderEntry Entry);
public sealed record FileLine(FileEntry Entry, bool Places);

public sealed record SideItem(string Icon, string Name, string Count, Place? Place, Brush? Tint = null)
{
    public bool IsHeading => Place == null;
    public bool IsFolder => Tint != null;
}

/// <summary>One upload or download.</summary>
public sealed class Job(string op, string title) : INotifyPropertyChanged
{
    public string Op { get; } = op;
    public string Title { get => title; set { title = value; Changed(nameof(Title)); } }
    private double part;
    public double Part { get => part; set { part = value; Changed(nameof(Part)); } }
    private string about = "";
    /// <summary>How far it is and how long it still takes, in words.</summary>
    public string About { get => about; set { about = value; Changed(nameof(About)); } }
    private bool sent;
    /// <summary>It's all there: the bar and the button to stop it are gone, and a tick is there for a moment.</summary>
    public bool Sent { get => sent; set { sent = value; Changed(nameof(Sent)); Changed(nameof(Going)); } }
    public bool Going => !sent;
    /// <summary>It was an upload.</summary>
    public bool Up { get; set; }
    /// <summary>Of several files, the bytes of those before this one, and of all of them.</summary>
    public (long Before, long? Whole) Batch { get; set; }
    public event PropertyChangedEventHandler? PropertyChanged;
    private void Changed(string what) => PropertyChanged?.Invoke(this, new(what));
}

/// <summary>A tile or line. Pressing it with the mouse chooses it; Enter and screen readers open it.</summary>
public sealed class Cell : Button
{
    /// <summary>Whether the click being handled came from the mouse.</summary>
    public bool ByMouse { get; private set; }
    public static readonly DependencyProperty IsChosenProperty = DependencyProperty.Register(nameof(IsChosen), typeof(bool), typeof(Cell));
    public bool IsChosen { get => (bool)GetValue(IsChosenProperty); set => SetValue(IsChosenProperty, value); }

    public Cell()
    {
        void Look() => IsChosen = DataContext is Entry e && Chosen.Ids.Contains(e.Id);
        Loaded += (_, _) => { Chosen.Changed -= Look; Chosen.Changed += Look; Look(); };
        Unloaded += (_, _) => Chosen.Changed -= Look;
        DataContextChanged += (_, _) => Look();
        this.Pointed(Answer);
    }
    /// <summary>How it answers when it's pointed at: a Card comes up a little, a Line gets corners, and a Tile's name a line under it.</summary>
    public string Answers { get; set; } = "";
    private bool lifts;
    private void Answer(bool on)
    {
        if (Answers == "Tile" && Moves.Named<Border>(this, "Pen") is { } pen) Moves.Pen(pen, on);
        if (Answers == "Line" && Template.FindName("Back", this) is Border back) Moves.Brackets(back, on);
        if (Answers != "Card" || lifts) return;
        lifts = true;
        Moves.Lift(this);
        if (on) Moves.Up(this, true);
    }
    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e)
    {
        ByMouse = true;
        base.OnMouseLeftButtonUp(e);
        ByMouse = false;
    }
}

/// <summary>A file's picture, or a sign for its kind.</summary>
public sealed class Thumb : Grid
{
    public static readonly DependencyProperty FileProperty = DependencyProperty.Register(nameof(File), typeof(FileEntry), typeof(Thumb), new((d, _) => ((Thumb)d).Load()));
    public FileEntry? File { get => (FileEntry?)GetValue(FileProperty); set => SetValue(FileProperty, value); }
    public double Radius { get; set; } = 6;
    /// <summary>In a line: a small sign, and no length on videos.</summary>
    public bool Small { get => small; set { small = value; Load(); } }
    private bool small;

    private readonly Border back = new(), picture = new();
    private readonly TextBlock sign = new() { FontFamily = new("Segoe Fluent Icons, Segoe MDL2 Assets"), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Opacity = 0.6 };
    private readonly TextBlock length = new() { Foreground = Brushes.White, FontSize = 11 };
    private readonly Border badge;

    public Thumb()
    {
        back.SetResourceReference(Border.BackgroundProperty, "ControlFillColorTertiaryBrush");
        badge = new() { Child = length, Background = new SolidColorBrush(Color.FromArgb(170, 0, 0, 0)), CornerRadius = new(9), Padding = new(7, 1, 7, 2), Margin = new(6), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom };
        foreach (UIElement x in new UIElement[] { back, sign, picture, badge }) Children.Add(x);
        IsVisibleChanged += (_, _) => { if (IsVisible && skipped) Load(); };
        Loaded += (_, _) => There.Add(this);
        Unloaded += (_, _) => There.Remove(this);
    }

    private static readonly HashSet<Thumb> There = [];
    /// <summary>Where this one's picture is on screen.</summary>
    public static Thumb? Of(FileEntry f, Visual inside) => Flight.Pick(There.Where(t => t.File?.Id == f.Id), inside);

    // ---- pictures already seen: the oldest go first ----
    private static readonly ConcurrentDictionary<string, BitmapSource> Seen = new();
    private static readonly ConcurrentQueue<string> Order = new();
    /// <summary>The small picture of this one, when it was on screen before.</summary>
    public static BitmapSource? Known(FileEntry f) => Seen.GetValueOrDefault(f.Picture);
    public static void Forget() { Seen.Clear(); Order.Clear(); }

    /// <summary>Nobody saw it when its picture would have come.</summary>
    private bool skipped;
    private async void Load()
    {
        skipped = false;
        var f = File;
        back.CornerRadius = picture.CornerRadius = new(Radius);
        picture.BeginAnimation(OpacityProperty, null);
        picture.Background = null;
        badge.Visibility = f is { Seconds: > 0 } && !Small ? Visibility.Visible : Visibility.Collapsed;
        if (f == null) return;
        sign.FontSize = Small ? 15 : 32;
        sign.Text = f.Kind switch { "photo" => "\uE91B", "video" => "\uE714", "audio" => "\uE8D6", _ => "\uE8A5" };
        var t = TimeSpan.FromSeconds(f.Seconds);
        length.Text = t.ToString(t.TotalHours >= 1 ? @"h\:mm\:ss" : @"m\:ss");
        if (!f.HasThumb) return;
        if (Seen.TryGetValue(f.Picture, out var known)) { Put(known); return; }
        // Only for what stays in view: flicking past a thousand photos shouldn't fetch them all.
        await Task.Delay(80);
        if (File != f) return;
        if (!IsVisible && IsLoaded) { skipped = true; return; }
        try
        {
            // The internet may have been away for a moment: it's asked for again after 5, 20 and 80 seconds, while it's in view.
            string? path = null;
            for (var wait = 5; path == null; wait *= 4)
            {
                try { if ((path = (string?)await Engine.Ask("thumb", new { key = f.Id })) == null) return; }
                catch (Problem) when (wait <= 80) { await Task.Delay(TimeSpan.FromSeconds(wait)); }
                if (path == null && File != f) return;
                if (path == null && !IsVisible && IsLoaded) { skipped = true; return; }
            }
            var image = await Task.Run(() =>
            {
                var b = new BitmapImage();
                b.BeginInit();
                b.CacheOption = BitmapCacheOption.OnLoad;
                b.UriSource = new(path);
                b.EndInit();
                b.Freeze();
                return b;
            });
            if (Seen.TryAdd(f.Picture, image)) Order.Enqueue(f.Picture);
            while (Order.Count > 400 && Order.TryDequeue(out var old)) Seen.TryRemove(old, out _);
            if (File != f) return;
            Put(image);
            picture.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(150)));
        }
        // A picture that can't be fetched or read: its sign stays.
        catch (Exception e) when (e is Problem or IOException or NotSupportedException or FileFormatException or ArgumentException) { }
    }

    private void Put(BitmapSource image)
    {
        var b = new ImageBrush(image) { Stretch = Stretch.UniformToFill };
        b.Freeze();
        picture.Background = b;
    }
}

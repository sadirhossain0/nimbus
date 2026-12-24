using System.Globalization;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;

namespace Nimbus;

/// <summary>Storage: how the library is doing, what takes the room, and what could go.</summary>
public partial class FilesPage
{
    private string storageSeen = "";
    private bool OnStorage => place.View == "storage" && Words == "" && !picks.Any;

    private void LeaveStorage()
    {
        StoragePlace.Content = null;
        storageSeen = "";
    }

    private static Brush Painted(string colour)
    {
        var b = (SolidColorBrush)new BrushConverter().ConvertFromInvariantString(colour)!;
        b.Freeze();
        return b;
    }
    private static Brush KindColour(string kind) => Painted(kind switch { "photo" => "#2bb3c9", "video" => "#9a6bf2", "audio" => "#e45fa5", "document" => "#4b8df8", "archive" => "#f08a3c", _ => "#8a8f98" });

    /// <summary>A name, how much, and how that compares with the largest.</summary>
    private static FrameworkElement Bar(string name, JsonNode x, double most, Brush? colour)
    {
        var size = new TextBlock { Text = Nimbus.Words.Size((long)x["bytes"]!) };
        DockPanel.SetDock(size, Dock.Right);
        var about = new TextBlock { Text = Nimbus.Words.Count((int)x["files"]!), FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 8, 0) };
        var part = new ProgressBar { Maximum = most > 0 ? most : 1, Value = (double)x["bytes"]!, Height = 6, MinHeight = 6, Margin = new Thickness(0, 8, 0, 0) };
        if (colour != null) part.Foreground = colour;
        AutomationProperties.SetName(part, name);
        return new StackPanel { Children = { new DockPanel { Children = { size, new StackPanel { Orientation = Orientation.Horizontal, Children = { new TextBlock { Text = name }, about } } } }, part } };
    }

    private void DrawStorage(JsonNode s)
    {
        var now = s.ToJsonString();
        if (now == storageSeen && StoragePlace.Content != null) return;
        storageSeen = now;
        var page = new StackPanel { Margin = new Thickness(24, 4, 24, 28), MaxWidth = 760 };
        static TextBlock Text(string t, double size = 14, double opacity = 1, bool strong = false) =>
            new() { Text = t, FontSize = size, Opacity = opacity, FontWeight = strong ? FontWeights.SemiBold : FontWeights.Normal, TextWrapping = TextWrapping.Wrap };
        // "{}" is where the size goes.
        static string Said(JsonNode v, string k) => ((string)v[k]!).Replace("{}", Nimbus.Words.Size((long?)v["bytes"] ?? 0));
        void Heading(string t) => page.Children.Add(new TextBlock { Text = t, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 22, 0, 8) });
        void Card(FrameworkElement look, string name, Func<Task>? act)
        {
            var inside = new Border { Child = look, Padding = new Thickness(14, 11, 14, 11), Margin = new Thickness(0, 0, 0, 4), CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(act == null ? 1 : 0) };
            if (act == null)
            {
                inside.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
                inside.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
                page.Children.Add(inside);
                return;
            }
            inside.Margin = new Thickness(0);
            var b = new Button { Content = inside, Padding = new Thickness(0), Margin = new Thickness(0, 0, 0, 4), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetName(b, name);
            b.Click += async (_, _) => await act();
            page.Children.Add(b);
        }
        FrameworkElement Line(string sign, string? colour, string title, string about, bool goes)
        {
            var icon = new TextBlock { Text = sign, FontFamily = (FontFamily)Resources["Icons"], FontSize = 17, Margin = new Thickness(0, 0, 14, 0), VerticalAlignment = VerticalAlignment.Center };
            if (colour != null) icon.SetResourceReference(TextBlock.ForegroundProperty, colour);
            var words = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { Text(title) } };
            if (about != "") words.Children.Add(Text(about, 12, 0.7));
            var d = new DockPanel { Children = { icon } };
            if (goes)
            {
                var more = new TextBlock { Text = "\uE76C", FontFamily = (FontFamily)Resources["Icons"], FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center };
                DockPanel.SetDock(more, Dock.Right);
                d.Children.Add(more);
            }
            d.Children.Add(words);
            return d;
        }
        Task To(Place p) { Go(p); return Task.CompletedTask; }

        page.Children.Add(Text(Nimbus.Words.Size((long)s["bytes"]!), 32, 1, true));
        page.Children.Add(Text($"{Nimbus.Words.Count((int)s["files"]!)} on Telegram", 14, 0.7));

        Heading("Health");
        foreach (var h in s["health"]!.AsArray())
        {
            var (sign, colour) = (string)h!["tone"]! switch
            {
                "ok" => ("\uE73E", "SystemFillColorSuccessBrush"), "busy" => ("\uE72C", "AccentTextFillColorPrimaryBrush"), "warn" => ("\uE7BA", "SystemFillColorCautionBrush"), _ => ("\uEA39", "SystemFillColorCriticalBrush"),
            };
            var (title, open) = ((string)h["title"]!, (string?)h["open"]);
            Card(Line(sign, colour, title, (string)h["about"]!, open != null), title, open switch { null => null, "backups" => ShowBackup, _ => () => To(new(open)) });
        }

        if (s["tips"]!.AsArray() is { Count: > 0 } tips)
        {
            Heading("Free up space");
            foreach (var t in tips)
            {
                var (id, title) = ((string)t!["id"]!, Said(t, "title"));
                var sign = id switch { "missing" => "\uE7BA", "duplicates" => "\uE8C8", "trash" => "\uE74D", "versions" => "\uE81C", _ => "\uE714" };
                Card(Line(sign, null, title, Said(t, "about"), true), title, id switch { "versions" => DeleteVersions, "videos" => ShowBigVideos, _ => () => To(new(id)) });
            }
        }

        foreach (var (key, title) in new[] { ("kinds", "By kind"), ("folders", "Biggest folders"), ("months", "Added each month") })
        {
            var all = s[key]!.AsArray();
            if (all.Count == 0) continue;
            Heading(title);
            var most = all.Max(x => (double)x!["bytes"]!);
            foreach (var x in all)
            {
                var name = key == "months" ? DateTime.ParseExact((string)x!["month"]!, "yyyy-MM", CultureInfo.InvariantCulture).ToString("Y") : (string)x!["name"]!;
                var path = (string?)x["path"];
                Card(Bar(name, x, most, key switch { "kinds" => KindColour((string)x["category"]!), "folders" => Painted((string)x["colour"]!), _ => null }), name, path == null ? null : () => To(new("folder", path)));
            }
        }

        if (s["largest"]!.AsArray() is { Count: > 0 } largest)
        {
            Heading("Largest files");
            foreach (var f in largest.Select(f => FileEntry.From(f!)))
            {
                var size = Text(f.Size, 14, 0.7);
                size.VerticalAlignment = VerticalAlignment.Center;
                DockPanel.SetDock(size, Dock.Right);
                var small = new Thumb { Small = true, File = f, Width = 36, Height = 36, Margin = new Thickness(0, 0, 12, 0) };
                var name = Text(f.Name);
                (name.TextWrapping, name.TextTrimming) = (TextWrapping.NoWrap, TextTrimming.CharacterEllipsis);
                Card(new DockPanel { Children = { size, small, new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { name, Text(f.Folder == "/" ? "My files" : f.Place, 12, 0.7) } } } }, f.Name, () => Open(f));
            }
        }
        var at = (StoragePlace.Content as ScrollViewer)?.VerticalOffset ?? 0;
        var scroll = new ScrollViewer { Content = page, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        StoragePlace.Content = scroll;
        scroll.ScrollToVerticalOffset(at);
    }

    public async Task DeleteVersions()
    {
        if (!await Ask("Delete all earlier versions?", "The files as they are now stay. This can't be undone.", "Delete") || !await Allowed("Delete earlier versions")) return;
        await Change("Deleting earlier versions", "deleteVersions", new { }, _ => Toast("Earlier versions deleted"));
    }

    /// <summary>In Videos, with the filter for them.</summary>
    private async Task ShowBigVideos()
    {
        Go(new("videos"));
        picks = new(Size: Picks.Sizes.Length - 1);
        Update();
        await List(true);
    }

    private void OnChooseCopies(object sender, RoutedEventArgs e) => Pick(Entries.OfType<FileEntry>().Where(f => f.Copy).Select(f => f.Id));
}

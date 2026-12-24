using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;

namespace Nimbus;

/// <summary>A row of the first page that isn't files: made when it comes into sight.</summary>
public sealed record Drawn(Func<FrameworkElement> Make);
public sealed class DrawnHere : ContentControl
{
    public DrawnHere()
    {
        Focusable = false;
        DataContextChanged += (_, _) => Content = (DataContext as Drawn)?.Make();
    }
}

/// <summary>The first page. The engine says what's on it, in one of four looks.</summary>
public partial class FilesPage
{
    private JsonNode? first;
    public bool IsReady => loaded;

    /// <summary>Its files and folders, in the order they show.</summary>
    private static List<Entry> OnHome(JsonNode home) => [.. home["parts"]!.AsArray().SelectMany(p => (string)p!["is"]! switch
    {
        "folders" => p["folders"]!.AsArray().Select(f => (Entry)FolderEntry.From(f!)),
        "files" => p["files"]!.AsArray().Select(f => (Entry)(FileEntry.From(f!) with { About = (string?)f!["why"] ?? FileEntry.From(f!).About })),
        _ => [],
    })];

    private void LayHome(List<object> rows, Action<IEnumerable<Entry>> bands)
    {
        if (first is not { } home || Entries.Count == 0) return;
        if ((string?)home["title"] is string hello) rows.Add(new Drawn(() => Greeting(hello, (string?)home["status"], (string?)home["layout"] == "search")));
        foreach (var p in home["parts"]!.AsArray())
        {
            void Files(IEnumerable<Entry> all) { if (!all.Any()) return; rows.Add(new Heading((string)p!["title"]!)); bands(all); }
            switch ((string)p!["is"]!)
            {
                case "folders": Files(Entries.OfType<FolderEntry>()); break;
                case "files": Files(Entries.OfType<FileEntry>()); break;
                case "memories" when memories is { Items.Count: > 0 } m: rows.Add(new Heading(remembered)); rows.Add(m); break;
                case "search": rows.Add(new Drawn(() => SearchLook((bool)p["big"]!))); break;
                case "chips": rows.Add(new Drawn(() => Offers(p["chips"]!.AsArray()))); break;
                case "types":
                    rows.Add(new Heading((string)p["title"]!));
                    rows.Add(new Drawn(() => Types(p["types"]!.AsArray())));
                    break;
                case "actions": rows.Add(new Drawn(Actions)); break;
                case "storage": rows.Add(new Drawn(() => Room(p))); break;
            }
        }
    }

    private static FrameworkElement Greeting(string hello, string? status, bool middle)
    {
        var x = middle ? HorizontalAlignment.Center : HorizontalAlignment.Left;
        var all = new StackPanel { Margin = new Thickness(8, middle ? 40 : 8, 8, 6), Children = { new TextBlock { Text = hello, FontSize = 28, FontWeight = FontWeights.SemiBold, HorizontalAlignment = x } } };
        if (status != null) all.Children.Add(new TextBlock { Text = status, Opacity = 0.7, HorizontalAlignment = x, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0) });
        return all;
    }

    /// <summary>Looks like a search box, and goes to the one on top: that has the suggestions and filters.</summary>
    private FrameworkElement SearchLook(bool big)
    {
        var inside = new StackPanel { Orientation = Orientation.Horizontal, Children = { Sign("\uE721", 16), new TextBlock { Text = "Search files, photos and text inside documents", Opacity = 0.7, Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center } } };
        var b = new Button { Content = inside, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Padding = big ? new Thickness(18, 14, 18, 14) : new Thickness(14, 9, 14, 9), Margin = new Thickness(8, 12, 8, 4), MaxWidth = big ? 640 : double.PositiveInfinity };
        AutomationProperties.SetName(b, "Search");
        b.Click += (_, _) => LookFor("");
        return b;
    }

    private FrameworkElement Offers(JsonArray chips)
    {
        var row = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 680, Margin = new Thickness(4, 8, 4, 8) };
        foreach (var c in chips)
        {
            var b = new Button { Content = (string)c!["label"]!, Margin = new Thickness(4), Padding = new Thickness(14, 6, 14, 6) };
            b.Click += (_, _) => LookFor((string)c["query"]!);
            row.Children.Add(b);
        }
        return row;
    }

    private FrameworkElement Types(JsonArray types)
    {
        var grid = new System.Windows.Controls.Primitives.UniformGrid { Columns = Math.Clamp(across, 2, 4) };
        foreach (var t in types)
        {
            var (name, count) = ((string)t!["name"]!, Nimbus.Words.Count((int)t["files"]!));
            var colour = Painted((string)t["colour"]!);
            var behind = colour.Clone();
            behind.Opacity = 0.16;
            var (arrow, go) = Moves.Relay(13);
            var badge = new Border { Background = behind, CornerRadius = new CornerRadius(7), Padding = new Thickness(7, 6, 7, 6), HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 10), Child = new TextBlock { Text = (string)t["badge"]!, Foreground = colour, FontSize = 11, FontWeight = FontWeights.Bold } };
            var b = new Button
            {
                Margin = new Thickness(8), Padding = new Thickness(16, 14, 16, 14), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left,
                Content = new StackPanel { Children = { new StackPanel { Orientation = Orientation.Horizontal, Children = { badge, new Border { Child = arrow, Opacity = 0.7, Margin = new Thickness(8, 0, 0, 10) } } }, new TextBlock { Text = name, FontWeight = FontWeights.SemiBold }, new TextBlock { Text = count, FontSize = 12, Opacity = 0.7, Margin = new Thickness(0, 2, 0, 0) } } },
            };
            AutomationProperties.SetName(b, $"{name}, {count}");
            b.Pointed(go);
            Moves.Lift(b);
            b.Click += (_, _) => LookFor((string)t["query"]!);
            grid.Children.Add(b);
        }
        return grid;
    }

    private const string Plus = "\uE710";
    private FrameworkElement Actions()
    {
        var row = new System.Windows.Controls.Primitives.UniformGrid { Rows = 1, Margin = new Thickness(4, 8, 4, 0) };
        void Add(string name, string sign, Action act, bool main = false)
        {
            var room = new Thickness(8, 12, 8, 12);
            var b = new Button { Margin = new Thickness(4), Padding = room, HorizontalAlignment = HorizontalAlignment.Stretch };
            var icon = Sign(sign, 20);
            FrameworkElement words = new TextBlock { Text = name, TextTrimming = TextTrimming.CharacterEllipsis };
            if (main)
            {
                b.SetResourceReference(StyleProperty, "AccentButtonStyle");
                var (rolls, go) = Moves.Roll(name, c => new TextBlock { Text = c });
                words = (FrameworkElement)rolls;
                words.HorizontalAlignment = HorizontalAlignment.Center;
                b.Pointed(go);
            }
            words.Margin = new Thickness(0, 6, 0, 0);
            var inside = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Children = { icon, words } };
            b.Content = main ? inside : Moves.Traced(b, inside, room);
            if (!main) b.HorizontalContentAlignment = HorizontalAlignment.Stretch;
            AutomationProperties.SetName(b, name);
            if (sign == Plus) Moves.Turns(b, icon, NewFolder); else b.Click += (_, _) => act();
            row.Children.Add(b);
        }
        Add("Upload", "\uE898", () => OnUpload(this, new()), true);
        Add("New folder", Plus, () => { });
        Add("Private vault", "\uE72E", () => Go(new("vault")));
        Add("Telegram chats", "\uE8F2", () => Go(new("chats")));
        Add("Shared spaces", "\uE902", () => Go(new("spaces")));
        return row;
    }

    /// <summary>How much there is and the largest kinds. The rest is one press away.</summary>
    private FrameworkElement Room(JsonNode s)
    {
        var all = new StackPanel { Children = { new TextBlock { Text = Words_(s), FontWeight = FontWeights.SemiBold } } };
        var kinds = s["kinds"]!.AsArray();
        foreach (var k in kinds.Take(3))
        {
            var bar = Bar((string)k!["name"]!, k, kinds.Max(x => (double)x!["bytes"]!), KindColour((string)k["category"]!));
            bar.Margin = new Thickness(0, 14, 0, 0);
            all.Children.Add(bar);
        }
        var b = new Button { Content = all, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Padding = new Thickness(16, 14, 16, 16), Margin = new Thickness(8, 8, 8, 4) };
        AutomationProperties.SetName(b, "Storage");
        b.Click += (_, _) => Go(new("storage"));
        return b;
    }

    private TextBlock Sign(string sign, double size) => new() { Text = sign, FontFamily = (FontFamily)Resources["Icons"], FontSize = size, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };

    /// <summary>Someone looks for this: like typing it on top.</summary>
    private void LookFor(string query)
    {
        SearchBox.Text = query;
        SearchBox.Focus();
        SearchBox.CaretIndex = query.Length;
    }
}

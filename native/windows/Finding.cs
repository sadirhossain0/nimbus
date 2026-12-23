using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;

namespace Nimbus;

/// <summary>What's picked in the filter window. The numbers are places in the lists here.</summary>
public sealed record Picks(int Kind = 0, int When = 0, int Size = 0, string? Ext = null, string? Tag = null, bool Favorites = false, DateTime? Since = null, DateTime? Until = null, bool Offline = false)
{
    public static readonly (string Id, string Words)[] Kinds = [("", "Any"), ("photo", "Photos"), ("video", "Videos"), ("audio", "Audio"), ("document", "Documents"), ("archive", "Archives")];
    /// <summary>The last one shows two days to pick.</summary>
    public static readonly string[] Whens = ["Any time", "Today", "This week", "This month", "Last month", "This year", "Between days"];
    private const long MB = 1 << 20;
    public static readonly (string Words, long? Min, long? Max)[] Sizes = [("Any size", null, null), ("Under 10 MB", null, 10 * MB), ("Over 100 MB", 100 * MB, null), ("Over 1 GB", 1024 * MB, null)];

    public bool Days => When == Whens.Length - 1;
    public bool Any => Parts().Any();

    public object Request() => new
    {
        cats = Kind > 0 ? new[] { Kinds[Kind].Id } : [], exts = Ext != null ? new[] { Ext } : [], tags = Tag != null ? new[] { Tag } : [], fav = Favorites, offline = Offline,
        minSize = Sizes[Size].Min, maxSize = Sizes[Size].Max, when = When > 0 && !Days ? Whens[When].ToLowerInvariant() : null,
        since = Days ? Since?.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) : null, until = Days ? Until?.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) : null,
    };

    /// <summary>Words for each, and what's left without it.</summary>
    public IEnumerable<(string Words, Picks Left)> Parts()
    {
        if (Kind > 0) yield return (Kinds[Kind].Words, this with { Kind = 0 });
        if (Days && (Since ?? Until) != null)
            yield return (Until == null ? $"From {Since:d}" : Since == null ? $"Until {Until:d}" : $"{Since:d} – {Until:d}", this with { When = 0, Since = null, Until = null });
        if (When > 0 && !Days) yield return (Whens[When], this with { When = 0 });
        if (Size > 0) yield return (Sizes[Size].Words, this with { Size = 0 });
        if (Ext != null) yield return ("." + Ext, this with { Ext = null });
        if (Tag != null) yield return ("#" + Tag, this with { Tag = null });
        if (Favorites) yield return ("Favorites", this with { Favorites = false });
        if (Offline) yield return ("Available offline", this with { Offline = false });
    }
}

/// <summary>Filters: the window to pick them in, and chips for what's being looked for.</summary>
public partial class FilesPage
{
    private Picks picks = new();
    /// <summary>Endings of the files there are, the most common ones first.</summary>
    private string[] exts = [];

    private async Task Filter(Picks now)
    {
        if (now == picks) return;
        picks = now;
        Update();
        await List(true);
    }

    /// <summary>A chip for each thing that's looked for; a click takes it away.</summary>
    private void ShowChips(JsonNode? understood)
    {
        Chips.Children.Clear();
        void Add(string words, Action act)
        {
            var b = new Button { Padding = new Thickness(10, 3, 10, 4), Margin = new Thickness(0, 0, 6, 6), FontSize = 12, ToolTip = $"Don't look for “{words}”" };
            b.Content = new StackPanel { Orientation = Orientation.Horizontal, Children = { new TextBlock { Text = words }, new TextBlock { Text = "\uE711", FontFamily = (System.Windows.Media.FontFamily)Resources["Icons"], FontSize = 9, Margin = new Thickness(8, 1, 0, 0), VerticalAlignment = VerticalAlignment.Center } } };
            System.Windows.Automation.AutomationProperties.SetName(b, $"Don't look for {words}");
            b.Click += (_, _) => act();
            Chips.Children.Add(b);
        }
        foreach (var (words, rest) in picks.Parts()) Add(words, async () => await Filter(rest));
        foreach (var u in understood?.AsArray() ?? []) Add((string)u!["label"]!, () => SearchBox.Text = (string)u["rest"]!);
        Chips.Visibility = Chips.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    public async Task PickFilters()
    {
        var was = picks;
        var body = new StackPanel();
        ComboBox Row(string name, IEnumerable<string> all, int at)
        {
            var label = Asking.Label(name);
            var box = new ComboBox { ItemsSource = all.ToList(), SelectedIndex = Math.Max(0, at), HorizontalAlignment = HorizontalAlignment.Stretch };
            System.Windows.Automation.AutomationProperties.SetName(box, name);
            body.Children.Add(label);
            body.Children.Add(box);
            return box;
        }
        var kind = Row("Kind", Picks.Kinds.Select(k => k.Words), was.Kind);
        var when = Row("Day", Picks.Whens, was.When);
        DatePicker Day(string name, DateTime? d)
        {
            var p = new DatePicker { SelectedDate = d, Width = 184 };
            System.Windows.Automation.AutomationProperties.SetName(p, name);
            return p;
        }
        var (since, until) = (Day("From", was.Since), Day("Until", was.Until));
        until.Margin = new Thickness(12, 0, 0, 0);
        var days = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0), Children = { since, until } };
        body.Children.Add(days);
        var size = Row("Size", Picks.Sizes.Select(s => s.Words), was.Size);
        var ext = Row("File type", exts.Prepend("Any"), Array.IndexOf(exts, was.Ext) + 1);
        var tag = Row("Tag", known.Prepend("Any"), Array.IndexOf(known, was.Tag) + 1);
        if (known.Length == 0) tag.Visibility = body.Children[^2].Visibility = Visibility.Collapsed;
        var favorites = new CheckBox { Content = "Favorites only", IsChecked = was.Favorites, Margin = new Thickness(0, 14, 0, 0) };
        body.Children.Add(favorites);
        var offline = new CheckBox { Content = "Available offline", IsChecked = was.Offline, Margin = new Thickness(0, 8, 0, 0) };
        body.Children.Add(offline);
        var clear = new Button { Content = "Clear" };
        var w = new Asking(Main, "Filters", "", "Done", body, clear);

        // The files behind the window follow every change.
        async void Changed()
        {
            var now = new Picks(kind.SelectedIndex, when.SelectedIndex, size.SelectedIndex, ext.SelectedIndex > 0 ? exts[ext.SelectedIndex - 1] : null, tag.SelectedIndex > 0 ? known[tag.SelectedIndex - 1] : null, favorites.IsChecked == true, since.SelectedDate, until.SelectedDate);
            days.Visibility = now.Days ? Visibility.Visible : Visibility.Collapsed;
            clear.IsEnabled = now.Any;
            await Filter(now);
        }
        ComboBox[] boxes = [kind, when, size, ext, tag];
        foreach (var b in boxes) b.SelectionChanged += (_, _) => Changed();
        foreach (var d in new[] { since, until }) d.SelectedDateChanged += (_, _) => Changed();
        favorites.Click += (_, _) => Changed();
        offline.Click += (_, _) => Changed();
        clear.Click += (_, _) =>
        {
            foreach (var b in boxes) b.SelectedIndex = 0;
            favorites.IsChecked = offline.IsChecked = false;
            Changed();
        };
        Changed();
        w.Loaded += (_, _) => kind.Focus();
        if (!await Ask(w)) await Filter(was);
    }

    private async void OnFilter(object sender, RoutedEventArgs e) => await PickFilters();
}

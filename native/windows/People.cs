using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>People in photos: everyone, one person, and what to do when a face is someone else's. Also what a search finds in files
/// (photos that show the words, and files they're written in), and the settings of all three.</summary>
public partial class FilesPage
{
    private readonly WrapPanel faces = new() { Margin = new Thickness(16, 0, 16, 0) };
    private readonly TextBlock facesText = new() { TextWrapping = TextWrapping.Wrap, Opacity = 0.7, Margin = new Thickness(24, 0, 24, 8) };
    private readonly ProgressBar facesPart = new() { Maximum = 1, Margin = new Thickness(24, 0, 24, 12) };
    private readonly Button facesAgain = new() { Content = "Try again", Margin = new Thickness(24, 0, 0, 12), HorizontalAlignment = HorizontalAlignment.Left };
    private readonly CheckBox facesHidden = new() { Margin = new Thickness(24, 12, 0, 0) };
    private DispatcherTimer? facesTimer;
    private string facesSeen = "";
    /// <summary>The person whose photos are on screen.</summary>
    private JsonNode? person;

    private bool OnPeople => place.View == "people" && Words == "" && !picks.Any;
    private string PersonName => (string?)person?["name"] is { Length: > 0 } n ? n : "";
    private string Them => PersonName == "" ? "this person" : PersonName;

    private static FrameworkElement Face(JsonNode p, double side)
    {
        var f = new FileEntry((string)p["face"]!, "", "", "/", "photo", "", "", 0, false, true, true, [], "");
        return new Thumb { Small = side < 60, Radius = side / 2, Width = side, Height = side, File = f, HorizontalAlignment = HorizontalAlignment.Center };
    }
    private static TextBlock Line(string words, double size, double opacity, bool strong = false) =>
        new() { Text = words, FontSize = size, Opacity = opacity, FontWeight = strong ? FontWeights.SemiBold : FontWeights.Normal, TextTrimming = TextTrimming.CharacterEllipsis, HorizontalAlignment = HorizontalAlignment.Center };

    // ---- everyone --------------------------------------------------------------------------------

    /// <summary>Everyone, looked at again while the page is open: faces are still being found.</summary>
    private async Task ShowPeople()
    {
        if (facesTimer == null)
        {
            facesTimer = new() { Interval = TimeSpan.FromSeconds(1) };
            facesTimer.Tick += async (_, _) => { if (OnPeople && IsVisible) await DrawPeople(); else LeavePeople(); };
            facesAgain.Click += async (_, _) => await SetPeople(true);
            facesHidden.Click += async (_, _) => { facesSeen = ""; await DrawPeople(); };
        }
        facesTimer.Start();
        await DrawPeople();
    }
    private void LeavePeople()
    {
        facesTimer?.Stop();
        PeoplePlace.Content = null;
        facesSeen = "";
    }
    private async Task SetPeople(bool on)
    {
        facesSeen = "";
        if (await Main.Guarded(() => Engine.Ask("smartSet", new { what = "people", on }))) await DrawPeople();
    }
    private async Task DrawPeople()
    {
        JsonNode s;
        JsonArray all;
        try { (s, all) = ((await Engine.Ask("smart"))!["people"]!, (await Engine.Ask("people"))!.AsArray()); }
        catch (Problem) { return; }
        if (!OnPeople) return;
        var now = s.ToJsonString() + all.ToJsonString() + facesHidden.IsChecked;
        if (now == facesSeen) return;
        facesSeen = now;
        if (!(bool)s["on"]!)
        {
            var on = new Button { Content = "Turn on", HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 18, 0, 0) };
            on.SetResourceReference(StyleProperty, "AccentButtonStyle");
            on.Click += async (_, _) => await SetPeople(true);
            var sign = new TextBlock { Text = "\uE716", FontFamily = (FontFamily)Resources["Icons"], FontSize = 44, HorizontalAlignment = HorizontalAlignment.Center };
            sign.SetResourceReference(TextBlock.ForegroundProperty, "AccentTextFillColorPrimaryBrush");
            PeoplePlace.Content = new StackPanel
            {
                VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 460,
                Children =
                {
                    sign, new TextBlock { Text = "See your photos by who's in them", FontSize = 20, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 12, 0, 6) },
                    new TextBlock { Text = $"Nimbus finds the faces in your photos and puts photos of the same person together. It all happens on this computer: your photos and faces aren't sent anywhere. The first time, about {s["mb"]} MB is downloaded once.", TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, Opacity = 0.7 },
                    on,
                },
            };
            return;
        }
        var (state, trouble) = ((string)s["state"]!, (string?)s["error"]);
        facesText.Text = trouble ?? (state != "ready" ? (string)s["title"]! : all.Count > 0 ? "" : "No one yet. People seen in at least two photos show up here.");
        facesText.Visibility = facesText.Text == "" ? Visibility.Collapsed : Visibility.Visible;
        facesAgain.Visibility = trouble == null ? Visibility.Collapsed : Visibility.Visible;
        facesPart.Visibility = s["part"] == null ? Visibility.Collapsed : Visibility.Visible;
        facesPart.Value = (double?)s["part"] ?? 0;
        var hidden = all.Count(p => (bool)p!["hidden"]!);
        facesHidden.Content = $"Show hidden people ({hidden})";
        facesHidden.Visibility = hidden > 0 ? Visibility.Visible : Visibility.Collapsed;
        faces.Children.Clear();
        foreach (var p in all.Where(p => facesHidden.IsChecked == true || !(bool)p!["hidden"]!))
        {
            var (name, photos) = ((string)p!["name"]!, (string)p["photos"]!);
            var words = Line(name == "" ? "Add a name" : name, 14, name == "" ? 0.7 : 1, name != "");
            words.Margin = new Thickness(0, 8, 0, 0);
            var b = new Button { Width = 144, Margin = new Thickness(4), Padding = new Thickness(8, 10, 8, 10), Background = Brushes.Transparent, BorderBrush = Brushes.Transparent, Opacity = (bool)p["hidden"]! ? 0.5 : 1, Content = new StackPanel { Children = { Face(p, 108), words, Line(photos, 12, 0.7) } } };
            AutomationProperties.SetName(b, $"{(name == "" ? "No name yet" : name)}, {photos}");
            b.Click += (_, _) => { person = p; Go(new("person", (string)p["id"]!)); };
            faces.Children.Add(b);
        }
        if (PeoplePlace.Content is not ScrollViewer)
        {
            var body = new StackPanel { Margin = new Thickness(0, 4, 0, 16) };
            foreach (var x in new FrameworkElement[] { facesText, facesPart, facesAgain, faces, facesHidden, new TextBlock { Text = "Faces are found on this computer and stay here. Names you give are only on this computer too.", FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(24, 16, 24, 0) } })
            {
                (x.Parent as Panel)?.Children.Remove(x);
                body.Children.Add(x);
            }
            PeoplePlace.Content = new ScrollViewer { Content = body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        }
    }

    // ---- one person ------------------------------------------------------------------------------

    private void OnPerson(object sender, RoutedEventArgs e)
    {
        var menu = new ContextMenu { PlacementTarget = PersonButton };
        void Add(string words, string icon, Func<Task> act)
        {
            var m = new MenuItem { Header = words, Icon = new TextBlock { Text = icon, FontFamily = (FontFamily)Resources["Icons"] } };
            m.Click += async (_, _) => await act();
            menu.Items.Add(m);
        }
        Add(PersonName == "" ? "Add a name…" : "Rename…", "\uE8AC", () => NamePerson());
        Add("Same person as…", "\uE716", JoinPerson);
        Add($"The chosen photos aren't {Them}", "\uE711", () => NotPerson(FilesOf(Picked)));
        Add((bool?)person?["hidden"] == true ? "Show in People" : "Hide from People", "\uE890", HidePerson);
        menu.IsOpen = true;
    }
    /// <summary>They may be someone else now, who was there before.</summary>
    private async Task Became(JsonNode? a)
    {
        if (place.View == "person") place = new("person", (string)a!["id"]!);
        await List(true);
    }
    public async Task NamePerson()
    {
        if ((string?)person?["id"] is not string id) return;
        var body = new StackPanel();
        var field = Asking.Field(body, "Name", PersonName);
        var w = new Asking(Main, PersonName == "" ? "Add a name" : "Rename", "If someone else already has this name, they're joined into one person.", "Save", body);
        w.Loaded += (_, _) => { field.Focus(); field.SelectAll(); };
        if (await Ask(w)) await Main.Guarded(async () => await Became(await Engine.Ask("personName", new { id, name = field.Text })));
    }
    public async Task JoinPerson()
    {
        if ((string?)person?["id"] is not string id) return;
        JsonArray all = [];
        if (!await Main.Guarded(async () => all = (await Engine.Ask("people"))!.AsArray())) return;
        var body = new StackPanel();
        Asking w = null!;
        JsonNode? into = null;
        foreach (var p in all.Where(p => (string)p!["id"]! != id && !(bool)p["hidden"]!))
        {
            var name = (string)p!["name"]! is { Length: > 0 } n ? n : "No name yet";
            var face = Face(p, 40);
            face.Margin = new Thickness(0, 0, 12, 0);
            var b = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Padding = new Thickness(10, 8, 10, 8), Margin = new Thickness(0, 0, 0, 4),
                Content = new StackPanel { Orientation = Orientation.Horizontal, Children = { face, new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { new TextBlock { Text = name }, new TextBlock { Text = (string)p["photos"]!, FontSize = 12, Opacity = 0.7 } } } } },
            };
            AutomationProperties.SetName(b, name);
            b.Click += (_, _) => { into = p; w.Finish(); };
            body.Children.Add(b);
        }
        if (body.Children.Count == 0) { Toast("There's nobody else in your photos yet"); return; }
        w = new Asking(Main, "Same person as…", "", "Cancel", Scroll(body), no: null);
        await Ask(w);
        if (into == null) return;
        if (!await Main.Guarded(async () => await Became(await Engine.Ask("personJoin", new { id, into = (string)into["id"]! })))) return;
        Toast($"Joined with {((string)into["name"]! is { Length: > 0 } to ? to : "that person")}");
    }
    /// <summary>These photos don't show them.</summary>
    public async Task NotPerson(IReadOnlyList<FileEntry> files)
    {
        if ((string?)person?["id"] is not string id) return;
        var who = Them;
        if (files.Count == 0) { Toast($"Choose the photos that aren't {who} first"); return; }
        if (!await Main.Guarded(() => Engine.Ask("personNot", new { id, keys = files.Select(f => f.Id) }))) return;
        Toast($"{(files.Count == 1 ? "1 photo" : $"{files.Count} photos")} removed from {who}");
        await List(true);
    }
    private async Task HidePerson()
    {
        if ((string?)person?["id"] is not string id) return;
        var hidden = (bool)person["hidden"]!;
        if (!hidden && !await Ask($"Hide {Them}?", "They won't be shown in People. Their photos stay where they are.", "Hide")) return;
        if (!await Main.Guarded(() => Engine.Ask("personHide", new { id, hidden = !hidden }))) return;
        if (hidden) await List(false); else GoBack();
    }

    // ---- what a search finds in files --------------------------------------------------------------

    /// <summary>For the walk through the screens: how many photos and files the search found inside.</summary>
    public (int Photos, int Written) Inside { get; private set; }
    private void ClearFound()
    {
        Inside = (0, 0);
        FoundPlace.Children.Clear();
        FoundPlace.Visibility = Visibility.Collapsed;
    }
    private async Task LookInside(object request, string words, int mine)
    {
        // Not for every letter.
        await Task.Delay(250);
        if (mine != turn) return;
        var a = (await Engine.Ask("smartFound", request))!;
        if (mine != turn) return;
        ClearFound();
        StackPanel Strip(string title, JsonNode? far)
        {
            var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 6), Children = { new TextBlock { Text = title, FontWeight = FontWeights.SemiBold } } };
            if (far != null) head.Children.Add(new TextBlock { Text = (string)far!, FontSize = 12, Opacity = 0.7, Margin = new Thickness(10, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center });
            var row = new StackPanel { Orientation = Orientation.Horizontal };
            var scroll = new ScrollViewer { Content = row, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false, Margin = new Thickness(0, 0, 0, 10) };
            scroll.PreviewMouseWheel += (_, e) => { scroll.ScrollToHorizontalOffset(scroll.HorizontalOffset - e.Delta); e.Handled = true; };
            FoundPlace.Children.Add(head);
            FoundPlace.Children.Add(scroll);
            return row;
        }
        Button Card(FileEntry f, IReadOnlyList<FileEntry> all, FrameworkElement look, Thickness room)
        {
            var b = new Button { Content = look, Padding = room, Margin = new Thickness(0, 0, 8, 0), ToolTip = f.Name };
            AutomationProperties.SetName(b, f.Name);
            b.Click += async (_, _) => { if (f is { Kind: "photo", Complete: true }) Photo.Open(f, all); else await Open(f); };
            return b;
        }
        List<FileEntry> photos = [.. a["photos"]!.AsArray().Select(f => FileEntry.From(f!))];
        var written = a["written"]!.AsArray();
        if (photos.Count > 0)
        {
            var row = Strip($"Photos showing “{words}”", a["looked"]);
            foreach (var f in photos)
            {
                var b = Card(f, photos, new Thumb { File = f, Width = 116, Height = 90 }, new Thickness(0));
                (b.Background, b.BorderThickness) = (Brushes.Transparent, new Thickness(0));
                row.Children.Add(b);
            }
        }
        if (written.Count > 0)
        {
            var row = Strip("Written in photos and PDFs", a["read"]);
            List<FileEntry> files = [.. written.Select(w => FileEntry.From(w!["file"]!))];
            foreach (var (w, f) in written.Zip(files))
            {
                var line = new TextBlock { FontSize = 12, TextTrimming = TextTrimming.CharacterEllipsis, MaxWidth = 230 };
                line.Inlines.Add(new Run((string)w!["before"]!));
                line.Inlines.Add(new Run((string)w["word"]!) { FontWeight = FontWeights.Bold });
                line.Inlines.Add(new Run((string)w["after"]!));
                var small = new Thumb { Small = true, File = f, Width = 44, Height = 44, Margin = new Thickness(0, 0, 10, 0) };
                row.Children.Add(Card(f, files, new StackPanel { Orientation = Orientation.Horizontal, Children = { small, new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { new TextBlock { Text = f.Name, TextTrimming = TextTrimming.CharacterEllipsis, MaxWidth = 230 }, line } } } }, new Thickness(8, 6, 12, 6)));
            }
        }
        Inside = (photos.Count, written.Count);
        FoundPlace.Visibility = FoundPlace.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (FoundPlace.Children.Count > 0 && Entries.Count == 0) NoteTitle.Text = "No names match";
    }

    // ---- settings ----------------------------------------------------------------------------------

    /// <summary>The three switches, how far each is, and taking it off this computer. Looked at again every second while the window is open.</summary>
    private async Task SmartRows(Func<string, string, FrameworkElement, TextBlock> row, Func<string, Func<Task>, Button> leave, Asking window)
    {
        var seen = (await Engine.Ask("smart"))!;
        var draw = new List<Action<JsonNode>>();
        foreach (var id in new[] { "photos", "people", "text" })
        {
            var s = seen[id]!;
            var on = new CheckBox { IsChecked = (bool)s["on"]!, MinWidth = 0 };
            var about = row((string)s["name"]!, (string)s["about"]!, on);
            var words = new TextBlock { FontSize = 12, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0) };
            var part = new ProgressBar { Maximum = 1, Margin = new Thickness(0, 6, 0, 0) };
            var again = new Button { Content = "Try again", Margin = new Thickness(0, 0, 8, 0) };
            var remove = leave("Remove from this device", async () =>
            {
                if (await Ask((string)s["removeTitle"]!, (string)s["removeAbout"]!, "Remove") && await Main.Guarded(() => Engine.Ask("smartRemove", new { what = id }))) Toast((string)s["removed"]!);
            });
            var acts = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0), Children = { again, remove } };
            var side = (Panel)about.Parent;
            foreach (UIElement x in new UIElement[] { words, part, acts }) side.Children.Add(x);
            async Task Turn(bool to) => await Main.Guarded(async () => Draw((await Engine.Ask("smartSet", new { what = id, on = to }))![id]!));
            on.Click += async (_, _) => await Turn(on.IsChecked == true);
            again.Click += async (_, _) => await Turn(true);
            void Draw(JsonNode v)
            {
                var (yes, trouble) = ((bool)v["on"]!, (string?)v["error"]);
                on.IsChecked = yes;
                words.Text = trouble ?? (yes ? (string)v["title"]! : "Turned off, and still on this computer");
                words.ToolTip = yes ? (string)v["hint"]! is { Length: > 0 } hint ? hint : null : null;
                part.Value = (double?)v["part"] ?? 0;
                part.Visibility = v["part"] == null ? Visibility.Collapsed : Visibility.Visible;
                again.Visibility = trouble == null ? Visibility.Collapsed : Visibility.Visible;
                words.Visibility = acts.Visibility = (bool)v["kept"]! ? Visibility.Visible : Visibility.Collapsed;
            }
            Draw(s);
            draw.Add(all => Draw(all[id]!));
        }
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        timer.Tick += async (_, _) => { try { var all = (await Engine.Ask("smart"))!; foreach (var d in draw) d(all); } catch (Problem) { } };
        window.Closed += (_, _) => timer.Stop();
        timer.Start();
    }
}

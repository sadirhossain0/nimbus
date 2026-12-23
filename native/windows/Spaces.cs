using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>Shared spaces: the list of them, joining and making one, who's in it, and what can be done with its files.</summary>
public partial class FilesPage
{
    private JsonArray? spaces;
    /// <summary>The one on screen, as the engine tells about it.</summary>
    private JsonNode? space;
    /// <summary>Read since the app started: they show at once, and are brought up to date behind it.</summary>
    private readonly HashSet<string> spacesRead = [];
    private bool readingSpace;
    /// <summary>What's typed as a link stays while the list is drawn again.</summary>
    private string spaceLink = "";
    private DispatcherTimer? spaceClock;

    private bool InSpace => place.View == "space";
    private bool WithSpaces => place.View is "space" or "spaces";
    /// <summary>Whether files can be put in the place on screen.</summary>
    private bool Takes => place.View is "home" or "folder" || InSpace && (bool?)space?["add"] == true;
    /// <summary>The folder that new files go in from here.</summary>
    private string Here => place.View is "folder" or "space" ? place.Folder : "/";
    private JsonNode? SpaceHere => (string?)space?["id"] == place.Space ? space : spaces?.FirstOrDefault(s => (string)s!["id"]! == place.Space);

    private void ConnectSpaces() =>
        spaceClock = new DispatcherTimer(TimeSpan.FromSeconds(30), DispatcherPriority.Background, async (_, _) => { if (IsVisible && loaded && Main.IsActive) await ReadSpace(); }, Dispatcher);
    private void ForgetSpaces()
    {
        (spaces, space, spaceLink) = (null, null, "");
        spacesRead.Clear();
        SpaceButton.Visibility = SpaceLine.Visibility = Visibility.Collapsed;
    }

    /// <summary>The name of the place in a space, and the line under it.</summary>
    private (string Title, string About) SpaceTitle()
    {
        var name = (string?)SpaceHere?["title"] ?? "Shared space";
        var inner = place.Folder["/space:".Length..].Split('/').Skip(1).ToArray();
        return inner.Length == 0 ? (name, (string?)SpaceHere?["words"] ?? "") : (inner[^1], string.Join("/", inner[..^1].Prepend(name)));
    }
    private void ShowSpaceBar()
    {
        SpaceButton.Visibility = InSpace && SpaceHere != null ? Visibility.Visible : Visibility.Collapsed;
        var (title, about) = InSpace ? SpaceTitle() : ("", "");
        if (InSpace) PageTitle.Text = title;
        SpaceLine.Text = about;
        SpaceLine.Visibility = about == "" ? Visibility.Collapsed : Visibility.Visible;
    }

    // ---- the list of them ------------------------------------------------------------------------

    private async Task ListSpaces(JsonNode over, Place at, string words, bool top, int mine)
    {
        Map.Leave();
        LeavePeople();
        ShowSide(over);
        ShowChips(null);
        TrashNote.Visibility = Note.Visibility = ChatBar.Visibility = ChatCopies.Visibility = Visibility.Collapsed;
        (Entries, filtered, Shown) = ([], false, (at, words));
        Pick([]);
        Lay(true);
        if (spaces != null) DrawSpaces(words); else Say("", "Loading…", "");
        if (spaces != null && !top) return;
        JsonArray now;
        try { now = (await Engine.Ask("spaces"))!.AsArray(); }
        catch (Problem) when (mine == turn && spaces == null) { Say("\uE774", "Your shared spaces couldn't be loaded", "", again: true); throw; }
        if (mine != turn) return;
        var same = spaces != null && JsonNode.DeepEquals(spaces, now);
        spaces = now;
        if (!same) DrawSpaces(words);
    }
    private void DrawSpaces(string words)
    {
        Note.Visibility = Visibility.Collapsed;
        var page = new StackPanel { Margin = new Thickness(24, 4, 24, 28), MaxWidth = 760 };
        page.Children.Add(new TextBlock { Text = "Folders you keep together with other people. Everyone in a space sees what the others added. Each space is a Telegram group, so the people in it can see each other's Telegram names.", TextWrapping = TextWrapping.Wrap, Opacity = 0.7, Margin = new Thickness(0, 0, 0, 14) });
        var ways = new DockPanel();
        var make = new Button { Content = "New shared space…", Margin = new Thickness(0, 0, 12, 0) };
        make.Click += async (_, _) => await NewSpace();
        ways.Children.Add(make);
        var join = new Button { Content = "Join", Margin = new Thickness(8, 0, 0, 0), IsEnabled = spaceLink.Trim() != "" };
        join.Click += async (_, _) => await JoinSpace(spaceLink);
        DockPanel.SetDock(join, Dock.Right);
        ways.Children.Add(join);
        var hint = new TextBlock { Text = "Paste an invite link to join a space", Opacity = 0.6, Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false, Visibility = spaceLink == "" ? Visibility.Visible : Visibility.Collapsed };
        var field = new TextBox { Text = spaceLink };
        AutomationProperties.SetName(field, "Invite link");
        field.TextChanged += (_, _) =>
        {
            spaceLink = field.Text;
            hint.Visibility = field.Text == "" ? Visibility.Visible : Visibility.Collapsed;
            join.IsEnabled = field.Text.Trim() != "";
        };
        field.KeyDown += async (_, e) => { if (e.Key == Key.Enter && join.IsEnabled) { e.Handled = true; await JoinSpace(spaceLink); } };
        ways.Children.Add(new Grid { Children = { field, hint } });
        page.Children.Add(ways);
        var some = spaces!.Where(s => ((string)s!["title"]!).Contains(words, StringComparison.CurrentCultureIgnoreCase)).ToList();
        if (some.Count == 0)
        {
            page.Children.Add(new TextBlock { Text = words == "" ? "No shared spaces yet" : "Nothing found", FontSize = 20, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 72, 0, 4) });
            page.Children.Add(new TextBlock { Text = words == "" ? "Make one and send its link, or paste a link someone sent you." : $"No space is called “{words}”.", Opacity = 0.7, TextWrapping = TextWrapping.Wrap, HorizontalAlignment = HorizontalAlignment.Center });
        }
        else page.Children.Add(new Border { Height = 14 });
        foreach (var s in some)
        {
            var b = new Button { Content = SpaceRow(s!, true), Padding = new Thickness(14, 9, 14, 9), Margin = new Thickness(0, 0, 0, 4), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetName(b, $"{s!["title"]}, {s["words"]}");
            var to = (string)s["path"]!;
            b.Click += (_, _) => Go(new("space", to));
            page.Children.Add(b);
        }
        ChatsPlace.Content = new ScrollViewer { Content = page, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
    }
    private FrameworkElement SpaceRow(JsonNode s, bool goes)
    {
        var d = new DockPanel();
        TextBlock Sign(string icon, double size, Thickness room) => new() { Text = icon, FontFamily = (FontFamily)Resources["Icons"], FontSize = size, Margin = room, VerticalAlignment = VerticalAlignment.Center };
        var first = Sign("\uE902", 24, new Thickness(4, 0, 16, 0));
        first.SetResourceReference(ForegroundProperty, "AccentTextFillColorPrimaryBrush");
        d.Children.Add(first);
        if (goes)
        {
            var more = Sign("\uE76C", 12, new Thickness(0));
            more.Opacity = 0.7;
            DockPanel.SetDock(more, Dock.Right);
            d.Children.Add(more);
        }
        d.Children.Add(new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center,
            Children = { new TextBlock { Text = (string)s["title"]!, TextTrimming = TextTrimming.CharacterEllipsis }, new TextBlock { Text = (string)s["words"]!, FontSize = 12, Opacity = 0.7 } },
        });
        return d;
    }

    /// <summary>Asks for one, and goes there.</summary>
    private Task ToSpace(string title, string call, object fields, Func<string, string> words) => Run(title, async job =>
    {
        var request = System.Text.Json.JsonSerializer.SerializeToNode(fields)!.AsObject();
        request["op"] = job.Op;
        var a = (await Engine.Ask(call, request))!;
        (spaces, spaceLink) = (null, "");
        Go(new("space", (string)a["path"]!));
        Toast(words((string)a["title"]!));
    });
    public async Task NewSpace()
    {
        if (await AskName("New shared space", "Create") is string name) await ToSpace("Making a space", "spaceMake", new { name }, t => $"“{t}” is ready. Invite people with its link.");
    }
    public Task JoinSpace(string link) => ToSpace("Joining", "spaceJoin", new { link = link.Trim() }, t => $"You joined “{t}”");

    // ---- one of them -----------------------------------------------------------------------------

    /// <summary>Brings the one on screen up to date.</summary>
    private async Task ReadSpace(bool aloud = false)
    {
        if (!InSpace || readingSpace) return;
        var at = place;
        readingSpace = true;
        try
        {
            var a = await Engine.Ask("spaceRefresh", new { path = at.Folder });
            if ((bool?)a!["changed"] == true && place.Space == at.Space) await List(false);
        }
        catch (Problem p) when (p.Code == "OFFLINE") { if (aloud) Toast(p.Message); }
        catch (Problem p) { await LeftSpace(at, p); }
        finally { readingSpace = false; }
    }
    /// <summary>It was deleted, or this account was taken out of it.</summary>
    private async Task LeftSpace(Place at, Problem p)
    {
        if (p.SignedOut) { await Main.Guarded(() => throw p); return; }
        ForgetSpace(at.Space);
        await List(true);
        Toast(p.Message);
    }
    private void ForgetSpace(string? id)
    {
        spaces = null;
        if (id != null) spacesRead.Remove(id);
        var was = before.Reverse().Where(p => p.Space == null || p.Space != id).ToList();
        before.Clear();
        foreach (var p in was) before.Push(p);
        if (place.Space == id) (place, space) = (new("spaces"), null);
        Update();
    }
    /// <summary>What "list" answers, once the space was read. Null when it isn't there any more.</summary>
    private async Task<JsonNode?> SpaceFiles(object request, Place at, int mine)
    {
        if (!spacesRead.Contains(at.Space!))
        {
            (Entries, Shown, filtered) = ([], (at, "…"), false);
            Pick([]);
            Lay(true);
            Say("", "Loading…", "");
            try { await Engine.Ask("spaceRefresh", new { path = at.Folder }); }
            catch (Problem p) when (p.Code == "OFFLINE") { if (mine == turn) Say("\uE774", "This space couldn't be loaded", "", again: true); throw; }
            catch (Problem p) { if (mine == turn) await LeftSpace(at, p); return null; }
            spacesRead.Add(at.Space!);
        }
        return await Engine.Ask("list", request);
    }

    private void OnSpace(object sender, RoutedEventArgs e)
    {
        if (SpaceHere is not JsonNode s) return;
        var (id, title, mine, open) = ((string)s["id"]!, (string)s["title"]!, (bool)s["mine"]!, (bool)s["open"]!);
        var menu = new ContextMenu { PlacementTarget = SpaceButton, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };
        void Add(string words, string icon, Func<Task> act)
        {
            var m = new MenuItem { Header = words, Icon = new TextBlock { Text = icon, FontFamily = (FontFamily)Resources["Icons"] } };
            m.Click += async (_, _) => await act();
            menu.Items.Add(m);
        }
        if (mine) Add("Invite people…", "\uE8FA", () => Invite());
        Add("People…", "\uE716", SpacePeople);
        if (mine) Add(open ? "Only I can add files" : "Everyone can add files", open ? "\uE72E" : "\uE785", () => Change("Changing the space", "spaceOpen", new { id, open = !open }, _ => Toast(open ? "Only you can add files now" : "Everyone in the space can add files now")));
        menu.Items.Add(new Separator());
        Add(mine ? "Delete space…" : "Leave space…", mine ? "\uE74D" : "\uF3B1", () => LeaveSpace());
        menu.IsOpen = true;
    }
    public async Task Invite(bool fresh = false)
    {
        if (SpaceHere is not JsonNode s) return;
        JsonNode? a = null;
        if (!await Main.Guarded(async () => a = await Engine.Ask("spaceLink", new { id = (string)s["id"]!, fresh }))) return;
        var link = (string)a!["link"]!;
        var field = new TextBox { Text = link, IsReadOnly = true };
        AutomationProperties.SetName(field, "Invite link");
        var again = false;
        var other = new Button { Content = "Make another link", ToolTip = "The one before goes on working" };
        var w = new Asking(Main, $"Invite people to “{s["title"]}”", (string)a["words"]!, "Copy link", field, other);
        other.Click += (_, _) => { again = true; w.Close(); };
        w.Loaded += (_, _) => w.Yes.Focus();
        var copy = await Ask(w);
        if (again) { await Invite(true); return; }
        if (!copy) return;
        try { Clipboard.SetText(link); Toast("Link copied"); }
        catch (System.Runtime.InteropServices.COMException) { Toast("Another app is using the clipboard. Try again."); }
    }
    public async Task SpacePeople()
    {
        if (SpaceHere is not JsonNode s) return;
        JsonArray? all = null;
        if (!await Main.Guarded(async () => all = (await Engine.Ask("spacePeople", new { id = (string)s["id"]! }))!.AsArray())) return;
        var list = new StackPanel();
        foreach (var p in all!)
        {
            var row = ChatLine(new JsonObject { ["title"] = (string)p!["name"]!, ["kind"] = "user", ["words"] = (bool)p["owner"]! ? "Owner" : "Can see every file" }, false);
            row.Margin = new Thickness(0, 6, 0, 6);
            list.Children.Add(row);
        }
        await Ask(new Asking(Main, $"People in “{s["title"]}”", "", "Close", new ScrollViewer { Content = list, MaxHeight = 360, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }, null, null));
    }
    public async Task LeaveSpace()
    {
        if (SpaceHere is not JsonNode s) return;
        var (id, title, mine) = ((string)s["id"]!, (string)s["title"]!, (bool)s["mine"]!);
        if (!await (mine
            ? Ask($"Delete “{title}”?", "The space and all its files are deleted for everyone in it. Files people copied to their own Nimbus stay there.", "Delete space")
            : Ask($"Leave “{title}”?", "You won't see its files any more. You can join again with an invite link.", "Leave space"))) return;
        await Change(mine ? "Deleting" : "Leaving", "spaceLeave", new { id, delete = mine }, _ =>
        {
            ForgetSpace(id);
            Toast(mine ? $"“{title}” deleted" : $"You left “{title}”");
        });
    }

    // ---- its files -------------------------------------------------------------------------------

    /// <summary>What can be done with these, in a space.</summary>
    private IEnumerable<(string Name, string Icon, Action Act)> SpaceActs(IReadOnlyList<Entry> all, List<FileEntry> files)
    {
        if (files.Count == 0 || files.Count != all.Count) yield break;
        if (files.Count > 1) yield return ("Save copies…", "\uE792", async () => await SaveCopies(files));
        yield return ("Copy to my files…", "\uE8C8", async () => await Take(files));
        if (files is [{ Mine: true }]) yield return ("Rename… (F2)", "\uE8AC", async () => await Rename(all));
        if (files.All(f => f.Mine)) yield return ("Move to…", "\uE8DE", async () => await Put(files, false));
        if (files.All(f => f.CanRemove)) yield return ("Delete… (Delete)", "\uE74D", async () => await RemoveShared(files));
    }
    public async Task RemoveShared(IReadOnlyList<FileEntry> files)
    {
        if (files.Count == 0 || files.Any(f => !f.CanRemove)) return;
        var others = files.Where(f => !f.Mine).ToList();
        var one = files.Count == 1;
        var about = one ? "It's removed from the space for everyone." : "They're removed from the space for everyone.";
        if (others.Count > 0) about += one ? $" {others[0].By} added it; as the space's owner you can remove it." : " Other people added some of them; as the space's owner you can remove them.";
        if (await Ask($"Delete {Of(files)}?", about, "Delete")) await Change("Deleting", "deleteForever", new { keys = Keys(files) }, _ => Toast($"{Of(files)} deleted"));
    }

    /// <summary>The person's own files, into one of the spaces.</summary>
    public async Task AddToSpace(IReadOnlyList<FileEntry> files)
    {
        List<JsonNode?>? all = null;
        if (!await Main.Guarded(async () => all = [.. (await Engine.Ask("spaces"))!.AsArray().Where(s => (bool)s!["add"]!)])) return;
        if (all!.Count == 0)
        {
            if (await Ask("No shared spaces yet", "A shared space is a folder you keep together with other people. Make one first, or join one with its invite link.", "Shared spaces")) Go(new("spaces"));
            return;
        }
        var list = new ListBox { MaxHeight = 320, Background = Brushes.Transparent, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
        AutomationProperties.SetName(list, "Shared spaces");
        foreach (var s in all)
        {
            var item = new ListBoxItem { Content = SpaceRow(s!, false), Tag = s };
            AutomationProperties.SetName(item, (string)s!["title"]!);
            list.Items.Add(item);
        }
        list.SelectedIndex = 0;
        var w = new Asking(Main, $"Add {Of(files)} to a space", "Everyone in the space can see it. Nothing is uploaded again.", "Add", list);
        list.MouseDoubleClick += (_, _) => { if (list.SelectedItem != null) w.Finish(); };
        w.Loaded += (_, _) => (list.ItemContainerGenerator.ContainerFromIndex(0) as ListBoxItem)?.Focus();
        if (!await Ask(w) || list.SelectedItem is not ListBoxItem { Tag: JsonNode to }) return;
        spacesRead.Remove((string)to["id"]!);
        await Change("Adding to the space", "copy", new { keys = Keys(files), folder = (string)to["path"]! }, a => Toast((string)a!["words"]!));
    }
}

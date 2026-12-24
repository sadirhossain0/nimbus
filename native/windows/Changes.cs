using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace Nimbus;

/// <summary>What's chosen in the list. The tiles and lines on screen look here.</summary>
public static class Chosen
{
    public static HashSet<string> Ids { get; private set; } = [];
    public static event Action? Changed;
    public static void Set(IEnumerable<string> ids)
    {
        Ids = [.. ids];
        Changed?.Invoke();
    }
}

/// <summary>A window that asks something. Answers whether the button with the action was pressed.</summary>
public sealed class Asking : Window
{
    public Button Yes { get; }

    public Asking(Window owner, string title, string about, string yes, UIElement? body = null, UIElement? extra = null, string? no = "Cancel", double wide = 380)
    {
        (Title, Owner, SizeToContent, ResizeMode, WindowStartupLocation, ShowInTaskbar) = (title, owner, SizeToContent.WidthAndHeight, ResizeMode.NoResize, WindowStartupLocation.CenterOwner, false);
        // One line under a letter would be its key.
        Yes = new Button { Content = yes.Replace("_", "__"), MinWidth = 90, IsDefault = true, Margin = new Thickness(0, 0, 8, 0) };
        Yes.SetResourceReference(StyleProperty, "AccentButtonStyle");
        Yes.Click += (_, _) => Finish();
        // Without a second button, Escape presses this one.
        Yes.IsCancel = no == null;
        var all = new StackPanel { Margin = new Thickness(24), Width = wide };
        all.Children.Add(new TextBlock { Text = title, FontSize = 20, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 12) });
        if (about != "") all.Children.Add(new TextBlock { Text = about, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 12) });
        if (body != null) all.Children.Add(body);
        var buttons = new DockPanel { Margin = new Thickness(0, 16, 0, 0), LastChildFill = false };
        var both = new StackPanel { Orientation = Orientation.Horizontal, Children = { Yes } };
        if (no != null) both.Children.Add(new Button { Content = no, MinWidth = 90, IsCancel = true });
        else Yes.Margin = new Thickness(0);
        DockPanel.SetDock(both, Dock.Right);
        buttons.Children.Add(both);
        if (extra != null) buttons.Children.Add(extra);
        all.Children.Add(buttons);
        Content = all;
    }

    /// <summary>As if the button with the action was pressed.</summary>
    public void Finish() { if (System.Windows.Interop.ComponentDispatcher.IsThreadModal) DialogResult = true; }

    public static TextBlock Label(string words) => new() { Text = words, Margin = new Thickness(0, 8, 0, 6) };
    /// <summary>A field with its name above it, for screen readers too.</summary>
    public static TextBox Field(Panel at, string name, string now = "")
    {
        var label = Label(name);
        var field = new TextBox { Text = now };
        System.Windows.Automation.AutomationProperties.SetLabeledBy(field, label);
        at.Children.Add(label);
        at.Children.Add(field);
        return field;
    }
}

/// <summary>Changing files: choosing them, what can be done with them, and the windows that ask first.</summary>
public partial class FilesPage
{
    /// <summary>During the walk through the screens, this answers instead of a person.</summary>
    public Func<Asking, Task<bool>>? Answer { get; set; }
    /// <summary>Where choosing a row of files with Shift starts.</summary>
    private string? anchor;
    private (string Call, object Fields)? undo;

    private bool Listing => filtered || Shown is not { Place.View: "home", Words: "" };
    private bool InTrash => place.View == "trash";
    private List<Entry> Picked => Listing ? [.. Entries.Where(e => Chosen.Ids.Contains(e.Id))] : [];
    private static List<FileEntry> FilesOf(IEnumerable<Entry> all) => [.. all.OfType<FileEntry>()];
    private static string Of(IReadOnlyList<FileEntry> files) => files.Count == 1 ? $"“{files[0].Name}”" : Nimbus.Words.Count(files.Count);
    private static string[] Keys(IEnumerable<FileEntry> files) => [.. files.Select(f => f.Id)];
    private string FolderName(string path)
    {
        var p = Place.In(path);
        return p.Space == null || path.Count(c => c == '/') > 1 ? path == "/" ? "My files" : path[(path.LastIndexOf('/') + 1)..] : (string?)spaces?.FirstOrDefault(s => (string)s!["id"]! == p.Space)?["title"] ?? (string?)space?["title"] ?? "Shared space";
    }

    // ---- choosing --------------------------------------------------------------------------------

    /// <summary>Like in File Explorer: alone, with Ctrl one more or less, with Shift everything between.</summary>
    public void Pick(Entry e, ModifierKeys held)
    {
        if (held.HasFlag(ModifierKeys.Shift) && anchor != null && Entries.ToList().FindIndex(x => x.Id == anchor) is >= 0 and var from)
        {
            var to = Entries.ToList().FindIndex(x => x.Id == e.Id);
            Pick(Entries.Skip(Math.Min(from, to)).Take(Math.Abs(from - to) + 1).Select(x => x.Id));
            return;
        }
        anchor = e.Id;
        if (held.HasFlag(ModifierKeys.Control)) Pick(Chosen.Ids.Contains(e.Id) ? Chosen.Ids.Where(i => i != e.Id) : Chosen.Ids.Append(e.Id));
        else Pick([e.Id]);
    }
    public void Pick(IEnumerable<string> ids)
    {
        Chosen.Set(ids);
        ShowPicked();
    }

    /// <summary>Moving with the arrow keys chooses, as in File Explorer. With Ctrl it only moves.</summary>
    private void OnCellFocus(object sender, KeyboardFocusChangedEventArgs e)
    {
        if (!Listing || Keyboard.Modifiers.HasFlag(ModifierKeys.Control) || ((Cell)sender).DataContext is not Entry x) return;
        if (new[] { Key.Left, Key.Right, Key.Up, Key.Down }.Any(Keyboard.IsKeyDown)) Pick(x, Keyboard.Modifiers);
    }
    private void OnEmptySpace(object sender, MouseButtonEventArgs e) { if (Chosen.Ids.Count > 0) Pick([]); }

    /// <summary>The bar with what can be done, while anything is chosen.</summary>
    private void ShowPicked()
    {
        var all = Picked;
        var files = FilesOf(all);
        PickedBar.Visibility = all.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (all.Count == 0) return;
        var folders = all.Count - files.Count;
        var words = new List<string>();
        if (folders > 0) words.Add(folders == 1 ? "1 folder" : $"{folders} folders");
        if (files.Count > 0) words.Add(Nimbus.Words.Count(files.Count));
        PickedWords.Text = string.Join(", ", words) + " chosen";
        PickedActs.Children.Clear();
        foreach (var (name, icon, act) in Acts(all).Append(("Choose nothing", "\uE711", () => Pick([]))))
        {
            var b = new Button { Content = icon, ToolTip = name, Style = (Style)Resources["IconButton"] };
            System.Windows.Automation.AutomationProperties.SetName(b, name);
            b.Click += (_, _) => act();
            PickedActs.Children.Add(b);
        }
    }

    /// <summary>What can be done with these: for the bar and the menu.</summary>
    private IEnumerable<(string Name, string Icon, Action Act)> Acts(IReadOnlyList<Entry> all)
    {
        var files = FilesOf(all);
        if (InTrash)
        {
            yield return ("Restore", "\uE7A7", async () => await Restore(files));
            yield return ("Delete for good…", "\uE74D", async () => await DeleteForever(files));
            yield break;
        }
        if (InSpace)
        {
            foreach (var a in SpaceActs(all, files)) yield return a;
            yield break;
        }
        if (InChat)
        {
            if (files.Count > 1) yield return ("Save copies…", "\uE792", async () => await SaveCopies(files));
            yield return ("Copy to Nimbus…", "\uE8C8", async () => await Take(files));
            yield break;
        }
        if (files.Count > 1) yield return ("Save copies…", "\uE792", async () => await SaveCopies(files));
        if (files.Count > 0)
        {
            var on = files.All(f => f.Favorite);
            yield return (on ? "Remove from favorites" : "Add to favorites", on ? "\uE735" : "\uE734", async () => await Favorite(files));
            yield return (files.Count == 1 ? "Tags and note…" : "Add tags…", "\uE8EC", async () => await EditTags(files));
            if (files.All(f => f.Complete))
            {
                var here = files.All(f => f.Offline);
                yield return (!here ? "Keep offline" : files.Count == 1 ? "Remove offline copy" : "Remove offline copies", here ? "\uE738" : "\uE896", async () => await KeepOffline(files));
            }
            if (!files[0].Vault)
            {
                yield return ("Move to…", "\uE8DE", async () => await Put(files, false));
                yield return ("Copy to…", "\uE8C8", async () => await Put(files, true));
                yield return ("Make a ZIP…", "\uF012", async () => await MakeZip(files));
                yield return ("Send to a chat…", "\uE724", async () => await Send(files));
                yield return ("Add to a space…", "\uE902", async () => await AddToSpace(files));
            }
        }
        if (place.View == "person" && files.Count > 0) yield return (PersonName == "" ? "This is someone else" : $"This isn't {PersonName}", "\uE711", async () => await NotPerson(files));
        if (all.Count == 1 || files.Count == all.Count) yield return ("Rename… (F2)", "\uE8AC", async () => await Rename(all));
        if (all is [FolderEntry folder])
        {
            yield return ("Upload link…", "\uE898", async () => await UploadLink(folder.Id, folder.Name));
            yield return ("Album link…", "\uE8B9", async () => await AlbumLink(folder.Id, folder.Name));
        }
        yield return (files is [{ Vault: true }, ..] ? "Delete for good… (Delete)" : "Move to trash (Delete)", "\uE74D", async () => await Trash(all));
    }

    // ---- changes ---------------------------------------------------------------------------------

    /// <summary>Asks the engine for a change, and shows what's there after it: also after a problem half-way.</summary>
    private async Task Change(string title, string call, object fields, Action<JsonNode?>? done = null)
    {
        await Run(title, async job =>
        {
            var request = System.Text.Json.JsonSerializer.SerializeToNode(fields)!.AsObject();
            request["op"] = job.Op;
            var a = await Engine.Ask(call, request);
            done?.Invoke(a);
        });
        await Changed();
    }

    public async Task Favorite(IReadOnlyList<FileEntry> files)
    {
        var on = files.Any(f => !f.Favorite);
        await Change("Changing favorites", "favorite", new { keys = Keys(files), on }, _ => Toast(on ? "Added to favorites" : "Removed from favorites"));
    }

    /// <summary>Copies on this computer, or none of them any more if they're all here.</summary>
    public async Task KeepOffline(IReadOnlyList<FileEntry> files)
    {
        if (files.All(f => f.Offline)) await Change("Removing offline copies", "dropOffline", new { keys = Keys(files) }, _ => Toast(files.Count == 1 ? "Offline copy removed" : "Offline copies removed"));
        else await Change("Saving for offline", "keepOffline", new { keys = Keys(files) }, _ => Toast(files.Count == 1 ? $"“{files[0].Name}” opens without internet now" : $"{Nimbus.Words.Count(files.Count)} open without internet now"));
    }

    public async Task Trash(IReadOnlyList<Entry> all)
    {
        foreach (var d in all.OfType<FolderEntry>())
        {
            if (!await Ask($"Delete “{d.Name}”?", "Everything in it goes to the trash.", "Delete") || !await Allowed("Delete folder")) continue;
            await Change("Moving to the trash", "deleteFolder", new { path = d.Id }, a =>
            {
                Moved(d.Id, null);
                Toast($"“{d.Name}” moved to the trash", ("restore", new { keys = a!["keys"], folders = a["folders"] }));
            });
        }
        var files = FilesOf(all);
        if (files.Count == 0) return;
        if (files[0].Vault) { await DeletePrivate(files); return; }
        if (Setting("confirmDelete") && !await Ask($"Move {Of(files)} to the trash?", "You can put it back from the trash.", "Move to trash")) return;
        if (!await Allowed($"Delete {Nimbus.Words.Count(files.Count)}")) return;
        await Change("Moving to the trash", "trash", new { keys = Keys(files) }, _ => Toast($"{Of(files)} moved to the trash", ("restore", new { keys = Keys(files) })));
    }

    public Task Restore(IReadOnlyList<FileEntry> files) => Change("Restoring", "restore", new { keys = Keys(files) }, _ => Toast($"{Of(files)} restored"));

    /// <summary>Without files, everything in the trash.</summary>
    private async Task DeleteForever(IReadOnlyList<FileEntry>? files)
    {
        if (!await Ask(files == null ? "Empty the trash?" : $"Delete {Of(files)} for good?", "This deletes from Telegram and can't be undone.", files == null ? "Empty trash" : "Delete for good") || !await Allowed(files == null ? "Empty trash" : "Delete forever")) return;
        await Change("Deleting", "deleteForever", files == null ? new { } : new { keys = Keys(files) }, _ => Toast("Deleted for good"));
    }

    /// <summary>A folder has another name, or is gone: so do the places that were in it.</summary>
    private void Moved(string from, string? to)
    {
        bool In(Place p) => p.Folder == from || p.Folder.StartsWith(from + "/");
        var was = before.Reverse().Where(p => to != null || !In(p)).Select(p => In(p) ? p with { Folder = to + p.Folder[from.Length..] } : p).ToList();
        before.Clear();
        foreach (var p in was) before.Push(p);
        if (In(place))
        {
            var up = from[..Math.Max(0, from.LastIndexOf('/'))];
            place = to != null ? place with { Folder = to + place.Folder[from.Length..] } : Place.In(up);
        }
        Update();
    }

    // ---- windows that ask ------------------------------------------------------------------------

    public async Task<bool> Ask(Asking w)
    {
        if (!Main.Walking) return w.ShowDialog() == true;
        w.Show();
        var yes = await Answer!(w);
        w.Close();
        return yes;
    }
    private Task<bool> Ask(string title, string about, string yes) => Ask(new Asking(Main, title, about, yes));

    /// <summary>Asks for one name. The ending of a file's name isn't selected, so typing keeps it.</summary>
    private async Task<string?> AskName(string title, string yes, string now = "", bool file = false)
    {
        var body = new StackPanel();
        var field = Asking.Field(body, "Name", now);
        var w = new Asking(Main, title, "", yes, body);
        void Check() => w.Yes.IsEnabled = field.Text.Trim() is not "" and var t && t != now;
        field.TextChanged += (_, _) => Check();
        Check();
        var dot = file ? now.LastIndexOf('.') : 0;
        w.Loaded += (_, _) => { field.Focus(); field.Select(0, dot > 0 ? dot : now.Length); };
        return await Ask(w) ? field.Text.Trim() : null;
    }

    public async Task NewFolder()
    {
        if (await AskName("New folder", "Create") is string name)
            await Change("Making a folder", "newFolder", new { folder = place.Folder, name }, _ => Toast($"“{name}” made"));
    }

    public async Task Rename(IReadOnlyList<Entry> all)
    {
        if (all is [FolderEntry d])
        {
            if (await AskName("Rename folder", "Rename", d.Name) is string name && await Allowed("Rename folder"))
                await Change("Renaming", "renameFolder", new { path = d.Id, name }, a => Moved(d.Id, (string)a!["path"]!));
        }
        else if (all is [FileEntry f])
        {
            if (await AskName("Rename", "Rename", f.Name, true) is string name && await Allowed("Rename file")) await Change("Renaming", "rename", new { key = f.Id, name });
        }
        else if (all.Count > 1 && all.All(e => e is FileEntry)) await RenameMany(FilesOf(all));
    }

    private async Task RenameMany(List<FileEntry> files)
    {
        var body = new StackPanel();
        var kind = new ComboBox { ItemsSource = new[] { "Name and number", "Replace text", "Add before the name", "Add after the name" }, SelectedIndex = 0, HorizontalAlignment = HorizontalAlignment.Stretch };
        System.Windows.Automation.AutomationProperties.SetName(kind, "How to rename");
        body.Children.Add(kind);
        var first = Asking.Field(body, "Name");
        var name = (TextBlock)body.Children[^2];
        var second = Asking.Field(body, "Start at", "1");
        var other = (TextBlock)body.Children[^2];
        var plan = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 14, 0, 0) };
        body.Children.Add(plan);
        var w = new Asking(Main, $"Rename {Nimbus.Words.Count(files.Count)}", "", "Rename", body);
        object How() => kind.SelectedIndex switch
        {
            0 => new { mode = "number", text = first.Text, start = uint.TryParse(second.Text, out var n) ? n : 1 },
            1 => new { mode = "replace", find = first.Text, with = second.Text },
            var i => new { mode = "add", text = first.Text, before = i == 2 },
        };
        var turn = 0;
        async void Preview()
        {
            var mine = ++turn;
            name.Text = kind.SelectedIndex switch { 0 => "Name", 1 => "Find", _ => "Text to add" };
            other.Text = kind.SelectedIndex == 0 ? "Start at" : "Replace with";
            other.Visibility = second.Visibility = kind.SelectedIndex < 2 ? Visibility.Visible : Visibility.Collapsed;
            JsonNode? a;
            try { a = await Engine.Ask("renameMany", new { keys = Keys(files), how = How() }); }
            catch (Problem p) { (plan.Text, w.Yes.IsEnabled) = (p.Message, false); return; }
            if (mine != turn) return;
            var names = a!["names"]!.AsArray();
            var problem = (string?)a["problem"];
            plan.Text = problem ?? string.Join("\n", names.Take(4).Select(n => $"{n!["from"]}  →  {n["to"]}")) + (names.Count > 4 ? $"\nand {names.Count - 4} more" : "");
            w.Yes.IsEnabled = problem == null && (int)a["changes"]! > 0;
        }
        kind.SelectionChanged += (_, _) => { second.Text = kind.SelectedIndex == 0 ? "1" : ""; Preview(); };
        first.TextChanged += (_, _) => Preview();
        second.TextChanged += (_, _) => Preview();
        w.Loaded += (_, _) => first.Focus();
        Preview();
        if (await Ask(w) && await Allowed("Rename files")) await Change("Renaming", "renameMany", new { keys = Keys(files), how = How(), go = true }, _ => Toast($"{Nimbus.Words.Count(files.Count)} renamed"));
    }

    public async Task EditTags(IReadOnlyList<FileEntry> files)
    {
        var one = files.Count == 1;
        var body = new StackPanel();
        var tags = Asking.Field(body, "Tags, with a space between", one ? string.Join(" ", files[0].Tags) : "");
        // Ones used before: a click adds them.
        var row = new WrapPanel { Margin = new Thickness(0, 8, 0, 0) };
        foreach (var t in known.Where(t => !one || !files[0].Tags.Contains(t)).Take(12))
        {
            var b = new Button { Content = new TextBlock { Text = "#" + t }, FontSize = 12, Padding = new Thickness(8, 3, 8, 4), Margin = new Thickness(0, 0, 6, 6) };
            b.Click += (_, _) =>
            {
                tags.Text = (tags.Text.TrimEnd() + " " + t).TrimStart() + " ";
                tags.CaretIndex = tags.Text.Length;
                b.IsEnabled = false;
            };
            row.Children.Add(b);
        }
        if (row.Children.Count > 0) body.Children.Add(row);
        TextBox? note = null;
        if (one)
        {
            note = Asking.Field(body, "Note", files[0].Note);
            (note.AcceptsReturn, note.TextWrapping, note.Height, note.VerticalScrollBarVisibility) = (true, TextWrapping.Wrap, 90, ScrollBarVisibility.Auto);
        }
        var w = new Asking(Main, one ? "Tags and note" : $"Add tags to {Nimbus.Words.Count(files.Count)}", "", "Save", body);
        w.Loaded += (_, _) => { tags.Focus(); tags.CaretIndex = tags.Text.Length; };
        if (!await Ask(w)) return;
        var list = tags.Text.Split([' ', ','], StringSplitOptions.RemoveEmptyEntries).Select(t => t.TrimStart('#')).Where(t => t != "").ToArray();
        await Change("Saving", "tag", new { keys = Keys(files), tags = list, note = note?.Text });
    }

    public async Task Put(IReadOnlyList<FileEntry> files, bool copy)
    {
        var from = files.Select(f => f.Folder).Distinct().Count() == 1 ? files[0].Folder : null;
        // From different folders of a shared space: that space's are shown all the same.
        var (here, also) = from == null && files[0].Folder.StartsWith("/space:") ? (string.Join("/", files[0].Folder.Split('/').Take(2)), true) : (from, copy);
        if (await PickFolder($"{(copy ? "Copy" : "Move")} {Of(files)} to…", copy ? "Copy" : "Move", here, also) is not string to) return;
        await Change(copy ? "Copying" : "Moving", copy ? "copy" : "move", new { keys = Keys(files), folder = to }, _ => Toast($"{Of(files)} {(copy ? "copied" : "moved")} to {FolderName(to)}"));
    }

    /// <summary>Every folder, each a little further in than the one it's in. New ones go in <paramref name="from"/> at first, which can only be picked with <paramref name="also"/>.</summary>
    public async Task<string?> PickFolder(string title, string yes, string? from, bool also)
    {
        string[]? all = null;
        // In a shared space, that one's.
        var shared = from?.StartsWith("/space:") == true ? from : null;
        bool Top(string p) => shared == null ? p == "/" : p.Count(c => c == '/') == 1;
        if (!await Main.Guarded(async () => all = [.. (await Engine.Ask("folders", new { space = shared }))!.AsArray().Select(p => (string)p!)])) return null;
        var list = new ListBox { Height = 300, Background = System.Windows.Media.Brushes.Transparent };
        System.Windows.Automation.AutomationProperties.SetName(list, "Folders");
        foreach (var p in all!)
        {
            var line = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(Top(p) ? 0 : (p.Count(c => c == '/') - (shared == null ? 0 : 1)) * 18, 0, 0, 0) };
            line.Children.Add(new TextBlock { Text = Top(p) ? "\uE80F" : "\uE8B7", FontFamily = (System.Windows.Media.FontFamily)Resources["Icons"], FontSize = 16, Margin = new Thickness(0, 0, 10, 0), VerticalAlignment = VerticalAlignment.Center });
            line.Children.Add(new TextBlock { Text = FolderName(p) });
            var item = new ListBoxItem { Content = line, Tag = p, IsEnabled = also || p != from };
            System.Windows.Automation.AutomationProperties.SetName(item, FolderName(p));
            list.Items.Add(item);
        }
        string? made = null;
        var add = new Button { Content = "New folder" };
        var w = new Asking(Main, title, "", yes, list, add);
        w.Yes.IsEnabled = false;
        list.SelectionChanged += (_, _) => w.Yes.IsEnabled = list.SelectedItem != null;
        list.MouseDoubleClick += (_, _) => { if (list.SelectedItem != null) w.DialogResult = true; };
        add.Click += async (_, _) =>
        {
            var inside = (string?)(list.SelectedItem as ListBoxItem)?.Tag ?? from ?? "/";
            if (await AskName($"New folder in {FolderName(inside)}", "Create") is not string name) return;
            if (await Main.Guarded(async () => made = (string)(await Engine.Ask("newFolder", new { folder = inside, name }))!["path"]!)) w.DialogResult = true;
        };
        w.Loaded += (_, _) => list.Focus();
        return await Ask(w) ? made ?? (string)((ListBoxItem)list.SelectedItem).Tag : null;
    }

    // ---- buttons ---------------------------------------------------------------------------------

    private async void OnNewFolder(object sender, RoutedEventArgs e) => await NewFolder();
    private async void OnEmptyTrash(object sender, RoutedEventArgs e) => await DeleteForever(null);
    private async void OnUndo(object sender, RoutedEventArgs e)
    {
        Said.Visibility = Visibility.Collapsed;
        if (undo is not var (call, fields)) return;
        undo = null;
        await Change("Restoring", call, fields);
    }
}

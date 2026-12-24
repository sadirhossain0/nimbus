using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>Telegram chats: the list of them, what's in one, copying files into Nimbus, and sending files to a chat.</summary>
public partial class FilesPage
{
    private static readonly (string Id, string Words)[] ChatKinds = [("all", "All"), ("video", "Videos"), ("photo", "Photos"), ("file", "Files"), ("music", "Music")];
    private JsonArray chats = [];
    private int chatKind;
    private long? chatTopic;
    private bool wantsMore, loadingMore;
    /// <summary>The chat on screen as the engine listed it, and what was asked for.</summary>
    private (string Asked, JsonNode List)? chatNow;
    private string copiesSeen = "";
    private DispatcherTimer? chatClock;

    private bool InChat => place.View == "chat";
    private bool WithChats => place.View is "chat" or "chats";
    public JsonNode? Chat(string title) => chats.FirstOrDefault(c => (string)c!["title"]! == title);
    private string ChatName(string id) => (string?)chats.FirstOrDefault(c => (string)c!["id"]! == id)?["title"] ?? "Telegram chat";

    private void ConnectChats()
    {
        chatClock = new DispatcherTimer(TimeSpan.FromMilliseconds(700), DispatcherPriority.Background, async (_, _) => { if (IsVisible && loaded && WithChats) await FollowCopies(); }, Dispatcher);
        // More of a chat comes when the end of what's there is near.
        Rows.AddHandler(ScrollViewer.ScrollChangedEvent, new ScrollChangedEventHandler(async (_, e) =>
        {
            if (InChat && e.VerticalChange > 0 && e.ExtentHeight > 0 && e.VerticalOffset + e.ViewportHeight > e.ExtentHeight - 240) await MoreOfChat();
        }));
    }
    private void ForgetChats()
    {
        (chats, chatNow, copiesSeen, chatKind, chatTopic) = ([], null, "", 0, null);
        LeaveChats();
        ChatCopies.Children.Clear();
    }
    private void LeaveChats()
    {
        ChatsPlace.Content = null;
        ChatBar.Visibility = ChatCopies.Visibility = Visibility.Collapsed;
    }

    /// <summary>An engine that lists chats, or the files of one, instead of the library.</summary>
    private async Task ListChats(JsonNode over, Place at, string words, bool top, int mine)
    {
        Map.Leave();
        LeavePeople();
        ShowSide(over);
        ShowChips(null);
        TrashNote.Visibility = Visibility.Collapsed;
        ChatCopies.Visibility = ChatCopies.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (at.View == "chats")
        {
            ChatBar.Visibility = Note.Visibility = Visibility.Collapsed;
            (Entries, filtered) = ([], false);
            Pick([]);
            if (chats.Count > 0) DrawChats(words); else Say("", "Loading your chats…", "");
            if (chats.Count == 0 || top && words == "")
            {
                try { chats = (await Engine.Ask("chats"))!.AsArray(); }
                catch (Problem) when (mine == turn && chats.Count == 0) { Say("\uE774", "Your chats couldn't be loaded", "", again: true); throw; }
                if (mine != turn) return;
                DrawChats(words);
            }
            Shown = (at, words);
            Lay(true);
            return;
        }
        ChatsPlace.Content = null;
        var asked = $"{at.Folder} {chatKind} {chatTopic} {words}";
        var more = wantsMore && chatNow?.Asked == asked;
        wantsMore = false;
        JsonNode list;
        if (!more && !top && chatNow is var (was, known) && was == asked) list = known;
        else
        {
            if (!more)
            {
                (Entries, Shown, filtered) = ([], (at, "…"), false);
                Pick([]);
                Lay(true);
                Say("", "Loading…", "");
            }
            try { list = (await Engine.Ask("chatFiles", new { chat = at.Folder, kind = ChatKinds[chatKind].Id, query = words, topic = chatTopic, more }))!; }
            catch (Problem) when (mine == turn && !more) { Say("\uE774", "This chat couldn't be loaded", "", again: true); throw; }
            if (mine != turn) return;
        }
        chatNow = (asked, list);
        var entries = list["files"]!.AsArray().Select(f => (Entry)FileEntry.From(f!)).ToList();
        (Entries, Shown, filtered) = (entries, (at, words), false);
        PageTitle.Text = (string)list["title"]!;
        DrawChatBar(list);
        Pick(top ? [] : Chosen.Ids.Intersect(entries.Select(e => e.Id)).ToList());
        if (entries.Count > 0) Note.Visibility = Visibility.Collapsed;
        else if (words != "") Say("\uE721", "Nothing found", $"No file in this chat fits “{words}”.");
        else Say("\uE8F2", "Nothing here yet", "There are no files of this kind in this chat.");
        Lay(top);
    }

    private async Task MoreOfChat()
    {
        if (!InChat || loadingMore || chatNow is not var (_, list) || (bool?)list["more"] != true) return;
        (loadingMore, wantsMore) = (true, true);
        await List(false);
        loadingMore = false;
    }

    // ---- the list of chats -----------------------------------------------------------------------

    private static readonly string[] Faces = ["#e17076", "#7bc862", "#65aadd", "#a695e7", "#ee7aae", "#6ec9cb", "#f0a35b"];
    private FrameworkElement ChatLine(JsonNode c, bool goes)
    {
        var title = (string)c["title"]!;
        var saved = (string)c["kind"]! == "saved";
        var first = string.Concat(title.Split(' ', StringSplitOptions.RemoveEmptyEntries).Take(2).Select(w => System.Globalization.StringInfo.GetNextTextElement(w))).ToUpperInvariant();
        var face = new Border
        {
            Width = 36, Height = 36, CornerRadius = new CornerRadius(18), Margin = new Thickness(0, 0, 12, 0), Background = Painted(Faces[title.Sum(x => x) % Faces.Length]),
            Child = new TextBlock { Text = saved ? "\uE734" : first, Foreground = Brushes.White, FontSize = 14, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
        };
        if (saved) ((TextBlock)face.Child).FontFamily = (FontFamily)Resources["Icons"];
        var words = new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center,
            Children = { new TextBlock { Text = title, TextTrimming = TextTrimming.CharacterEllipsis }, new TextBlock { Text = (string)c["words"]!, FontSize = 12, Opacity = 0.7 } },
        };
        var d = new DockPanel { Children = { face } };
        if (goes)
        {
            var more = new TextBlock { Text = "\uE76C", FontFamily = (FontFamily)Resources["Icons"], FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center };
            DockPanel.SetDock(more, Dock.Right);
            d.Children.Add(more);
        }
        d.Children.Add(words);
        return d;
    }
    private static bool FitsChat(JsonNode c, string words) => ((string)c["title"]!).Contains(words, StringComparison.CurrentCultureIgnoreCase);

    private void DrawChats(string words)
    {
        var all = chats.Where(c => (string)c!["kind"]! != "saved" && FitsChat(c!, words)).ToList();
        if (all.Count == 0)
        {
            ChatsPlace.Content = null;
            if (words == "") Say("\uE8F2", "No chats", "This Telegram account has no groups, channels or chats yet.");
            else Say("\uE721", "Nothing found", $"No chat is called “{words}”.");
            return;
        }
        Note.Visibility = Visibility.Collapsed;
        var page = new StackPanel { Margin = new Thickness(24, 4, 24, 28), MaxWidth = 760 };
        foreach (var (title, people) in new[] { ("Groups and channels", false), ("People and bots", true) })
        {
            var some = all.Where(c => (string)c!["kind"]! is "user" or "bot" == people).ToList();
            if (some.Count == 0) continue;
            page.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, page.Children.Count == 0 ? 8 : 22, 0, 8) });
            foreach (var c in some)
            {
                var b = new Button { Content = ChatLine(c!, true), Padding = new Thickness(14, 9, 14, 9), Margin = new Thickness(0, 0, 0, 4), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
                AutomationProperties.SetName(b, $"{c!["title"]}, {c["words"]}");
                var id = (string)c["id"]!;
                b.Click += (_, _) => OpenChat(id);
                page.Children.Add(b);
            }
        }
        var at = (ChatsPlace.Content as ScrollViewer)?.VerticalOffset ?? 0;
        var scroll = new ScrollViewer { Content = page, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        ChatsPlace.Content = scroll;
        scroll.ScrollToVerticalOffset(at);
    }
    public void OpenChat(string id)
    {
        (chatKind, chatTopic, chatNow) = (0, null, null);
        Go(new("chat", id));
    }

    // ---- over a chat's files ---------------------------------------------------------------------

    private void DrawChatBar(JsonNode list)
    {
        ChatBar.Children.Clear();
        ChatBar.Visibility = Visibility.Visible;
        var take = new Button { Content = "Copy all to Nimbus…", Margin = new Thickness(8, 0, 0, 0), IsEnabled = Entries.Count > 0 };
        take.Click += async (_, _) => await TakeAll();
        DockPanel.SetDock(take, Dock.Right);
        ChatBar.Children.Add(take);
        if ((bool)list["more"]!)
        {
            var more = new Button { Content = "Load more", Background = Brushes.Transparent, BorderBrush = Brushes.Transparent };
            more.Click += async (_, _) => await MoreOfChat();
            DockPanel.SetDock(more, Dock.Right);
            ChatBar.Children.Add(more);
        }
        if ((string?)list["count"] is string n)
        {
            var count = new TextBlock { Text = n, FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 4, 0) };
            DockPanel.SetDock(count, Dock.Right);
            ChatBar.Children.Add(count);
        }
        var left = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left };
        for (var i = 0; i < ChatKinds.Length; i++)
        {
            var kind = i;
            var b = new ToggleButton { Content = ChatKinds[i].Words, IsChecked = i == chatKind, Padding = new Thickness(11, 5, 11, 6), Margin = new Thickness(0, 0, 4, 0) };
            b.Click += async (_, _) => await ShowKind(kind, chatTopic);
            left.Children.Add(b);
        }
        if (list["topics"]!.AsArray() is { Count: > 0 } topics)
        {
            var pick = new ComboBox { ItemsSource = topics.Select(t => (string)t!["title"]!).Prepend("All topics").ToList(), Margin = new Thickness(6, 0, 0, 0), MaxWidth = 180 };
            AutomationProperties.SetName(pick, "Topic");
            pick.SelectedIndex = topics.ToList().FindIndex(t => (long)t!["id"]! == chatTopic) + 1;
            pick.SelectionChanged += async (_, _) => await ShowKind(chatKind, pick.SelectedIndex < 1 ? null : (long)topics[pick.SelectedIndex - 1]!["id"]!);
            left.Children.Add(pick);
        }
        ChatBar.Children.Add(left);
    }
    public async Task ShowKind(int kind, long? topic)
    {
        (chatKind, chatTopic) = (kind, topic);
        await List(true);
    }

    // ---- into Nimbus -----------------------------------------------------------------------------

    public async Task Take(IReadOnlyList<FileEntry> files)
    {
        if (await PickFolder($"Copy {Of(files)} to…", "Copy", "/", true) is not string to) return;
        await Change("Copying to Nimbus", "chatTake", new { keys = Keys(files), folder = to }, a => Toast((string)a!["words"]!));
    }
    /// <summary>Several, into a folder on this computer.</summary>
    public async Task SaveCopies(IReadOnlyList<FileEntry> files)
    {
        if (files.Count == 1) { await SaveCopy(files[0]); return; }
        var d = new Microsoft.Win32.OpenFolderDialog { Title = "Save copies in", InitialDirectory = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads") };
        if (d.ShowDialog(Main) == true) await SaveCopies(files, d.FolderName);
    }
    public Task SaveCopies(IReadOnlyList<FileEntry> files, string folder) =>
        Run($"Saving {Of(files)}", async job =>
        {
            await Engine.Ask("downloadAll", new { keys = Keys(files), folder, op = job.Op });
            Toast($"{Nimbus.Words.Count(files.Count)} saved");
        });

    public async Task TakeAll()
    {
        if (!InChat || chatNow is not var (_, list)) return;
        var (chat, words, kind, topic) = (place.Folder, Words, ChatKinds[chatKind].Id, chatTopic);
        var body = new StackPanel();
        var into = Asking.Field(body, "Folder", ((string)list["into"]!).TrimStart('/'));
        var pick = new Button { Content = "Choose a folder…", Margin = new Thickness(0, 8, 0, 0) };
        pick.Click += async (_, _) =>
        {
            var name = into.Text.Split('/')[^1];
            if (await PickFolder("Copy into…", "Choose", "/", true) is string p) into.Text = $"{p}/{name}".TrimStart('/');
        };
        body.Children.Add(pick);
        var n = list["topics"]!.AsArray().Count;
        var each = new CheckBox { Content = $"Each topic in its own folder ({n} topics)", IsChecked = true, Margin = new Thickness(0, 12, 0, 0) };
        if (n > 1 && topic == null) body.Children.Add(each); else each.IsChecked = false;
        var w = new Asking(Main, $"Copy {list["what"]} to Nimbus?", "Telegram copies them itself, so nothing is downloaded or uploaded. It goes on by itself, also after the app was closed.", "Copy", body);
        if (!await Ask(w)) return;
        await Main.Guarded(async () =>
        {
            await Engine.Ask("chatTakeAll", new { chat, kind, query = words, topic, folder = into.Text, perTopic = each.IsChecked == true });
            await FollowCopies();
        });
    }

    /// <summary>How copying whole chats is going, with buttons to stop it.</summary>
    private async Task FollowCopies()
    {
        JsonNode a;
        try { a = (await Engine.Ask("chatCopies"))!["list"]!; } catch (Problem) { return; }
        ChatCopies.Visibility = WithChats && a.AsArray().Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        var now = a.ToJsonString();
        if (now == copiesSeen) return;
        copiesSeen = now;
        ChatCopies.Children.Clear();
        foreach (var j in a.AsArray())
        {
            var (id, state) = ((string)j!["id"]!, (string)j["state"]!);
            var row = new DockPanel { Margin = new Thickness(14, 8, 6, 8) };
            void Act(string name, string sign, string to)
            {
                var b = new Button { Content = sign, ToolTip = name, Style = (Style)Resources["IconButton"] };
                AutomationProperties.SetName(b, name);
                b.Click += async (_, _) => { await Main.Guarded(() => Engine.Ask("chatCopySet", new { id, to })); await FollowCopies(); };
                DockPanel.SetDock(b, Dock.Right);
                row.Children.Add(b);
            }
            var over = state is "done" or "error";
            Act(over ? "Close" : "Stop. What was copied stays", "\uE711", "stop");
            if (state is "running" or "waiting") Act("Pause", "\uE769", "pause");
            else if (state == "paused") Act("Go on", "\uE768", "go");
            else if (state == "error") Act("Try again", "\uE72C", "go");
            var texts = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { new TextBlock { Text = (string)j["title"]!, TextTrimming = TextTrimming.CharacterEllipsis } } };
            if (!over && (double?)j["part"] is double part)
            {
                var bar = new ProgressBar { Maximum = 1, Value = part, Margin = new Thickness(0, 6, 0, 2) };
                AutomationProperties.SetName(bar, (string)j["title"]!);
                texts.Children.Add(bar);
            }
            var about = new TextBlock { Text = (string)j["about"]!, FontSize = 12, Opacity = state == "error" ? 1 : 0.7, TextWrapping = TextWrapping.Wrap };
            if (state == "error") about.SetResourceReference(ForegroundProperty, "SystemFillColorCriticalBrush");
            texts.Children.Add(about);
            row.Children.Add(texts);
            var card = new Border { Child = row, CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 4) };
            card.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
            card.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
            ChatCopies.Children.Add(card);
        }
    }

    // ---- to a chat -------------------------------------------------------------------------------

    /// <summary>Which chat. The button sends it there.</summary>
    public async Task Send(IReadOnlyList<FileEntry> files)
    {
        JsonNode? what = null;
        JsonArray? all = null;
        if (!await Main.Guarded(async () =>
        {
            what = await Engine.Ask("chatSend", new { keys = Keys(files) });
            all = (await Engine.Ask("chats"))!.AsArray();
        })) return;
        var posting = all!.Where(c => (bool)c!["post"]!).ToList();
        var body = new StackPanel();
        var find = Asking.Field(body, "Find a chat");
        var list = new ListBox { Height = 300, Margin = new Thickness(0, 10, 0, 0), Background = Brushes.Transparent, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
        AutomationProperties.SetName(list, "Chats");
        body.Children.Add(list);
        var w = new Asking(Main, $"Send {what!["what"]} to a chat", $"It arrives as your own message, straight from Telegram: nothing is uploaded again. {what["note"]}".Trim(), "Send", body);
        void Fill()
        {
            list.Items.Clear();
            foreach (var c in posting.Where(c => FitsChat(c!, find.Text.Trim())))
            {
                var item = new ListBoxItem { Content = ChatLine(c!, false), Tag = c };
                AutomationProperties.SetName(item, (string)c!["title"]!);
                list.Items.Add(item);
            }
            if (find.Text.Trim() != "" && list.Items.Count > 0) list.SelectedIndex = 0;
        }
        list.SelectionChanged += (_, _) => w.Yes.IsEnabled = list.SelectedItem != null;
        list.MouseDoubleClick += (_, _) => { if (list.SelectedItem != null) w.Finish(); };
        find.TextChanged += (_, _) => Fill();
        find.PreviewKeyDown += (_, e) =>
        {
            if (e.Key is not (Key.Down or Key.Up) || list.Items.Count == 0) return;
            list.SelectedIndex = Math.Clamp(list.SelectedIndex + (e.Key == Key.Down ? 1 : -1), 0, list.Items.Count - 1);
            list.ScrollIntoView(list.SelectedItem);
            e.Handled = true;
        };
        w.Loaded += (_, _) => find.Focus();
        Fill();
        w.Yes.IsEnabled = false;
        if (!await Ask(w) || list.SelectedItem is not ListBoxItem { Tag: JsonNode to }) return;
        await Change("Sending", "chatSend", new { keys = Keys(files), chat = (string)to["id"]! }, a => Toast((string)a!["words"]!));
    }
}

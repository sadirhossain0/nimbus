using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>Upload links (people send files to a folder), album links (people look at a folder), and the bots behind the first.</summary>
public partial class FilesPage
{
    private const string PublicWarning = "Anyone who gets the link, or finds it, can see these photos in a web browser without Telegram. The link may be forwarded or picked up by search engines. Videos keep their file names and any location stored in them.";
    private static readonly (int Days, string Words)[] LinkLengths = [(0, "Until I turn it off"), (1, "1 day"), (7, "7 days"), (30, "30 days")];

    private static TextBlock Worded(string words, double above = 0, bool small = false) => new() { Text = words, TextWrapping = TextWrapping.Wrap, FontSize = small ? 12 : 14, Opacity = small ? 0.75 : 1, Margin = new Thickness(0, above, 0, 0) };
    private static Border Warning(string words)
    {
        var b = new Border { Child = new TextBlock { Text = words, TextWrapping = TextWrapping.Wrap, FontSize = 12 }, Padding = new Thickness(12, 9, 12, 9), CornerRadius = new CornerRadius(6), Margin = new Thickness(0, 12, 0, 0) };
        b.SetResourceReference(Border.BackgroundProperty, "SystemFillColorCautionBackgroundBrush");
        return b;
    }
    private static async void CopyWords(Button b, string words)
    {
        try { Clipboard.SetText(words); } catch (System.Runtime.InteropServices.COMException) { return; }
        var was = b.Content;
        if (was is "Copied" or "\uE73E") return;
        b.Content = was is "\uE8C8" ? "\uE73E" : "Copied";
        await Task.Delay(1500);
        b.Content = was;
    }
    /// <summary>The link in a field, with a button to copy it.</summary>
    private static void LinkField(Panel at, string url)
    {
        var field = Asking.Field(at, "Link", url);
        field.IsReadOnly = true;
        field.GotKeyboardFocus += (_, _) => field.SelectAll();
        var copy = new Button { Content = "Copy", MinWidth = 90, Margin = new Thickness(0, 8, 0, 0) };
        copy.Click += (_, _) => CopyWords(copy, url);
        at.Children.Add(copy);
    }

    // ---- upload link of one folder -----------------------------------------------------------------

    public async Task UploadLink(string folder, string name)
    {
        JsonNode? all = null;
        if (!await Main.Guarded(async () => all = await Engine.Ask("uploadLinks"))) return;
        var title = $"Upload link for “{name}”";
        if (all!["bot"] == null)
        {
            if (await Ask(new Asking(Main, title, "People send files to your own Telegram bot, and they land in this folder. Connect the bot first: it takes a minute.", "Set up"))) await ShowSharing();
            return;
        }
        var bot = $"@{all["bot"]!["username"]}";
        void Before(Panel body, string? made)
        {
            var some = all["links"]!.AsArray().Where(l => (bool)l!["works"]! && (string)l["folder"]! == folder && (string)l["code"]! != made).ToList();
            if (some.Count == 0) return;
            body.Children.Add(new TextBlock { Text = "Links already made for this folder", FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 20, 0, 4) });
            foreach (var l in some)
            {
                var url = (string)l!["url"]!;
                var copy = new Button { Content = "Copy" };
                AutomationProperties.SetName(copy, $"Copy link for {l["label"]}");
                copy.Click += (_, _) => CopyWords(copy, url);
                DockPanel.SetDock(copy, Dock.Right);
                body.Children.Add(new DockPanel { Margin = new Thickness(0, 4, 0, 0), Children = { copy, new TextBlock { Text = $"{l["label"]} · {l["ends"]}", VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis } } });
            }
        }
        var ask = new StackPanel();
        var called = Asking.Field(ask, "Name people see", name);
        called.MaxLength = 60;
        ask.Children.Add(Asking.Label("Link works for"));
        var days = new ComboBox { ItemsSource = LinkLengths.Select(l => l.Words).ToList(), SelectedIndex = 2, HorizontalAlignment = HorizontalAlignment.Stretch };
        AutomationProperties.SetName(days, "Link works for");
        ask.Children.Add(days);
        Before(ask, null);
        if (!await Ask(new Asking(Main, title, $"Anyone with the link can send files into this folder through {bot}. They can't see what's already here.", "Make link", ask))) return;
        JsonNode? link = null;
        await Run("Making the link", async _ => link = await Engine.Ask("uploadLinkMake", new { folder, name = called.Text, days = LinkLengths[days.SelectedIndex].Days }));
        if (link == null) return;
        var body = new StackPanel();
        LinkField(body, (string)link["url"]!);
        body.Children.Add(Worded($"{link["ends"]}. Turn it off or delete it any time in Settings, Links and bots.", 12, true));
        Before(body, (string)link["code"]!);
        await Ask(new Asking(Main, title, $"Send this link to the people who should add files. They open it in Telegram and send their photos, videos or files to {bot}.", "Done", body, no: null, wide: 420));
    }

    // ---- album link of one folder --------------------------------------------------------------------

    public async Task AlbumLink(string folder, string name)
    {
        while (true)
        {
            JsonNode? a = null;
            if (!await Main.Guarded(async () => a = await Engine.Ask("albumOf", new { folder }))) return;
            var title = $"Album link for “{name}”";
            var count = (int)a!["count"]!;
            if (a["album"] is not JsonNode album)
            {
                if (count == 0) { await Ask(new Asking(Main, title, "There are no photos or videos directly in this folder.", "Done", no: null)); return; }
                var ask = new StackPanel();
                var called = Asking.Field(ask, "Album name", (string)a["name"]!);
                called.MaxLength = 100;
                RadioButton Way(string words, string about, bool on) => new()
                {
                    GroupName = "album", IsChecked = on, Margin = new Thickness(0, 10, 0, 0),
                    Content = new StackPanel { Children = { new TextBlock { Text = words }, Worded(about, 0, true) } },
                };
                var (closed, open) = (Way("Private link", "Opens in Telegram. Only people you send it to can join.", true), Way("Public link", "Opens in any web browser, no Telegram needed.", false));
                AutomationProperties.SetName(closed, "Private link");
                AutomationProperties.SetName(open, "Public link");
                var warn = Warning(PublicWarning);
                warn.Visibility = Visibility.Collapsed;
                open.Checked += (_, _) => warn.Visibility = Visibility.Visible;
                closed.Checked += (_, _) => warn.Visibility = Visibility.Collapsed;
                foreach (var x in new UIElement[] { closed, open, warn }) ask.Children.Add(x);
                if (!await Ask(new Asking(Main, title, $"Nimbus copies the photos and videos in this folder ({count}) into an album you can send to people. Your notes and tags stay private. Photos added later can be added with one press.", "Make link", ask))) return;
                string? problem = null;
                var made = false;
                await Change("Making the album", "albumMake", new { folder, title = called.Text, @public = open.IsChecked == true }, x => (made, problem) = (true, (string?)x!["problem"]));
                if (problem != null) Toast(problem);
                if (made) continue;
                return;
            }
            var (id, isPublic, body) = ((string)album["id"]!, (bool)album["public"]!, new StackPanel());
            Func<Task<bool>>? act = null;
            Asking w = null!;
            LinkField(body, (string)album["link"]!);
            if (isPublic)
            {
                body.Children.Add(Worded($"In a browser the photos are at {album["page"]}", 12, true));
                body.Children.Add(Warning(PublicWarning));
            }
            var acts = new WrapPanel { Margin = new Thickness(0, 16, 0, 0) };
            // Closes this window first, then asks or works, and shows it again.
            void Act(string words, Func<Task<bool>> does)
            {
                var b = new Button { Content = words, Margin = new Thickness(0, 0, 8, 8) };
                b.Click += (_, _) => { act = does; w.Finish(); };
                acts.Children.Add(b);
            }
            if ((string?)album["add"] is string add) Act(add, async () => { await Change("Adding to the album", "albumAdd", new { id }); return true; });
            Act(isPublic ? "Make private…" : "Make public…", async () =>
            {
                if (await Ask(new Asking(Main, isPublic ? "Make this album private?" : "Make this album public?", isPublic ? "The public link stops working. You get a new private link that opens in Telegram." : PublicWarning, isPublic ? "Make private" : "Make public")))
                    await Change(isPublic ? "Making the album private" : "Making the album public", "albumPublic", new { id, on = !isPublic });
                return true;
            });
            Act("Stop sharing…", async () =>
            {
                if (!await Ask(new Asking(Main, "Stop sharing this album?", $"The link for “{album["title"]}” stops working and the copies in it are deleted. Your own files stay.", "Stop sharing"))) return true;
                await Change("Stopping the album link", "albumStop", new { id }, _ => Toast("The album isn't shared any more"));
                return false;
            });
            body.Children.Add(acts);
            w = new Asking(Main, title, (string)album["words"]!, "Done", body, no: null, wide: 420);
            await Ask(w);
            if (act == null || !await act()) return;
        }
    }

    // ---- links and bots, from the settings -------------------------------------------------------------

    /// <summary>One of the links, or the bot: a card with buttons.</summary>
    private Border LinkCard(string title, string words, params FrameworkElement[] acts)
    {
        var line = new DockPanel();
        foreach (var x in acts.Reverse())
        {
            x.VerticalAlignment = VerticalAlignment.Center;
            x.Margin = new Thickness(6, 0, 0, 0);
            DockPanel.SetDock(x, Dock.Right);
            line.Children.Add(x);
        }
        line.Children.Add(new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { new TextBlock { Text = title, TextTrimming = TextTrimming.CharacterEllipsis }, new TextBlock { Text = words, FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Visibility = words == "" ? Visibility.Collapsed : Visibility.Visible } } });
        var card = new Border { Child = line, Padding = new Thickness(14, 10, 10, 10), MinHeight = 56, CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 4) };
        card.SetResourceReference(Border.BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
        card.SetResourceReference(Border.BorderBrushProperty, "CardStrokeColorDefaultBrush");
        return card;
    }

    public async Task ShowSharing()
    {
        while (true)
        {
            JsonNode? links = null, albums = null;
            string? env = null, noAlbums = null;
            if (!await Main.Guarded(async () => links = await Engine.Ask("uploadLinks"))) return;
            try { albums = await Engine.Ask("albumLinks"); } catch (Problem p) { noAlbums = p.Message; }
            try { env = (string?)(await Engine.Ask("downloaderBot"))!["env"]; } catch (Problem p) { env = p.Message; }

            Func<Task>? then = null;
            Asking w = null!;
            var (body, first) = (new StackPanel { Margin = new Thickness(0, 0, 14, 0) }, new StackPanel());
            void Leave(Func<Task> act) { then = act; w.Finish(); }
            Button Press(string words, Action act, bool strong = false)
            {
                var b = new Button { Content = words };
                if (strong) b.SetResourceReference(StyleProperty, "AccentButtonStyle");
                b.Click += (_, _) => act();
                return b;
            }
            Button Sign(string sign, string name, Action<Button> act)
            {
                var b = new Button { Content = sign, ToolTip = name, Style = (Style)Resources["IconButton"] };
                AutomationProperties.SetName(b, name);
                b.Click += (_, _) => act(b);
                return b;
            }
            void Heading(string words, string about)
            {
                body.Children.Add(new TextBlock { Text = words, FontWeight = FontWeights.SemiBold, Margin = new Thickness(2, body.Children.Count == 0 ? 0 : 20, 0, 2) });
                body.Children.Add(new TextBlock { Text = about, FontSize = 12, Opacity = 0.75, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 0, 0, 8) });
            }

            Heading("Upload links", "Anyone with a link can send files into one of your folders through your own Telegram bot. They only need Telegram. Files arrive while Nimbus or Nimbus TV is open on one of your devices; Telegram holds them for up to a day.");
            body.Children.Add(first);
            void DrawLinks(JsonNode all)
            {
                first.Children.Clear();
                if (all["bot"] is not JsonNode bot)
                {
                    first.Children.Add(Worded("1. Copy your bot's token", 4));
                    first.Children.Add(Worded("In Telegram, on the account that made the bot: @BotFather, /mybots, your bot, API Token.", 2, true));
                    first.Children.Add(Worded("2. Paste it here", 12));
                    var key = new PasswordBox();
                    AutomationProperties.SetName(key, "Bot token");
                    var connect = Press("Connect", () => { }, true);
                    connect.IsEnabled = false;
                    connect.Margin = new Thickness(8, 0, 0, 0);
                    key.PasswordChanged += (_, _) => connect.IsEnabled = key.Password.Trim().Length >= 30;
                    connect.Click += async (_, _) =>
                    {
                        var token = key.Password;
                        (connect.IsEnabled, connect.Content) = (false, "Connecting…");
                        JsonNode? now = null;
                        if (await Main.Guarded(async () => now = await Engine.Ask("uploadBotConnect", new { token })))
                        {
                            DrawLinks(now!);
                            Toast($"@{now!["bot"]!["username"]} is ready. Make a link from a folder's menu.");
                        }
                        else (connect.IsEnabled, connect.Content) = (true, "Connect");
                    };
                    DockPanel.SetDock(connect, Dock.Right);
                    first.Children.Add(new DockPanel { Margin = new Thickness(0, 6, 0, 0), Children = { connect, key } });
                    first.Children.Add(Worded("The token stays on your devices and in a note in your Saved Messages, so your other devices and Nimbus TV pick it up.", 8, true));
                    return;
                }
                first.Children.Add(LinkCard($"@{bot["username"]}", (string)bot["words"]!, Press("Check setup", () => Leave(CheckBot)), Press("Disconnect…", () => Leave(async () =>
                {
                    if (await Ask(new Asking(Main, "Disconnect the bot?", "On every device and in both apps. Your upload links stop working until you connect a bot again. Files already sent stay.", "Disconnect")))
                        await Change("Disconnecting the bot", "uploadBotDisconnect", new { });
                }))));
                var some = all["links"]!.AsArray();
                if (some.Count == 0) first.Children.Add(LinkCard("No links yet", "Right-click a folder and choose Upload link."));
                foreach (var l in some)
                {
                    var (code, label, url) = ((string)l!["code"]!, (string)l["label"]!, (string?)l["url"] ?? "");
                    var copy = Sign("\uE8C8", $"Copy link for {label}", b => CopyWords(b, url));
                    copy.IsEnabled = (bool)l["works"]!;
                    var on = new CheckBox { IsChecked = (bool)l["on"]!, MinWidth = 0, ToolTip = (bool)l["on"]! ? "Turn off" : "Turn on" };
                    AutomationProperties.SetName(on, $"{label} link on");
                    on.Click += async (_, _) =>
                    {
                        var to = on.IsChecked == true;
                        on.IsEnabled = false;
                        JsonNode? now = null;
                        if (await Main.Guarded(async () => now = await Engine.Ask("uploadLinkSet", new { code, on = to }))) DrawLinks(now!);
                        else (on.IsChecked, on.IsEnabled) = (!to, true);
                    };
                    var gone = Sign("\uE74D", $"Delete link for {label}", _ => Leave(async () =>
                    {
                        if (await Ask(new Asking(Main, "Delete this upload link?", $"People who have the link for “{label}” won't be able to send files with it any more. Files already sent stay.", "Delete")))
                            await Change("Deleting the link", "uploadLinkSet", new { code });
                    }));
                    first.Children.Add(LinkCard(label, (string)l["words"]!, copy, on, gone));
                }
            }
            DrawLinks(links!);

            Heading("Album links", "Share a folder's photos as an album: right-click the folder and choose Album link. Private links open in Telegram; public ones open in any browser.");
            if (noAlbums != null) body.Children.Add(LinkCard("Album links can't be read right now", noAlbums));
            else if (albums!.AsArray().Count == 0) body.Children.Add(LinkCard("No album links yet", ""));
            else foreach (var a in albums.AsArray())
            {
                var folder = (string)a!["folder"]!;
                body.Children.Add(LinkCard((string)a["title"]!, $"{folder} · {a["words"]}", Press("Manage", () => Leave(() => AlbumLink(folder, folder == "/" ? "Home" : FolderName(folder))))));
            }

            Heading("Downloader bot", "Your Telegram downloader bot can post what it downloads into your Nimbus channel. Files appear in Downloads, and big split files are joined back together.");
            body.Children.Add(Worded("1. Make the bot an admin of your channel"));
            var user = new TextBox();
            AutomationProperties.SetName(user, "Bot username");
            var done = Worded("", 4, true);
            var make = Press("Make admin", () => { }, true);
            (make.IsEnabled, make.Margin) = (false, new Thickness(8, 0, 0, 0));
            user.TextChanged += (_, _) => make.IsEnabled = user.Text.Trim().TrimStart('@').Length >= 4;
            make.Click += async (_, _) =>
            {
                make.IsEnabled = false;
                await Main.Guarded(async () => done.Text = $"{(await Engine.Ask("downloaderBot", new { username = user.Text }))!["added"]} can now post into your Nimbus channel");
                make.IsEnabled = true;
            };
            DockPanel.SetDock(make, Dock.Right);
            body.Children.Add(new DockPanel { Margin = new Thickness(0, 6, 0, 0), Children = { make, user } });
            body.Children.Add(done);
            body.Children.Add(Worded("2. Put these in the bot's .env, then restart it", 8));
            var lines = new TextBox { Text = env, IsReadOnly = true, AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, FontFamily = new FontFamily("Cascadia Mono, Consolas"), Margin = new Thickness(0, 6, 0, 0) };
            AutomationProperties.SetName(lines, "Lines for the bot");
            body.Children.Add(lines);
            var both = Press("Copy", () => { });
            both.Margin = new Thickness(0, 8, 0, 0);
            both.Click += (_, _) => CopyWords(both, env ?? "");
            body.Children.Add(both);

            w = new Asking(Main, "Links and bots", "", "Close", Scroll(body), no: null, wide: 520);
            // The bot's state changes by itself, and so does the number of files it saved.
            var seen = links!.ToJsonString();
            var clock = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
            clock.Tick += async (_, _) =>
            {
                JsonNode now;
                try { now = (await Engine.Ask("uploadLinks"))!; } catch (Problem) { return; }
                // Without a bot there may be a token half typed.
                if (now.ToJsonString() == seen || now["bot"] == null) return;
                seen = now.ToJsonString();
                DrawLinks(now);
            };
            clock.Start();
            await Ask(w);
            clock.Stop();
            if (then == null) return;
            await then();
        }
    }

    private async Task CheckBot()
    {
        JsonNode? all = null;
        await Run("Checking the bot", async _ => all = await Engine.Ask("uploadBotCheck"));
        if (all == null) return;
        var body = new StackPanel();
        foreach (var l in all.AsArray())
        {
            var fine = (bool)l!["ok"]!;
            var sign = new TextBlock { Text = fine ? "\uE73E" : "\uE783", FontFamily = (FontFamily)Resources["Icons"], FontSize = 16, Margin = new Thickness(0, 2, 12, 0) };
            sign.SetResourceReference(TextBlock.ForegroundProperty, fine ? "SystemFillColorSuccessBrush" : "SystemFillColorCriticalBrush");
            AutomationProperties.SetName(sign, fine ? "Good" : "Not right");
            body.Children.Add(new DockPanel { Margin = new Thickness(0, 5, 0, 5), Children = { sign, new TextBlock { Text = (string)l["text"]!, TextWrapping = TextWrapping.Wrap } } });
        }
        await Ask(new Asking(Main, "Upload bot check", "", "Done", body, no: null));
    }
}

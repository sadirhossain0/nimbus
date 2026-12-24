using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace Nimbus;

/// <summary>Folders on this computer that are stored in Nimbus, and a copy of everything on another drive. The engine does both by itself while the app runs.</summary>
public partial class FilesPage
{
    private DispatcherTimer? following;

    /// <summary>One backed-up folder, or the copy: how it's going, and what can be done with it.</summary>
    private sealed class BackupRow : Border
    {
        private readonly TextBlock state = Small(), more = Small();
        private readonly ProgressBar part = new() { Height = 4, Margin = new Thickness(0, 8, 0, 0), Maximum = 1 };
        private readonly TextBlock name;
        private readonly Button now, pause;
        public JsonNode Seen { get; private set; } = new JsonObject();

        private static TextBlock Small() => new() { FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap };

        public BackupRow(string title, string tip, string check, Action onCheck, Action onPause, params (string Words, Action Act)[] others)
        {
            Button Glyph(string code, string words, Action act)
            {
                var b = new Button { Content = new TextBlock { Text = code, FontFamily = new FontFamily("Segoe Fluent Icons, Segoe MDL2 Assets") }, ToolTip = words, MinWidth = 0, Width = 36, Height = 32, Padding = new Thickness(0), Margin = new Thickness(4, 0, 0, 0) };
                AutomationProperties.SetName(b, words);
                b.Click += (_, _) => act();
                return b;
            }
            now = Glyph("\uE72C", check, onCheck);
            pause = Glyph("\uE769", "Pause", onPause);
            var menu = new ContextMenu();
            foreach (var (words, act) in others)
            {
                var i = new MenuItem { Header = words };
                i.Click += (_, _) => act();
                menu.Items.Add(i);
            }
            Button rest = null!;
            rest = Glyph("\uE712", "More", () => { menu.PlacementTarget = rest; menu.Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom; menu.IsOpen = true; });
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Top, Children = { now, pause, rest } };
            DockPanel.SetDock(buttons, Dock.Right);
            name = new TextBlock { Text = title, TextTrimming = TextTrimming.CharacterEllipsis, ToolTip = tip };
            Child = new DockPanel { Children = { buttons, new StackPanel { Children = { name, state, more, part } } } };
            (Padding, CornerRadius, BorderThickness, Margin) = (new Thickness(14, 10, 10, 10), new CornerRadius(6), new Thickness(1), new Thickness(0, 0, 0, 4));
            SetResourceReference(BackgroundProperty, "CardBackgroundFillColorDefaultBrush");
            SetResourceReference(BorderBrushProperty, "CardStrokeColorDefaultBrush");
        }

        public void Called(string words) => name.Text = words;
        public bool Paused => (bool?)Seen["paused"] == true;
        public void Show(JsonNode v, string words)
        {
            Seen = v;
            var bad = ((string?)v["level"] ?? (string?)v["state"]) is "problem" or "stopped" or "error" or "away";
            state.Text = (string)v["title"]!;
            state.Opacity = bad ? 1 : 0.7;
            if (bad) state.SetResourceReference(TextBlock.ForegroundProperty, "SystemFillColorCriticalBrush"); else state.ClearValue(TextBlock.ForegroundProperty);
            more.Text = words;
            more.Visibility = words == "" ? Visibility.Collapsed : Visibility.Visible;
            part.Visibility = v["part"] == null ? Visibility.Collapsed : Visibility.Visible;
            part.Value = (double?)v["part"] ?? 0;
            now.IsEnabled = !Paused && (bool?)v["busy"] != true && (string?)v["state"] is not ("checking" or "copying");
            var what = Paused ? "Resume" : "Pause";
            ((TextBlock)pause.Content).Text = Paused ? "\uE768" : "\uE769";
            pause.ToolTip = what;
            AutomationProperties.SetName(pause, what);
        }
    }

    /// <summary>Settings, Backup. Looked at again every second while it's open.</summary>
    public async Task ShowBackup()
    {
        while (true)
        {
            Func<Task>? then = null;
            Asking w = null!;
            // Closes this one first: two windows on top of each other are one too many. It opens again afterwards.
            void Leave(Func<Task> act) { then = act; w.Finish(); }
            var body = new StackPanel { Margin = new Thickness(0, 0, 14, 0) };
            StackPanel Part(string title, string about)
            {
                body.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.SemiBold, Margin = new Thickness(2, body.Children.Count == 0 ? 0 : 20, 0, 4) });
                body.Children.Add(new TextBlock { Text = about, FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 0, 0, 10) });
                var p = new StackPanel();
                body.Children.Add(p);
                return p;
            }
            var folders = Part("Folder backup", "Files in these folders are uploaded to Nimbus while it runs. New files are added, and a changed file becomes a new version. Deleting or moving files here changes nothing in Nimbus.");
            var adds = () => { };
            var add = Moves.Plus("Add folder…", () => { adds(); return Task.CompletedTask; });
            add.Margin = new Thickness(0, 4, 0, 0);
            add.HorizontalAlignment = HorizontalAlignment.Left;
            body.Children.Add(add);
            var copies = Part("Copy of your library", "Keeps a second copy of your files outside Telegram, in a folder here or on another drive. Files you delete in Nimbus stay in the copy, and changes in the copy don't change Nimbus. The vault isn't copied, and the files in the copy aren't encrypted.");
            var pick = new Button { Content = "Choose folder…", Margin = new Thickness(0, 4, 0, 0) };
            body.Children.Add(pick);

            // After some of what they do, there's another library to look at instead of this.
            var over = false;
            var more = CarryParts(Part, Leave, () => { over = true; w.Finish(); }, () => w);

            var rows = new Dictionary<string, BackupRow>();
            async void Send(string call, object fields)
            {
                await Main.Guarded(() => Engine.Ask(call, fields));
                await Draw();
            }
            async Task Draw()
            {
                JsonArray list;
                JsonNode? copy;
                try { (list, copy) = ((await Engine.Ask("backups"))!["list"]!.AsArray(), await Engine.Ask("libraryCopy")); }
                catch (Problem) { return; }
                foreach (var gone in rows.Keys.Where(k => k != "" && !list.Any(v => (string?)v!["id"] == k)).ToList())
                {
                    folders.Children.Remove(rows[gone]);
                    rows.Remove(gone);
                }
                foreach (var v in list)
                {
                    var (id, dir) = ((string)v!["id"]!, (string)v["dir"]!);
                    if (!rows.TryGetValue(id, out var row))
                    {
                        row = rows[id] = new BackupRow((string)v["name"]!, dir, "Back up now", () => Send("backupNow", new { id }), () => Send("backupSet", new { id, paused = !rows[id].Paused }),
                            ("Open the folder", () => Reveal(dir)),
                            ("Change where it goes…", () => Leave(async () =>
                            {
                                if (await PickFolder("Back up into", "Choose", null, true) is string folder) await Main.Guarded(() => Engine.Ask("backupSet", new { id, folder }));
                            })),
                            ("Stop backing up…", () => Leave(async () =>
                            {
                                if (await Ask(new Asking(Main, "Stop backing up this folder?", "Files already in Nimbus stay there. Nothing on this computer is touched.", "Stop backing up"))) await Main.Guarded(() => Engine.Ask("backupRemove", new { id }));
                            })));
                        folders.Children.Add(row);
                    }
                    var did = v["runs"]!.AsArray().FirstOrDefault(r => (int)r!["up"]! > 0) is JsonNode last ? $"Last upload: {Nimbus.Words.Count((int)last["up"]!)}, {Moment(last["at"], "g")}." : null;
                    row.Show(v, string.Join("\n", new[] { (string?)v["detail"], (string?)v["fix"], (string?)v["skipped"], did, $"Goes into {v["folder"]}" }.Where(t => !string.IsNullOrEmpty(t))));
                }
                pick.Visibility = copy == null ? Visibility.Visible : Visibility.Collapsed;
                if (copy == null)
                {
                    copies.Children.Clear();
                    rows.Remove("");
                    return;
                }
                var to = (string)copy["dir"]!;
                if (!rows.TryGetValue("", out var mine))
                {
                    mine = rows[""] = new BackupRow(to, to, "Check now", () => Send("libraryCopyNow", new { }), () => Send("libraryCopyPause", new { on = !rows[""].Paused }),
                        ("Open the folder", () => Reveal(to)),
                        ("Stop copying…", () => Leave(async () =>
                        {
                            if (await Ask(new Asking(Main, "Stop keeping this copy?", "The files already in the folder stay there.", "Stop copying"))) await Main.Guarded(() => Engine.Ask("libraryCopyStop"));
                        })));
                    copies.Children.Add(mine);
                }
                mine.Show(copy, (string?)copy["state"] == "copying" ? $"{Nimbus.Words.Size((long)copy["bytes"]!)} left" : $"{Nimbus.Words.Count((int)copy["files"]!)} in the copy");
            }

            w = new Asking(Main, "Backup", "", "Close", Scroll(body), no: null, wide: 520);
            string? Choose(string title)
            {
                var d = new Microsoft.Win32.OpenFolderDialog { Title = title };
                return d.ShowDialog(w) == true ? d.FolderName : null;
            }
            adds = () => { if (Choose("Choose a folder to back up") is string path) Send("backupAdd", new { path }); };
            pick.Click += (_, _) =>
            {
                if (Choose("Choose where the copy goes") is not string path) return;
                Leave(async () =>
                {
                    JsonNode a = null!;
                    if (!await Main.Guarded(async () => a = (await Engine.Ask("libraryCopyTo", new { path }))!)) return;
                    var (need, free) = ((long)a["bytes"]!, (long)a["free"]!);
                    var room = need > free ? $"That's more than the {Nimbus.Words.Size(free)} free there, so not everything will fit." : $"{Nimbus.Words.Size(free)} is free there.";
                    var words = (bool)a["again"]! ? $"{a["dir"]} already has a copy. Nimbus carries on with it and adds what's missing." : $"{Nimbus.Words.Count((int)a["files"]!)} ({Nimbus.Words.Size(need)}) will be downloaded to {a["dir"]}. {room}";
                    if (await Ask(new Asking(Main, "Copy your library here?", words, "Start copying"))) await Main.Guarded(() => Engine.Ask("libraryCopyTo", new { path, go = true }));
                });
            };
            await Draw();
            await more();
            var again = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
            again.Tick += async (_, _) => { await Draw(); await more(); };
            again.Start();
            await Ask(w);
            again.Stop();
            if (then == null) return;
            await then();
            if (over) return;
        }
    }

    private static void Reveal(string folder)
    {
        try { if (Directory.Exists(folder)) Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { }
    }

    /// <summary>Files the backup stored show up in the list, and a backup that needs someone says so once.</summary>
    private void FollowBackups()
    {
        if (following != null) return;
        var (stored, news, told) = (0L, 0L, false);
        following = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        following.Tick += async (_, _) =>
        {
            if (!loaded || Main.Walking) return;
            JsonNode b;
            try { b = (await Engine.Ask("backups"))!; } catch (Problem) { return; }
            var n = (long)b["stored"]!;
            var more = n != stored && n > 0;
            stored = n;
            if (more && loaded) await List(false);
            // Files people sent through an upload link.
            var came = (long)b["news"]!["n"]!;
            if (came != news && came > 0) { var words = (string)b["news"]!["words"]!; Toast(words); Notice(words); }
            news = came;
            var bad = (bool)b["attention"]!;
            if (bad && !told && b["list"]!.AsArray().FirstOrDefault(v => (string?)v!["level"] is "problem" or "stopped") is JsonNode v) Toast($"Backup of {v["name"]}: {((string)v["title"]!).ToLower()}. See Settings, Backup.");
            told = bad;
        };
        following.Start();
    }
}

using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;

namespace Nimbus;

/// <summary>More of Settings, Backup: a copy on a second Telegram account, the import from Google Photos, and a backup of the settings.</summary>
public partial class FilesPage
{
    private const string AboutSecond = "Keeps a second copy of your files on another Telegram account of yours, in case you lose this one. Telegram copies them itself, so nothing is downloaded or uploaded. New files, new versions, renames and moves are followed while Nimbus is open. Files you delete stay in the copy. Vault files are copied encrypted, and open there with the same password.";

    /// <summary>These parts of the window. <paramref name="leave"/> closes it first, does something, and opens it again.</summary>
    /// <returns>Looks at everything again.</returns>
    private Func<Task> CarryParts(Func<string, string, StackPanel> part, Action<Func<Task>> leave, Action close, Func<Window> window)
    {
        Button Add(Panel at, string words, Action act)
        {
            var b = new Button { Content = words, Margin = new Thickness(0, 4, 8, 0) };
            b.Click += (_, _) => act();
            at.Children.Add(b);
            return b;
        }
        static Visibility If(bool on) => on ? Visibility.Visible : Visibility.Collapsed;
        Func<Task> draw = null!;
        async void Send(string call, object? fields = null)
        {
            await Main.Guarded(() => Engine.Ask(call, fields));
            await draw();
        }

        // ---- a second account
        var second = part("Copy on a second Telegram account", AboutSecond);
        var paused = false;
        var row = new BackupRow("", "", "Check everything now", () => Send("secondNow"), () => Send("secondPause", new { on = !paused }),
            ("Stop copying…", () => leave(async () =>
            {
                if (await Ask(new Asking(Main, "Stop keeping this copy?", "What's already on the other account stays there.", "Stop copying"))) await Main.Guarded(() => Engine.Ask("secondStop"));
            })));
        second.Children.Add(row);
        var one = new WrapPanel();
        second.Children.Add(one);
        var setUp = Add(one, "Set up a copy…", () => leave(SetUpSecond));
        var open = Add(one, "Open a copy on this account…", () => leave(() => OpenSecond(close)));
        var back = Add(one, "Go back to this account's own library…", () => leave(async () =>
        {
            if (await Ask(new Asking(Main, "Go back to this account's own library?", "You're using a copy of another library. It stays as it is.", "Go back"))) { close(); await SwitchLibrary(null); }
        }));

        // ---- Google Photos
        var import = part("Import from Google Photos", "");
        var about = new TextBlock { FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, -10, 0, 8) };
        var link = new Hyperlink(new Run("takeout.google.com")) { NavigateUri = new Uri("https://takeout.google.com") };
        link.Click += (_, _) => Web("https://takeout.google.com");
        about.Inlines.Add("Brings in your pictures with their dates, places, albums, favorites and descriptions. At ");
        about.Inlines.Add(link);
        about.Inlines.Add(", choose only Google Photos and the .zip file type. When Google sends you the download, choose all of its ZIP files here together. No need to unpack them.");
        import.Children.Add(about);
        var title = new TextBlock { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 4, 0, 0) };
        var lines = new TextBlock { FontSize = 12, Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 2, 0, 0) };
        var bar = new ProgressBar { Height = 4, Maximum = 1, Margin = new Thickness(2, 8, 0, 4) };
        var two = new WrapPanel();
        foreach (UIElement e in new UIElement[] { title, lines, bar, two }) import.Children.Add(e);
        var reading = false;
        var pick = Add(two, "Choose ZIP files…", async () =>
        {
            var d = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Title = "Choose all the ZIP files from Google", Filter = "ZIP files|*.zip" };
            if (d.ShowDialog(window()) == true) await ReadExport(d.FileNames);
        });
        async Task ReadExport(string[] files)
        {
            reading = true;
            await draw();
            await Main.Guarded(() => Engine.Ask("takeoutRead", new { files = files.Select(path => new { path }) }));
            reading = false;
            await draw();
        }
        var start = Add(two, "", () => Send("takeoutStart"));
        start.SetResourceReference(FrameworkElement.StyleProperty, "AccentButtonStyle");
        var cancel = Add(two, "Cancel", () => Send("takeoutCancel"));
        var stop = Add(two, "Stop", () => Send("takeoutStop"));
        var look = Add(two, "Open the folder", () => { close(); Go(new("folder", "/Google Photos")); });

        // ---- the settings
        var settings = part("These settings", "Theme, upload and playback settings, kept in your Telegram or in a file.");
        var last = new TextBlock { FontSize = 12, Opacity = 0.7, Margin = new Thickness(2, 0, 0, 4) };
        settings.Children.Add(last);
        var three = new WrapPanel();
        settings.Children.Add(three);
        Button save = null!;
        save = Add(three, "Back up to Telegram", async () =>
        {
            save.IsEnabled = false;
            await Main.Guarded(() => Engine.Ask("prefsSave"));
            save.IsEnabled = true;
            await draw();
        });
        var restore = Add(three, "Restore…", () => leave(() => ChooseBackup(close)));
        Add(three, "Save to a file…", async () =>
        {
            JsonNode f = null!;
            if (!await Main.Guarded(async () => f = (await Engine.Ask("prefsFile"))!)) return;
            var d = new Microsoft.Win32.SaveFileDialog { FileName = (string)f["name"]!, Title = "Save settings", Filter = "Settings|*.json" };
            if (d.ShowDialog(window()) != true) return;
            try { await File.WriteAllTextAsync(d.FileName, (string)f["text"]!); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { await Main.Guarded(() => throw new Problem($"The file couldn't be saved: {e.Message}", "DISK")); }
        });
        Add(three, "Restore from a file…", () =>
        {
            var d = new Microsoft.Win32.OpenFileDialog { Title = "Choose a settings backup", Filter = "Settings|*.json" };
            if (d.ShowDialog(window()) != true) return;
            var file = d.FileName;
            leave(async () =>
            {
                string text;
                try { text = new FileInfo(file).Length > 100_000 ? "" : await File.ReadAllTextAsync(file); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { await Main.Guarded(() => throw new Problem($"The file couldn't be read: {e.Message}", "DISK")); return; }
                await RestoreSettings(null, text, close);
            });
        });

        draw = async () =>
        {
            JsonNode s, t;
            JsonArray p;
            try { (s, t, p) = ((await Engine.Ask("secondCopy"))!, (await Engine.Ask("takeout"))!, (await Engine.Ask("prefs"))!.AsArray()); }
            catch (Problem) { return; }
            var (away, c) = ((bool)s["open"]!, s["copy"]);
            row.Visibility = If(c != null && !away);
            setUp.Visibility = open.Visibility = If(c == null && !away);
            back.Visibility = If(away);
            if (c != null)
            {
                paused = (bool)c["paused"]!;
                row.Called((string)c["name"]!);
                row.Show(c, "");
            }
            var state = (string)t["state"]!;
            var found = !reading && state == "found";
            title.Text = reading ? "Looking through the ZIP files…" : (string)t["title"]!;
            title.Visibility = If(title.Text != "");
            lines.Text = reading ? "" : string.Join("\n", t["lines"]!.AsArray().Append(t["problem"]?.DeepClone()).Where(l => l != null).Select(l => (string)l!));
            lines.Visibility = If(lines.Text != "");
            bar.Visibility = If(reading || t["part"] != null);
            bar.IsIndeterminate = reading;
            bar.Value = (double?)t["part"] ?? 0;
            pick.Visibility = If(!reading && !found && state != "running");
            start.Visibility = cancel.Visibility = If(found);
            start.Content = (string?)t["start"] ?? "Nothing new to import";
            start.IsEnabled = t["start"] != null;
            stop.Visibility = If(!reading && state == "running");
            look.Visibility = If(!reading && state == "done" && (int)t["files"]! > 0);
            restore.Visibility = last.Visibility = If(p.Count > 0);
            if (p.Count > 0) last.Text = $"Last backup {Moment(p[0]!["at"], "g")}";
        };
        return draw;
    }

    /// <summary>The import, for the walk through the app: the demo has an export of its own.</summary>
    public static async Task DemoImport()
    {
        await Engine.Ask("takeoutRead", new { files = Array.Empty<object>() });
        await Engine.Ask("takeoutStart");
        for (var i = 0; i < 200 && (string?)(await Engine.Ask("takeout"))!["state"] == "running"; i++) await Task.Delay(50);
    }

    // ---- a second account ------------------------------------------------------------------------

    private async Task SetUpSecond()
    {
        JsonNode found = null!;
        if (!await Main.Guarded(async () => found = (await Engine.Ask("secondFind"))!)) return;
        if (found["posting"]!.AsArray().FirstOrDefault() is JsonNode there)
        {
            var other = new Button { Content = "Use another account" };
            var w = new Asking(Main, "Carry on with a copy?", "There's already a copy that this account can add to. Nimbus can carry on with it and add what's missing.", $"Carry on with “{there["name"]}”", extra: other, wide: 460);
            var another = false;
            other.Click += (_, _) => { another = true; w.DialogResult = false; };
            if (await Ask(w)) await Main.Guarded(() => Engine.Ask("secondUse", new { id = (string)there["id"]! }));
            if (!another) return;
        }
        await SignInSecond();
    }

    /// <summary>The other account signs in here once: by phone number, or by scanning a code.</summary>
    private async Task SignInSecond()
    {
        const string intro = "You sign in with the other account once. Nimbus then:\n\n•  makes a private channel on it for the copy\n•  lets this account add files there\n•  signs the other account out again\n\nUse an account of your own, with its own phone number: whoever has it can see the copy. Nimbus never deletes anything from it.";
        if (!await Ask(new Asking(Main, "Copy on another account", intro, "Continue", wide: 420))) return;
        var body = new StackPanel();
        var words = new TextBlock { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 12) };
        var dots = new Image { Width = 200, Height = 200 };
        RenderOptions.SetEdgeMode(dots, EdgeMode.Aliased);
        AutomationProperties.SetName(dots, "QR code");
        var code = new Border { Background = Brushes.White, CornerRadius = new CornerRadius(8), Padding = new Thickness(16), HorizontalAlignment = HorizontalAlignment.Center, Child = dots };
        var plain = new TextBox();
        var secret = new PasswordBox();
        var wrong = new TextBlock { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
        wrong.SetResourceReference(TextBlock.ForegroundProperty, "SystemFillColorCriticalBrush");
        foreach (UIElement e in new UIElement[] { words, code, plain, secret, wrong }) body.Children.Add(e);
        var other = new Button();
        var next = new Button { MinWidth = 90, IsDefault = true };
        next.SetResourceReference(FrameworkElement.StyleProperty, "AccentButtonStyle");
        body.Children.Add(new DockPanel { Margin = new Thickness(0, 16, 0, 0), LastChildFill = false, Children = { next, other } });
        DockPanel.SetDock(next, Dock.Right);

        // phone, qr, code, password or done. Each change is a new turn, so an old answer changes nothing.
        var (step, turn) = ("", 0);
        var w = new Asking(Main, "Sign in with your other account", "", "Cancel", body, no: null, wide: 400);
        // The button with the action is this window's own; the other one only closes it.
        w.Yes.IsDefault = false;
        w.Yes.ClearValue(FrameworkElement.StyleProperty);
        void Step(string s, string? hint = null)
        {
            (step, turn) = (s, turn + 1);
            words.Text = s switch
            {
                "qr" => "In Telegram on the other account's phone, open Settings, Devices, Link Desktop Device, and point it at this code.",
                "code" => "Telegram sent a code to the other account's Telegram app.",
                "password" => "The other account has two-step verification." + (hint == null ? "" : $" Hint: {hint}"),
                _ => "The phone number of the other Telegram account, like +1 555 0100. Telegram sends the code to that account.",
            };
            AutomationProperties.SetName(plain, s == "code" ? "Code" : "Phone number");
            AutomationProperties.SetName(secret, "Password");
            plain.Text = secret.Password = "";
            code.Visibility = s == "qr" ? Visibility.Visible : Visibility.Collapsed;
            plain.Visibility = s is "phone" or "code" ? Visibility.Visible : Visibility.Collapsed;
            secret.Visibility = s == "password" ? Visibility.Visible : Visibility.Collapsed;
            next.Visibility = s == "qr" ? Visibility.Collapsed : Visibility.Visible;
            wrong.Visibility = Visibility.Collapsed;
            next.Content = s == "phone" ? "Next" : "Sign in";
            other.Content = s switch { "phone" => "Use a QR code", "qr" => "Use a phone number", _ => "Use another number" };
            body.IsEnabled = true;
            if (s == "password") secret.Focus(); else if (s == "qr") other.Focus(); else plain.Focus();
        }
        void After(JsonNode a)
        {
            switch ((string?)a["step"])
            {
                case "code": Step("code"); break;
                case "password": Step("password", (string?)a["hint"]); break;
                default: (step, turn) = ("done", turn + 1); w.Finish(); break;
            }
        }
        void Failed(Problem p)
        {
            if (step == "qr") Step("phone");
            body.IsEnabled = true;
            wrong.Text = p.Message;
            wrong.Visibility = Visibility.Visible;
        }
        next.Click += async (_, _) =>
        {
            var value = step == "password" ? secret.Password : plain.Text;
            if (string.IsNullOrWhiteSpace(value)) return;
            var mine = turn;
            body.IsEnabled = false;
            try
            {
                var a = await Engine.Ask("secondSignIn", step switch { "phone" => new { phone = value }, "code" => (object)new { code = value }, _ => new { password = value } });
                if (turn == mine) After(a!);
            }
            catch (Problem p) { if (turn == mine) Failed(p); }
        };
        other.Click += async (_, _) =>
        {
            if (step != "phone") { Step("phone"); return; }
            Step("qr");
            dots.Source = null;
            var mine = turn;
            try
            {
                while (turn == mine)
                {
                    var a = (await Engine.Ask("secondSignIn"))!;
                    if (turn != mine) return;
                    if ((string?)a["step"] != "qr") { After(a); return; }
                    dots.Source = MainWindow.Dots([.. a["dots"]!.AsArray().Select(d => (string)d!)]);
                    await Task.Delay(3000);
                }
            }
            catch (Problem p) { if (turn == mine) Failed(p); }
        };
        w.Loaded += (_, _) => Step("phone");
        await Ask(w);
        turn++;
        if (step == "done") Toast("The copy has started. The other account is signed out again.");
        else try { await Engine.Ask("secondCancel"); } catch (Problem) { }
    }

    private async Task OpenSecond(Action close)
    {
        JsonNode found = null!;
        if (!await Main.Guarded(async () => found = (await Engine.Ask("secondFind"))!)) return;
        var own = found["own"]!.AsArray().Select(c => ((string)c!["id"]!, (string)c["name"]!)).ToList();
        if (own.Count == 0) { Toast("This account doesn't hold a copy of another library."); return; }
        var list = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch, ItemsSource = own.Select(c => c.Item2).ToList(), SelectedIndex = 0 };
        AutomationProperties.SetName(list, "Copy");
        const string about = "This account's library is shown from the copy from then on, and new files go there. Files you delete there are gone from the copy. Offline files, backups and the drive on this computer have to be set up again. You can go back at any time, here.";
        if (!await Ask(new Asking(Main, "Open a copy?", about, "Open", list, wide: 440))) return;
        close();
        await SwitchLibrary(own[list.SelectedIndex].Item1);
    }
    /// <summary>Another library, or back to the account's own: like signing in again.</summary>
    private Task SwitchLibrary(string? id) => OtherLibrary("openCopy", new { id });
    private Task OtherLibrary(string call, object how) => Main.Guarded(async () =>
    {
        var a = (await Engine.Ask(call, how))!;
        Main.Save(a["saved"]);
        Reset();
        Enter(false);
    });

    // ---- the settings ------------------------------------------------------------------------------

    private async Task ChooseBackup(Action close)
    {
        JsonArray all = null!;
        if (!await Main.Guarded(async () => all = (await Engine.Ask("prefs"))!.AsArray()) || all.Count == 0) return;
        var list = new ListBox { MaxHeight = 280, ItemsSource = all.Select(b => $"{Moment(b!["at"], "g")}  ·  {b["device"]}, Nimbus {b["version"]}").ToList(), SelectedIndex = 0 };
        AutomationProperties.SetName(list, "Backups");
        if (await Ask(new Asking(Main, "Restore settings", "", "Choose", list, wide: 420)) && list.SelectedIndex >= 0) await RestoreSettings((string)all[list.SelectedIndex]!["id"]!, null, close);
    }
    private async Task RestoreSettings(string? id, string? text, Action close)
    {
        JsonNode a = null!;
        if (!await Main.Guarded(async () => a = (await Engine.Ask("prefsRestore", new { id, text }))!)) return;
        var (from, n) = ($"Backup from {Moment(a["at"], "g")} ({a["device"]}, Nimbus {a["version"]}).", (int)a["changes"]!);
        if (n == 0) { await Ask(new Asking(Main, "Nothing to restore", $"{from} Your settings already match it.", "OK", no: null)); return; }
        if (!await Ask(new Asking(Main, "Restore settings?", $"{from} {(n == 1 ? "1 setting" : $"{n} settings")} will change. Your files and sign-in stay as they are.", "Restore"))) return;
        if (!await Main.Guarded(() => Engine.Ask("prefsRestore", new { id, text, go = true }))) return;
        await Set(new { });
        close();
        Toast("Settings restored");
    }
}

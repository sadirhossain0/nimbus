using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>The window: starting, signing in and out, and problems. The files themselves are in FilesPage.</summary>
public partial class MainWindow : Window
{
    private enum Step { Phone, Qr, Code, Password }

    public bool Demo => demo;
    private readonly bool demo = Environment.GetCommandLineArgs().Contains("--demo");
    private Step step;
    private bool busy, toldKeep;
    /// <summary>Asking whether the code was scanned stops when this goes up.</summary>
    private int scan;
    /// <summary>During the walk through the screens, problems are read here instead of shown.</summary>
    private Problem? last;
    public Problem? LastTrouble => last;
    public bool Walking { get; private set; }

    public MainWindow()
    {
        // Before there's anything on screen. An engine that isn't there is told about later, by Start.
        try { Theme.Wear(Engine.Now("settings", new { at = Path.Combine(Keep.Folder, "settings.json") })!); }
        catch (Exception e) when (e is Problem or DllNotFoundException) { }
#if IN_PLACE
        Pin.Name();
        Dispatcher.InvokeAsync(Pin.Shortcuts, System.Windows.Threading.DispatcherPriority.ApplicationIdle);
#endif
        InitializeComponent();
        Title = Me.Name;
        Application.Current.MainWindow = this;
        at = SignInPage;
        Wait();
        Logo.Changed += () => Mark.Source = Logo.Picture;
        Logo.Follow();
        // What nobody thought of is said, and the app goes on. Over and over, it's better gone.
        var unexpected = 0;
        Application.Current.DispatcherUnhandledException += (_, e) =>
        {
            if (Walking || ++unexpected > 5) return;
            e.Handled = true;
            Tell(e.Exception as Problem ?? new Problem("Something went wrong inside Nimbus.", e.Exception.GetType().Name));
        };
        Moves.Boxes();
        FilesPage.Main = this;
        StateChanged += (_, _) => FilesPage.Away(WindowState == WindowState.Minimized);
        Microsoft.Win32.SystemEvents.SessionSwitch += (_, e) => Dispatcher.InvokeAsync(() => FilesPage.Away(e.Reason == Microsoft.Win32.SessionSwitchReason.SessionLock || WindowState == WindowState.Minimized));
        Desk = new(this);
        Loaded += async (_, _) => { await Go(); };
        IsVisibleChanged += (_, _) => { if (IsVisible) Dispatcher.InvokeAsync(Seen); };
    }

    public Desk Desk { get; }
    private bool going;
    private async Task Go()
    {
        if (going) return;
        going = true;
        await Start();
        await WalkIfAsked();
    }
    /// <summary>At login: everything runs, and the window comes when it's asked for.</summary>
    public async void StartHidden()
    {
        new System.Windows.Interop.WindowInteropHelper(this).EnsureHandle();
        await Go();
    }
    private Action? whenSeen;
    /// <summary>At once, or as soon as there's a window to see it in.</summary>
    public void WhenSeen(Action act) { if (IsVisible || Walking) act(); else whenSeen += act; }
    private void Seen() => Interlocked.Exchange(ref whenSeen, null)?.Invoke();

    // ---- start and problems ---------------------------------------------------------------------

    private async Task Start()
    {
        var saved = demo ? null : await Task.Run(Keep.Read);
        if (saved == null && !demo) await Guarded(async () => saved = await TakeOver());
        // An unreadable saved sign-in shouldn't stop a new one.
        if (!await Begin(saved) && saved != null) await Begin(null);
        if (at == SignInPage && !Rest.IsOpen) ShowStep(Step.Phone);
    }

    /// <summary>The sign-in, settings and the rest of the app this one replaces.</summary>
    private async Task<string?> TakeOver()
    {
        if (!((bool?)await Engine.Ask("carryOver", new { app = "nimbus" }) ?? false) || await Task.Run(() => Earlier.Find("Nimbus")) is not { } earlier) return null;
        var s = (string?)await Engine.Ask("carryOver", new { app = "nimbus", earlier, cache = Keep.Cache });
        Theme.Wear((await Engine.Ask("settings"))!);
        return s;
    }

    private Task<bool> Begin(string? saved) => Guarded(async () =>
    {
        var a = await Engine.Ask("start", new { app = "nimbus", device = Environment.MachineName, saved, cache = Keep.Cache, demo });
        if ((bool)a!["signedIn"]!) OpenOrLock((bool)a["known"]!); else ShowStep(Step.Phone);
    });

    /// <summary>Shows what went wrong instead of throwing.</summary>
    public async Task<bool> Guarded(Func<Task> work)
    {
        try { await work(); return true; }
        catch (Exception e) when (e is Problem or DllNotFoundException or IOException or System.Text.Json.JsonException)
        {
            var p = e as Problem ?? new Problem("Something went wrong inside Nimbus.", e.GetType().Name);
            if (p.SignedOut) await SignedOut();
            if (p.Code != "CANCELLED") Tell(p);
            return false;
        }
    }

    public void Tell(Problem p)
    {
        last = p;
        // Several things that fail for the same reason say so once.
        if (Walking || telling == p.Message) return;
        if (!IsVisible) { WhenSeen(() => Tell(p)); return; }
        var ask = new Window
        {
            Title = "Nimbus", Owner = this, SizeToContent = SizeToContent.WidthAndHeight, ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false,
        };
        var ok = new Button { Content = "OK", MinWidth = 90, IsDefault = true, IsCancel = true };
        var copy = new Button { Content = "Copy details", Margin = new Thickness(0, 0, 8, 0) };
        copy.Click += (_, _) => { try { Clipboard.SetText($"{p.Message}\n{Me.Name} (Windows {Environment.OSVersion.Version.Build}): {p.Code}"); } catch (System.Runtime.InteropServices.COMException) { } };
        ask.Content = new StackPanel
        {
            Margin = new Thickness(24), MaxWidth = 420,
            Children =
            {
                new TextBlock { Text = p.Message, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 20) },
                new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Children = { copy, ok } },
            },
        };
        telling = p.Message;
        ask.ShowDialog();
        telling = null;
    }
    private string? telling;

    public void Save(JsonNode? text)
    {
        if (demo || (string?)text is not string s || Keep.Write(s) || toldKeep) return;
        toldKeep = true;
        Tell(new Problem("Windows couldn't keep your sign-in, so you'll need to sign in again next time.", "KEEP"));
    }

    private FrameworkElement at;
    private void Show(FrameworkElement page)
    {
        if (page == at) return;
        Opening.Waiting(Slow, false);
        var before = at;
        Opening.Swap(before, at = page);
    }
    /// <summary>Only the logo, and a bar if it takes a while.</summary>
    private void Wait()
    {
        Rest.Open(false);
        Show(SignInPage);
        Opening.Waiting(Slow, true);
    }

    // ---- sign-in ---------------------------------------------------------------------------------

    private void ShowStep(Step s, string? hint = null)
    {
        step = s;
        var (title, about, field) = s switch
        {
            Step.Qr => ("Sign in with your phone", "In Telegram on your phone, open Settings, Devices, Link Desktop Device, and point it at this code.", ""),
            Step.Code => ("Enter the code", "Telegram sent a code to your Telegram app.", "Code"),
            Step.Password => ("Enter your password", "Your account has two-step verification." + (hint == null ? "" : $" Hint: {hint}"), "Telegram password"),
            _ => ("Sign in to Nimbus", "Use the phone number of your Telegram account.", "Phone number, like +1 555 0100"),
        };
        Opening.Turn(Words, Rest.IsOpen, () => (SignInTitle.Text, SignInText.Text) = (title, about));
        Plain.Text = "";
        Secret.Password = "";
        scan++;
        // What closes stays as it was.
        if (s == Step.Qr) CodeDots.Source = null;
        else
        {
            FieldLabel.Text = field;
            Plain.Visibility = s == Step.Password ? Visibility.Collapsed : Visibility.Visible;
            Secret.Visibility = s == Step.Password ? Visibility.Visible : Visibility.Collapsed;
            if (!busy) Next.Content = Sends;
        }
        Code.Open(s == Step.Qr);
        Typing.Open(s != Step.Qr);
        Other.Content = s switch { Step.Phone => "Use a QR code", Step.Qr => "Use a phone number", _ => "Use another number" };
        Show(SignInPage);
        Opening.Waiting(Slow, false);
        Rest.Open(true, 460);
        if (s == Step.Password) Secret.Focus(); else if (s == Step.Qr) Other.Focus(); else Plain.Focus();
    }

    private string Sends => step == Step.Phone ? "Next" : "Sign in";
    private async Task Submit(string value)
    {
        if (busy || string.IsNullOrWhiteSpace(value)) return;
        busy = true;
        Typed.IsEnabled = Other.IsEnabled = false;
        Opening.Busy(Next, true);
        await Guarded(async () =>
        {
            var a = step switch
            {
                Step.Phone => await Engine.Ask("sendCode", new { phone = value }),
                Step.Code => await Engine.Ask("code", new { code = value }),
                _ => await Engine.Ask("password", new { password = value }),
            };
            NextStep(a!);
        });
        busy = false;
        Typed.IsEnabled = Other.IsEnabled = true;
        Opening.Busy(Next, false, Sends);
        if (at == SignInPage) (step == Step.Password ? (Control)Secret : Plain).Focus();
    }

    private void NextStep(JsonNode a)
    {
        switch ((string?)a["step"])
        {
            case "code": ShowStep(Step.Code); break;
            case "password": ShowStep(Step.Password, (string?)a["hint"]); break;
            default: Save(a["saved"]); OpenOrLock(false); break;
        }
    }

    /// <summary>Shows a code, and asks every few seconds whether it was scanned. Each code works for half a minute.</summary>
    private async Task Scan()
    {
        ShowStep(Step.Qr);
        var mine = scan;
        if (!await Guarded(async () =>
        {
            while (scan == mine)
            {
                JsonNode a;
                try { a = (await Engine.Ask("qr"))!; } catch (Problem) when (scan != mine) { return; }
                if (scan != mine) return;
                if ((string?)a["step"] != "qr") { NextStep(a); return; }
                CodeDots.Source = Dots([.. a["dots"]!.AsArray().Select(d => (string)d!)]);
                await Task.Delay(3000);
            }
        }) && scan == mine) ShowStep(Step.Phone);
    }

    internal static DrawingImage Dots(string[] rows)
    {
        var all = new GeometryGroup();
        // Also the empty edge, so every code is drawn at the same size.
        for (var y = 0; y < rows.Length; y++)
            for (var x = 0; x < rows.Length; x++)
                if (rows[y][x] == '1') all.Children.Add(new RectangleGeometry(new Rect(x, y, 1, 1)));
        var image = new DrawingImage(new GeometryDrawing(Brushes.Black, null, all));
        image.Freeze();
        return image;
    }

    private async void OnNext(object sender, RoutedEventArgs e) => await Submit(step == Step.Password ? Secret.Password : Plain.Text);
    private async void OnFieldKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        await Submit(step == Step.Password ? Secret.Password : Plain.Text);
    }
    private async void OnOther(object sender, RoutedEventArgs e) { if (step == Step.Phone) await Scan(); else ShowStep(Step.Phone); }

    public async Task SignOut()
    {
        Wait();
        try { await Engine.Ask("signOut"); } catch (Problem) { }
        await SignedOut();
    }

    private async Task SignedOut()
    {
        if (!demo) Keep.Clear();
        FilesPage.Reset();
        ShowStep(Step.Phone);
        try { await Engine.Ask("start", new { app = "nimbus", device = Environment.MachineName, cache = Keep.Cache, demo }); } catch (Problem) { }
    }

    private void Enter(bool known)
    {
        Show(FilesPage);
        FilesPage.Enter(known);
    }

    // ---- the check on GitHub -----------------------------------------------------------------------

    private static IEnumerable<T> Under<T>(DependencyObject at) where T : DependencyObject
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(at); i++)
        {
            var c = VisualTreeHelper.GetChild(at, i);
            if (c is T t) yield return t;
            foreach (var x in Under<T>(c)) yield return x;
        }
    }

    /// <summary>"--demo --shots FOLDER": walks through the app on the made-up account and saves a picture of
    /// each screen. Without the demo engine it does nothing.</summary>
    private async Task WalkIfAsked()
    {
        var args = Environment.GetCommandLineArgs();
        var at = Array.IndexOf(args, "--shots");
        if (!demo || at < 0 || at + 1 >= args.Length) return;
        var to = args[at + 1];
        Walking = true;

        void Need(bool ok, string what)
        {
            if (ok) return;
            File.WriteAllText(Path.Combine(to, "failed.txt"), $"{what}. {last?.Message} {last?.Code}");
            Environment.Exit(1);
        }
        var dark = false;
        async Task Shot(string name, Window? of = null)
        {
            await Task.Delay(700);
            var (view, wide, high) = ((FrameworkElement)(of ?? this).Content, of?.ActualWidth ?? ActualWidth, of?.ActualHeight ?? ActualHeight);
            var image = new RenderTargetBitmap((int)wide, (int)high, 96, 96, PixelFormats.Pbgra32);
            var back = new DrawingVisual();
            using (var d = back.RenderOpen()) 
            {
                // The window's own colour is see-through: Windows draws the material behind it.
                d.DrawRectangle(Theme.Dark ? new SolidColorBrush(Color.FromRgb(32, 32, 32)) : Brushes.White, null, new Rect(0, 0, wide, high));
                d.DrawRectangle(Background, null, new Rect(0, 0, wide, high));
            }
            image.Render(back);
            image.Render(view);
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(image));
            using var f = File.Create(Path.Combine(to, name + ".png"));
            png.Save(f);
        }

        try
        {
            Need(SignInPage.IsVisible, "sign-in isn't shown");
            await Shot("1-sign-in");
            var scanning = Scan();
            await Task.Delay(500);
            Need(CodeDots.Source != null && last == null, "there's no code to scan");
            await Shot("1b-qr");
            ShowStep(Step.Phone);
            await scanning;
            await Submit("+1 555 0100");
            Need(step == Step.Code, "no code step");
            await Submit("9");
            Need(last?.Code == "PHONE_CODE_INVALID" && step == Step.Code, "a wrong code was taken");
            last = null;
            await Shot("2-code");
            await Submit("12345");
            Need(FilesPage.IsVisible, "the files aren't shown");
            async Task At(Place place, string words = "")
            {
                for (var i = 0; i < 100 && FilesPage.Shown != (place, words); i++) await Task.Delay(50);
                Need(FilesPage.Shown == (place, words) && last == null, $"never got to {place.Title} {words}");
            }
            async Task Ready(Func<bool> what, string name)
            {
                for (var i = 0; i < 100 && !what(); i++) await Task.Delay(50);
                Need(what() && last == null, $"never got to {name}");
            }
            Place home = new("home"), camera = new("folder", "/Camera"), documents = new("folder", "/Documents");
            await At(home);
            Need(FilesPage.Entries.Count == 17, $"the first page has {FilesPage.Entries.Count}");
            FilesPage.Look(true);
            foreach (var now in new[] { false, true })
            {
                dark = now;
                Application.Current.ThemeMode = dark ? ThemeMode.Dark : ThemeMode.Light;
                Logo.Wear();
                var look = dark ? "dark" : "light";
                await Shot($"3-home-{look}");
                FilesPage.Go(camera);
                await At(camera);
                await Shot($"4-grid-{look}");
                FilesPage.Look(false);
                await Shot($"5-list-{look}");
                FilesPage.Look(true);
                FilesPage.GoBack();
                await At(home);
            }
            FilesPage.SearchBox.Text = "welcome";
            await At(home, "welcome");
            Need(FilesPage.Entries.Count == 1, $"the search found {FilesPage.Entries.Count}");
            await Shot("6-search");
            FilesPage.GoBack();
            FilesPage.Go(documents);
            await At(documents);
            var were = FilesPage.Entries.Count;
            var mine = Path.Combine(to, "Upload test.txt");
            await File.WriteAllTextAsync(mine, "hello");
            await FilesPage.Send([mine]);
            Need(FilesPage.Entries.Count == were + 1 && last == null, "the upload isn't listed");
            await FilesPage.Open(FilesPage.Entries.First(x => x.Name == "Upload test.txt"));
            await Ready(() => FilesPage.Read.Page is TextBox { Text: "hello" }, "the uploaded text");
            FilesPage.Read.Back();
            await Shot("7-after-upload");

            // Changing things, through the same windows a person gets.
            void Reply(string name, string text, bool yes = true) => FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                if (text != "" && Under<TextBox>(w).FirstOrDefault(t => t.IsVisible) is TextBox t) t.Text = text;
                await Shot(name, w);
                Need(!yes || w.Yes.IsEnabled, $"the button is off in {name}");
                return yes;
            };
            Entry One(string name) => FilesPage.Entries.First(x => x.Name == name);
            List<FileEntry> Files() => [.. FilesPage.Entries.OfType<FileEntry>()];
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                await Shot("7b-taken", w);
                return true;
            };
            await File.WriteAllTextAsync(mine, "hello again");
            await FilesPage.Send([mine]);
            Need(FilesPage.Entries.Count == were + 1 && last == null, "replacing made another file");
            FilesPage.Answer = async w =>
            {
                await Task.Delay(700);
                await Shot("7c-details", w);
                Need(Under<TextBlock>(w).Any(t => t.Text == "Earlier versions"), "the earlier version isn't there");
                return true;
            };
            await FilesPage.ShowDetails((FileEntry)One("Upload test.txt"));
            var plans = Directory.CreateDirectory(Path.Combine(to, "Plans", "Deep")).FullName;
            await File.WriteAllTextAsync(Path.Combine(plans, "one.txt"), "one");
            await FilesPage.Send([Path.Combine(to, "Plans")]);
            Need(FilesPage.Entries.Any(x => x.Name == "Plans") && last == null, "the folder isn't uploaded");
            Directory.Delete(Path.Combine(to, "Plans"), true);
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                Under<ComboBox>(w).First().SelectedIndex = 4;
                await Shot("7d-filters", w);
                return true;
            };
            await FilesPage.PickFilters();
            await Shot("7e-filtered");
            Need(FilesPage.Entries.Count > 0 && FilesPage.Entries.All(x => x is FileEntry { Kind: "document" }), "the filter let others through");
            FilesPage.GoBack();
            await Task.Delay(500);
            FilesPage.SearchBox.Text = "documents over 1kb";
            await At(documents, "documents over 1kb");
            await Shot("7f-understood");
            FilesPage.GoBack();
            await At(documents);
            Reply("8-new-folder", "Receipts");
            await FilesPage.NewFolder();
            Need(FilesPage.Entries.Any(x => x.Name == "Receipts") && last == null, "the folder isn't there");
            Reply("9-rename-folder", "Bills");
            await FilesPage.Rename([One("Receipts")]);
            Need(FilesPage.Entries.Any(x => x.Name == "Bills") && last == null, "the folder has no new name");
            Reply("10-rename", "Sent.txt");
            await FilesPage.Rename([One("Upload test.txt")]);
            Need(last == null, "renaming failed");
            Reply("11-tags", "sea home");
            await FilesPage.EditTags([(FileEntry)One("Sent.txt")]);
            Need(((FileEntry)One("Sent.txt")).Tags.Length == 2 && last == null, "the tags aren't there");
            FilesPage.Pick(One("Sent.txt"), ModifierKeys.None);
            await Shot("12-chosen");
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                var list = Under<ListBox>(w).First();
                list.SelectedIndex = list.Items.Cast<ListBoxItem>().ToList().FindIndex(i => (string)i.Tag == "/Documents/Bills");
                await Shot("13-move", w);
                return w.Yes.IsEnabled;
            };
            await FilesPage.Put([(FileEntry)One("Sent.txt")], false);
            Need(!FilesPage.Entries.Any(x => x.Name == "Sent.txt") && last == null, "the file didn't move");
            FilesPage.Go(camera);
            await At(camera);
            var photos = Files();
            // One photo: next, turned, edited, a slideshow.
            // Windows' player takes its time when it's used for the first time.
            async Task Outside(Func<bool> on, string title)
            {
                Windows.Media.Control.GlobalSystemMediaTransportControlsSession? s = null;
                // Windows on a server has none of it.
                try
                {
                    var all = await Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
                    for (var i = 0; i < 40 && (s = all.GetSessions().FirstOrDefault()) == null; i++) await Task.Delay(100);
                    if (s == null) { File.WriteAllText(Path.Combine(to, "outside.txt"), "Windows shows no player"); return; }
                    var a = await s.TryGetMediaPropertiesAsync();
                    await s.TryPauseAsync();
                    for (var i = 0; i < 60 && on(); i++) await Task.Delay(50);
                    File.WriteAllText(Path.Combine(to, "outside.txt"), $"Windows says {a.Title}, picture {a.Thumbnail != null}, playing after pause {on()}");
                    Need(a.Title == title && !on(), $"outside the app it's \"{a.Title}\", and after pausing there it plays: {on()}");
                }
                catch (Exception e) when (e is System.Runtime.InteropServices.COMException or TypeLoadException or UnauthorizedAccessException) { File.WriteAllText(Path.Combine(to, "outside.txt"), $"Windows has no play keys here: {e.Message}"); }
            }
            async Task Playing(Func<Deck?> deck, Func<bool> what, string name)
            {
                for (var i = 0; i < 600 && !what(); i++) await Task.Delay(50);
                if (!what()) await Shot("failed");
                Need(what() && last == null, $"never got to {name}: {(deck() is { } d ? $"ready {d.Ready}, on {d.On}, filling {d.Filling}, at {d.At} of {d.Long}" : "no player")}");
            }
            var viewer = FilesPage.Photo;
            await FilesPage.Open(photos[0]);
            await Ready(() => viewer.IsVisible && viewer.IsReady, "the photo");
            await Shot("13b-photo");
            viewer.Move(1);
            await Ready(() => viewer.IsReady && viewer.Now?.Id == photos.Where(p => p.Kind == "photo").ElementAt(1).Id, "the next photo");
            for (var i = 0; i < 5; i++) viewer.Turn();
            await Ready(() => viewer.Now?.Turn == 90, "the turned photo");
            await Shot("13c-turned");
            var first = viewer.Now!;
            FilesPage.Edit(first);
            var editor = FilesPage.Editor;
            await Ready(() => editor.IsReady, "the editor");
            editor.Try(8, 30);
            await Ready(() => editor.IsReady, "the edited photo");
            await Shot("13d-edit");
            await editor.Save();
            await Ready(() => viewer.IsReady && viewer.Now is { Turn: 0 } f && f.Id != first.Id, "the saved photo");
            await Shot("13e-saved");
            viewer.Slides();
            await Shot("13f-slideshow");
            Need(viewer.StopSlides() && last == null, "there's no slideshow");
            viewer.Close();
            Need(!viewer.IsVisible, "the photo is still there");
            await Task.Delay(500);
            photos = Files();
            FilesPage.Pick(photos[0], ModifierKeys.None);
            FilesPage.Pick(photos[2], ModifierKeys.Shift);
            await Shot("14-three-chosen");
            Reply("15-rename-many", "Holiday");
            await FilesPage.Rename(photos[..3]);
            Need(FilesPage.Entries.Count(x => x.Name.StartsWith("Holiday")) == 3 && last == null, "the three have no new names");
            Reply("15b-trash-sure", "");
            await FilesPage.Trash(Files()[..2]);
            await Shot("16-in-trash");
            Place trash = new("trash");
            FilesPage.Go(trash);
            await At(trash);
            await Shot("17-trash");
            await FilesPage.Restore(Files());
            Need(FilesPage.Entries.Count == 0 && last == null, "they aren't restored");
            await Shot("18-trash-empty");
            // Scanning: two pages, one of them turned and in black and white, become one PDF.
            FilesPage.Go(documents);
            await At(documents);
            var scan = FilesPage.Scan;
            scan.Open("/Documents");
            await Shot("40-scan");
            await scan.Add([null, null]);
            await Ready(() => scan.Checking, "the photo of a page");
            await Shot("41-edges");
            await scan.KeepPage();
            await Ready(() => scan.Checking, "the second page");
            scan.Pick(2);
            await scan.Turn();
            await Ready(() => scan.Checking, "the turned page");
            await scan.KeepPage();
            Need(scan.Pages == 2 && last == null, $"there are {scan.Pages} pages");
            await Shot("42-pages");
            await scan.Save();
            Need(!scan.IsVisible && last == null && Files().Any(f => f.Name.StartsWith("Scan ") && f.Name.EndsWith(".pdf")), "the scan isn't stored");
            await Shot("43-scanned");
            // Settings and the windows from there, with another colour.
            foreach (var part in new[] { "19-settings", "20-settings-below" }) 
            {
                FilesPage.Answer = async w =>
                {
                    await Task.Delay(500);
                    if (part == "19-settings") Under<RadioButton>(w).ElementAt(2).IsChecked = true;
                    else Under<ScrollViewer>(w).First(x => x.ScrollableHeight > 0).ScrollToEnd();
                    await Shot(part, w);
                    return true;
                };
                await FilesPage.ShowSettings();
                Need(last == null, "the settings failed");
            }
            Reply("21-whats-new", "");
            await FilesPage.WhatsNew((await Engine.Ask("about"))!);
            Reply("22-newer", "");
            await FilesPage.ShowNewer();
            await Shot("22b-ready");
            Reply("23-report", "It was slow");
            await FilesPage.Report();
            await Shot("24-green");
            await Engine.Ask("settings", new { set = new { accent = "system" } });
            Need(last == null, "a window failed");
            // Playing. The time is the player's own: a picture alone wouldn't show that it runs.
            Place videos = new("videos"), music = new("music");
            FilesPage.Go(videos);
            await At(videos);
            // Renamed above; its subtitles are found by its name.
            await Engine.Ask("rename", new { key = Files()[0].Id, name = "Morning walk.mp4" });
            FilesPage.Go(music);
            await At(music);
            FilesPage.Go(videos);
            await At(videos);
            await FilesPage.Open(Files()[0]);
            var film = FilesPage.Films;
            await Playing(() => film.Deck, () => film.Trouble != "" || film.Deck is { Ready: true, At: > 1.5 }, "the video");
            await Shot("25-video");
            Need(film.Trouble == "", $"the video doesn't play: {film.Trouble}");
            film.Press(Key.Right); film.Press(Key.Right);
            await Playing(() => film.Deck, () => film.Deck!.At > 20.5, "the place further on");
            film.Press(Key.Space);
            await Task.Delay(400);
            await Shot("26-further");
            Need(film.Said == "Birds in the distance", $"the subtitles say \"{film.Said}\": ready {film.Deck?.Ready}, on {film.Deck?.On}, at {film.Deck?.At:0.0}, {film.Mended} {film.Deck?.Why}");
            film.Close();
            await FilesPage.Open(Files()[0]);
            await Playing(() => film.Deck, () => film.Deck is { Ready: true, At: > 20 }, "the video where it was stopped");
            await Shot("27-goes-on");
            // In a small window over the files, and stopped from outside the app like a play key does.
            film.Small();
            await Shot("27b-small", film.Little);
            film.Little!.Buttons(true);
            await Task.Delay(300);
            await Shot("27c-small-buttons", film.Little);
            await Shot("27d-files-beside");
            await Outside(() => film.Deck!.On, "Morning walk");
            film.Small();
            await Shot("27e-back");
            Need(film is { IsSmall: false, IsVisible: true }, "the film isn't back in the big window");
            film.Close();
            FilesPage.Go(music);
            await At(music);
            await FilesPage.Open(Files().First(f => f.Name == "Rainy evening.mp3"));
            var songs = FilesPage.Music;
            await Playing(() => songs.Deck, () => songs.Trouble || songs.Deck is { Ready: true, At: > 1 }, "the song");
            songs.ShowPanel(true);
            await Shot("28-music");
            // The computers this is tested on often have no sound at all.
            Need(!songs.Trouble || Deck.Silent, "the song doesn't play");
            songs.Stop();
            // Photos on a map. Two of them only say it themselves.
            Place places = new("places");
            FilesPage.Go(places);
            var map = FilesPage.Map;
            for (var i = 0; i < 600 && !map.Failed && map is not { Drawn: true, Found: 6 }; i++) await Task.Delay(50);
            Need(map.Failed || map is { Drawn: true, Found: 6 }, $"never got to the map: drawn {map.Drawn}, {map.Found} photos");
            Need(!map.Failed, "the map isn't shown");
            await Task.Delay(1500);
            async Task Picture(string name) { using var f = File.Create(Path.Combine(to, name + ".png")); await map.Picture(f); }
            await Shot("33-map-around");
            await Picture("33-map");
            Need(map.Pins == 3, $"there are {map.Pins} pins");
            await map.Press(0);
            await Ready(() => map.Pins > 3, "pins closer by");
            await Task.Delay(1500);
            await Picture("34-map-closer");
            // Reading: a PDF, text, an archive, and a ZIP with a password.
            Place all = new("all");
            FilesPage.Go(all);
            await At(all);
            var read = FilesPage.Read;
            var plan = (FileEntry)One("Garden plan.pdf");
            await FilesPage.Open(plan);
            await Ready(() => read.PdfDrawn, "the PDF");
            await Shot("29-pdf");
            for (var i = 0; i < 2; i++) read.Press(Key.PageDown, ModifierKeys.None);
            read.Press(Key.OemPlus, ModifierKeys.Control);
            await Task.Delay(600);
            await Shot("30-pdf-closer");
            read.Back();
            await FilesPage.Open(One("Welcome.txt"));
            await Ready(() => read.Page is TextBox { Text.Length: > 20 }, "the text");
            await Shot("31-text");
            read.Back();
            // The list says how many there are before its rows are drawn.
            async Task Press(string name)
            {
                Button? found = null;
                await Ready(() => (found = Under<Button>(read).FirstOrDefault(b => System.Windows.Automation.AutomationProperties.GetName(b) == name)) != null, name);
                found!.RaiseEvent(new(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));
            }
            await FilesPage.Open(One("Project files.zip"));
            await Ready(() => read.Page is DockPanel && read.About == "5 files", "the archive");
            await Shot("32-archive");
            await Press("Drawings");
            await Ready(() => read.About == "2 files", "the folder in the archive");
            await Press("Sizes.csv");
            await Ready(() => read.Page is TextBox, "a file in the archive");
            await Shot("33-inside");
            read.Close();
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                Under<TextBox>(w).First().Text = "Mine";
                Under<PasswordBox>(w).First().Password = "blue";
                await Shot("34-zip", w);
                return true;
            };
            await FilesPage.MakeZip([plan]);
            Need(last == null, "the ZIP wasn't made");
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                Under<PasswordBox>(w).First().Password = "blue";
                await Shot("35-password", w);
                return true;
            };
            await FilesPage.Open(One("Mine.zip"));
            await Ready(() => read.About == "1 file, with a password", "the locked ZIP");
            await Press("Garden plan.pdf");
            await Ready(() => read.PdfDrawn, "the PDF in the locked ZIP");
            read.Close();
            Need(last == null, "reading failed");
            // A file kept on this computer, and not any more.
            FilesPage.Go(new("all"));
            await At(new("all"));
            await FilesPage.KeepOffline([(FileEntry)One("Welcome.txt")]);
            FilesPage.Go(new("offline"));
            await At(new("offline"));
            Need(FilesPage.Entries is [FileEntry { Offline: true }] && last == null, $"{FilesPage.Entries.Count} files are kept offline");
            await Shot("49-offline");
            await FilesPage.KeepOffline([(FileEntry)One("Welcome.txt")]);
            Need(FilesPage.Entries.Count == 0 && last == null, "the offline copy is still there");
            await Shot("49b-no-offline");
            // People: turned on, one gets a name, and a photo that isn't them. Then photos by what they show, and words written in files.
            // The demo knows who's in a photo by its name, and two were renamed above.
            foreach (var f in (await Engine.Ask("list", new { view = "photos", query = "Holiday" }))!["files"]!.AsArray())
                await Engine.Ask("rename", new { key = (string)f!["key"]!, name = (string)f["name"]! == "Holiday 2.jpg" ? "IMG_2047.jpg" : "IMG_2046.jpg" });
            FilesPage.Go(new("people"));
            await At(new("people"));
            await Task.Delay(400);
            await Shot("49c-people-off");
            foreach (var what in new[] { "people", "photos", "text" }) await Engine.Ask("smartSet", new { what, on = true });
            for (var i = 0; i < 200 && (string)(await Engine.Ask("smart"))!["people"]!["state"]! != "ready"; i++) await Task.Delay(100);
            await Task.Delay(1500);
            await Shot("49d-people");
            var most = (string)(await Engine.Ask("people"))![0]!["id"]!;
            FilesPage.Go(new("person", most));
            await At(new("person", most));
            Need(FilesPage.Entries.Count == 4 && last == null, $"the first person is in {FilesPage.Entries.Count} photos");
            FilesPage.Answer = async w => { await Task.Delay(300); Under<TextBox>(w).First().Text = "Maya"; await Shot("49e-name", w); return true; };
            await FilesPage.NamePerson();
            await FilesPage.NotPerson([(FileEntry)One("Harbour.jpg")]);
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49f-same", w); return false; };
            await FilesPage.JoinPerson();
            await Shot("49g-person");
            Need(FilesPage.Entries.Count == 3 && (string)(await Engine.Ask("people"))![0]!["name"]! == "Maya" && last == null, "the person isn't changed");
            FilesPage.Go(new("all"));
            await At(new("all"));
            FilesPage.SearchBox.Text = "mountains";
            await Ready(() => FilesPage.Inside.Photos == 4, "photos that show mountains");
            await Task.Delay(400);
            await Shot("49h-showing");
            FilesPage.SearchBox.Text = "compost";
            await Ready(() => FilesPage.Inside.Written > 0, "files with the word in them");
            await Shot("49i-written");
            FilesPage.SearchBox.Text = "";
            await At(new("all"));
            FilesPage.Answer = async w => { await Task.Delay(1200); Under<ScrollViewer>(w).First(x => x.ScrollableHeight > 0).ScrollToVerticalOffset(760); await Shot("49j-search-settings", w); return false; };
            await FilesPage.ShowSettings();
            Need(last == null, "looking inside files failed");
            FilesPage.Answer = null;
            // Storage: one file is stored twice, another is in the trash.
            var twice = (string)(await Engine.Ask("list", new { view = "all", query = "tickets" }))!["files"]![0]!["key"]!;
            await Engine.Ask("copy", new { keys = new[] { twice }, folder = "/Work" });
            FilesPage.Go(new("storage"));
            await Ready(() => FilesPage.StoragePlace.Content != null, "the storage page");
            await Task.Delay(600);
            await Shot("49k-storage");
            var room = (ScrollViewer)FilesPage.StoragePlace.Content;
            room.ScrollToVerticalOffset(620);
            await Shot("49l-folders");
            room.ScrollToEnd();
            await Shot("49m-largest");
            FilesPage.Go(new("duplicates"));
            await At(new("duplicates"));
            Need(FilesPage.Entries.Count == 2 && ((FileEntry)FilesPage.Entries[1]).Copy && last == null, "the extra copy isn't there");
            FilesPage.Pick([FilesPage.Entries[1].Id]);
            await Shot("49n-twice");
            var extra = new { keys = new[] { FilesPage.Entries[1].Id } };
            await Engine.Ask("trash", extra);
            await Engine.Ask("deleteForever", extra);
            // Telegram chats: the list, a group with topics copied as a whole, two files from another, and one sent.
            var had = (int)(await Engine.Ask("overview"))!["files"]!;
            FilesPage.Go(new("chats"));
            await At(new("chats"));
            await Shot("49o-chats");
            string Chat(string name) => (string)FilesPage.Chat(name)!["id"]!;
            FilesPage.OpenChat(Chat("Street recordings"));
            await At(new("chat", Chat("Street recordings")));
            await Shot("49p-topics");
            await FilesPage.ShowKind(0, 20);
            Need(FilesPage.Entries.Count == 35 && last == null, $"the topic has {FilesPage.Entries.Count} files");
            await FilesPage.ShowKind(0, null);
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49q-copy-all", w); return true; };
            await FilesPage.TakeAll();
            for (var i = 0; i < 300 && (string)(await Engine.Ask("chatCopies"))!["list"]![0]!["state"]! != "done"; i++) await Task.Delay(100);
            await Task.Delay(1200);
            await Shot("49r-copied-all");
            Need((int)(await Engine.Ask("overview"))!["files"]! == had + 130 && last == null, "the group isn't copied");
            FilesPage.OpenChat(Chat("Film club"));
            await At(new("chat", Chat("Film club")));
            FilesPage.Pick(FilesPage.Entries.Take(2).Select(e => e.Id));
            await Shot("49s-chosen");
            await FilesPage.Open(One("Movie night poster.jpg"));
            await Ready(() => viewer.IsVisible && viewer.IsReady, "the photo in the chat");
            await Shot("49t-photo");
            viewer.Close();
            FilesPage.Answer = async w => { await Task.Delay(300); Under<ListBox>(w).First().SelectedIndex = 0; return true; };
            await FilesPage.Take([(FileEntry)One("Watch list.txt")]);
            Need((int)(await Engine.Ask("overview"))!["files"]! == had + 131 && last == null, "the file isn't copied");
            FilesPage.Go(all);
            await At(all);
            FilesPage.Answer = async w => { await Task.Delay(300); Under<TextBox>(w).First().Text = "alex"; await Shot("49u-send", w); return w.Yes.IsEnabled; };
            await FilesPage.Send([(FileEntry)One("Welcome.txt")]);
            await Shot("49v-sent");
            Need((int)(await Engine.Ask("chatFiles", new { chat = Chat("Alex Morgan") }))!["files"]!.AsArray().Count == 1 && last == null, "nothing arrived");
            // Links: no bot yet, a link for a folder and what someone sends with it, then an album of the photos.
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49w-sharing", w); return true; };
            await FilesPage.ShowSharing();
            await Engine.Ask("uploadBotConnect", new { token = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8" });
            var asked = 0;
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot($"49x-upload-link-{++asked}", w); return true; };
            await FilesPage.UploadLink("/Trips", "Trips");
            // (The chat that was copied is news too.)
            for (var i = 0; i < 200 && (string)(await Engine.Ask("backups"))!["news"]!["words"]! != "2 files from Sam Lee arrived in Trips"; i++) await Task.Delay(100);
            Need(last == null && (string)(await Engine.Ask("backups"))!["news"]!["words"]! == "2 files from Sam Lee arrived in Trips", "nothing was sent with the link");
            asked = 0;
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                if (++asked == 1) Under<RadioButton>(w).Last().IsChecked = true;
                await Task.Delay(300);
                await Shot($"49y-album-{asked}", w);
                return true;
            };
            await FilesPage.AlbumLink("/Camera", "Camera");
            Need(last == null && (bool)(await Engine.Ask("albumOf", new { folder = "/Camera" }))!["album"]!["public"]!, "no album was made");
            FilesPage.Answer = async w => { await Task.Delay(500); await Shot("49z-links", w); return true; };
            await FilesPage.ShowSharing();
            // Shared spaces: the list, one of them and its files, who's in it, a new one, joining by link, and adding a file.
            FilesPage.Go(new("spaces"));
            await At(new("spaces"));
            await Task.Delay(500);
            await Shot("49za-spaces");
            Place ours = new("space", "/space:3001"), folderThere = new("space", "/space:3001/Plans");
            FilesPage.Go(ours);
            await At(ours);
            Need(FilesPage.Entries.Count == 3 && last == null, $"the space has {FilesPage.Entries.Count} things");
            FilesPage.Pick([One("Packing list.txt").Id]);
            await Shot("49zb-space");
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49zc-people", w); return true; };
            await FilesPage.SpacePeople();
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49zd-invite", w); return false; };
            await FilesPage.Invite();
            FilesPage.Go(folderThere);
            await At(folderThere);
            FilesPage.Look(false);
            await Shot("49ze-folder");
            FilesPage.Look(true);
            var theirs = FilesPage.Entries.OfType<FileEntry>().First(f => !f.Mine);
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49zf-delete", w); return true; };
            await FilesPage.RemoveShared([theirs]);
            Need(FilesPage.Entries.Count == 1 && last == null, "the shared file isn't deleted");
            FilesPage.Answer = async w => { await Task.Delay(300); Under<ListBox>(w).First().SelectedIndex = 0; await Shot("49zg-move", w); return true; };
            FilesPage.Go(new("space", "/space:3001/Photos"));
            await At(new("space", "/space:3001/Photos"));
            var own = FilesPage.Entries.OfType<FileEntry>().First(f => f.Mine);
            await FilesPage.Put([own], false);
            FilesPage.Go(ours);
            await At(ours);
            Need(One(own.Name) is FileEntry && last == null, "the shared file isn't moved");
            FilesPage.Answer = async w => { await Task.Delay(300); Under<TextBox>(w).First().Text = "Allotment"; return true; };
            await FilesPage.NewSpace();
            await Task.Delay(800);
            await Shot("49zh-made");
            await FilesPage.JoinSpace("https://t.me/+recipes");
            await Task.Delay(800);
            Need(FilesPage.PageTitle.Text == "Recipes" && last == null, "the space isn't joined");
            await Shot("49zi-joined");
            FilesPage.Go(all);
            await At(all);
            FilesPage.Answer = async w => { await Task.Delay(300); await Shot("49zj-add", w); return true; };
            await FilesPage.AddToSpace([(FileEntry)One("Welcome.txt")]);
            Need(last == null, "the file isn't added");
            FilesPage.Answer = null;
            await Engine.Ask("deleteFolder", new { path = "/Street recordings" });
            await Engine.Ask("deleteForever");
            // A folder that's kept up to date, and a copy of the library on another drive.
            var (papers, drive) = (Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "nimbus-walk", "Papers")).FullName, Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "nimbus-walk", "Drive")).FullName);
            await File.WriteAllTextAsync(Path.Combine(papers, "Shopping.txt"), "1 kg apples");
            await Engine.Ask("backupAdd", new { path = papers });
            for (var i = 0; i < 200 && (string?)(await Engine.Ask("backups"))!["list"]![0]!["level"] != "ok"; i++) await Task.Delay(100);
            await Engine.Ask("libraryCopyTo", new { path = drive, go = true });
            var copied = Path.Combine(drive, "Nimbus library", "Backups", "Papers", "Shopping.txt");
            for (var i = 0; i < 300 && !(File.Exists(copied) && ((string)(await Engine.Ask("libraryCopy"))!["title"]!).StartsWith("Up to date")); i++) await Task.Delay(100);
            Need(File.Exists(copied), "the backup or the copy isn't there");
            FilesPage.Answer = async w => { await Task.Delay(1500); await Shot("60-backup", w); return false; };
            await FilesPage.ShowBackup();
            // Pictures from Google Photos, a copy on a second account, and the settings as they are now.
            await FilesPage.DemoImport();
            await Engine.Ask("secondSignIn", new { phone = "+1 555 0177" });
            await Engine.Ask("secondSignIn", new { code = "12345" });
            await Engine.Ask("prefsSave");
            for (var i = 0; i < 200 && !((string?)(await Engine.Ask("secondCopy"))!["copy"]?["title"] ?? "").StartsWith("Up to date"); i++) await Task.Delay(100);
            FilesPage.Answer = async w => { await Task.Delay(1000); Under<ScrollViewer>(w).First().ScrollToEnd(); await Task.Delay(500); await Shot("60b-carry", w); return false; };
            await FilesPage.ShowBackup();
            var pf = (await Engine.Ask("prefs"))![0]!["id"];
            Need((int)(await Engine.Ask("prefsRestore", new { id = (string)pf! }))!["changes"]! == 0 && last == null, "the settings backup is different");
            // The drive, as other apps see it.
            var url = (string)(await Engine.Ask("driveSet", new { on = true }))!["url"]!;
            using (var web = new System.Net.Http.HttpClient()) Need((await web.GetStringAsync(url + "Welcome.txt")).Contains("demo account"), "the drive doesn't answer");
            FilesPage.Answer = async w => { await Task.Delay(500); await Shot("61-drive", w); return false; };
            await FilesPage.ShowDrive();
            Need(last == null, "the drive's window failed");
            await Engine.Ask("driveSet", new { on = false });
            // The icon by the clock: closing the window only hides it.
            Desk.Keep(true);
            Walking = false;
            Close();
            Need(!IsVisible, "the window didn't hide");
            Desk.Open();
            Walking = true;
            Need(IsVisible && last == null, "the window didn't come back");
            Desk.Keep(false);
            FilesPage.Answer = null;
            await Engine.Ask("libraryCopyStop");
            await Engine.Ask("backupRemove", new { id = (string)(await Engine.Ask("backups"))!["list"]![0]!["id"]! });
            Directory.Delete(drive, true);
            Directory.Delete(papers, true);
            // The first page in its other looks, and files kept in Saved Messages.
            FilesPage.Go(home);
            await At(home);
            foreach (var look in new[] { "dashboard", "types", "search", "drive" })
            {
                await Engine.Ask("settings", new { set = new { layout = look } });
                await FilesPage.Changed();
                await Shot($"49-first-{look}");
            }
            // The private vault: set up, a photo, locked, and opened again. Then a PIN.
            Place vault = new("vault");
            FilesPage.Go(vault);
            await At(vault);
            await Shot("50-vault-new");
            asked = 0;
            FilesPage.Answer = async w =>
            {
                await Task.Delay(300);
                foreach (var b in Under<PasswordBox>(w)) b.Password = "garden gate";
                if (Under<CheckBox>(w).FirstOrDefault() is CheckBox saved) { saved.RaiseEvent(new(System.Windows.Controls.Primitives.ButtonBase.ClickEvent)); saved.IsChecked = true; }
                await Shot($"51-vault-{++asked}", w);
                return true;
            };
            await FilesPage.MakeVault();
            Need(asked == 2 && FilesPage.Entries.Count == 5 && last == null, $"the vault has {FilesPage.Entries.Count} files");
            await Shot("52-vault");
            await FilesPage.Open(One("The ring.jpg"));
            await Ready(() => viewer.IsVisible && viewer.IsReady, "the private photo");
            await FilesPage.LockVault();
            Need(!viewer.IsVisible && FilesPage.Entries.Count == 0 && !FilesPage.VaultOpen && last == null, "the vault didn't lock");
            await FilesPage.OpenVault("wrong");
            Need(!FilesPage.VaultOpen && last == null, "a wrong password opened the vault");
            await Shot("53-vault-locked");
            await FilesPage.OpenVault("garden gate");
            Need(FilesPage.Entries.Count == 5 && last == null, "the vault didn't open");
            string Pin(Asking w) => string.Join(" ", Under<PasswordBox>(w).Select(b => b.Password = "2580"));
            FilesPage.Answer = async w => { await Task.Delay(300); Pin(w); await Shot("54-pin", w); return w.Yes.IsEnabled; };
            await FilesPage.ChoosePin();
            await Engine.Ask("settings", new { set = new { protect = true, lockOnOpen = true } });
            Need(FilesPage.Setting("pin") && last == null, "there's no PIN");
            asked = 0;
            FilesPage.Answer = async w => { await Task.Delay(300); Pin(w); await Shot($"55-delete-{++asked}", w); return true; };
            await FilesPage.Trash([One("The ring.jpg")]);
            Need(asked == 2 && FilesPage.Entries.Count == 4 && last == null, "the private photo isn't deleted");
            FilesPage.Answer = async w => { await Task.Delay(300); Under<ScrollViewer>(w).First(x => x.ScrollableHeight > 0).ScrollToVerticalOffset(230); await Shot("56-protection", w); return true; };
            await FilesPage.ShowSettings();
            OpenOrLock(false);
            await TryPin("1111");
            Need(LockPage.IsVisible, "a wrong PIN opened it");
            await Shot("57-locked");
            await TryPin("2580");
            Need(FilesPage.IsVisible, "the PIN doesn't open it");
            FilesPage.Go(home);
            await At(home);
            FilesPage.Answer = async w => { await Shot("58-keep-in", w); return true; };
            await FilesPage.KeepIn(true);
            await Ready(() => FilesPage.IsReady && FilesPage.Entries.Count == 0, "Saved Messages");
            await FilesPage.KeepIn(false);
            await Ready(() => FilesPage.IsReady && FilesPage.Entries.Count > 5, "the channel again");
            Need(last == null, "switching where files are kept");
            // Films Windows can't play by itself, made by the test: converted while they play, also after a jump and with the other sound.
            if (Environment.GetEnvironmentVariable("NIMBUS_ODD") is { Length: > 0 } odd)
                foreach (var (name, why, two) in new[] { ("Night train.mkv", "H.264 video with Dolby Digital sound in MKV form", true), ("Disc.mpg", "MPEG-2 video with MP2 sound in MPEG form", false) })
                {
                    var key = (string)(await Engine.Ask("upload", new { path = Path.Combine(odd, name), name, folder = "/Films" }))!["key"]!;
                    FilesPage.Go(new("recent"));
                    await At(new("recent"));
                    FilesPage.Go(videos);
                    await At(videos);
                    await FilesPage.Open(Files().First(f => f.Id == key));
                    async Task Runs(double past, string what)
                    {
                        for (var i = 0; i < 600 && film.Trouble == "" && film.Deck is not { Ready: true, Picture: not null } | film.Deck?.At <= past; i++) await Task.Delay(50);
                        var said = film.Trouble != "" || film.Deck is not { Ready: true, Picture: not null } || film.Deck.At <= past ? (string?)await Engine.Ask("convertSaid") : "";
                        Need(film.Trouble == "" && film.Deck is { Ready: true, Picture: not null } && film.Deck.At > past, $"{name} {what}: ready {film.Deck?.Ready}, picture {film.Deck?.Picture != null}, at {film.Deck?.At:0.0}, {film.Trouble} {film.Deck?.Why} {said}");
                    }
                    await Runs(1.5, "doesn't play");
                    Need(film.Converted == why, $"{name} is {film.Converted}");
                    Need(Math.Abs(film.Deck!.Long - 40) < 0.5, $"{name} is {film.Deck.Long} long");
                    await Shot($"59-{name[..4]}-converted");
                    film.Deck.Jump(31);
                    await Runs(32, "doesn't go on after a jump");
                    Need(film.Deck.At < 37, $"{name} is at {film.Deck.At} after the jump");
                    await Shot($"59-{name[..4]}-further");
                    if (two)
                    {
                        film.Deck.Jump(10);
                        await Task.Delay(500);
                        await film.Hear(1);
                        await Runs(11, "doesn't play with the other sound");
                        Need(film.Deck.At < 20, $"the other sound starts at {film.Deck.At}");
                    }
                    film.Close();
                }
            await SignOut();
            Need(SignInPage.IsVisible, "still signed in");
        }
        catch (Exception e) { Need(false, e.ToString()); }
        File.WriteAllText(Path.Combine(to, "done.txt"), "All screens done");
        Environment.Exit(0);
    }
}

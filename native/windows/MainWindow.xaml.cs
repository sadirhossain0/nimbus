using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Nimbus;

/// <summary>One line of the list. A folder has a path, a file has a key.</summary>
public sealed record Entry(string Name, string Icon, string Date, string Size, string? Path, string? Key);

public partial class MainWindow : Window
{
    private enum Step { Phone, Code, Password }

    private const string Op = "move";
    private readonly bool demo = Environment.GetCommandLineArgs().Contains("--demo");
    private Step step;
    private string folder = "/";
    private string? parent;
    private bool loaded, moving, busy, refreshing, toldKeep;
    /// <summary>During the walk through the screens, problems are read here instead of shown.</summary>
    private Problem? last;
    private bool walking;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += async (_, _) => { await Start(); await WalkIfAsked(); };
    }

    // ---- start and problems ---------------------------------------------------------------------

    private async Task Start()
    {
        var saved = demo ? null : await Task.Run(Keep.Read);
        // An unreadable saved sign-in shouldn't stop a new one.
        if (!await Begin(saved) && saved != null) await Begin(null);
        if (Loading.IsVisible) ShowStep(Step.Phone);
    }

    private Task<bool> Begin(string? saved) => Guarded(async () =>
    {
        var a = await Engine.Ask("start", new { app = "nimbus", device = Environment.MachineName, saved, demo });
        if ((bool)a!["signedIn"]!) await Enter(); else ShowStep(Step.Phone);
    });

    /// <summary>Shows what went wrong instead of throwing.</summary>
    private async Task<bool> Guarded(Func<Task> work)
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

    private void Tell(Problem p)
    {
        last = p;
        if (walking) return;
        var ask = new Window
        {
            Title = "Nimbus", Owner = this, SizeToContent = SizeToContent.WidthAndHeight, ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false,
        };
        var ok = new Button { Content = "OK", MinWidth = 90, IsDefault = true, IsCancel = true };
        var copy = new Button { Content = "Copy details", Margin = new Thickness(0, 0, 8, 0) };
        copy.Click += (_, _) => { try { Clipboard.SetText($"{p.Message}\nNimbus Preview (Windows {Environment.OSVersion.Version.Build}): {p.Code}"); } catch (System.Runtime.InteropServices.COMException) { } };
        ask.Content = new StackPanel
        {
            Margin = new Thickness(24), MaxWidth = 420,
            Children =
            {
                new TextBlock { Text = p.Message, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 20) },
                new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Children = { copy, ok } },
            },
        };
        ask.ShowDialog();
    }

    private void Save(JsonNode? text)
    {
        if (demo || (string?)text is not string s || Keep.Write(s) || toldKeep) return;
        toldKeep = true;
        Tell(new Problem("Windows couldn't keep your sign-in, so you'll need to sign in again next time.", "KEEP"));
    }

    private void Show(UIElement page)
    {
        foreach (UIElement p in new UIElement[] { Loading, SignInPage, FilesPage }) p.Visibility = p == page ? Visibility.Visible : Visibility.Collapsed;
    }

    // ---- sign-in ---------------------------------------------------------------------------------

    private void ShowStep(Step s, string? hint = null)
    {
        step = s;
        (SignInTitle.Text, SignInText.Text, FieldLabel.Text) = s switch
        {
            Step.Code => ("Enter the code", "Telegram sent a code to your Telegram app.", "Code"),
            Step.Password => ("Enter your password", "Your account has two-step verification." + (hint == null ? "" : $" Hint: {hint}"), "Telegram password"),
            _ => ("Sign in to Nimbus", "Use the phone number of your Telegram account.", "Phone number, like +1 555 0100"),
        };
        Plain.Text = "";
        Secret.Password = "";
        Plain.Visibility = s == Step.Password ? Visibility.Collapsed : Visibility.Visible;
        Secret.Visibility = s == Step.Password ? Visibility.Visible : Visibility.Collapsed;
        Next.Content = s == Step.Phone ? "Next" : "Sign in";
        Other.Visibility = s == Step.Phone ? Visibility.Collapsed : Visibility.Visible;
        Show(SignInPage);
        if (s == Step.Password) Secret.Focus(); else Plain.Focus();
    }

    private async Task Submit(string value)
    {
        if (busy || string.IsNullOrWhiteSpace(value)) return;
        busy = true;
        SignInPage.IsEnabled = false;
        await Guarded(async () =>
        {
            var a = step switch
            {
                Step.Phone => await Engine.Ask("sendCode", new { phone = value }),
                Step.Code => await Engine.Ask("code", new { code = value }),
                _ => await Engine.Ask("password", new { password = value }),
            };
            switch ((string?)a!["step"])
            {
                case "code": ShowStep(Step.Code); break;
                case "password": ShowStep(Step.Password, (string?)a["hint"]); break;
                default: Save(a["saved"]); await Enter(); break;
            }
        });
        busy = false;
        SignInPage.IsEnabled = true;
        if (SignInPage.IsVisible && step != Step.Password) Plain.Focus();
    }

    private async void OnNext(object sender, RoutedEventArgs e) => await Submit(step == Step.Password ? Secret.Password : Plain.Text);
    private async void OnFieldKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        await Submit(step == Step.Password ? Secret.Password : Plain.Text);
    }
    private void OnOther(object sender, RoutedEventArgs e) => ShowStep(Step.Phone);

    private async void OnSignOut(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show(this, "Sign out of this computer?\n\nYour files stay in Telegram.", "Nimbus", MessageBoxButton.OKCancel) == MessageBoxResult.OK) await SignOut();
    }

    private async Task SignOut()
    {
        Show(Loading);
        try { await Engine.Ask("signOut"); } catch (Problem) { }
        try { if (Directory.Exists(Keep.Opened)) Directory.Delete(Keep.Opened, true); } catch (Exception x) when (x is IOException or UnauthorizedAccessException) { }
        await SignedOut();
    }

    private async Task SignedOut()
    {
        if (!demo) Keep.Clear();
        (folder, parent, loaded) = ("/", null, false);
        List.ItemsSource = null;
        ShowStep(Step.Phone);
        try { await Engine.Ask("start", new { app = "nimbus", device = Environment.MachineName, demo }); } catch (Problem) { }
    }

    // ---- files -----------------------------------------------------------------------------------

    private async Task Enter()
    {
        Show(FilesPage);
        await Reload();
    }

    private async Task Reload()
    {
        if (refreshing) return;
        refreshing = true;
        Update();
        await Guarded(async () =>
        {
            Save((await Engine.Ask("ready"))!["saved"]);
            await Engine.Ask("refresh");
            await Browse(folder);
            loaded = true;
        });
        refreshing = false;
        Update();
    }

    private async Task Browse(string path)
    {
        var a = (await Engine.Ask("browse", new { folder = path }))!;
        var folders = a["folders"]!.AsArray().Select(f =>
        {
            var n = (int)f!["files"]!;
            return new Entry((string)f["name"]!, "\uE8B7", "", n == 1 ? "1 file" : $"{n} files", (string)f["path"]!, null);
        });
        var files = a["files"]!.AsArray().Select(f => new Entry(
            (string)f!["name"]!, (string?)f["category"] switch { "image" => "\uE91B", "video" => "\uE714", "audio" => "\uE8D6", _ => "\uE8A5" },
            DateTimeOffset.FromUnixTimeMilliseconds((long)f["date"]!).LocalDateTime.ToString("d"), (bool)f["complete"]! ? Bytes((long)f["size"]!) : "Parts missing", null, (string)f["key"]!));
        List.ItemsSource = folders.Concat(files).ToList();
        folder = (string)a["path"]!;
        parent = (string?)a["parent"];
        FolderTitle.Text = parent == null ? "My files" : folder[(folder.LastIndexOf('/') + 1)..];
        Update();
    }

    private void Update()
    {
        Back.IsEnabled = parent != null;
        Refresh.IsEnabled = !refreshing;
        Upload.IsEnabled = loaded && !moving;
        NoteText.Text = loaded ? "This folder is empty." : refreshing ? "Loading your files…" : "Your files couldn't be loaded.";
        Note.Visibility = loaded && List.Items.Count > 0 ? Visibility.Collapsed : Visibility.Visible;
        Again.Visibility = loaded || refreshing ? Visibility.Collapsed : Visibility.Visible;
        if (string.IsNullOrEmpty(FolderTitle.Text)) FolderTitle.Text = "My files";
    }

    /// <summary>Counted and written the way Windows' own file list does.</summary>
    private static string Bytes(long n)
    {
        string[] units = ["bytes", "KB", "MB", "GB", "TB"];
        double v = n;
        var i = 0;
        for (; v >= 1024 && i < units.Length - 1; i++) v /= 1024;
        return i == 0 ? $"{n} bytes" : $"{v.ToString(v < 10 ? "0.0" : "0")} {units[i]}";
    }

    /// <summary>One upload or download at a time, with its progress.</summary>
    private async Task Move(string title, Func<Task> work)
    {
        if (moving) return;
        moving = true;
        MovingTitle.Text = title;
        MovingProgress.Value = 0;
        MovingBar.Visibility = Visibility.Visible;
        Update();
        var done = false;
        async Task Watch()
        {
            while (!done)
            {
                await Task.Delay(250);
                try
                {
                    var p = await Engine.Ask("progress", new { op = Op });
                    if (p != null && (double)p["total"]! > 0) MovingProgress.Value = (double)p["done"]! / (double)p["total"]!;
                }
                catch (Problem) { }
            }
        }
        var watch = Watch();
        await Guarded(work);
        done = true;
        moving = false;
        MovingBar.Visibility = Visibility.Collapsed;
        Update();
        await watch;
    }

    private async Task Open(Entry e)
    {
        if (e.Path != null) { await Guarded(() => Browse(e.Path)); return; }
        await Move($"Opening {e.Name}", async () =>
        {
            var a = await Engine.Ask("open", new { key = e.Key, cache = Keep.Opened, op = Op });
            if (walking) return;
            try { Process.Start(new ProcessStartInfo((string)a!["path"]!) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { throw new Problem("No app on this computer opened this file.", "NO_APP"); }
        });
    }

    private async Task Send(string[] paths)
    {
        var to = folder;
        if (paths.Length == 0 || !Upload.IsEnabled) return;
        await Move("Uploading", async () =>
        {
            for (var i = 0; i < paths.Length; i++)
            {
                var name = Path.GetFileName(paths[i]);
                MovingTitle.Text = paths.Length > 1 ? $"Uploading {name} ({i + 1} of {paths.Length})" : $"Uploading {name}";
                MovingProgress.Value = 0;
                await Engine.Ask("upload", new { path = paths[i], name, folder = to, op = Op });
                await Browse(folder);
            }
        });
    }

    private async void OnBack(object sender, RoutedEventArgs e) { if (parent != null) await Guarded(() => Browse(parent)); }
    private async void OnRefresh(object sender, RoutedEventArgs e) => await Reload();
    private async void OnCancel(object sender, RoutedEventArgs e) => await Guarded(() => Engine.Ask("cancel", new { op = Op }));
    private async void OnUpload(object sender, RoutedEventArgs e)
    {
        var d = new Microsoft.Win32.OpenFileDialog { Multiselect = true, Title = "Upload files" };
        if (d.ShowDialog(this) == true) await Send(d.FileNames);
    }
    private async void OnListDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left && (e.OriginalSource as FrameworkElement)?.DataContext is Entry x) await Open(x);
    }
    private async void OnListKey(object sender, KeyEventArgs e) { if (e.Key == Key.Enter && List.SelectedItem is Entry x) await Open(x); }
    private void OnWindowKey(object sender, KeyEventArgs e)
    {
        if (!FilesPage.IsVisible) return;
        if (e.Key == Key.F5) OnRefresh(this, e);
        else if (e.Key == Key.Back || (e.Key == Key.System && e.SystemKey == Key.Left)) OnBack(this, e);
        else return;
        e.Handled = true;
    }
    private void OnDragOver(object sender, DragEventArgs e)
    {
        e.Effects = FilesPage.IsVisible && Upload.IsEnabled && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
        e.Handled = true;
    }
    private async void OnDrop(object sender, DragEventArgs e) { if (FilesPage.IsVisible && e.Data.GetData(DataFormats.FileDrop) is string[] files) await Send(files); }

    // ---- the check on GitHub -----------------------------------------------------------------------

    /// <summary>"--demo --shots FOLDER": walks through the app on the made-up account and saves a picture of
    /// each screen. Without the demo engine it does nothing.</summary>
    private async Task WalkIfAsked()
    {
        var args = Environment.GetCommandLineArgs();
        var at = Array.IndexOf(args, "--shots");
        if (!demo || at < 0 || at + 1 >= args.Length) return;
        var to = args[at + 1];
        walking = true;

        void Need(bool ok, string what)
        {
            if (ok) return;
            File.WriteAllText(Path.Combine(to, "failed.txt"), $"{what}. {last?.Message} {last?.Code}");
            Environment.Exit(1);
        }
        async Task Shot(string name)
        {
            await Task.Delay(700);
            var view = (FrameworkElement)Content;
            var image = new RenderTargetBitmap((int)ActualWidth, (int)ActualHeight, 96, 96, PixelFormats.Pbgra32);
            var back = new DrawingVisual();
            using (var d = back.RenderOpen()) 
            {
                // The window's own colour is see-through: Windows draws the material behind it.
                d.DrawRectangle(Brushes.White, null, new Rect(0, 0, ActualWidth, ActualHeight));
                d.DrawRectangle(Background, null, new Rect(0, 0, ActualWidth, ActualHeight));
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
            await Submit("+1 555 0100");
            Need(step == Step.Code, "no code step");
            await Submit("9");
            Need(last?.Code == "PHONE_CODE_INVALID" && step == Step.Code, "a wrong code was taken");
            last = null;
            await Shot("2-code");
            await Submit("12345");
            Need(FilesPage.IsVisible && List.Items.Count == 6, "the files aren't listed");
            await Shot("3-files");
            await Open((Entry)List.Items[0]);
            Need(List.Items.Count == 3 && parent == "/", "the folder isn't shown");
            var mine = Path.Combine(to, "Upload test.txt");
            await File.WriteAllTextAsync(mine, "hello");
            await Send([mine]);
            Need(List.Items.Count == 4 && last == null, "the upload isn't listed");
            await Open(List.Items.Cast<Entry>().First(x => x.Name == "Upload test.txt"));
            Need(last == null, "opening failed");
            await Shot("4-after-upload");
            await SignOut();
            Need(SignInPage.IsVisible, "still signed in");
        }
        catch (Exception e) { Need(false, e.ToString()); }
        File.WriteAllText(Path.Combine(to, "done.txt"), "All screens done");
        Environment.Exit(0);
    }
}

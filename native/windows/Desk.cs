using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using Microsoft.Win32;

namespace Nimbus;

/// <summary>One Nimbus at a time: starting it again brings the window of the first one back.</summary>
public partial class App : Application
{
    public const string Hidden = "--hidden";
    private Mutex? only;
    /// <summary>A newer version, checked by the engine: it installs itself when this one closes.</summary>
    public static string? Installer { get; set; }
    /// <summary>"Restart" was pressed.</summary>
    public static bool Again { get; set; }
    private bool ending;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // The demo account runs beside the real one.
        var name = e.Args.Contains("--demo") ? Me.Name + " demo" : Me.Name;
        only = new(true, name, out var first);
        var show = new EventWaitHandle(false, EventResetMode.AutoReset, name + " show");
        if (!first)
        {
            // Windows lets only the program someone just started bring a window to the front, unless that one says so.
            AllowSetForegroundWindow(-1);
            if (!e.Args.Contains(Hidden)) show.Set();
            Shutdown();
            return;
        }
        var w = new MainWindow();
        MainWindow = w;
        SessionEnding += (_, _) => { w.Desk.Quits = true; ending = true; };
        ThreadPool.RegisterWaitForSingleObject(show, (_, _) => Dispatcher.InvokeAsync(w.Desk.Open), null, -1, false);
        if (e.Args.Contains(Hidden) && w.Desk.Keeps) w.StartHidden(); else w.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        base.OnExit(e);
        only?.Dispose();
        // Not while Windows shuts down: it's still there the next time, and needn't be fetched again.
        if (ending || Installer == null && !Again) return;
        try
        {
            // The switches the current app uses: the same folder as before, no questions, and Nimbus after it if someone pressed "Restart".
            System.Diagnostics.Process.Start(Installer != null
                ? new System.Diagnostics.ProcessStartInfo(Installer, "--updated /S" + (Again ? " --force-run" : "")) { UseShellExecute = true }
                : new(Environment.ProcessPath!, e.ApplicationExitCode == 0 && Environment.GetCommandLineArgs().Contains("--demo") ? "--demo" : ""));
        }
        catch (System.ComponentModel.Win32Exception) { }
    }

    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(int process);
}

/// <summary>What Nimbus does besides its window: an icon by the clock that keeps it running with the window closed, and starting when someone logs in.</summary>
public sealed class Desk
{
    private const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run", Name = Me.Name;
    private const int Pressed = 0x8001;
    private readonly MainWindow main;
    private readonly int again = RegisterWindowMessage("TaskbarCreated");
    private HwndSource? ear;
    private IntPtr picture;
    private string line = "";
    private System.Windows.Threading.DispatcherTimer? look;

    public bool Keeps { get; private set; }
    /// <summary>The person wants the app gone, not only its window. Or Windows is shutting down.</summary>
    public bool Quits { get; set; }

    public Desk(MainWindow main)
    {
        this.main = main;
#if IN_PLACE
        try { FromEarlier(); } catch (Exception e) when (e is UnauthorizedAccessException or System.Security.SecurityException or IOException) { }
#endif
        Keep(FilesPage.Setting("keepRunning"));
        main.Closing += (_, e) =>
        {
            if (!Keeps || Quits || main.Walking) return;
            e.Cancel = true;
            main.FilesPage.Hush();
            main.Hide();
        };
        main.Closed += (_, _) => Keep(false);
        main.IsVisibleChanged += (_, _) => main.FilesPage.Away(!main.IsVisible);
    }

    public void Open()
    {
        if (!main.IsVisible) main.Show();
        if (main.WindowState == WindowState.Minimized) main.WindowState = WindowState.Normal;
        main.Activate();
    }
    public void Quit()
    {
        Quits = true;
        Keep(false);
        Application.Current.Shutdown();
    }

    public void Keep(bool on)
    {
        Keeps = on;
        if (on) Show(); else Hide();
    }
    /// <summary>A notice from Windows. It comes from an icon by the clock, so there is one for a moment if there wasn't.</summary>
    public async void Say(string words)
    {
        Show();
        Tell(1, words);
        var mine = ++saying;
        await Task.Delay(TimeSpan.FromSeconds(30));
        if (mine == saying && !Keeps) Hide();
    }
    private int saying;
    private void Show()
    {
        if (ear == null)
        {
            // A window that's never shown, only to hear what's pressed.
            ear = new(new HwndSourceParameters("Nimbus icon") { WindowStyle = 0, Width = 0, Height = 0 });
            ear.AddHook(Hear);
            Wear();
            Tell(0);
            Logo.Changed += Rewear;
            look = new() { Interval = TimeSpan.FromSeconds(5) };
            look.Tick += async (_, _) => await Look();
            look.Start();
        }
    }
    private void Wear()
    {
        var before = picture;
        picture = Logo.Small(GetSystemMetrics(49));
        if (before != IntPtr.Zero) Logo.DestroyIcon(before);
    }
    private void Rewear()
    {
        if (ear == null) return;
        Wear();
        Tell(1);
    }
    private void Hide()
    {
        if (ear != null)
        {
            Logo.Changed -= Rewear;
            Tell(2);
            look?.Stop();
            ear.Dispose();
            ear = null;
        }
    }
    /// <summary>One line about the backups, for the icon.</summary>
    private async Task Look()
    {
        try
        {
            var a = (await Engine.Ask("line"))!;
            var now = a["at"] == null ? (string)a["words"]! : $"{a["words"]} {FilesPage.Moment(a["at"], "g")}";
            if (now == line || ear == null) return;
            line = now;
            Tell(1);
        }
        catch (Problem) { }
    }
    private void Tell(int what, string? notice = null)
    {
        var tip = line == "" ? "Nimbus" : $"Nimbus · {line}";
        var d = new Data { Size = Marshal.SizeOf<Data>(), Window = ear!.Handle, Id = 1, Flags = 7, Message = Pressed, Icon = picture, Tip = tip.Length > 127 ? tip[..127] : tip };
        if (notice != null) (d.Flags, d.InfoTitle, d.Info) = (7 | 0x10, "Nimbus", notice.Length > 255 ? notice[..255] : notice);
        Shell_NotifyIcon(what, ref d);
    }
    private IntPtr Hear(IntPtr window, int message, IntPtr w, IntPtr l, ref bool handled)
    {
        // Windows' own taskbar was started again: it has forgotten the icon.
        if (message == again) Tell(0);
        if (message != Pressed) return IntPtr.Zero;
        handled = true;
        // Also when the notice was clicked.
        if ((int)l is 0x202 or 0x203 or 0x405) Open();
        else if ((int)l == 0x205) Menu();
        return IntPtr.Zero;
    }
    private void Menu()
    {
        var menu = new ContextMenu { Placement = System.Windows.Controls.Primitives.PlacementMode.MousePoint };
        if (line != "")
        {
            menu.Items.Add(new MenuItem { Header = new TextBlock { Text = line }, IsEnabled = false });
            menu.Items.Add(new Separator());
        }
        var open = new MenuItem { Header = "Open Nimbus", FontWeight = FontWeights.SemiBold };
        open.Click += (_, _) => Open();
        var quit = new MenuItem { Header = "Quit Nimbus" };
        quit.Click += (_, _) => Quit();
        menu.Items.Add(open);
        menu.Items.Add(new Separator());
        menu.Items.Add(quit);
        // Without this it wouldn't go away when something else is clicked.
        SetForegroundWindow(ear!.Handle);
        menu.IsOpen = true;
    }

    public static bool AtLogin
    {
        get { using var k = Registry.CurrentUser.OpenSubKey(Run); return k?.GetValue(Name) != null; }
        set
        {
            using var k = Registry.CurrentUser.CreateSubKey(Run);
            if (value) k.SetValue(Name, $"\"{Environment.ProcessPath}\" {App.Hidden}"); else k.DeleteValue(Name, false);
        }
    }

#if IN_PLACE
    /// <summary>The app before this one has its own entry for starting at login: it becomes this one's, or "Start when I log in" couldn't turn it off.</summary>
    private static void FromEarlier()
    {
        using var k = Registry.CurrentUser.CreateSubKey(Run);
        foreach (var other in k.GetValueNames().Where(n => n != Name && k.GetValue(n) is string s && s.EndsWith($"\\{Name}.exe\" {App.Hidden}", StringComparison.OrdinalIgnoreCase)))
        {
            // Turned off in Windows's own list, it stays off: the first byte is odd then.
            using var said = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run");
            if (said?.GetValue(other) is not byte[] { Length: > 0 } b || b[0] % 2 == 0) AtLogin = true;
            k.DeleteValue(other, false);
        }
    }
#endif

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Data
    {
        public int Size;
        public IntPtr Window;
        public int Id, Flags, Message;
        public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public int State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Info;
        public int Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string InfoTitle;
        public int InfoFlags;
        public Guid Guid;
        public IntPtr Balloon;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIcon(int what, ref Data data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr LoadImage(IntPtr module, IntPtr name, int type, int wide, int high, int how);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int which);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
}

public partial class FilesPage
{
    /// <summary>Nothing plays on with the window gone.</summary>
    public void Hush()
    {
        if (Films.Now != null) Films.Close();
        Music.Stop();
    }

    /// <summary>The files as a drive in File Explorer and other apps.</summary>
    public async Task ShowDrive()
    {
        var body = new StackPanel { Margin = new Thickness(0, 0, 14, 0) };
        TextBlock Words(string t, double above = 0) => new() { Text = t, TextWrapping = TextWrapping.Wrap, FontSize = 12, Opacity = 0.8, Margin = new Thickness(0, above, 0, 0) };
        var on = new CheckBox { Content = "Open Nimbus as a drive" };
        var wrong = Words("", 4);
        wrong.SetResourceReference(TextBlock.ForegroundProperty, "SystemFillColorCriticalBrush");
        var rest = new StackPanel();
        body.Children.Add(Words("Your folders show up in File Explorer, and other apps can open files straight from Nimbus."));
        body.Children.Add(on);
        body.Children.Add(wrong);
        body.Children.Add(rest);
        on.Margin = new Thickness(0, 10, 0, 0);
        var at = Asking.Field(rest, "Drive address");
        at.IsReadOnly = true;
        at.GotKeyboardFocus += (_, _) => at.SelectAll();
        var copy = new Button { Content = "Copy", MinWidth = 90 };
        var renew = new Button { Content = "New address…", Margin = new Thickness(8, 0, 0, 0) };
        rest.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0), Children = { copy, renew } });
        rest.Children.Add(Words("In File Explorer, right-click This PC, choose Map network drive, paste the address as the folder and choose Finish. Windows opens files up to 50 MB this way unless its limit is raised. Apps like RaiDrive or rclone have no such limit.", 14));
        rest.Children.Add(Words("It's only for reading: open and copy files from it, and add or change files in Nimbus. It works while Nimbus is running, only on this computer. Trash, earlier versions and your vault aren't in it, and it's closed while Nimbus is locked.", 8));

        void Draw(JsonNode v)
        {
            on.IsChecked = (bool)v["on"]!;
            (at.Text, wrong.Text) = ((string?)v["url"] ?? "", (string?)v["error"] ?? "");
            rest.Visibility = at.Text == "" ? Visibility.Collapsed : Visibility.Visible;
            wrong.Visibility = wrong.Text == "" ? Visibility.Collapsed : Visibility.Visible;
        }
        async Task Set(object how) => await Main.Guarded(async () => Draw((await Engine.Ask("driveSet", how))!));
        if (!await Main.Guarded(async () => Draw((await Engine.Ask("drive"))!))) return;
        on.Click += async (_, _) => await Set(new { on = on.IsChecked == true });
        copy.Click += (_, _) => { try { Clipboard.SetText(at.Text); copy.Content = "Copied"; } catch (COMException) { } };
        var w = new Asking(Main, "Nimbus as a drive", "", "Close", Scroll(body), no: null, wide: 480);
        var again = false;
        renew.Click += (_, _) => { again = true; w.Finish(); };
        await Ask(w);
        if (!again) return;
        if (await Ask(new Asking(Main, "New drive address?", "The current address stops working. Drives you mapped with it need the new one.", "New address")))
            await Main.Guarded(() => Engine.Ask("driveSet", new { on = true, renew = true }));
        await ShowDrive();
    }

    private void Running(Func<string, string, FrameworkElement, TextBlock> row)
    {
        var keep = new CheckBox { IsChecked = Main.Desk.Keeps, MinWidth = 0 };
        var login = new CheckBox { IsChecked = Desk.AtLogin, IsEnabled = Main.Desk.Keeps, MinWidth = 0 };
        row("Keep running when the window is closed", "Folder backup, uploads and the drive carry on. Open or quit Nimbus from its icon by the clock.", keep);
        var words = row("Start when I log in", "", login);
        void Say()
        {
            words.Text = login.IsEnabled ? "Starts without a window" : "Turn on “Keep running” first";
            words.Visibility = Visibility.Visible;
        }
        void Login(bool to)
        {
            try { Desk.AtLogin = to; }
            catch (Exception e) when (e is UnauthorizedAccessException or System.Security.SecurityException or IOException) { Toast($"Couldn't change that: {e.Message}"); }
            login.IsChecked = Desk.AtLogin;
        }
        Say();
        keep.Click += async (_, _) =>
        {
            var to = keep.IsChecked == true;
            if (!await Set(new { keepRunning = to })) return;
            Main.Desk.Keep(to);
            login.IsEnabled = to;
            if (!to && login.IsChecked == true) Login(false);
            Say();
        };
        login.Click += (_, _) => Login(login.IsChecked == true);
    }
}

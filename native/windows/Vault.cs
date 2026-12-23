using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Windows.Security.Credentials.UI;

namespace Nimbus;

/// <summary>What a password field needs around it: a name, an error, and Enter.</summary>
public static class Fields
{
    public static PasswordBox Secret(Panel at, string name)
    {
        var label = Asking.Label(name);
        var field = new PasswordBox();
        AutomationProperties.SetLabeledBy(field, label);
        at.Children.Add(label);
        at.Children.Add(field);
        return field;
    }
    public static bool Digits(string t) => t.Length is >= 4 and <= 8 && t.All(char.IsAsciiDigit);
}

/// <summary>Everything in the way of something: a sign, what it is, and what opens it.</summary>
public sealed class Door : StackPanel
{
    public Door(string title, string about)
    {
        (Width, VerticalAlignment, HorizontalAlignment) = (360, VerticalAlignment.Center, HorizontalAlignment.Center);
        var sign = new TextBlock { Text = "\uE72E", FontSize = 44, Opacity = 0.6, HorizontalAlignment = HorizontalAlignment.Center, FontFamily = new FontFamily("Segoe Fluent Icons, Segoe MDL2 Assets") };
        Children.Add(sign);
        Children.Add(new TextBlock { Text = title, FontSize = 24, FontWeight = FontWeights.SemiBold, TextAlignment = TextAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 12, 0, 6) });
        Children.Add(new TextBlock { Text = about, Opacity = 0.75, TextAlignment = TextAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 14) });
    }
    public TextBlock Wrong { get; } = new() { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 10, 0, 0), Visibility = Visibility.Collapsed };
    public void AddWrong()
    {
        Wrong.SetResourceReference(TextBlock.ForegroundProperty, "SystemFillColorCriticalBrush");
        AutomationProperties.SetLiveSetting(Wrong, AutomationLiveSetting.Assertive);
        Children.Add(Wrong);
    }
    public void Say(string words)
    {
        Wrong.Text = words;
        Wrong.Visibility = words == "" ? Visibility.Collapsed : Visibility.Visible;
    }
    public Button Press(string words, bool main, Func<Task> act)
    {
        var b = new Button { Content = words, HorizontalAlignment = HorizontalAlignment.Stretch, Margin = new Thickness(0, main ? 16 : 8, 0, 0) };
        if (main) b.SetResourceReference(StyleProperty, "AccentButtonStyle");
        b.Click += async (_, _) => await act();
        Children.Add(b);
        return b;
    }
}

/// <summary>The private vault, and the PIN: asking for them, choosing them, and locking again. The engine does the encrypting.</summary>
public partial class FilesPage
{
    /// <summary>What the engine says: none, locked or open.</summary>
    private string vault = "";
    public bool InVault => place.View == "vault";
    public bool VaultOpen => vault == "open";
    private Door? newVault, shut;
    private PasswordBox? word;
    private DispatcherTimer? soon;

    /// <summary>Shows what's there while the vault isn't open, or takes it away.</summary>
    private void ShowDoor(bool on)
    {
        if (!on) { DoorPlace.Content = null; return; }
        if (newVault == null)
        {
            newVault = new("Your private vault", "A locked space for files only you can open.");
            foreach (var (icon, words) in new[] { ("\uEA18", "Encrypted on this computer before anything is uploaded"), ("\uE72E", "Not even Telegram can see the names or what's inside"), ("\uE8D7", "Opens with a password only you know"), ("\uE7BA", "Without the password or the recovery key, nobody can open it") })
            {
                var sign = new TextBlock { Text = icon, FontFamily = (FontFamily)Resources["Icons"], FontSize = 16, Width = 30, Margin = new Thickness(0, 1, 0, 0) };
                sign.SetResourceReference(TextBlock.ForegroundProperty, "AccentTextFillColorPrimaryBrush");
                DockPanel.SetDock(sign, Dock.Left);
                newVault.Children.Add(new DockPanel { Margin = new Thickness(0, 5, 0, 5), Children = { sign, new TextBlock { Text = words, TextWrapping = TextWrapping.Wrap } } });
            }
            newVault.Press("Set up vault", true, MakeVault);
            shut = new("Vault is locked", "Enter your vault password to see your private files.");
            word = Fields.Secret(shut, "Vault password");
            shut.AddWrong();
            word.KeyDown += async (_, e) => { if (e.Key == Key.Enter) { e.Handled = true; await OpenVault(word.Password); } };
            shut.Press("Unlock", true, () => OpenVault(word.Password));
            shut.Press("Forgot password? Use recovery key", false, OpenWithKey);
        }
        DoorPlace.Content = vault == "none" ? newVault : shut;
        if (vault != "none") Dispatcher.InvokeAsync(() => word!.Focus(), DispatcherPriority.Loaded);
    }

    public async Task OpenVault(string password)
    {
        if (password == "" || !shut!.IsEnabled) return;
        await Unlock(new { password }, "Wrong password");
    }
    private async Task<bool> Unlock(object with, string wrong)
    {
        shut!.IsEnabled = false;
        shut.Say("");
        var open = false;
        await Main.Guarded(async () =>
        {
            try { await Engine.Ask("vaultOpen", with); open = true; }
            catch (Problem p) when (p.Code == "VAULT_WRONG") { shut.Say(wrong); }
        });
        shut.IsEnabled = true;
        if (open) { word!.Password = ""; await List(true); await LookForUnfinished(); }
        else { word!.Focus(); word.SelectAll(); }
        return open;
    }
    private async Task OpenWithKey()
    {
        if (await AskSecret("Use your recovery key", "The key you saved when you set up the vault.", ["Recovery key"], "Open vault", t => t[0].Trim() != "") is not [var code]) return;
        if (await Unlock(new { code = code.Trim() }, "That recovery key doesn't open this vault."))
            await NewVaultPassword("Choose a new vault password", "You opened the vault with the recovery key. The recovery key stays the same.");
    }

    private static bool LongEnough(string[] t) => t[0].EnumerateRunes().Count() >= 8 && t[0] == t[1];

    public async Task MakeVault()
    {
        if (await AskSecret("Choose a vault password", "At least 8 characters. Use something you don't use anywhere else.", ["Password", "Password again"], "Set up vault", LongEnough) is not [var password, _]) return;
        newVault!.IsEnabled = false;
        string? code = null;
        await Run("Setting up your vault", async job => code = (string)(await Engine.Ask("vaultCreate", new { password, op = job.Op }))!["code"]!);
        newVault.IsEnabled = true;
        // It's shown this one time.
        if (code != null) await ShowRecoveryKey(code);
        await List(true);
    }
    private async Task ShowRecoveryKey(string code)
    {
        var key = new TextBox { Text = code, IsReadOnly = true, FontFamily = new FontFamily("Cascadia Mono, Consolas"), FontSize = 15, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center, Padding = new Thickness(10) };
        AutomationProperties.SetName(key, "Recovery key");
        var saved = new CheckBox { Content = "I saved my recovery key somewhere safe", Margin = new Thickness(0, 12, 0, 0) };
        var copy = new Button { Content = "Copy" };
        copy.Click += (_, _) => { try { Clipboard.SetText(code); copy.Content = "Copied"; } catch (System.Runtime.InteropServices.COMException) { } };
        var w = new Asking(Main, "Save your recovery key", "If you forget the password, this key is the only other way in. Nimbus can't show it again.", "Done", new StackPanel { Children = { key, saved } }, copy, no: null, wide: 420);
        w.Yes.IsEnabled = false;
        saved.Click += (_, _) => w.Yes.IsEnabled = saved.IsChecked == true;
        // Not closed by accident: it can't be shown again.
        w.Closing += (_, e) => e.Cancel = !Main.Walking && saved.IsChecked != true;
        await Ask(w);
    }
    public async Task NewVaultPassword(string title, string about)
    {
        if (await AskSecret(title, about, ["New password", "New password again"], "Save", LongEnough) is not [var password, _]) return;
        if (await Main.Guarded(() => Engine.Ask("vaultPassword", new { password }))) Toast("Vault password changed");
    }

    /// <summary>Nothing from the vault stays on screen, or on this computer's disk.</summary>
    public async Task LockVault()
    {
        if (InVault)
        {
            foreach (Window w in Main.OwnedWindows) w.Close();
            if (Read.IsVisible) Read.Close();
            SearchBox.Text = "";
        }
        if (editor.IsVisible && Photo.Now is { Vault: true }) editor.Leave();
        if (Photo.Now is { Vault: true }) Photo.Close();
        if (Films.Now is { Vault: true }) Films.Close();
        if (Music.Now is { Vault: true }) Music.Stop();
        Thumb.Forget();
        await Main.Guarded(() => Engine.Ask("vaultLock"));
        await List(true);
    }
    private async void OnLock(object sender, RoutedEventArgs e) => await LockVault();

    /// <summary>Out of sight for a minute, and it's locked.</summary>
    public void Away(bool on)
    {
        soon?.Stop();
        soon = null;
        if (!on || !VaultOpen) return;
        soon = new() { Interval = TimeSpan.FromMinutes(1) };
        soon.Tick += async (_, _) => { soon?.Stop(); if (VaultOpen) await LockVault(); };
        soon.Start();
    }

    private async Task DeletePrivate(IReadOnlyList<FileEntry> files)
    {
        if (!await Ask($"Delete {Of(files)} for good?", "The vault has no trash. This deletes from Telegram and can't be undone.", "Delete for good") || !await Allowed("Delete forever")) return;
        await Change("Deleting", "vaultDelete", new { keys = Keys(files) }, _ => Toast("Deleted for good"));
    }

    // ---- the PIN ---------------------------------------------------------------------------------

    public static bool Setting(string name)
    {
        try { return (bool?)Engine.Now("settings", new { })?[name] ?? false; } catch (Problem) { return false; }
    }

    /// <summary>A window with password fields. <paramref name="fits"/> says when its button can be pressed.</summary>
    private async Task<string[]?> AskSecret(string title, string about, string[] fields, string yes, Func<string[], bool> fits)
    {
        var body = new StackPanel();
        PasswordBox[] all = [.. fields.Select(f => Fields.Secret(body, f))];
        string[] Now() => [.. all.Select(b => b.Password)];
        var w = new Asking(Main, title, about, yes, body);
        w.Yes.IsEnabled = false;
        for (var i = 0; i < all.Length; i++)
        {
            var next = i + 1 < all.Length ? all[i + 1] : null;
            all[i].PasswordChanged += (_, _) => w.Yes.IsEnabled = fits(Now());
            // Enter goes on to the next field, and from the last one it's the button.
            all[i].PreviewKeyDown += (_, e) => { if (e.Key == Key.Enter && next != null) { next.Focus(); e.Handled = true; } };
        }
        w.Loaded += (_, _) => all[0].Focus();
        return await Ask(w) ? Now() : null;
    }

    /// <summary>Whether it may go on: at once, or after the PIN if the person wanted to be asked for that.</summary>
    public async Task<bool> Allowed(string why)
    {
        if (!Setting("pin") || !Setting("protect")) return true;
        if (Setting("biometric") && await Hello.Ask(Main, why)) return true;
        while (true)
        {
            if (await AskSecret("Enter your PIN", why, ["PIN"], "OK", t => t[0] != "") is not [var pin]) return false;
            try { await Engine.Ask("pinCheck", new { pin }); return true; }
            catch (Problem p) { why = p.Message; if (Main.Walking) return false; }
        }
    }

    public async Task ChoosePin()
    {
        var had = Setting("pin");
        string[] fields = had ? ["The PIN now", "New PIN", "New PIN again"] : ["PIN", "PIN again"];
        if (await AskSecret(had ? "Change your PIN" : "Choose a PIN", "4 to 8 digits", fields, "Save", t => Fields.Digits(t[^1]) && t[^1] == t[^2]) is not string[] t) return;
        if (await Main.Guarded(() => Engine.Ask("pinSet", new { pin = had ? t[0] : null, @new = t[^1] }))) Toast("PIN set");
    }
    private async Task RemovePin()
    {
        if (await AskSecret("Remove your PIN?", "Nimbus won't ask for it any more, anywhere.", ["The PIN now"], "Remove", t => t[0] != "") is not [var pin]) return;
        if (await Main.Guarded(() => Engine.Ask("pinSet", new { pin }))) Toast("PIN removed");
    }

    /// <summary>Its part of the settings.</summary>
    private void Protection(JsonNode s, Func<string, string, FrameworkElement, TextBlock> row, Func<string, Func<Task>, Button> leave, Func<string, Func<bool, object>, CheckBox> tick)
    {
        var has = (bool)s["pin"]!;
        var pin = new StackPanel { Orientation = Orientation.Horizontal };
        if (has) pin.Children.Add(leave("Remove", RemovePin));
        pin.Children.Add(leave(has ? "Change" : "Set a PIN", ChoosePin));
        if (has) ((Button)pin.Children[0]).Margin = new Thickness(0, 0, 8, 0);
        row("PIN", "It protects this app on this computer. Your files are still visible in Telegram itself.", pin);
        CheckBox With(string name, Func<bool, object> set) { var c = tick(name, set); c.IsEnabled = has; return c; }
        row("Ask for the PIN when Nimbus opens", "", With("lockOnOpen", on => new { lockOnOpen = on }));
        row("Ask for the PIN before changes", "Deleting, renaming and signing out", With("protect", on => new { protect = on }));
        row("Use Windows Hello instead", "Your face, fingerprint or the PIN of this computer", With("biometric", on => new { biometric = on }));
        row("Ask before moving to the trash", "", tick("confirmDelete", on => new { confirmDelete = on }));
        if (VaultOpen) row("Private vault", "Open. It locks a minute after you leave Nimbus.", leave("Change password", () => NewVaultPassword("Change vault password", "Files stay as they are; only the password that opens the vault changes.")));
    }
}

/// <summary>The face, fingerprint or PIN someone signs in to Windows with.</summary>
public static class Hello
{
    public static async Task<bool> Ask(Window w, string why)
    {
        // Computers without it throw in ways of their own: then Nimbus's PIN is asked for.
        try
        {
            if (await UserConsentVerifier.CheckAvailabilityAsync() != UserConsentVerifierAvailability.Available) return false;
            return await UserConsentVerifierInterop.RequestVerificationForWindowAsync(new WindowInteropHelper(w).Handle, why) == UserConsentVerificationResult.Verified;
        }
        catch (Exception) { return false; }
    }
}

/// <summary>In front of the files until the PIN is right.</summary>
public partial class MainWindow
{
    private Door? gate;
    private PasswordBox? pin;
    private bool known;

    /// <summary>Shows the files, or first asks for the PIN.</summary>
    private void OpenOrLock(bool known)
    {
        if (!FilesPage.Setting("pin") || !FilesPage.Setting("lockOnOpen")) { Enter(known); return; }
        this.known = known;
        if (gate == null)
        {
            gate = new("Nimbus is locked", "Enter your PIN to open it.");
            pin = Fields.Secret(gate, "PIN");
            gate.AddWrong();
            pin.KeyDown += async (_, e) => { if (e.Key == Key.Enter) { e.Handled = true; await TryPin(pin.Password); } };
            gate.Press("Unlock", true, () => TryPin(pin.Password));
            gate.Press("Forgot your PIN? Sign out", false, FilesPage.SignOutWindow);
            LockPage.Content = gate;
        }
        (pin!.Password, gate.IsEnabled) = ("", true);
        gate.Say("");
        Show(LockPage);
        pin.Focus();
        if (FilesPage.Setting("biometric") && !Walking) WhenSeen(async () =>
        {
            if (!LockPage.IsVisible || !await Hello.Ask(this, "Open Nimbus") || !LockPage.IsVisible) return;
            await Guarded(() => Engine.Ask("unlocked"));
            Enter(known);
        });
    }
    private async Task TryPin(string value)
    {
        if (value == "" || !gate!.IsEnabled) return;
        gate.IsEnabled = false;
        string? wrong = null;
        try { await Engine.Ask("pinCheck", new { pin = value }); } catch (Problem p) { wrong = p.Message; }
        gate.IsEnabled = true;
        pin!.Password = "";
        if (wrong == null) { Enter(known); return; }
        gate.Say(wrong);
        pin.Focus();
    }
}

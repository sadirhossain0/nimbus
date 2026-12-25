using System.Windows;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace Nimbus;

/// <summary>The logo, light or dark like the app: on the window, the taskbar and by the clock.</summary>
public static class Logo
{
    private static bool? worn;
    /// <summary>When it's the other one now.</summary>
    public static event Action? Changed;
    /// <summary>The largest one of it.</summary>
    public static BitmapFrame Picture => BitmapDecoder.Create(From(Theme.Dark), BitmapCreateOptions.None, BitmapCacheOption.OnLoad).Frames.MaxBy(f => f.PixelWidth)!;
    private static Uri From(bool dark) => new($"pack://application:,,,/nimbus-{(dark ? "dark" : "light")}.ico");
    public static void Follow()
    {
        SystemEvents.UserPreferenceChanged += (_, e) =>
        {
            if (e.Category == UserPreferenceCategory.General) Application.Current?.Dispatcher.BeginInvoke(Wear);
        };
        Wear();
    }
    public static void Wear()
    {
        if (worn == Theme.Dark || Application.Current.MainWindow is not { } w) return;
        worn = Theme.Dark;
        w.Icon = BitmapFrame.Create(From(Theme.Dark));
        Changed?.Invoke();
    }
    /// <summary>One size of it, as Windows wants it for the icon by the clock.</summary>
    public static IntPtr Small(int size)
    {
        using var from = Application.GetResourceStream(From(Theme.Dark))!.Stream;
        using var all = new System.IO.MemoryStream();
        from.CopyTo(all);
        var b = all.ToArray();
        // A line of sixteen bytes for each size: how wide (0 is 256), how long, and where.
        var best = Enumerable.Range(0, BitConverter.ToUInt16(b, 4)).Select(i => 6 + 16 * i)
            .Select(o => (Wide: b[o] == 0 ? 256 : b[o], Long: BitConverter.ToInt32(b, o + 8), At: BitConverter.ToInt32(b, o + 12)))
            .OrderBy(p => p.Wide < size).ThenBy(p => Math.Abs(p.Wide - size)).First();
        return CreateIconFromResourceEx(b[best.At..(best.At + best.Long)], best.Long, true, 0x30000, size, size, 0);
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern IntPtr CreateIconFromResourceEx(byte[] bits, int length, bool icon, int version, int wide, int high, int how);
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
}

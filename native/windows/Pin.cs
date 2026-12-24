#if IN_PLACE
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace Nimbus;

/// <summary>The name Windows knows the app before this one by on the taskbar. Someone who pinned that one has this one under the same icon.</summary>
public static class Pin
{
#if TV
    private const string Id = "app.nimbus.tv";
#else
    private const string Id = "app.nimbus.desktop";
#endif
    /// <summary>Before the first window.</summary>
    public static void Name() => SetCurrentProcessExplicitAppUserModelID(Id);

    /// <summary>The installer can't write it into its shortcuts, and what's pinned from one has to match, too.</summary>
    public static void Shortcuts()
    {
        foreach (var folder in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory })
        {
            var at = Path.Combine(Environment.GetFolderPath(folder), Me.Name + ".lnk");
            if (!File.Exists(at)) continue;
            object? link = null;
            try
            {
                link = Activator.CreateInstance(Type.GetTypeFromCLSID(new("00021401-0000-0000-C000-000000000046"))!)!;
                ((IPersistFile)link).Load(at, 2);
                var store = (Properties)link;
                var key = new Key { Set = new("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Number = 5 };
                store.GetValue(ref key, out var now);
                var same = now.Kind == 31 && Marshal.PtrToStringUni(now.Text) == Id;
                PropVariantClear(ref now);
                if (same) continue;
                var v = new Value { Kind = 31, Text = Marshal.StringToCoTaskMemUni(Id) };
                try { store.SetValue(ref key, ref v); store.Commit(); }
                finally { PropVariantClear(ref v); }
                ((IPersistFile)link).Save(at, true);
            }
            catch (Exception e) when (e is COMException or IOException or UnauthorizedAccessException or InvalidCastException) { }
            finally { if (link != null) Marshal.FinalReleaseComObject(link); }
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)] private struct Key { public Guid Set; public uint Number; }
    [StructLayout(LayoutKind.Explicit, Size = 24)] private struct Value { [FieldOffset(0)] public ushort Kind; [FieldOffset(8)] public IntPtr Text; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface Properties
    {
        void GetCount(out uint count);
        void GetAt(uint n, out Key key);
        void GetValue(ref Key key, out Value value);
        void SetValue(ref Key key, ref Value value);
        void Commit();
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern int SetCurrentProcessExplicitAppUserModelID(string id);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref Value value);
}
#endif

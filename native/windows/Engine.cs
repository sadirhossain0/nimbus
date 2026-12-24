using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Nimbus;

public sealed class Problem(string text, string code, bool signedOut = false) : Exception(text)
{
    public string Code { get; } = code;
    public bool SignedOut { get; } = signedOut;
}

/// <summary>The shared engine (native/core): JSON text in, JSON text out. Nimbus TV has its own around it, and this same file.</summary>
public static class Engine
{
#if TV
    [DllImport("nimbus_tv_core", EntryPoint = "nimbustv_call", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr nimbus_call([MarshalAs(UnmanagedType.LPUTF8Str)] string request);
    [DllImport("nimbus_tv_core", EntryPoint = "nimbustv_free", CallingConvention = CallingConvention.Cdecl)]
    private static extern void nimbus_free(IntPtr result);
#else
    [DllImport("nimbus_core", CallingConvention = CallingConvention.Cdecl)]
    private static extern IntPtr nimbus_call([MarshalAs(UnmanagedType.LPUTF8Str)] string request);
    [DllImport("nimbus_core", CallingConvention = CallingConvention.Cdecl)]
    private static extern void nimbus_free(IntPtr result);
#endif

    /// <summary>Asks away from the thread that draws. Answers what's under "ok".</summary>
    public static async Task<JsonNode?> Ask(string call, object? fields = null)
    {
        var request = JsonSerializer.SerializeToNode(fields ?? new { })!.AsObject();
        request["call"] = call;
        var text = request.ToJsonString();
        // Its own thread: a call waits for Telegram, and the shared ones aren't meant for waiting.
        var answer = await Task.Factory.StartNew(() =>
        {
            return Call(text);
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        return Read(answer);
    }
    /// <summary>Only for what doesn't wait for anything, before there's a window.</summary>
    public static JsonNode? Now(string call, object fields)
    {
        var request = JsonSerializer.SerializeToNode(fields)!.AsObject();
        request["call"] = call;
        return Read(Call(request.ToJsonString()));
    }

    private static string Call(string text)
    {
        var p = nimbus_call(text);
        try { return Marshal.PtrToStringUTF8(p)!; } finally { nimbus_free(p); }
    }
    private static JsonNode? Read(string answer)
    {
        var a = JsonNode.Parse(answer)!;
        if (a["error"] is JsonNode e) throw new Problem((string)e!, (string?)a["code"] ?? "", (bool?)a["signedOut"] ?? false);
        return a["ok"];
    }
}

/// <summary>A build made with NIMBUS_RELEASE takes the current app's place. Any other is a Preview, which runs beside it.</summary>
public static class Me
{
#if TV
    private const string App = "Nimbus TV";
#else
    private const string App = "Nimbus";
#endif
#if IN_PLACE
    public const string Name = App;
#else
    public const string Name = App + " Preview";
#endif
}

/// <summary>The sign-in, locked by Windows to this person's account on this computer.</summary>
public static class Keep
{
    /// <summary>The earlier app's is in the roaming folder.</summary>
    public static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Me.Name);
    /// <summary>The engine's: the file list, pictures and opened files. It empties this on signing out.</summary>
    public static readonly string Cache = Path.Combine(Folder, "cache");
    private static readonly string File_ = Path.Combine(Folder, "sign-in.bin");

    public static string? Read()
    {
        try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(File_), null, DataProtectionScope.CurrentUser)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException) { return null; }
    }

    public static bool Write(string text)
    {
        try
        {
            Directory.CreateDirectory(Folder);
            var part = File_ + ".part";
            File.WriteAllBytes(part, ProtectedData.Protect(Encoding.UTF8.GetBytes(text), null, DataProtectionScope.CurrentUser));
            File.Move(part, File_, true);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException) { return false; }
    }

    public static void Clear()
    {
        try { File.Delete(File_); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}

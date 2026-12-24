// Calls the engine from C#. Run by .github/workflows/native.yml.
using System.Runtime.InteropServices;
using System.Text.Json;

Console.OutputEncoding = System.Text.Encoding.UTF8;
var caption = Engine.Call("""{"call":"buildCaption","app":"nimbus","name":"ünï 😀.pdf","meta":{"v":1,"p":"/日本"}}""");
Console.WriteLine(caption);
if (!caption.Contains("📄 ünï 😀.pdf") || !caption.Contains("📂 /日本")) throw new Exception("text was damaged on the way");
if (!Engine.Call("nonsense").Contains("\"error\"")) throw new Exception("a bad call must answer with an error");

// What the real Electron kept (native/smoke/earlier), read by the app's own code.
if (args is ["earlier"])
{
    var at = Path.Combine(Path.GetTempPath(), "nimbus-smoke-" + Environment.ProcessId);
    var earlier = Nimbus.Earlier.Find("Nimbus") ?? throw new Exception("nothing was kept");
    Engine.Call(JsonSerializer.Serialize(new { call = "settings", at = Path.Combine(at, "settings.json") }));
    var saved = Engine.Call(JsonSerializer.Serialize(new { call = "carryOver", app = "nimbus", earlier, cache = Path.Combine(at, "cache") }));
    if (!saved.Contains("Nimbus Cloud") || !Engine.Call("""{"call":"settings"}""").Contains("\"theme\":\"light\"")) throw new Exception("the earlier app's sign-in couldn't be opened");
    Console.WriteLine("took over the sign-in and settings");
}

static class Engine
{
    [DllImport("nimbus_core", CallingConvention = CallingConvention.Cdecl)]
    static extern IntPtr nimbus_call([MarshalAs(UnmanagedType.LPUTF8Str)] string request);
    [DllImport("nimbus_core", CallingConvention = CallingConvention.Cdecl)]
    static extern void nimbus_free(IntPtr answer);

    public static string Call(string request)
    {
        var answer = nimbus_call(request);
        try { return Marshal.PtrToStringUTF8(answer)!; }
        finally { nimbus_free(answer); }
    }
}

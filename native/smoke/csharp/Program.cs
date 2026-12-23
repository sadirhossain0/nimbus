// Calls the engine from C#. Run by .github/workflows/native.yml.
using System.Runtime.InteropServices;

Console.OutputEncoding = System.Text.Encoding.UTF8;
var caption = Engine.Call("""{"call":"buildCaption","app":"nimbus","name":"ünï 😀.pdf","meta":{"v":1,"p":"/日本"}}""");
Console.WriteLine(caption);
if (!caption.Contains("📄 ünï 😀.pdf") || !caption.Contains("📂 /日本")) throw new Exception("text was damaged on the way");
if (!Engine.Call("nonsense").Contains("\"error\"")) throw new Exception("a bad call must answer with an error");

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

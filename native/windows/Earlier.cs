using System.IO;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace Nimbus;

/// <summary>What the app this one replaces kept on this computer, for the engine to open.</summary>
public static class Earlier
{
    public static object? Find(string name)
    {
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), name);
        if (!File.Exists(Path.Combine(folder, "secure.json"))) return null;
        string? secret = null;
        try
        {
            // The key its store is locked with is itself locked by Windows, to this person's account.
            var state = JsonNode.Parse(File.ReadAllText(Path.Combine(folder, "Local State")));
            var key = Convert.FromBase64String((string?)state?["os_crypt"]?["encrypted_key"] ?? "");
            if (key.AsSpan().StartsWith("DPAPI"u8)) secret = Convert.ToBase64String(ProtectedData.Unprotect(key[5..], null, DataProtectionScope.CurrentUser));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException or System.Text.Json.JsonException or FormatException or InvalidOperationException) { }
        return new { folder, secret };
    }
}

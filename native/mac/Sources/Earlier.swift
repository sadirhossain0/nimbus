import Foundation
import Security

enum Earlier {
    /// What the app this one replaces kept on this Mac, for the engine to open. macOS may ask the person first: its password is another app's.
    static func find(_ name: String) -> [String: Any]? {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("secure.json").path) else { return nil }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "\(name) Safe Storage", kSecReturnData as String: true]
        var found: CFTypeRef?
        var all: [String: Any] = ["folder": folder.path]
        if SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data { all["secret"] = String(data: data, encoding: .utf8) }
        return all
    }
}

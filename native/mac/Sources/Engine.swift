import Foundation

/// The shared engine (native/core): JSON text in, JSON text out.
enum Engine {
    struct Problem: Error {
        let text: String
        let code: String
        var signedOut = false
    }

    /// Asks away from the thread that draws. Answers what's under "ok".
    @discardableResult
    static func ask(_ call: String, _ fields: [String: Any] = [:]) async throws -> Any {
        var request = fields
        request["call"] = call
        let broken = Problem(text: "Something went wrong inside Nimbus.", code: "ENGINE")
        guard let data = try? JSONSerialization.data(withJSONObject: request), let text = String(data: data, encoding: .utf8) else { throw broken }
        // Its own thread: a call waits for Telegram, and Swift's shared ones aren't meant for waiting.
        let answer: String = await withCheckedContinuation { done in Thread.detachNewThread { done.resume(returning: send(text)) } }
        return try read(answer)
    }
    /// Only for what doesn't wait for anything, before there's a window.
    static func now(_ name: String, _ fields: [String: Any]) -> [String: Any] { value(name, fields) as? [String: Any] ?? [:] }
    static func value(_ name: String, _ fields: [String: Any]) -> Any? {
        guard let data = try? JSONSerialization.data(withJSONObject: fields.merging(["call": name]) { $1 }) else { return nil }
        return try? read(send(String(decoding: data, as: UTF8.self)))
    }

    private static func send(_ text: String) -> String {
        let out = nimbus_call(text)!
        defer { nimbus_free(out) }
        return String(cString: out)
    }
    private static func read(_ answer: String) throws -> Any {
        let broken = Problem(text: "Something went wrong inside Nimbus.", code: "ENGINE")
        guard let all = try? JSONSerialization.jsonObject(with: Data(answer.utf8)) as? [String: Any] else { throw broken }
        if let error = all["error"] as? String {
            throw Problem(text: error, code: all["code"] as? String ?? "", signedOut: all["signedOut"] as? Bool ?? false)
        }
        return all["ok"] ?? NSNull()
    }

    static func object(_ call: String, _ fields: [String: Any] = [:]) async throws -> [String: Any] {
        try await ask(call, fields) as? [String: Any] ?? [:]
    }
}

/// Made to take the current app's place, or a Preview that runs beside it (build.sh). Its folders are never the current app's.
enum Me {
    static let inPlace = Bundle.main.bundleIdentifier == "app.nimbus.desktop"
    static let id = inPlace ? "app.nimbus.cloud" : "app.nimbus.cloud.preview"
    static let name = inPlace ? "Nimbus" : "Nimbus Preview"
}

/// The sign-in, in the Mac's Keychain.
enum Keep {
    private static let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Me.id, kSecAttrAccount as String: "sign-in",
    ]

    static func read() -> String? {
        var query = item
        query[kSecReturnData as String] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func write(_ text: String) -> Bool {
        let value = [kSecValueData as String: Data(text.utf8)]
        let status = SecItemUpdate(item as CFDictionary, value as CFDictionary)
        if status != errSecItemNotFound { return status == errSecSuccess }
        return SecItemAdd(item.merging(value) { $1 } as CFDictionary, nil) == errSecSuccess
    }

    static func clear() {
        SecItemDelete(item as CFDictionary)
    }
}

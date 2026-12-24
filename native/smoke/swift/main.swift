// Calls the engine from Swift. Run by .github/workflows/native.yml.
import Foundation

func call(_ request: String) -> String {
    let answer = nimbus_call(request)!
    defer { nimbus_free(answer) }
    return String(cString: answer)
}

let caption = call(#"{"call":"buildCaption","app":"nimbus","name":"ünï 😀.pdf","meta":{"v":1,"p":"/日本"}}"#)
print(caption)
precondition(caption.contains("📄 ünï 😀.pdf") && caption.contains("📂 /日本"), "text was damaged on the way")
precondition(call("nonsense").contains("\"error\""), "a bad call must answer with an error")

// What the real Electron kept (native/smoke/earlier), read by the app's own code.
if CommandLine.arguments.last == "earlier" {
    func ask(_ fields: [String: Any]) -> String { call(String(data: try! JSONSerialization.data(withJSONObject: fields), encoding: .utf8)!) }
    let at = FileManager.default.temporaryDirectory.appendingPathComponent("nimbus-smoke-\(getpid())")
    guard let earlier = Earlier.find("Nimbus") else { fatalError("nothing was kept") }
    _ = ask(["call": "settings", "at": at.appendingPathComponent("settings.json").path])
    let saved = ask(["call": "carryOver", "app": "nimbus", "earlier": earlier, "cache": at.appendingPathComponent("cache").path])
    precondition(saved.contains("Nimbus Cloud") && ask(["call": "settings"]).contains(#""theme":"light""#), "the earlier app's sign-in couldn't be opened")
    print("took over the sign-in and settings")
}

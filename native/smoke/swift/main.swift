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

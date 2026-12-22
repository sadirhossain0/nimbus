import AppKit

/// With NIMBUS_DEMO=1 and NIMBUS_SHOTS=FOLDER: walks through the app on the made-up account and saves a picture of each screen,
/// for the check on GitHub. (Not arguments: macOS takes those for documents and then opens no window.)
/// Without the demo engine it does nothing.
@MainActor
enum Shots {
    static func takeIfAsked(_ model: Model) async {
        guard model.demo, let path = ProcessInfo.processInfo.environment["NIMBUS_SHOTS"] else { return }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        func need(_ ok: Bool, _ what: String) {
            if !ok {
                FileHandle.standardError.write(Data("FAILED: \(what). \(model.trouble?.text ?? "")\n".utf8))
                exit(1)
            }
        }
        func shot(_ name: String) async {
            try? await Task.sleep(nanoseconds: 900_000_000)
            guard let view = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil })?.contentView?.superview, let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return need(false, "no window for \(name)") }
            view.cacheDisplay(in: view.bounds, to: image)
            say(name)
            need((try? image.representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent(name + ".png"))) != nil, "couldn't save \(name)")
        }

        func say(_ text: String) { FileHandle.standardError.write(Data((text + "\n").utf8)) }
        say("Started")
        need(model.step == .phone, "sign-in isn't shown")
        await shot("1-sign-in")
        await model.submit("+1 555 0100")
        need(model.step == .code, "no code step")
        await model.submit("9")
        need(model.trouble != nil && model.step == .code, "a wrong code was taken")
        model.trouble = nil
        await shot("2-code")
        await model.submit("12345")
        need(model.step == .files && model.entries.count == 6, "the files aren't listed")
        await shot("3-files")
        await model.go("/Documents")
        need(model.entries.count == 3 && model.parent == "/", "the folder isn't shown")
        let mine = folder.appendingPathComponent("Upload test.txt")
        try? "hello".write(to: mine, atomically: true, encoding: .utf8)
        await model.upload([mine])
        need(model.entries.count == 4 && model.trouble == nil, "the upload isn't listed")
        for e in model.entries { if case .file(let f) = e, f.name == "Upload test.txt" { await model.open(e) } }
        need(model.trouble == nil, "opening failed")
        await shot("4-after-upload")
        await model.signOut()
        need(model.step == .phone, "still signed in")
        print("All screens done")
        exit(0)
    }
}

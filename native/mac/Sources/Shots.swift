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
        /// Waits for a place to be on screen.
        func at(_ place: Place, _ words: String = "") async {
            for _ in 0..<100 where model.shown != Shown(place: place, words: words) { try? await Task.sleep(nanoseconds: 50_000_000) }
            need(model.shown == Shown(place: place, words: words) && model.trouble == nil, "never got to \(place.title) \(words)")
        }
        let (home, camera, documents) = (Place(view: "home"), Place(view: "folder", folder: "/Camera"), Place(view: "folder", folder: "/Documents"))
        await at(home)
        need(model.overview.files == 22 && model.overview.folders.count == 5, "the first page is wrong")
        model.look = .grid
        for dark in [false, true] {
            NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let look = dark ? "dark" : "light"
            await shot("3-home-\(look)")
            model.go(camera)
            await at(camera)
            model.chosen = model.entries.first?.id
            await shot("4-grid-\(look)")
            model.look = .list
            await shot("5-list-\(look)")
            model.look = .grid
            model.back()
            await at(home)
        }
        model.query = "welcome"
        await at(home, "welcome")
        need(model.entries.count == 1, "the search found \(model.entries.count)")
        await shot("6-search")
        model.back()
        model.go(documents)
        await at(documents)
        let were = model.entries.count
        let mine = folder.appendingPathComponent("Upload test.txt")
        try? "hello".write(to: mine, atomically: true, encoding: .utf8)
        await model.upload([mine])
        need(model.entries.count == were + 1 && model.trouble == nil, "the upload isn't listed")
        for e in model.entries where e.name == "Upload test.txt" { await model.open(e) }
        need(model.trouble == nil, "opening failed")
        await shot("7-after-upload")
        await model.signOut()
        need(model.step == .phone, "still signed in")
        print("All screens done")
        exit(0)
    }
}

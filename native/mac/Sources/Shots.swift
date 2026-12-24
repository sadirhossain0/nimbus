import AppKit

/// With NIMBUS_DEMO=1 and NIMBUS_SHOTS=FOLDER: walks through the app on the made-up account and saves a picture of each screen,
/// for the check on GitHub. (Not arguments: macOS takes those for documents and then opens no window.)
/// Without the demo engine it does nothing.
@MainActor
enum Shots {
    static func takeIfAsked(_ model: Model) async {
        guard model.demo, let path = ProcessInfo.processInfo.environment["NIMBUS_SHOTS"] else { return }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        // Goes on after a problem, so that one run shows them all.
        var missed = 0
        func need(_ ok: Bool, _ what: String) {
            if ok { return }
            FileHandle.standardError.write(Data("FAILED: \(what). \(model.trouble?.text ?? "")\n".utf8))
            missed += 1
            if missed == 8 { exit(1) }
        }
        func isSettings(_ w: NSWindow) -> Bool { w.isVisible && w.identifier?.rawValue.contains("Settings") == true }
        func shot(_ name: String, settings: Bool = false) async {
            try? await Task.sleep(nanoseconds: 900_000_000)
            let window = settings ? NSApp.windows.first { isSettings($0) } : NSApp.windows.first { !isSettings($0) && $0.isVisible && $0.contentView != nil && $0.sheetParent == nil && !$0.className.contains("Popover") }
            let slides = NSApp.windows.first { $0 is SlidesWindow && $0.isVisible }
            let popover = NSApp.windows.first { $0.isVisible && $0.className.contains("Popover") }
            guard let view = (slides ?? window?.attachedSheet ?? popover ?? window)?.contentView?.superview, let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return need(false, "no window for \(name)") }
            view.cacheDisplay(in: view.bounds, to: image)
            say(name)
            need((try? image.representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent(name + ".png"))) != nil, "couldn't save \(name)")
        }

        /// The map draws itself, so only a picture of the whole screen has it.
        func screen(_ name: String) async {
            await shot(name + "-around")
            let p = Process()
            (p.executableURL, p.arguments) = (URL(fileURLWithPath: "/usr/sbin/screencapture"), ["-x", folder.appendingPathComponent(name + ".png").path])
            try? p.run()
            p.waitUntilExit()
        }
        func say(_ text: String) { FileHandle.standardError.write(Data((text + "\n").utf8)) }
        say("Started")
        need(model.step == .phone, "sign-in isn't shown")
        await shot("1-sign-in")
        model.useQR()
        for _ in 0..<40 where model.dots.isEmpty { try? await Task.sleep(nanoseconds: 50_000_000) }
        need(!model.dots.isEmpty && model.trouble == nil, "there's no code to scan")
        await shot("1b-qr")
        model.usePhone()
        await model.submit("+1 555 0100")
        need(model.step == .code, "no code step")
        await model.submit("9")
        need(model.trouble != nil && model.step == .code, "a wrong code was taken")
        model.trouble = nil
        await shot("2-code")
        await model.submit("12345")
        /// Waits for a place to be on screen.
        func at(_ place: Place, _ words: String = "", _ picks: Picks = Picks()) async {
            let to = Shown(place: place, words: words, picks: picks)
            for _ in 0..<100 where model.shown != to { try? await Task.sleep(nanoseconds: 50_000_000) }
            need(model.shown == to && model.trouble == nil, "never got to \(place.title) \(words)")
        }
        let (home, camera, documents) = (Place(view: "home"), Place(view: "folder", folder: "/Camera"), Place(view: "folder", folder: "/Documents"))
        await at(home)
        need(model.overview.files == 23 && model.overview.folders.count == 5, "the first page is wrong")
        model.look = .grid
        for dark in [false, true] {
            NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let look = dark ? "dark" : "light"
            await shot("3-home-\(look)")
            model.go(camera)
            await at(camera)
            model.chosen = Set(model.entries.prefix(2).map(\.id))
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
        need(model.trouble == nil && model.reading, "opening failed")
        model.back()
        await shot("7-after-upload")

        // Changing things. Each window is shown once; what it would do is asked of the model.
        func look(_ a: Asking, _ name: String) async {
            model.asking = a
            await shot(name)
            model.asking = nil
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        func one(_ name: String) -> Entry? { model.entries.first { $0.name == name } }
        // The same name again: the question, then the earlier version among the details.
        try? "hello again".write(to: mine, atomically: true, encoding: .utf8)
        let again = Task { await model.upload([mine]) }
        await shot("7b-taken")
        if let w = NSApp.windows.first(where: { $0.attachedSheet != nil }), let sheet = w.attachedSheet { w.endSheet(sheet, returnCode: .alertFirstButtonReturn) }
        need(await again.value && model.entries.count == were + 1 && model.trouble == nil, "replacing didn't work")
        if case .file(let f)? = one("Upload test.txt") {
            await model.details(f)
            guard case .details(let d)? = model.asking, d.versions.count == 1 else { return need(false, "the earlier version isn't there") }
            await shot("7c-details")
            model.asking = nil
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        let deep = folder.appendingPathComponent("Plans/Deep", isDirectory: true)
        try? FileManager.default.createDirectory(at: deep, withIntermediateDirectories: true)
        try? "one".write(to: deep.appendingPathComponent("one.txt"), atomically: true, encoding: .utf8)
        await model.upload([folder.appendingPathComponent("Plans")])
        try? FileManager.default.removeItem(at: folder.appendingPathComponent("Plans"))
        need(one("Plans") != nil && model.trouble == nil, "the folder isn't uploaded")
        let picks = Picks(kind: 4)
        model.filtering = true
        model.picks = picks
        await at(documents, "", picks)
        await shot("7d-filters")
        model.filtering = false
        await shot("7e-filtered")
        model.back()
        model.query = "documents over 1kb"
        await at(documents, "documents over 1kb")
        need(model.understood.count == 2, "the words aren't understood")
        await shot("7f-understood")
        model.back()
        await at(documents)
        await look(.newFolder("/Documents"), "8-new-folder")
        await model.newFolder("Receipts", in: "/Documents")
        need(one("Receipts") != nil && model.trouble == nil, "the folder isn't there")
        if case .folder(let f)? = one("Receipts") { await model.rename(f, "Bills") }
        need(one("Bills") != nil && model.trouble == nil, "the folder has no new name")
        if case .file(let f)? = one("Upload test.txt") {
            await look(.rename(f), "9-rename")
            await model.rename(f, "Sent.txt")
            await look(.tags([f]), "10-tags")
            await model.tag([f], "sea home", note: "Hello")
            await look(.put([f], copy: false), "11-move")
            need(one("Sent.txt") != nil && model.trouble == nil, "the file has no new name")
            await model.put([f], in: "/Documents/Bills", copy: false)
        }
        need(one("Sent.txt") == nil && model.trouble == nil, "the file didn't move")
        model.go(camera)
        await at(camera)
        // One photo: next, turned, edited, a slideshow.
        func ready(_ what: String, _ ok: () -> Bool) async {
            for _ in 0..<100 where !ok() { try? await Task.sleep(nanoseconds: 50_000_000) }
            need(ok() && model.trouble == nil, "never got to \(what)")
        }
        if let first = model.entries.first { await model.open(first) }
        need(model.photo != nil, "the photo isn't shown")
        await shot("11b-photo")
        model.look(by: 1)
        for _ in 0..<5 { model.turn() }
        await ready("the turned photo") { model.turning == 0 && model.photo?.turn == 90 }
        await shot("11c-turned")
        let before = model.photo
        model.editing = before
        await shot("11d-edit")
        if let before {
            need(await model.saveEdit(before, Edit(turn: 90, straighten: 8, crop: CGRect(x: 0.2, y: 0.2, width: 0.5, height: 0.5), light: 30)), "the edited photo isn't saved")
            need(model.editing == nil && model.photo?.turn == 0 && model.photo?.key != before.key, "the edited photo isn't shown")
        }
        try? await Task.sleep(nanoseconds: 500_000_000)
        await shot("11e-saved")
        model.slideshow()
        await shot("11f-slideshow")
        SlidesWindow.close()
        model.back()
        need(model.photo == nil && model.shown?.place == camera, "the photo is still there")
        /// Presses the button of the question that's on screen.
        func yes(_ what: String) async {
            guard let s = model.sure else { return need(false, "\(what) doesn't ask") }
            model.sure = nil
            await model.go(ahead: s)
            need(model.trouble == nil, "\(what) failed")
        }
        let photos = Array(Model.files(model.entries).filter { $0.kind == "photo" }.prefix(3))
        await look(.renameMany(photos), "12-rename-many")
        await model.rename(photos, how: ["mode": "number", "text": "Holiday", "start": 1])
        need(model.entries.filter { $0.name.hasPrefix("Holiday") }.count == 3 && model.trouble == nil, "the three have no new names")
        await model.trash(photos.map { .file($0) })
        await shot("12b-ask-trash")
        await yes("moving to the trash")
        await shot("13-in-trash")
        let trash = Place(view: "trash")
        model.go(trash)
        await at(trash)
        model.pickAll()
        await shot("14-trash")
        await model.restore(model.pickedFiles)
        need(model.entries.isEmpty && model.trouble == nil, "they aren't restored")
        // The demo knows who's in a photo by its name: they get their own ones back.
        for p in photos { _ = try? await Engine.ask("rename", ["key": p.key, "name": p.name]) }
        await shot("15-trash-empty")
        // Playing. The time is the player's own: a picture alone wouldn't show that it runs.
        let (videos, songs) = (Place(view: "videos"), Place(view: "music"))
        model.go(videos)
        await at(videos)
        func film() -> Item? { Model.files(model.entries).first }
        func playing(_ d: @autoclosure () -> Deck?, past: Double, _ what: String) async {
            for _ in 0..<400 where d()?.broken == true || (d()?.at ?? 0) <= past { if d()?.broken == true { break }; try? await Task.sleep(nanoseconds: 50_000_000) }
            let good = d()?.broken == false && (d()?.at ?? 0) > past && model.trouble == nil
            if good { return }
            guard let deck = d() else { return need(false, "\(what) isn't there") }
            let p = deck.player, state = ["paused", "waiting", "playing"][p.timeControlStatus.rawValue]
            let wrong = p.currentItem?.error.map { "\($0)" } ?? "\(state) at \(deck.at), the player says \(p.currentTime().seconds)"
            need(false, "\(what) doesn't play: \(wrong) \(p.reasonForWaitingToPlay?.rawValue ?? "")")
        }
        if let f = film() { Task { await model.open(.file(f)) } }
        await playing(model.films.deck, past: 1.5, "the video")
        await shot("20-video")
        model.films.deck?.jump(21)
        await playing(model.films.deck, past: 21.3, "the video further on")
        need(model.films.saying(21) == "Birds in the distance", "the subtitles say \"\(model.films.saying(21))\"")
        await shot("21-further")
        model.back()
        need(!model.film, "the video is still there")
        try? await Task.sleep(nanoseconds: 400_000_000)
        if let f = film() { Task { await model.open(.file(f)) } }
        await playing(model.films.deck, past: 21, "the video where it was stopped")
        await shot("22-goes-on")
        model.back()
        model.go(songs)
        await at(songs)
        for case .file(let f) in model.entries where f.name == "Rainy evening.mp3" { await model.open(.file(f)) }
        await playing(model.music.deck, past: 1, "the song")
        await shot("23-music")
        model.music.whole = true
        await shot("24-now-playing")
        model.music.stop()
        // Reading: a PDF, text, an archive, and a ZIP with a password.
        let everything = Place(view: "all")
        model.go(everything)
        await at(everything)
        func named(_ name: String) -> Item {
            let f = Model.files(model.entries).first { $0.name == name }
            need(f != nil, "\(name) isn't there")
            return f!
        }
        let (read, plan) = (model.reader, named("Garden plan.pdf"))
        await model.open(.file(plan))
        need(read.about == "3 pages" && model.trouble == nil, "the PDF isn't open")
        await shot("25-pdf")
        model.back()
        await model.open(.file(named("Welcome.txt")))
        if case .text(let t)? = read.levels.last?.page { need(t.count > 20, "the text is empty") } else { need(false, "the text isn't open") }
        await shot("26-text")
        model.back()
        need(!model.reading, "the text is still there")
        await model.open(.file(named("Project files.zip")))
        need(read.about == "5 files" && model.trouble == nil, "the archive isn't open: \(read.about)")
        await shot("27-archive")
        func tap(_ name: String) async {
            guard case .archive(let a)? = read.levels.last?.page, let x = a.all.first(where: { $0.name == name }) else { return need(false, "\(name) isn't in the archive") }
            await read.open(x)
        }
        await tap("Drawings")
        await ready("the folder in the archive") { read.about == "2 files" }
        await tap("Sizes.csv")
        if case .text? = read.levels.last?.page {} else { need(false, "the file in the archive isn't open") }
        await shot("28-inside")
        model.back()
        model.back()
        await ready("the archive again") { read.about == "5 files" }
        model.back()
        await look(.zip([plan]), "29-zip")
        await model.pack([plan], "Mine", "blue", to: nil)
        read.answer = "blue"
        await model.open(.file(named("Mine.zip")))
        need(read.about == "1 file, with a password" && model.trouble == nil, "the locked ZIP isn't open: \(read.about)")
        await tap("Garden plan.pdf")
        need(read.about == "3 pages" && model.trouble == nil, "the PDF in the locked ZIP isn't open")
        model.back()
        await look(.unpack(named("Mine.zip"), nil), "30-put")
        read.close()
        // Photos on a map. Two of them only say it themselves.
        let places = Place(view: "places")
        model.go(places)
        await at(places)
        let map = model.atlas
        for _ in 0..<400 where map.count != 6 || map.finding != nil || map.pins.count != 3 { try? await Task.sleep(nanoseconds: 50_000_000) }
        need(map.count == 6 && map.pins.count == 3 && model.trouble == nil, "the map has \(map.pins.count) pins for \(map.count) photos")
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        await screen("31-map")
        if let p = map.pins.first(where: { $0.count == 2 }) { await map.press(p) }
        for _ in 0..<200 where map.pins.count < 4 { try? await Task.sleep(nanoseconds: 50_000_000) }
        need(map.pins.contains { $0.count == 1 }, "the map didn't go closer")
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        await screen("32-map-closer")
        if let p = map.pins.first(where: { $0.count == 1 }) { await map.press(p) }
        need(model.photo != nil, "the photo on the map didn't open")
        model.back()
        // Scanning: two pages, one of them turned and in black and white, become one PDF.
        model.go(documents)
        await at(documents)
        let scan = model.scanner
        scan.start("/Documents")
        await shot("40-scan")
        await scan.add([nil, nil])
        need(scan.now != nil && model.trouble == nil, "there's no photo of a page")
        await shot("41-edges")
        await scan.keep()
        scan.now?.look = "bw"
        await scan.turnPage()
        await scan.keep()
        need(scan.pages.count == 2 && model.trouble == nil, "there are \(scan.pages.count) pages")
        await shot("42-pages")
        await scan.save()
        need(!model.scanning && model.trouble == nil && model.entries.contains { $0.name.hasPrefix("Scan ") && $0.name.hasSuffix(".pdf") }, "the scan isn't stored")
        await shot("43-scanned")
        // A file kept on this Mac, and not any more.
        let (all, offline) = (Place(view: "all"), Place(view: "offline"))
        model.go(all)
        await at(all)
        if case .file(let f)? = model.entries.first(where: { $0.name == "Welcome.txt" }) { await model.keepOffline([f]) }
        model.go(offline)
        await at(offline)
        need(model.entries.count == 1 && model.trouble == nil, "\(model.entries.count) files are kept offline")
        await shot("49-offline")
        await model.keepOffline(Model.files(model.entries))
        need(model.entries.isEmpty && model.trouble == nil, "the offline copy is still there")
        await shot("49b-no-offline")
        // People: turned on, one gets a name, and a photo that isn't them. Then photos by what they show, and words written in files.
        let people = Place(view: "people")
        model.go(people)
        await at(people)
        await shot("49c-people-off")
        await model.guarded { for what in ["people", "photos", "text"] { try await Engine.ask("smartSet", ["what": what, "on": true]) } }
        for _ in 0..<200 {
            if let p = try? await Engine.object("smart")["people"] as? [String: Any], p["state"] as? String == "ready" { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        try? await Task.sleep(nanoseconds: 1_500_000_000)
        await shot("49d-people")
        guard let most = try? await model.everyone().first else { return need(false, "there are no people") }
        model.open(most)
        await at(Place(view: "person", folder: most.id))
        need(model.entries.count == 4, "the first person is in \(model.entries.count) photos")
        model.asking = .person(most)
        await shot("49e-name")
        model.asking = nil
        await model.name(most, "Maya")
        if let p = model.person { await model.not(p, Model.files(model.entries).filter { $0.name == "Harbour.jpg" }) }
        need(model.entries.count == 3 && model.person?.name == "Maya" && model.trouble == nil, "the person isn't changed")
        await shot("49f-person")
        if let p = model.person { await model.joining(p) }
        await shot("49g-same")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        model.go(all)
        model.query = "mountains"
        await ready("photos that show mountains") { model.inside?.photos.count == 4 }
        await shot("49h-showing")
        model.query = "compost"
        await ready("files with the word in them") { model.inside?.written.isEmpty == false }
        await shot("49i-written")
        model.query = ""
        await at(all)
        // Storage: one file is stored twice.
        if let key = Model.files(model.entries).first(where: { $0.name == "Tickets.pdf" })?.key { _ = try? await Engine.ask("copy", ["keys": [key], "folder": "/Work"]) }
        model.go(Place(view: "storage"))
        await ready("the storage page") { model.room?.tips.isEmpty == false }
        await shot("49k-storage")
        model.storageEnd = "end"
        await shot("49l-largest")
        let twice = Place(view: "duplicates")
        model.go(twice)
        await at(twice)
        let extra = Model.files(model.entries).filter(\.copy).map(\.key)
        need(model.entries.count == 2 && extra.count == 1, "the extra copy isn't there")
        model.chosen = Set(extra)
        await shot("49m-twice")
        for call in ["trash", "deleteForever"] { _ = try? await Engine.ask(call, ["keys": extra]) }
        model.go(all)
        await at(all)
        // Telegram chats: the list, a group with topics copied as a whole, one file from another, and one sent.
        let had = model.overview.files
        let talks = Place(view: "chats")
        model.go(talks)
        await at(talks)
        await shot("49o-chats")
        func chat(_ name: String) -> Place { Place(view: "chat", folder: model.chats.all.first { $0.title == name }?.id ?? "") }
        let street = chat("Street recordings")
        model.go(street)
        await at(street)
        await shot("49p-topics")
        model.chats.topic = 20
        await ready("the topic") { model.entries.count == 35 }
        model.chats.topic = nil
        await ready("the whole group") { model.entries.count > 35 }
        model.asking = .takeAll(model.chats.whole)
        await shot("49q-copy-all")
        model.asking = nil
        await model.takeAll(model.chats.whole, "Street recordings", perTopic: true)
        for _ in 0..<300 where model.chats.copies.first?.state != "done" {
            try? await Task.sleep(nanoseconds: 100_000_000)
            await model.chats.followCopies()
        }
        await model.show()
        await shot("49r-copied-all")
        need(model.overview.files == had + 130 && model.trouble == nil, "the group isn't copied: \(model.overview.files)")
        let film = chat("Film club")
        model.go(film)
        await at(film)
        model.chosen = Set(model.entries.prefix(2).map(\.id))
        await shot("49s-chosen")
        if let poster = Model.files(model.entries).first(where: { $0.kind == "photo" }) { await model.open(.file(poster)) }
        await shot("49t-photo")
        model.back()
        await model.takeFromChat(Model.files(model.entries).filter { $0.name == "Watch list.txt" }, "/")
        need(model.overview.files == had + 131 && model.trouble == nil, "the file isn't copied")
        model.go(all)
        await at(all)
        await model.sending(Model.files(model.entries).filter { $0.name == "Welcome.txt" })
        await shot("49u-send")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        if let alex = model.chats.all.first(where: { $0.title == "Alex Morgan" }) { await model.send(Model.files(model.entries).filter { $0.name == "Welcome.txt" }, to: alex) }
        await shot("49v-sent")
        need(model.trouble == nil, "sending failed")
        _ = try? await Engine.ask("deleteFolder", ["path": "/Street recordings"])
        _ = try? await Engine.ask("deleteForever")
        await model.show()
        // Links: a folder's link and what someone sends with it, then an album of the photos.
        let trips = Folder(["path": "/Trips", "name": "Trips"])
        model.asking = .uploadLink(trips)
        await shot("49w-no-bot")
        model.asking = nil
        _ = try? await Engine.ask("uploadBotConnect", ["token": "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw8"])
        _ = try? await Engine.ask("uploadLinkMake", ["folder": "/Trips", "name": "Lisbon photos", "days": 7])
        var news: [String: Any]?
        for _ in 0..<200 where news?["words"] as? String != "2 files from Sam Lee arrived in Lisbon photos" {
            try? await Task.sleep(nanoseconds: 100_000_000)
            news = (try? await Engine.object("backups"))?["news"] as? [String: Any]
        }
        need(news?["words"] as? String == "2 files from Sam Lee arrived in Lisbon photos", "nothing was sent with the link")
        try? await Task.sleep(nanoseconds: 500_000_000)
        model.asking = .uploadLink(trips)
        await shot("49x-upload-link")
        model.asking = nil
        _ = try? await Engine.ask("albumMake", ["folder": "/Camera", "title": "Summer", "public": true, "op": "walk"])
        try? await Task.sleep(nanoseconds: 500_000_000)
        model.asking = .album("/Camera", "Camera")
        await shot("49y-album")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        await model.show()
        need(model.trouble == nil, "the links failed")
        // Shared spaces: the list, one of them and its files, who's in it, a new one, joining by link, and adding a file.
        let shared = Place(view: "spaces")
        model.go(shared)
        await at(shared)
        await shot("49z-spaces")
        let trip = Place.at("/space:3001")
        model.go(trip)
        await at(trip)
        need(model.entries.count == 3, "the space has \(model.entries.count) things")
        model.chosen = Set(model.entries.suffix(1).map(\.id))
        await shot("49za-space")
        model.chosen = []
        guard let summer = model.spaces.now else { return need(false, "nothing is known about the space") }
        await model.sharers(summer)
        await shot("49zb-people")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        await model.invite(summer)
        await shot("49zc-invite")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        let pictures = Place.at("/space:3001/Photos")
        model.go(pictures)
        await at(pictures)
        model.look = .list
        await shot("49zd-list")
        model.look = .grid
        let own = Model.files(model.entries).filter(\.mine)
        let others = Model.files(model.entries).filter { !$0.mine }
        need(!own.isEmpty && others.count > 1, "the space's files are wrong")
        model.asking = .put(own, copy: false)
        await shot("49ze-move")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        await model.put(own, in: "/space:3001", copy: false)
        await model.trash([.file(others[0])])
        guard case .unshare? = model.sure else { return need(false, "deleting from a space doesn't ask") }
        let sure = model.sure
        model.sure = nil
        if let sure { await model.go(ahead: sure) }
        need(model.entries.count == others.count - 1, "the space's files didn't change: \(model.entries.count)")
        await model.makeSpace("Allotment")
        await at(model.place)
        await shot("49zf-made")
        model.spaces.link = "https://t.me/+recipes"
        await model.joinSpace()
        await at(model.place)
        need(model.spaces.now?.title == "Recipes" && model.closed, "the space isn't joined")
        await shot("49zg-joined")
        model.go(all)
        await at(all)
        let welcome = Model.files(model.entries).filter { $0.name == "Welcome.txt" }
        await model.sharing(welcome)
        await shot("49zh-add")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        await model.share(welcome, in: summer)
        model.go(trip)
        await at(trip)
        need(model.entries.contains { $0.name == "Welcome.txt" }, "the file isn't in the space")
        // The first page in its other looks.
        model.go(home)
        await at(home)
        for look in ["dashboard", "types", "search", "drive"] {
            model.set("layout", look)
            _ = try? await Engine.ask("settings", ["set": ["layout": look]])
            await model.show()
            await shot("49zi-first-\(look)")
        }
        // The private vault: set up, looked at, something deleted for good, locked, and opened again.
        /// Types into the window with password fields, and presses its button.
        func typed(_ words: [String], _ name: String? = nil) async {
            for _ in 0..<100 where Secret.now == nil { try? await Task.sleep(nanoseconds: 50_000_000) }
            guard let s = Secret.now else { return need(false, "nothing asks for \(name ?? "a password")") }
            s.fill(words)
            if let name { await shot(name) }
            s.done(true)
            for _ in 0..<100 where Secret.now === s { try? await Task.sleep(nanoseconds: 50_000_000) }
        }
        let vault = Place(view: "vault")
        model.go(vault)
        await at(vault)
        need(model.vault == "none", "there's a vault already: \(model.vault)")
        await shot("50-vault-new")
        let making = Task { await model.makeVault() }
        await typed(["garden gate", "garden gate"], "51-vault-password")
        await making.value
        guard case .recovery? = model.asking else { return need(false, "there's no recovery key") }
        await shot("52-recovery-key")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        need(model.vault == "open" && model.entries.count == 5, "the vault has \(model.entries.count) files")
        await shot("53-vault")
        if let letter = model.entries.first(where: { $0.name == "Bank letter.pdf" }) { await model.trash([letter]) }
        await shot("54-vault-delete")
        await yes("deleting for good")
        need(model.entries.count == 4, "the letter is still there")
        await model.lockVault()
        need(model.vault == "locked" && model.entries.isEmpty, "the vault isn't locked")
        await model.openVault(["password": "wrong"])
        need(model.wrong != nil && model.vault == "locked", "a wrong password opened the vault")
        await shot("55-vault-wrong")
        await model.openVault(["password": "garden gate"])
        need(model.vault == "open" && model.entries.count == 4, "the vault didn't open")
        // A PIN: 2580. Wrong once, then right.
        let setting = Task { await model.changePin() }
        await typed(["2580", "2580"], "56-choose-pin")
        await setting.value
        need(model.wear.pin, "there's no PIN")
        let asked = Task { await model.allowed("Change protection", always: true) }
        await typed(["1111"], "57-pin")
        await typed(["2580"], "57b-pin-wrong")
        need(await asked.value, "the right PIN wasn't taken")
        model.step = .lock
        await shot("58-locked")
        need(await model.checkPin("2580") == nil, "the PIN doesn't open the app")
        model.unlocked()
        await ready("the files again") { model.ready }
        // A folder that's kept up to date, and a copy of the library on another drive.
        let (papers, drive) = (folder.appendingPathComponent("Papers", isDirectory: true), folder.appendingPathComponent("Drive", isDirectory: true))
        for f in [papers, drive] { try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true) }
        try? "1 kg apples".write(to: papers.appendingPathComponent("Shopping.txt"), atomically: true, encoding: .utf8)
        await model.guarded { try await Engine.ask("backupAdd", ["path": papers.path]) }
        func backup() async -> [String: Any] { ((try? await Engine.object("backups"))?["list"] as? [[String: Any]])?.first ?? [:] }
        for _ in 0..<300 {
            if await backup()["level"] as? String == "ok" { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        await model.guarded { try await Engine.ask("libraryCopyTo", ["path": drive.path, "go": true]) }
        let copied = drive.appendingPathComponent("Nimbus library/Backups/Papers/Shopping.txt").path
        for _ in 0..<300 {
            if FileManager.default.fileExists(atPath: copied), (try? await Engine.object("libraryCopy"))?["state"] as? String == "idle" { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        need(FileManager.default.fileExists(atPath: copied) && model.trouble == nil, "the backup or the copy isn't there")
        // Pictures from Google Photos, a copy on a second account, and the settings as they are now.
        await model.guarded {
            try await Engine.ask("takeoutRead", ["files": [Any]()])
            try await Engine.ask("takeoutStart")
            try await Engine.ask("secondSignIn", ["phone": "+1 555 0177"])
            try await Engine.ask("secondSignIn", ["code": "12345"])
            try await Engine.ask("prefsSave")
        }
        for _ in 0..<300 {
            let second = (try? await Engine.object("secondCopy"))?["copy"] as? [String: Any]
            if (second?["title"] as? String ?? "").hasPrefix("Up to date"), (try? await Engine.object("takeout"))?["state"] as? String == "done" { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        need((try? await Engine.object("takeout"))?["files"] as? Int == 5 && model.trouble == nil, "the Google Photos import isn't done")
        // The drive, as other apps see it.
        let drives = (try? await Engine.object("driveSet", ["on": true]))?["url"] as? String ?? ""
        let there = URL(string: drives + "Welcome.txt")
        var got: Data?
        if let u = there { got = try? await URLSession.shared.data(from: u).0 }
        need(got.map { String(decoding: $0, as: UTF8.self).contains("demo account") } == true, "the drive doesn't answer")
        // The icon in the menu bar: closing the window only hides it.
        Desk.shared.keep(true)
        let window = NSApp.windows.first { !isSettings($0) && $0.isVisible && $0.styleMask.contains(.titled) }
        window?.performClose(nil)
        try? await Task.sleep(nanoseconds: 500_000_000)
        need(window?.isVisible == false, "the window didn't hide")
        Desk.shared.open()
        try? await Task.sleep(nanoseconds: 500_000_000)
        need(window?.isVisible == true && model.ready && model.trouble == nil, "the window didn't come back")
        Desk.shared.keep(false)
        // Settings, and the windows about versions and problems.
        model.set("accent", "green")
        model.openSettings()
        for tab in ["general", "uploads", "backup", "sharing", "drive", "search", "protection", "account"] {
            model.tab = tab
            await shot("16-settings-\(tab)", settings: true)
            if tab == "backup" {
                func find(_ v: NSView?) -> NSScrollView? { (v as? NSScrollView) ?? v?.subviews.lazy.compactMap { find($0) }.first }
                if let list = find(NSApp.windows.first { isSettings($0) }?.contentView), let all = list.documentView {
                    all.scroll(NSPoint(x: 0, y: all.isFlipped ? all.bounds.height : 0))
                    await shot("16-settings-carry", settings: true)
                }
            }
        }
        NSApp.windows.first { isSettings($0) }?.close()
        let id = await backup()["id"] as? String ?? ""
        await model.guarded { try await Engine.ask("backupRemove", ["id": id]) }
        await model.guarded { try await Engine.ask("libraryCopyStop") }
        await model.guarded { try await Engine.ask("driveSet", ["on": false]) }
        for f in [papers, drive] { try? FileManager.default.removeItem(at: f) }
        need(model.newer != nil && model.trouble == nil, "the newer version isn't shown")
        await model.whatsNew()
        await shot("17-whats-new")
        model.asking = nil
        try? await Task.sleep(nanoseconds: 500_000_000)
        await look(.newer, "18-newer")
        await look(.report, "19-report")
        model.set("accent", "system")
        need(model.trouble == nil, "a window failed")
        // Films a Mac can't play by itself, made by the test: converted while they play, also after a jump and with the other sound.
        if let odd = ProcessInfo.processInfo.environment["NIMBUS_ODD"] {
            model.go(videos)
            for (name, why, sounds) in [("Night train.mkv", "H.264 video with Dolby Digital sound in MKV form", 2), ("Old holiday.avi", "MPEG-4 (DivX/Xvid) video with MP3 sound in AVI form", 1)] {
                await model.guarded { try await Engine.ask("upload", ["path": odd + "/" + name, "name": name, "folder": "/Films"]) }
                await model.show()
                await at(videos)
                for case .file(let f) in model.entries where f.name == name { Task { await model.open(.file(f)) } }
                await playing(model.films.deck, past: 1.5, name)
                if model.films.deck?.at ?? 0 <= 1.5 { print("The converter said: \((try? await Engine.ask("convertSaid")) ?? "")") }
                need(model.films.converted == why && model.films.sounds.count == sounds, "\(name) is \(model.films.converted ?? "not converted"), \(model.films.sounds)")
                let film = model.films.deck
                need(abs((film?.long ?? 0) - 40) < 0.5, "\(name) is \(film?.long ?? 0) long")
                await shot("30-\(name.prefix(3))-converted")
                film?.jump(31)
                await playing(model.films.deck, past: 32, "\(name) further on")
                need(model.films.deck === film && (film?.at ?? 0) < 36, "\(name) is at \(film?.at ?? -1) after the jump")
                await shot("31-\(name.prefix(3))-further")
                if sounds > 1 {
                    film?.jump(10)
                    await playing(film, past: 10.5, "\(name) back again")
                    model.films.hear(1)
                    for _ in 0..<200 where model.films.deck === film { try? await Task.sleep(nanoseconds: 20_000_000) }
                    await playing(model.films.deck, past: 11, "\(name) with the other sound")
                    need(model.films.deck !== film && (model.films.deck?.at ?? 99) < 20, "the other sound starts at \(model.films.deck?.at ?? -1)")
                }
                model.back()
                need(!model.film, "\(name) is still there")
            }
        }
        await model.signOut()
        need(model.step == .phone, "still signed in")
        print("All screens done")
        exit(missed == 0 ? 0 : 1)
    }
}

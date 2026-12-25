import AppKit
import SwiftUI
import SystemConfiguration

struct Folder: Identifiable, Hashable {
    let path: String, name: String, files: Int, bytes: Int64, colour: String
    var id: String { path }
    init(_ a: [String: Any]) {
        path = a["path"] as? String ?? "/"
        name = a["name"] as? String ?? ""
        files = a["files"] as? Int ?? 0
        bytes = (a["bytes"] as? NSNumber)?.int64Value ?? 0
        colour = a["colour"] as? String ?? "#4b8df8"
    }
}

struct Item: Identifiable, Hashable {
    private(set) var key: String, complete: Bool
    let name: String, folder: String, kind: String, size: Int64, date: Date, seconds: Int, favorite: Bool, hasThumb: Bool, tags: [String], note: String
    /// What it opens with in this app. Nothing: another app.
    let opens: String
    /// In the private vault.
    let vault: Bool
    /// In a Telegram chat, not stored.
    let chat: Bool
    /// In a shared space: who added it, and whether this account may change it and delete it.
    let by: String, mine: Bool, canRemove: Bool
    /// There's a copy on this Mac.
    let offline: Bool
    /// Stored twice, and this isn't the one to keep.
    let copy: Bool
    /// Why it's suggested on the first page.
    let why: String
    /// How far the photo was turned here: 0, 90, 180 or 270.
    var turn: Int
    /// An earlier version of a file.
    private(set) var older = false
    var id: String { key }
    /// Turned, it's another small picture.
    var picture: String { "\(key) \(turn)" }
    init(_ a: [String: Any]) {
        turn = a["turn"] as? Int ?? 0
        why = a["why"] as? String ?? ""
        key = a["key"] as? String ?? ""
        name = a["name"] as? String ?? ""
        folder = a["folder"] as? String ?? "/"
        kind = a["category"] as? String ?? "other"
        size = (a["size"] as? NSNumber)?.int64Value ?? 0
        date = Date(timeIntervalSince1970: ((a["date"] as? NSNumber)?.doubleValue ?? 0) / 1000)
        seconds = (a["seconds"] as? NSNumber)?.intValue ?? 0
        favorite = a["favorite"] as? Bool ?? false
        hasThumb = a["hasThumb"] as? Bool ?? false
        complete = a["complete"] as? Bool ?? true
        tags = a["tags"] as? [String] ?? []
        note = a["note"] as? String ?? a["text"] as? String ?? ""
        opens = a["opens"] as? String ?? ""
        chat = a["chat"] as? Bool ?? false
        let space = a["space"] as? [String: Any]
        by = space?["by"] as? String ?? ""
        mine = space?["mine"] as? Bool ?? false
        canRemove = space?["remove"] as? Bool ?? false
        vault = a["vault"] as? Bool ?? false
        offline = a["offline"] as? Bool ?? false
        copy = a["copy"] as? Bool ?? false
    }
    /// An earlier version of this file, to open or save.
    func version(_ key: String) -> Item {
        var f = self
        (f.key, f.complete, f.older) = (key, true, true)
        return f
    }
}

/// One line or tile.
enum Entry: Identifiable, Hashable {
    case folder(Folder), file(Item)
    var id: String {
        switch self {
        case .folder(let f): return "folder " + f.path
        case .file(let f): return f.key
        }
    }
    var name: String {
        switch self {
        case .folder(let f): return f.name
        case .file(let f): return f.name
        }
    }
}

/// Where the person is: the first page, a kind of file, or a folder. The engine knows every view but "home".
struct Place: Hashable {
    var view: String
    var folder = "/"
    static let views = ["home", "recent", "favorites", "all", "photos", "videos", "places", "people", "music", "documents", "vault", "offline", "trash", "storage", "chats", "spaces"].map { Place(view: $0) }
    var title: String {
        switch view {
        case "folder": return folder == "/" ? "My Files" : (folder as NSString).lastPathComponent
        case "all": return "All Files"
        case "vault": return "Private Vault"
        case "offline": return "Offline Files"
        case "duplicates": return "Stored Twice"
        case "missing": return "Missing Parts"
        case "chats": return "Telegram Chats"
        case "chat": return "Telegram Chat"
        case "spaces": return "Shared Spaces"
        case "space": return "Shared Space"
        default: return view.capitalized
        }
    }
    var symbol: String {
        switch view {
        case "home": return "house"
        case "recent": return "clock"
        case "favorites": return "star"
        case "all": return "tray.full"
        case "photos": return "photo"
        case "videos": return "film"
        case "places": return "mappin.and.ellipse"
        case "people", "person": return "person.2"
        case "music": return "music.note"
        case "documents": return "doc.text"
        case "vault": return "lock"
        case "offline": return "arrow.down.circle"
        case "trash": return "trash"
        case "storage": return "internaldrive"
        case "chats", "chat": return "bubble.left.and.bubble.right"
        case "spaces", "space": return "person.2.circle"
        case "duplicates", "missing": return "checkmark.circle"
        default: return "folder"
        }
    }
}

struct Shown: Hashable {
    let place: Place, words: String
    var picks = Picks()
    /// The first page, with nothing being looked for.
    var start: Bool { place.view == "home" && words.isEmpty && !picks.any }
    var map: Bool { place.view == "places" && words.isEmpty && !picks.any }
    var chats: Bool { place.view == "chats" }
    var spaces: Bool { place.view == "spaces" }
    var storage: Bool { place.view == "storage" && words.isEmpty && !picks.any }
    var people: Bool { place.view == "people" && words.isEmpty && !picks.any }
}

struct Overview {
    var files = 0, bytes: Int64 = 0, counts: [String: Int] = [:], folders: [Folder] = [], tags: [String] = [], exts: [String] = []
}

enum Look: String { case grid, list }

struct Trouble: Identifiable {
    let id = UUID()
    let text: String, details: String
}

/// One upload or download.
struct Job: Identifiable {
    let id: String
    var title: String
    var part: Double?
    /// How far it is and how long it still takes, in words.
    var about = ""
    /// Of several files, the bytes of those before this one, and of all of them.
    var batch: (before: Int64, whole: Int64)?
    /// Not at once: files that are already on the Mac open without anything flashing up.
    var visible = false
    /// All of it is in Telegram: that's shown for a moment.
    var sent = false
}

@MainActor
final class Model: ObservableObject {
    enum Step { case loading, phone, qr, code, password, lock, files }

    @Published var step = Step.loading
    @Published var hint: String?
    /// The code to scan: rows of 0 and 1.
    @Published var dots: [String] = []
    var asksCode: Task<Void, Never>?
    /// Looks after the backups. See Backup.swift.
    var following: Task<Void, Never>?
    @Published var wear: Wear
    /// Which part of the settings is open.
    @Published var tab = "general"
    @Published var newer: Newer?
    @Published var busy = false
    @Published var trouble: Trouble?
    @Published private(set) var place = Place(view: "home")
    @Published private var before: [Place] = []
    /// What's on screen now. It follows `place` once the answer is there.
    @Published private(set) var shown: Shown?
    @Published private(set) var overview = Overview()
    @Published private(set) var entries: [Entry] = []
    @Published var query = "" { didSet { if query != oldValue { showSoon(after: inChat ? 0.5 : 0.12) } } }
    @Published var picks = Picks() { didSet { if picks != oldValue { showSoon() } } }
    @Published private(set) var understood: [Understood] = []
    /// Whether the filter window is open.
    @Published var filtering = false
    @Published var unfinished: [Unfinished] = []
    /// How many uploads run now.
    var sending = 0
    @Published var room: Room?
    /// How much the extra copies on screen take.
    @Published var freed: Int64 = 0
    /// For the pictures: which end of the storage page to go to.
    @Published var storageEnd: String?
    @Published var chosen: Set<Entry.ID> = []
    /// Where choosing a row of files with Shift starts.
    var anchor: Entry.ID?
    @Published var asking: Asking?
    @Published var sure: Sure?
    @Published var said: Said?
    @Published private(set) var account = ""
    @Published private(set) var loaded = false
    @Published private(set) var refreshing = false
    @Published private(set) var offline = false
    @Published private(set) var jobs: [Job] = []
    @Published var preview: URL?
    /// The photos in the viewer, and which one is on screen.
    @Published var viewing: [Item] = []
    /// The photo is on its way to its page.
    @Published var flying = false
    @Published var at = 0
    /// Whether there's a film on screen. The rest about it is in `films`.
    @Published var film = false
    /// Whether a PDF, a text or an archive is open. The rest about it is in `reader`.
    @Published var reading = false
    private(set) lazy var reader = Reader(self)
    private(set) lazy var atlas = Atlas(self)
    private(set) lazy var chats = Chats(self)
    private(set) lazy var spaces = Spaces(self)
    /// Whether the scanner is open. The rest about it is in `scanner`.
    @Published var scanning = false
    private(set) lazy var scanner = Scanner(self)
    private(set) lazy var films = Films(self)
    private(set) lazy var music = Music(self)
    /// The photo being edited.
    @Published var editing: Item?
    /// Turns that Telegram hasn't heard of yet. They're already on screen.
    var turning = 0
    /// This day in earlier years.
    @Published private(set) var memories: [Memory] = []
    /// The first page.
    @Published private(set) var front = Front([:])
    @Published private(set) var day = ""
    /// Whose photos are on screen.
    @Published var person: Person?
    @Published private(set) var inside: Inside?
    @Published var look = Look(rawValue: UserDefaults.standard.string(forKey: "look") ?? "") ?? .grid { didSet { UserDefaults.standard.set(look.rawValue, forKey: "look") } }
    @Published var sort = UserDefaults.standard.string(forKey: "sort") ?? "newest" {
        didSet { if sort != oldValue { UserDefaults.standard.set(sort, forKey: "sort"); showSoon() } }
    }

    /// The private vault: none, locked or open.
    @Published var vault = ""
    @Published var unlocking = false
    /// What to say under the vault's password.
    @Published var wrong: String?
    /// Uploads to the vault that stopped: how much is sent, and of how much.
    @Published var vaultLeft: [(done: Int64, size: Int64)] = []
    /// Since when nobody sees this app.
    var left: Date?
    var leaving: Task<Void, Never>?
    private var known = false

    let demo: Bool
    private var toldKeychain = false
    private var ops = 0
    private var showing: Task<Void, Never>?

    init(demo: Bool) {
        self.demo = demo
        wear = Wear(Engine.now("settings", ["at": Self.settingsFile]))
    }

    static var cache: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(Me.id, isDirectory: true)
    }
    var ready: Bool { step == .files }
    var canGoBack: Bool { ready && (film || reading || !viewing.isEmpty || !query.isEmpty || picks.any || !before.isEmpty) }

    // MARK: Start and problems

    /// Nothing plays on with the window gone.
    func hush() {
        if film { films.close() }
        music.stop()
    }

    func start() async {
        var saved = demo ? nil : await Task.detached { Keep.read() }.value
        if saved == nil, !demo { await guarded { saved = try await self.takeOver() } }
        // An unreadable saved sign-in shouldn't stop a new one.
        if await !begin(saved), saved != nil { _ = await begin(nil) }
        if step == .loading { step = .phone }
    }

    /// The sign-in, settings and the rest of the app this one replaces.
    private func takeOver() async throws -> String? {
        guard try await Engine.ask("carryOver", ["app": "nimbus"]) as? Bool == true else { return nil }
        guard let earlier = await Task.detached(operation: { Earlier.find("Nimbus") }).value else { return nil }
        let s = try await Engine.ask("carryOver", ["app": "nimbus", "earlier": earlier, "cache": Self.cache.path]) as? String
        await wearAgain()
        return s
    }

    private func begin(_ saved: String?) async -> Bool {
        await guarded {
            var fields: [String: Any] = ["app": "nimbus", "device": SCDynamicStoreCopyComputerName(nil, nil) as String? ?? "Mac", "cache": Self.cache.path, "demo": self.demo]
            fields["saved"] = saved
            let a = try await Engine.object("start", fields)
            if a["signedIn"] as? Bool == true { self.openOrLock(known: a["known"] as? Bool ?? false) } else { self.step = .phone }
        }
    }

    /// Shows what went wrong instead of throwing.
    @discardableResult
    func guarded(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            return true
        } catch {
            let p = error as? Engine.Problem ?? Engine.Problem(text: error.localizedDescription, code: "MAC")
            if p.signedOut { await signedOut() }
            if p.code != "CANCELLED" {
                let v = ProcessInfo.processInfo.operatingSystemVersion
                trouble = Trouble(text: p.text, details: "\(Me.name) (macOS \(v.majorVersion).\(v.minorVersion)): \(p.code)")
            }
            return false
        }
    }

    private func save(_ text: Any?) {
        guard !demo, let text = text as? String else { return }
        if !Keep.write(text), !toldKeychain {
            toldKeychain = true
            trouble = Trouble(text: "The Mac's Keychain didn't accept your sign-in, so you'll need to sign in again next time.", details: "KEYCHAIN")
        }
    }

    // MARK: Sign-in

    private func signingIn(_ call: String, _ fields: [String: Any]) async {
        guard !busy else { return }
        busy = true
        await guarded {
            self.next(try await Engine.object(call, fields))
        }
        busy = false
    }

    func next(_ a: [String: Any]) {
        switch a["step"] as? String {
        case "code": step = .code
        case "password":
            hint = a["hint"] as? String
            step = .password
        default:
            save(a["saved"])
            busy = false
            openOrLock(known: false)
        }
    }

    func submit(_ value: String) async {
        switch step {
        case .phone: await signingIn("sendCode", ["phone": value])
        case .code: await signingIn("code", ["code": value])
        case .password: await signingIn("password", ["password": value])
        default: break
        }
    }

    func signOut() async {
        step = .loading
        _ = try? await Engine.ask("signOut")
        await signedOut()
    }

    /// Another library (a copy on this account), or back to the account's own: like signing in again.
    func openCopy(_ id: String?) async { await otherLibrary("openCopy", id.map { ["id": $0] } ?? [:]) }
    /// Files go into Saved Messages from now on, or into the private channel again.
    func keepIn(saved: Bool) async { await otherLibrary("keepIn", ["saved": saved]) }
    private func otherLibrary(_ call: String, _ how: [String: Any]) async {
        await guarded {
            let a = try await Engine.object(call, how)
            self.save(a["saved"])
            self.clearScreen()
            self.enter(known: false)
        }
    }
    private func signedOut() async {
        if !demo { Keep.clear() }
        clearScreen()
        step = .phone
        _ = try? await Engine.ask("start", ["app": "nimbus", "device": "Mac", "cache": Self.cache.path, "demo": demo])
        // The PIN went with the account.
        if let a = try? await Engine.object("settings") { wear = Wear(a) }
    }
    /// Nothing of the last library stays on screen.
    private func clearScreen() {
        showing?.cancel()
        Pictures.forget()
        place = Place(view: "home")
        before = []
        shown = nil
        overview = Overview()
        entries = []
        query = ""
        (picks, understood, filtering, unfinished) = (Picks(), [], false, [])
        chosen = []
        (viewing, editing, memories) = ([], nil, [])
        films.close()
        music.stop()
        atlas.forget()
        chats.forget()
        spaces.forget()
        (person, inside) = (nil, nil)
        scanner.forget()
        (asking, sure, said, newer, preview) = (nil, nil, nil, nil, nil)
        (vault, vaultLeft, wrong) = ("", [], nil)
        account = ""
        loaded = false
        offline = false
    }

    // MARK: Files

    private func openOrLock(known: Bool) {
        self.known = known
        if wear.pin && wear.lockOnOpen { step = .lock } else { enter(known: known) }
    }
    func unlocked() { if step == .lock { enter(known: known) } }

    /// With a list from last time it's on screen at once, and only changes if something did.
    private func enter(known: Bool) {
        loaded = known
        step = .files
        if known { showSoon() }
        Task { await opened() }
        Task { await refresh() }
    }

    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        if loaded, inChat || place.view == "chats" { chats.leave(); await show() }
        if loaded, inSpace { await spaces.read() } else if loaded, place.view == "spaces" { await show() }
        do {
            let a = try await Engine.object("ready")
            save(a["saved"])
            account = (a["account"] as? [String: Any])?["name"] as? String ?? ""
            let changed = try await Engine.object("refresh")["changed"] as? Bool ?? true
            offline = false
            if changed || !loaded {
                loaded = true
                await show()
            }
            await lookForUnfinished()
        } catch let p as Engine.Problem where p.code == "OFFLINE" && loaded {
            offline = true
        } catch {
            await guarded { throw error }
        }
    }

    // MARK: Going around

    func go(_ to: Place) {
        guard to != place else { return }
        before.append(place)
        move(to)
    }
    /// The same place, under what it's called now.
    func swap(_ to: Place) { place = to }
    func back() {
        if film { films.close(); return }
        if reading { reader.back(); return }
        if !viewing.isEmpty { leavePhoto(); return }
        if !query.isEmpty || picks.any { (query, picks) = ("", Picks()); return }
        if let p = before.popLast() { move(p) }
    }
    func up() {
        guard place.view == "folder" || inSpace else { return }
        go(above(place.folder))
    }
    /// The place a folder is in.
    private func above(_ path: String) -> Place {
        let up = (path as NSString).deletingLastPathComponent
        return up == "/" || up.isEmpty ? Place(view: path.hasPrefix("/space:") ? "spaces" : "home") : .at(up)
    }
    func showNow() { showSoon() }
    private func move(_ to: Place) {
        if film { films.close() }
        if reading { reader.close() }
        viewing = []
        atlas.leave()
        if to.view == "chat" || inChat { place = to; chats.leave() }
        place = to
        chosen = []
        query = ""
        picks = Picks()
        showSoon()
    }

    /// Puts the cursor in the search field.
    func find() {
        for item in NSApp.keyWindow?.toolbar?.items ?? [] { (item as? NSSearchToolbarItem)?.beginSearchInteraction() }
    }

    private func showSoon(after wait: Double = 0) {
        showing?.cancel()
        guard loaded else { return }
        showing = Task {
            if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            if !Task.isCancelled { await show() }
        }
    }

    /// A folder has another name, or is gone: so do the places that were in it.
    func moved(_ from: String, _ to: String?) {
        func inside(_ p: Place) -> Bool { p.folder == from || p.folder.hasPrefix(from + "/") }
        func renamed(_ p: Place) -> Place { inside(p) ? Place(view: p.view, folder: (to ?? "") + p.folder.dropFirst(from.count)) : p }
        before = to == nil ? before.filter { !inside($0) } : before.map(renamed)
        guard inside(place) else { return }
        place = to != nil ? renamed(place) : above(from)
    }

    func show() async {
        let (at, words, picks) = (place, query.trimmingCharacters(in: .whitespaces), self.picks)
        let next = Shown(place: at, words: words, picks: picks)
        await guarded {
            // The side list counts files, so it needs this wherever the person is.
            let o = try await Engine.object("overview")
            var list: [Entry] = []
            var understood: [Understood] = []
            var person: Person?
            var space: Space?
            var freed: Int64 = 0
            let room = next.storage ? Room(try await Engine.object("storage")) : nil
            let request: [String: Any] = ["view": ["home", "storage"].contains(at.view) ? "all" : ["places", "people"].contains(at.view) ? "photos" : at.view, "folder": at.folder, "query": words, "filters": picks.request, "sort": self.sort]
            let vault = o["vault"] as? String ?? ""
            // The map asks for its own, and a locked vault has nothing to show.
            if !next.start && !next.map && !next.people && !next.storage && !next.chats && !next.spaces && at.view != "chat" && (at.view != "vault" || vault == "open") {
                if at.view == "space" { try await self.spaces.ready(at) }
                let a = try await Engine.object("list", request)
                space = (a["space"] as? [String: Any]).map { Space($0) }
                person = (a["person"] as? [String: Any]).flatMap { Person($0) }
                freed = (a["freed"] as? NSNumber)?.int64Value ?? 0
                understood = (a["understood"] as? [[String: Any]] ?? []).map { Understood(label: $0["label"] as? String ?? "", left: $0["rest"] as? String ?? "") }
                list = (a["folders"] as? [[String: Any]] ?? []).map { .folder(Folder($0)) } + (a["files"] as? [[String: Any]] ?? []).map { .file(Item($0)) }
            }
            // Searching among them is about what's here: Telegram isn't asked for every letter.
            let typing = self.shown?.place == at && self.shown?.words != words
            if next.chats, !typing || self.chats.all.isEmpty { try await self.chats.load() }
            if next.spaces, !typing || self.spaces.all == nil { try await self.spaces.load() }
            if at.view == "chat" { list = try await self.chats.list(at.folder, words).map { .file($0) } }
            let front = next.start ? Front(try await Engine.object("home")) : Front([:])
            let old = front.parts.contains { $0.is == "memories" } ? try await Engine.object("memories") : [:]
            // A slow earlier answer must not replace a later one.
            guard at == self.place, words == self.query.trimmingCharacters(in: .whitespaces), picks == self.picks else { return }
            self.vault = vault
            self.overview = Overview(
                files: o["files"] as? Int ?? 0, bytes: (o["bytes"] as? NSNumber)?.int64Value ?? 0, counts: o["counts"] as? [String: Int] ?? [:],
                folders: (o["folders"] as? [[String: Any]] ?? []).map { Folder($0) }, tags: o["tags"] as? [String] ?? [], exts: o["exts"] as? [String] ?? [])
            if next.start {
                self.front = front
                self.memories = (old["years"] as? [[String: Any]] ?? []).compactMap { Memory($0) }
                self.day = old["title"] as? String ?? ""
            }
            self.understood = understood
            self.entries = list
            (self.room, self.freed) = (room, freed)
            if !self.chosen.isEmpty { self.chosen.formIntersection(list.map(\.id)) }
            if at.view == "person" { self.person = person }
            if at.view == "space" { self.spaces.show(space) }
            if words != self.inside?.words { self.inside = nil }
            self.shown = next
            if words.isEmpty || next.chats || next.spaces || ["chat", "space"].contains(at.view) || at.view == "vault" || at.view == "trash" { self.inside = nil; return }
            // Not for every letter.
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled, self.shown == next else { return }
            let found = Inside(words, try await Engine.object("smartFound", request))
            if self.shown == next { self.inside = found }
        }
        await follow()
    }

    // MARK: Uploads and downloads

    func job(_ title: String, _ work: @escaping (String) async throws -> Void) async {
        ops += 1
        let op = "job\(ops)"
        jobs.append(Job(id: op, title: title))
        let began = Date()
        let watch = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                var fields: [String: Any] = ["op": op]
                if let b = jobs.first(where: { $0.id == op })?.batch { (fields["before"], fields["whole"]) = (b.before, b.whole) }
                let p = try? await Engine.object("progress", fields)
                guard !Task.isCancelled, let i = jobs.firstIndex(where: { $0.id == op }), !jobs[i].sent else { continue }
                jobs[i].visible = true
                if let words = p?["words"] as? String { jobs[i].about = words }
                // macOS asks once whether Nimbus may say when something is done.
                if Date().timeIntervalSince(began) > 10 { Notices.ask(demo) }
                if let total = (p?["total"] as? NSNumber)?.doubleValue, total > 0 { jobs[i].part = min(1, ((p?["done"] as? NSNumber)?.doubleValue ?? 0) / total) }
            }
        }
        let fine = await guarded { try await work(op) }
        watch.cancel()
        // It took a while, and nobody is looking.
        if Date().timeIntervalSince(began) > 10, !demo { Notices.say(fine ? said?.words ?? "Finished: \(title)" : trouble?.text ?? "It didn't finish: \(title)") }
        if fine, let i = jobs.firstIndex(where: { $0.id == op }), jobs[i].visible, jobs[i].sent { try? await Task.sleep(nanoseconds: 1_000_000_000) }
        jobs.removeAll { $0.id == op }
    }
    /// An upload is all there.
    func arrived(_ op: String, _ title: String) {
        guard let i = jobs.firstIndex(where: { $0.id == op }) else { return }
        (jobs[i].title, jobs[i].about, jobs[i].sent) = (title, "", true)
    }

    func batch(_ op: String, _ before: Int64, _ whole: Int64) {
        if let i = jobs.firstIndex(where: { $0.id == op }) { jobs[i].batch = (before, whole) }
    }
    func retitle(_ op: String, _ title: String) {
        guard let i = jobs.firstIndex(where: { $0.id == op }) else { return }
        jobs[i].title = title
        if jobs[i].batch == nil { jobs[i].part = nil }
    }

    func cancel(_ op: String) { Task { _ = try? await Engine.ask("cancel", ["op": op]) } }

    private func fetch(_ f: Item, _ op: String) async throws -> URL {
        guard f.complete else { throw Engine.Problem(text: "Parts of this file are missing in Telegram, so it can't be opened.", code: "MISSING") }
        return URL(fileURLWithPath: try await Engine.object("open", ["key": f.key, "op": op])["path"] as? String ?? "")
    }

    func open(_ entry: Entry) async {
        switch entry {
        case .folder(let f): go(.at(f.path))
        case .file(let f):
            // In the trash nothing opens.
            if inTrash { return }
            if f.complete, !f.older { Task { _ = try? await Engine.ask("opened", ["key": f.key]) } }
            if f.kind == "photo", f.complete, !f.older { view(f, in: shown?.start == true ? front.files : Self.files(entries)); return }
            if f.kind == "video", f.complete, !f.older { music.pause(); film = true; await films.open(f, in: shown?.start == true ? front.files : Self.files(entries)); return }
            if f.kind == "audio", f.complete, !f.older { await music.open(f, in: shown?.start == true ? front.files : Self.files(entries)); return }
            if await reader.open(f) { return }
            await openOutside(f)
        }
    }
    /// In the app the Mac opens this kind of file with.
    func openOutside(_ f: Item) async {
        await job("Opening \(f.name)") { op in
            let url = try await self.fetch(f, op)
            if !self.demo, !NSWorkspace.shared.open(url) { throw Engine.Problem(text: "No app on this Mac can open this kind of file.", code: "NO_APP") }
        }
    }

    /// Quick Look, like Space in Finder.
    func peek(_ f: Item) async {
        await job("Opening \(f.name)") { op in self.preview = try await self.fetch(f, op) }
    }

    func share(_ f: Item) async {
        await job("Getting \(f.name)") { op in
            let url = try await self.fetch(f, op)
            guard let view = NSApp.keyWindow?.contentView, let window = view.window else { return }
            let at = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
            NSSharingServicePicker(items: [url]).show(relativeTo: NSRect(origin: at, size: CGSize(width: 1, height: 1)), of: view, preferredEdge: .minY)
        }
    }

    func saveCopy(_ f: Item) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = f.name.replacingOccurrences(of: "/", with: "_")
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard panel.runModal() == .OK, let to = panel.url else { return }
        Task { await job("Saving \(f.name)") { op in try await Engine.ask("download", ["key": f.key, "to": to.path, "op": op]) } }
    }
}

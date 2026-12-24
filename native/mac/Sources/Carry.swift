import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// More of Settings, Backup: a copy on a second Telegram account, the import from Google Photos, and a backup of the settings.
@MainActor
final class Carry: ObservableObject {
    struct Second: Equatable { let name: String, title: String, state: String, paused: Bool }
    struct Import: Equatable {
        var state = "idle", title = "", lines = "", start: String?, part: Double?, files = 0
    }
    struct Saved: Identifiable, Equatable { let id: String, day: String, from: String }
    enum Step { case intro, phone, qr, code, password }

    @Published private(set) var second: Second?
    @Published private(set) var away = false
    @Published private(set) var photos = Import()
    @Published private(set) var reading = false
    @Published private(set) var backups: [Saved] = []
    @Published private(set) var busy = false
    /// What just happened, under the settings' backup.
    @Published private(set) var note = ""

    // Signing in with the other account.
    @Published var signing = false { didSet { if !signing, oldValue { left() } } }
    @Published private(set) var step = Step.intro
    @Published private(set) var hint: String?
    @Published private(set) var dots: [String] = []
    @Published private(set) var problem: String?
    @Published private(set) var waiting = false
    private var scan: Task<Void, Never>?
    private var turn = 0

    static func day(_ ms: Any?) -> String {
        (ms as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000).formatted(date: .abbreviated, time: .shortened) } ?? ""
    }

    func look() async {
        guard let s = try? await Engine.object("secondCopy"), let t = try? await Engine.object("takeout"), let p = try? await Engine.ask("prefs") as? [[String: Any]] else { return }
        let open = s["open"] as? Bool ?? false
        if away != open { away = open }
        let c = (s["copy"] as? [String: Any]).map { Second(name: $0["name"] as? String ?? "", title: $0["title"] as? String ?? "", state: $0["state"] as? String ?? "", paused: $0["paused"] as? Bool ?? false) }
        if c != second { second = c }
        let words = (t["lines"] as? [String] ?? []) + [t["problem"] as? String].compactMap { $0 }
        let i = Import(state: t["state"] as? String ?? "idle", title: t["title"] as? String ?? "", lines: words.joined(separator: "\n"), start: t["start"] as? String, part: (t["part"] as? NSNumber)?.doubleValue, files: t["files"] as? Int ?? 0)
        if i != photos { photos = i }
        let b = p.map { Saved(id: $0["id"] as? String ?? "", day: Self.day($0["at"]), from: "\($0["device"] as? String ?? ""), Nimbus \($0["version"] as? String ?? "")") }
        if b != backups { backups = b }
    }
    func send(_ model: Model, _ call: String, _ fields: [String: Any] = [:]) {
        Task {
            await model.guarded { try await Engine.ask(call, fields) }
            await look()
        }
    }

    // MARK: A second account

    func setUp(_ model: Model) {
        Task {
            busy = true
            defer { busy = false }
            var there: [String: Any]?
            guard await model.guarded({ there = (try await Engine.object("secondFind")["posting"] as? [[String: Any]])?.first }) else { return }
            if let c = there, let id = c["id"] as? String {
                let a = Logo.alert()
                (a.messageText, a.informativeText) = ("Carry on with a copy?", "There's already a copy that this account can add to. Nimbus can carry on with it and add what's missing.")
                a.addButton(withTitle: "Carry On with “\(c["name"] as? String ?? "")”")
                a.addButton(withTitle: "Use Another Account")
                a.addButton(withTitle: "Cancel")
                let answer = a.runModal()
                if answer == .alertFirstButtonReturn { send(model, "secondUse", ["id": id]) }
                if answer != .alertSecondButtonReturn { return }
            }
            show(.intro)
            signing = true
        }
    }
    func show(_ s: Step, hint: String? = nil) {
        turn += 1
        scan?.cancel()
        (step, self.hint, problem, waiting, dots) = (s, hint, nil, false, [])
        guard s == .qr else { return }
        let mine = turn
        scan = Task {
            do {
                // Each code works for half a minute. Asking again also says whether it was scanned.
                while mine == turn {
                    let a = try await Engine.object("secondSignIn")
                    guard mine == turn else { return }
                    guard a["step"] as? String == "qr" else { return await next(a) }
                    dots = a["dots"] as? [String] ?? []
                    try await Task.sleep(nanoseconds: 3_000_000_000)
                }
            } catch {
                guard mine == turn else { return }
                show(.phone)
                problem = (error as? Engine.Problem)?.text
            }
        }
    }
    func submit(_ value: String) async {
        let name: String
        switch step {
        case .phone: name = "phone"
        case .code: name = "code"
        case .password: name = "password"
        default: return
        }
        guard !waiting, !value.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        (waiting, problem) = (true, nil)
        let mine = turn
        do {
            let a = try await Engine.object("secondSignIn", [name: value])
            if mine == turn { await next(a) }
        } catch {
            guard mine == turn else { return }
            (waiting, problem) = (false, (error as? Engine.Problem)?.text ?? error.localizedDescription)
        }
    }
    private var done = false
    private func next(_ a: [String: Any]) async {
        switch a["step"] as? String {
        case "code": show(.code)
        case "password": show(.password, hint: a["hint"] as? String)
        default:
            done = true
            signing = false
            await look()
        }
    }
    private func left() {
        turn += 1
        scan?.cancel()
        if !done { Task { _ = try? await Engine.ask("secondCancel") } }
        done = false
    }

    func open(_ model: Model) {
        Task {
            busy = true
            defer { busy = false }
            var own: [[String: Any]] = []
            guard await model.guarded({ own = try await Engine.object("secondFind")["own"] as? [[String: Any]] ?? [] }) else { return }
            let a = Logo.alert()
            if own.isEmpty {
                (a.messageText, a.informativeText) = ("No copy here", "This account doesn't hold a copy of another library.")
                a.runModal()
                return
            }
            (a.messageText, a.informativeText) = ("Open a copy?", "This account's library is shown from the copy from then on, and new files go there. Files you delete there are gone from the copy. Offline files, backups and the drive on this Mac have to be set up again. You can go back at any time, here.")
            let list = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 260, height: 26))
            for c in own { list.menu?.addItem(withTitle: c["name"] as? String ?? "", action: nil, keyEquivalent: "") }
            a.accessoryView = list
            a.addButton(withTitle: "Open")
            a.addButton(withTitle: "Cancel")
            guard a.runModal() == .alertFirstButtonReturn, own.indices.contains(list.indexOfSelectedItem) else { return }
            await model.openCopy(own[list.indexOfSelectedItem]["id"] as? String)
            await look()
        }
    }

    // MARK: Google Photos

    func choose(_ model: Model) {
        let panel = NSOpenPanel()
        (panel.allowsMultipleSelection, panel.allowedContentTypes, panel.prompt, panel.message) = (true, [.zip], "Choose", "Choose all the ZIP files from Google.")
        guard panel.runModal() == .OK else { return }
        read(model, panel.urls.map { ["path": $0.path] })
    }
    func read(_ model: Model, _ files: [[String: Any]]) {
        reading = true
        Task {
            await model.guarded { try await Engine.ask("takeoutRead", ["files": files]) }
            await look()
            reading = false
        }
    }

    // MARK: The settings

    func backUp(_ model: Model) {
        Task {
            busy = true
            if await model.guarded({ try await Engine.ask("prefsSave") }) { note = "Settings backed up." }
            await look()
            busy = false
        }
    }
    func save(_ model: Model) {
        Task {
            var f: [String: Any] = [:]
            guard await model.guarded({ f = try await Engine.object("prefsFile") }) else { return }
            let panel = NSSavePanel()
            (panel.nameFieldStringValue, panel.allowedContentTypes) = (f["name"] as? String ?? "Nimbus-settings.json", [.json])
            guard panel.runModal() == .OK, let to = panel.url else { return }
            if await model.guarded({ try Data((f["text"] as? String ?? "").utf8).write(to: to, options: .atomic) }) { note = "Settings saved." }
        }
    }
    func restoreFile(_ model: Model) {
        let panel = NSOpenPanel()
        (panel.allowedContentTypes, panel.prompt, panel.message) = ([.json], "Choose", "Choose a settings backup.")
        guard panel.runModal() == .OK, let from = panel.url else { return }
        Task {
            var text = ""
            guard await model.guarded({
                let size = try from.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                text = size > 100_000 ? "" : String(decoding: try Data(contentsOf: from), as: UTF8.self)
            }) else { return }
            await restore(model, ["text": text])
        }
    }
    func restore(_ model: Model, _ what: [String: Any]) async {
        var a: [String: Any] = [:]
        guard await model.guarded({ a = try await Engine.object("prefsRestore", what) }) else { return }
        let from = "Backup from \(Self.day(a["at"])) (\(a["device"] as? String ?? ""), Nimbus \(a["version"] as? String ?? ""))."
        let n = a["changes"] as? Int ?? 0
        let alert = Logo.alert()
        if n == 0 {
            (alert.messageText, alert.informativeText) = ("Nothing to restore", "\(from) Your settings already match it.")
            alert.runModal()
            return
        }
        (alert.messageText, alert.informativeText) = ("Restore settings?", "\(from) \(n == 1 ? "1 setting" : "\(n) settings") will change. Your files and sign-in stay as they are.")
        alert.addButton(withTitle: "Restore")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        if await model.guarded({ try await Engine.ask("prefsRestore", what.merging(["go": true]) { $1 }) }) {
            await model.wearAgain()
            note = "Settings restored."
        }
    }
}

/// The sections of the Backup part of the settings that come after the folders.
@MainActor
struct CarrySections: View {
    @ObservedObject var model: Model
    @ObservedObject var carry: Carry

    var body: some View {
        Section {
            if carry.away {
                Button("Go Back to This Account's Own Library…") {
                    if BackupSettings.sure("Go back to this account's own library?", "You're using a copy of another library. It stays as it is.", "Go Back") { Task { await model.openCopy(nil); await carry.look() } }
                }
            } else if let c = carry.second {
                second(c)
            } else {
                Button("Set Up a Copy…") { carry.setUp(model) }.disabled(carry.busy)
                Button("Open a Copy on This Account…") { carry.open(model) }.disabled(carry.busy)
            }
        } header: { Text("Copy on a second Telegram account") } footer: {
            small("Keeps a second copy of your files on another Telegram account of yours, in case you lose this one. Telegram copies them itself, so nothing is downloaded or uploaded. New files, new versions, renames and moves are followed while Nimbus is open. Files you delete stay in the copy. Vault files are copied encrypted, and open there with the same password.")
        }
        Section { photos } header: { Text("Import from Google Photos") } footer: {
            small("Brings in your pictures with their dates, places, albums, favorites and descriptions. At [takeout.google.com](https://takeout.google.com), choose only Google Photos and the .zip file type. When Google sends you the download, choose all of its ZIP files here together. No need to unpack them.")
        }
        Section {
            LabeledContent {
                Button("Back Up") { carry.backUp(model) }.disabled(carry.busy)
            } label: {
                Text("In your Telegram")
                Text(carry.backups.first.map { "Last backup \($0.day)" } ?? "Theme, upload and playback settings")
            }
            if !carry.backups.isEmpty {
                LabeledContent("Restore from Telegram") {
                    Menu("Choose") {
                        ForEach(carry.backups) { b in Button("\(b.day) (\(b.from))") { Task { await carry.restore(model, ["id": b.id]) } } }
                    }.fixedSize()
                }
            }
            LabeledContent("As a file") {
                HStack {
                    Button("Save…") { carry.save(model) }
                    Button("Restore…") { carry.restoreFile(model) }
                }
            }
        } header: { Text("These settings") } footer: { if !carry.note.isEmpty { small(LocalizedStringKey(carry.note)) } }
    }

    private func small(_ words: LocalizedStringKey) -> some View {
        Text(words).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
    @ViewBuilder private func second(_ c: Carry.Second) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: c.state == "error" ? "exclamationmark.triangle.fill" : "person.2").foregroundStyle(c.state == "error" ? Color.orange : Color.secondary).frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(c.name)
                Text(c.title).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Button { carry.send(model, "secondNow") } label: { Image(systemName: "arrow.clockwise") }.help("Check everything now").accessibilityLabel("Check everything now").disabled(c.paused || ["checking", "copying"].contains(c.state))
            Button { carry.send(model, "secondPause", ["on": !c.paused]) } label: { Image(systemName: c.paused ? "play.fill" : "pause.fill") }.help(c.paused ? "Resume" : "Pause").accessibilityLabel(c.paused ? "Resume" : "Pause")
        }
        .buttonStyle(.borderless)
        Button("Stop Copying…") {
            if BackupSettings.sure("Stop keeping this copy?", "What's already on the other account stays there.", "Stop Copying") { carry.send(model, "secondStop") }
        }
    }
    @ViewBuilder private var photos: some View {
        let p = carry.photos
        if carry.reading {
            HStack { ProgressView().controlSize(.small); Text("Looking through the ZIP files…") }
        } else {
            if p.state != "idle" {
                VStack(alignment: .leading, spacing: 4) {
                    Text(p.title)
                    if !p.lines.isEmpty { Text(p.lines).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                    if let part = p.part { ProgressView(value: part).controlSize(.small) }
                }
            }
            switch p.state {
            case "found":
                HStack {
                    Button(p.start ?? "Nothing New to Import") { carry.send(model, "takeoutStart") }.disabled(p.start == nil).buttonStyle(.borderedProminent)
                    Button("Cancel") { carry.send(model, "takeoutCancel") }
                }
            case "running": Button("Stop") { carry.send(model, "takeoutStop") }
            default:
                HStack {
                    Button("Choose ZIP Files…") { carry.choose(model) }
                    if p.state == "done", p.files > 0 { Button("Show the Folder") { Desk.shared.open(); model.go(Place(view: "folder", folder: "/Google Photos")) } }
                }
            }
        }
    }
}

/// The other account signs in here once: by phone number, or by scanning a code.
@MainActor
struct SecondSignIn: View {
    @ObservedObject var carry: Carry
    @State private var value = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(carry.step == .intro ? "Copy on another account" : "Sign in with your other account").font(.title3.bold())
            Text(words).fixedSize(horizontal: false, vertical: true)
            switch carry.step {
            case .intro: EmptyView()
            case .qr: Dots(rows: carry.dots).frame(maxWidth: .infinity)
            case .password: SecureField("Password", text: $value).focused($focused).onSubmit(go)
            case .code: TextField("Code", text: $value).focused($focused).onSubmit(go)
            case .phone: TextField("Phone number, like +1 555 0100", text: $value).focused($focused).onSubmit(go)
            }
            if let p = carry.problem { Label(p, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                if carry.step != .intro {
                    Button(carry.step == .phone ? "Use a QR Code" : carry.step == .qr ? "Use a Phone Number" : "Use Another Number") { carry.show(carry.step == .phone ? .qr : .phone) }.buttonStyle(.link)
                }
                Spacer()
                if carry.waiting { ProgressView().controlSize(.small) }
                Button("Cancel", role: .cancel) { carry.signing = false }.keyboardShortcut(.cancelAction)
                if carry.step != .qr { Button(carry.step == .intro ? "Continue" : carry.step == .phone ? "Next" : "Sign In", action: go).keyboardShortcut(.defaultAction).disabled(carry.waiting) }
            }
        }
        .textFieldStyle(.roundedBorder).padding(20).frame(width: 400)
        .onChange(of: carry.step) { _ in value = ""; focused = true }
    }
    private func go() {
        if carry.step == .intro { carry.show(.phone) } else { Task { await carry.submit(value) } }
    }
    private var words: String {
        switch carry.step {
        case .intro: return "You sign in with the other account once. Nimbus then:\n\n•  makes a private channel on it for the copy\n•  lets this account add files there\n•  signs the other account out again\n\nUse an account of your own, with its own phone number: whoever has it can see the copy. Nimbus never deletes anything from it."
        case .phone: return "The phone number of the other Telegram account. Telegram sends the code to that account."
        case .qr: return "In Telegram on the other account's phone, open Settings, Devices, Link Desktop Device, and point it at this code."
        case .code: return "Telegram sent a code to the other account's Telegram app."
        case .password: return "The other account has two-step verification." + (carry.hint.map { " Hint: \($0)" } ?? "")
        }
    }
}

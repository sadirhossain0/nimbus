import AppKit
import SwiftUI

/// The theme and colour someone chose. Colour: nil is the Mac's own.
struct Wear {
    struct Accent: Identifiable { let id: String, name: String, fill: Color, light: Color, dark: Color }
    var theme = "system", accent = "system", accents: [Accent] = []
    var splitMB = 1990, checksums = true, thumbnails = true, autoUpdate = true, rememberPosition = true, autoplayNext = true
    var uploads = 2, layout = "drive"
    var pin = false, lockOnOpen = false, protect = false, confirmDelete = true, biometric = false

    init(_ a: [String: Any] = [:]) {
        theme = a["theme"] as? String ?? theme
        accent = a["accent"] as? String ?? accent
        accents = (a["accents"] as? [[String: Any]] ?? []).map { x in
            func s(_ k: String) -> String { x[k] as? String ?? "" }
            return Accent(id: s("id"), name: s("name"), fill: Color(hex: s("fill")), light: Color(hex: s("light")), dark: Color(hex: s("dark")))
        }
        splitMB = (a["splitMB"] as? NSNumber)?.intValue ?? splitMB
        uploads = a["uploads"] as? Int ?? uploads
        layout = a["layout"] as? String ?? layout
        checksums = a["checksums"] as? Bool ?? checksums
        thumbnails = a["thumbnails"] as? Bool ?? thumbnails
        autoUpdate = a["autoUpdate"] as? Bool ?? autoUpdate
        rememberPosition = a["rememberPosition"] as? Bool ?? rememberPosition
        autoplayNext = a["autoplayNext"] as? Bool ?? autoplayNext
        pin = a["pin"] as? Bool ?? pin
        lockOnOpen = a["lockOnOpen"] as? Bool ?? lockOnOpen
        protect = a["protect"] as? Bool ?? protect
        confirmDelete = a["confirmDelete"] as? Bool ?? confirmDelete
        biometric = a["biometric"] as? Bool ?? biometric
    }

    var mine: Accent? { accents.first { $0.id == accent } }
    var colour: Color { mine?.fill ?? Color.accentColor }
    var appearance: NSAppearance? {
        switch theme {
        case "light": return NSAppearance(named: .aqua)
        case "dark": return NSAppearance(named: .darkAqua)
        default: return nil
        }
    }
}

/// Some words of the notes: a point in a list, or a line.
struct Note: Identifiable {
    let id: Int, item: Bool, words: AttributedString

    static func all(_ blocks: Any?) -> [Note] {
        (blocks as? [[String: Any]] ?? []).enumerated().map { n, b in
            var words = AttributedString()
            for p in b["parts"] as? [[String: Any]] ?? [] {
                var one = AttributedString(p["text"] as? String ?? "")
                var how: InlinePresentationIntent = []
                if p["bold"] != nil { how.insert(.stronglyEmphasized) }
                if p["slanted"] != nil { how.insert(.emphasized) }
                if p["code"] != nil { how.insert(.code) }
                if !how.isEmpty { one.inlinePresentationIntent = how }
                if let to = p["link"] as? String { one.link = URL(string: to) }
                words += one
            }
            return Note(id: n, item: b["item"] as? Bool ?? false, words: words)
        }
    }
}

/// A newer version than this one.
struct Newer {
    struct Change: Identifiable { let id: String, day: String, notes: [Note] }
    let version: String, skipped: Bool, changes: [Change], at: URL?

    init(_ a: [String: Any]) {
        version = a["version"] as? String ?? ""
        skipped = a["skipped"] as? Bool ?? false
        changes = (a["changes"] as? [[String: Any]] ?? []).map { c in
            let day = (c["date"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000).formatted(date: .long, time: .omitted) } ?? ""
            return Change(id: c["version"] as? String ?? "", day: day, notes: Note.all(c["notes"]))
        }
        at = URL(string: a["download"] as? String ?? a["page"] as? String ?? "")
    }
}

/// Settings, what's new, newer versions and "Report a Problem".
extension Model {
    static var settingsFile: String {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("app.nimbus.cloud.preview/settings.json").path
    }

    /// The settings changed some other way.
    func wearAgain() async {
        guard let a = try? await Engine.object("settings") else { return }
        wear = Wear(a)
        NSApp.appearance = wear.appearance
    }
    func set(_ name: String, _ value: Any) {
        Task {
            await guarded {
                self.wear = Wear(try await Engine.object("settings", ["set": [name: value]]))
                NSApp.appearance = self.wear.appearance
            }
        }
    }

    /// Once the files are on screen: the notes after an update, and a look for a newer version twice a day.
    func opened() async {
        followBackups()
        guard let a = try? await Engine.object("about", ["opened": true]) else { return }
        if a["updated"] as? Bool == true, !demo { showNotes(a) }
        // Nobody asked for this one, so a problem with it isn't shown.
        if a["due"] as? Bool == true { _ = try? await lookForNewer(a, asked: false) }
    }

    func showNotes(_ a: [String: Any]) { asking = .whatsNew(a["version"] as? String ?? "", Note.all(a["notes"])) }
    func whatsNew() async { await guarded { self.showNotes(try await Engine.object("about")) } }

    private func lookForNewer(_ about: [String: Any], asked: Bool) async throws -> Bool {
        var answer = "demo"
        if !demo {
            guard let url = URL(string: about["ask"] as? String ?? "") else { return false }
            var ask = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            ask.setValue("Nimbus", forHTTPHeaderField: "User-Agent")
            ask.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            let words = "Couldn't check for a new version. Try again later."
            do {
                let (data, reply) = try await URLSession.shared.data(for: ask)
                let code = (reply as? HTTPURLResponse)?.statusCode ?? 0
                guard code == 200 else { throw Engine.Problem(text: words, code: "UPDATE \(code)") }
                answer = String(decoding: data, as: UTF8.self)
            } catch let e as URLError { throw Engine.Problem(text: words, code: "UPDATE \(e.code.rawValue)") }
        }
        let a = try await Engine.object("releases", ["answer": answer])
        guard a["newer"] as? Bool == true else { newer = nil; return false }
        let found = Newer(a)
        newer = asked || !found.skipped ? found : nil
        return true
    }

    /// From the menu: always says something.
    func checkForNewer() async {
        await guarded {
            let about = try await Engine.object("about")
            if try await self.lookForNewer(about, asked: true) { self.asking = .newer } else { self.tell("Nimbus \(about["version"] as? String ?? "") is the newest version") }
        }
    }
    private func tell(_ words: String) {
        let a = Logo.alert()
        a.messageText = "You're up to date"
        a.informativeText = words + "."
        a.runModal()
    }

    func skip(_ version: String) {
        newer = nil
        set("skipped", version)
    }

    /// The Mac's own menu item for it: how to open that window in code changed between versions of macOS.
    func openSettings() {
        guard let menu = NSApp.mainMenu?.items.first?.submenu, let i = menu.items.firstIndex(where: { $0.keyEquivalent == "," }) else { return }
        menu.performActionForItem(at: i)
    }

    // MARK: Signing in with a QR code

    func useQR() {
        dots = []
        step = .qr
        asksCode?.cancel()
        asksCode = Task {
            let fine = await guarded {
                // Each code works for half a minute. Asking again also says whether it was scanned.
                while !Task.isCancelled, self.step == .qr {
                    let a = try await Engine.object("qr")
                    if Task.isCancelled || self.step != .qr { return }
                    guard a["step"] as? String == "qr" else { return self.next(a) }
                    self.dots = a["dots"] as? [String] ?? []
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                }
            }
            if !fine, step == .qr { step = .phone }
        }
    }
    func usePhone() {
        asksCode?.cancel()
        step = .phone
    }
}

struct Dots: View {
    let rows: [String]
    var body: some View {
        // A plain picture: SwiftUI's Canvas needs a graphics chip, which not every Mac this runs on has (virtual ones).
        Image(nsImage: picture).interpolation(.none)
        .frame(width: 240, height: 240).background(.white, in: RoundedRectangle(cornerRadius: 12))
        .overlay { if rows.isEmpty { ProgressView().colorScheme(.light) } }
        .accessibilityElement().accessibilityLabel("QR code")
    }
    private var picture: NSImage {
        NSImage(size: NSSize(width: 240, height: 240), flipped: true) { all in
            guard !rows.isEmpty else { return true }
            // The empty edge around it is part of a code: without it, phones don't find it.
            let one = (all.width / CGFloat(rows.count + 8)).rounded(.down)
            let from = ((all.width - one * CGFloat(rows.count)) / 2).rounded(.down)
            NSColor.black.setFill()
            for (y, row) in rows.enumerated() {
                for (x, dot) in row.enumerated() where dot == "1" { NSRect(x: from + CGFloat(x) * one, y: from + CGFloat(y) * one, width: one, height: one).fill() }
            }
            return true
        }
    }
}

struct NewerBar: View {
    @ObservedObject var model: Model
    var body: some View {
        if let n = model.newer {
            HStack {
                Image(systemName: "sparkles")
                Text("Nimbus \(n.version) is available.")
                Spacer()
                Button("What's New") { model.asking = .newer }
            }
            .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.5))
            Divider()
        }
    }
}

struct Notes: View {
    let notes: [Note]
    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(notes) { n in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if n.item { Text("•").foregroundStyle(.secondary).accessibilityHidden(true) }
                    Text(n.words).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
}

struct WhatsNewSheet: View {
    let version: String, notes: [Note], close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("What's New in Nimbus \(version)").font(.headline)
            ScrollView { Notes(notes: notes) }.frame(height: 340)
            HStack { Spacer(); Button("Done", action: close).keyboardShortcut(.defaultAction) }
        }
    }
}

struct NewerSheet: View {
    @ObservedObject var model: Model
    let close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Nimbus \(model.newer?.version ?? "") is available").font(.headline)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(model.newer?.changes ?? []) { c in
                        Text("Nimbus \(c.id)").font(.title3.bold()) + Text("   \(c.day)").font(.caption).foregroundColor(.secondary)
                        Notes(notes: c.notes).padding(.bottom, 10)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 300)
            HStack {
                Button("Skip This Version") { if let v = model.newer?.version { close(); model.skip(v) } }
                Spacer()
                Button("Not Now", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Download") { if let u = model.newer?.at { NSWorkspace.shared.open(u) }; close() }.keyboardShortcut(.defaultAction)
            }
        }
    }
}

struct ReportSheet: View {
    @ObservedObject var model: Model
    let close: () -> Void
    @State private var note = ""
    @State private var made: [String: Any] = [:]
    @State private var open = false
    @State private var copied = false

    var body: some View {
        let text = made["text"] as? String ?? ""
        VStack(alignment: .leading, spacing: 12) {
            Text("Report a Problem").font(.headline)
            Text("This opens a report on GitHub with the details filled in. You can read and change it there, and nothing is sent until you press Submit.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text("What were you doing?")
            TextEditor(text: $note).font(.body).frame(height: 90).overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(.quaternary)).accessibilityLabel("What were you doing?")
            DisclosureGroup("What's in the report", isExpanded: $open) {
                ScrollView { Text(text).font(.caption.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(6) }.frame(height: 150)
            }
            HStack {
                Button(copied ? "Copied" : "Copy") { copy(text); copied = true }.disabled(text.isEmpty)
                Spacer()
                Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Open on GitHub") {
                    if made["trimmed"] as? Bool == true {
                        copy(text)
                        model.said = Said(words: "The report is copied. Paste it on GitHub: it didn't fit in the link.")
                    }
                    if let u = URL(string: made["url"] as? String ?? "") { NSWorkspace.shared.open(u) }
                    close()
                }
                .keyboardShortcut(.defaultAction).disabled(text.isEmpty)
            }
        }
        .task(id: note) {
            let v = ProcessInfo.processInfo.operatingSystemVersion
            let fields: [String: Any] = ["note": note, "system": "macOS \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)", "language": Locale.preferredLanguages.first ?? ""]
            if let a = try? await Engine.object("report", fields), !Task.isCancelled { made = a }
        }
    }
    private func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
}

/// The window behind ⌘,
/// `count`, where something else has that name.
private func inFiles(_ n: Int) -> String { count(n) }

struct SettingsView: View {
    @ObservedObject var model: Model
    @State private var kept: Int64?
    @State private var here = (files: 0, bytes: Int64(0))
    @State private var leaving = false
    /// Files are kept in Saved Messages. Nil: not known, or a copy of another library is open.
    @State private var saved: Bool?

    private static let splits = [(100, "100 MB"), (500, "500 MB"), (1024, "1 GB"), (1536, "1.5 GB"), (1990, "1.9 GB"), (3990, "3.9 GB (Telegram Premium)")]

    /// Shown at once, and kept by the engine.
    private func bind<T>(_ path: WritableKeyPath<Wear, T>, _ name: String) -> Binding<T> {
        Binding(get: { model.wear[keyPath: path] }, set: { model.wear[keyPath: path] = $0; model.set(name, $0) })
    }

    var body: some View {
        TabView(selection: $model.tab) {
            general.tabItem { Label("General", systemImage: "gearshape") }.tag("general")
            uploads.tabItem { Label("Uploads", systemImage: "arrow.up.doc") }.tag("uploads")
            BackupSettings(model: model).tabItem { Label("Backup", systemImage: "externaldrive.badge.timemachine") }.tag("backup")
            SharingSettings(model: model).tabItem { Label("Sharing", systemImage: "link") }.tag("sharing")
            DriveSettings(model: model).tabItem { Label("Drive", systemImage: "externaldrive.connected.to.line.below") }.tag("drive")
            SmartSettings(model: model).tabItem { Label("Search", systemImage: "magnifyingglass") }.tag("search")
            Protection(model: model).tabItem { Label("Protection", systemImage: "lock") }.tag("protection")
            account.tabItem { Label("Account", systemImage: "person.crop.circle") }.tag("account")
        }
        .frame(width: 580, height: 400)
        .tint(model.wear.colour)
        .task { await count() }
    }

    private var general: some View {
        Form {
            Section {
                Picker("Appearance", selection: bind(\.theme, "theme")) {
                    Text("Like the Mac").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
                LabeledContent("Colour") {
                    HStack(spacing: 8) {
                        dot("system", "Like the Mac", Color(nsColor: .controlAccentColor))
                        ForEach(model.wear.accents) { a in dot(a.id, a.name, a.fill) }
                    }
                }
                Picker(selection: Binding(get: { model.wear.layout }, set: { to in model.set("layout", to) })) { ForEach(Front.looks, id: \.0) { Text($0.1).tag($0.0) } } label: {
                    Text("Home screen")
                    Text(Front.looks.first { $0.0 == model.wear.layout }?.2 ?? "").font(.caption).foregroundStyle(.secondary)
                }
                .onChange(of: model.wear.layout) { _ in Task { await model.show() } }
            }
            RunningSettings()
            Section {
                Toggle("Look for new versions when Nimbus starts", isOn: bind(\.autoUpdate, "autoUpdate"))
            }
            Section {
                LabeledContent {
                    Button("Clear") { Task { await count(clear: true) } }.disabled(kept ?? 0 == 0)
                } label: {
                    Text("Pictures and opened files")
                    Text("\(kept.map { size($0) } ?? "…"), kept on this Mac so they show at once").font(.caption).foregroundStyle(.secondary)
                }
                LabeledContent {
                    Button("Remove All") { Task { if await model.guarded({ _ = try await Engine.ask("dropOffline") }) { await count(); await model.show() } } }.disabled(here.files == 0)
                } label: {
                    Text("Offline files")
                    Text(here.files == 0 ? "None. Right-click a file and choose “Keep Offline”." : "\(inFiles(here.files)), \(size(here.bytes))").font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Playing") {
                Toggle("Continue videos where I stopped", isOn: bind(\.rememberPosition, "rememberPosition"))
                Toggle("Play the next video when one ends", isOn: bind(\.autoplayNext, "autoplayNext"))
            }
        }
        .formStyle(.grouped)
    }

    private func dot(_ id: String, _ name: String, _ colour: Color) -> some View {
        let on = model.wear.accent == id
        return Button { model.set("accent", id) } label: {
            Circle().fill(colour).frame(width: 18, height: 18).overlay { if on { Circle().fill(.white).frame(width: 7, height: 7) } }
        }
        .buttonStyle(.plain).help(name).accessibilityLabel(name).accessibilityAddTraits(on ? .isSelected : [])
    }

    private var uploads: some View {
        Form {
            // A copy of another library is where it is.
            if let saved, model.ready {
                Section {
                    LabeledContent {
                        Button("Switch…") {
                            let about = saved ? "New files will be stored in a private channel made for Nimbus. Your library shows the channel, and what Nimbus put in Saved Messages." : "New files will be stored in Saved Messages, and your library shows those instead of the private channel. What's in the channel stays there: switch back to see it."
                            if BackupSettings.sure("Switch storage?", about + " Offline files, backups and the drive on this Mac have to be set up again.", "Switch") { Task { await model.keepIn(saved: !saved); await look() } }
                        }
                    } label: {
                        Text("Files are kept in")
                        Text(saved ? "Saved Messages, mixed with your other saved messages" : "A private channel only you can see").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            Section {
                Picker(selection: bind(\.uploads, "uploads")) { ForEach(1..<5, id: \.self) { Text(inFiles($0)).tag($0) } } label: {
                    Text("Upload at once")
                    Text("More can be faster on a good connection").font(.caption).foregroundStyle(.secondary)
                }
            }
            Section {
                Picker("Split files larger than", selection: bind(\.splitMB, "splitMB")) { ForEach(Self.splits, id: \.0) { Text($0.1).tag($0.0) } }
            } footer: { Text("Bigger files are stored in parts and joined when you open them.").font(.caption).foregroundStyle(.secondary) }
            Section {
                Toggle("Make small pictures for photos and videos", isOn: bind(\.thumbnails, "thumbnails"))
                Toggle(isOn: bind(\.checksums, "checksums")) {
                    Text("Keep a checksum")
                    Text("Shows later whether a file is still the same").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .task { await look() }
    }
    private func look() async {
        saved = nil
        guard (try? await Engine.object("secondCopy"))?["open"] as? Bool != true else { return }
        saved = (try? await Engine.object("keptIn"))?["saved"] as? Bool
    }

    private var account: some View {
        Form {
            Section {
                LabeledContent {
                    if model.ready { Button("Sign Out…") { leaving = true } }
                } label: {
                    Text(model.ready ? (model.account.isEmpty ? "Telegram account" : model.account) : "Not signed in")
                    Text("Your files are kept in your own Telegram account.").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .confirmationDialog("Sign out of this Mac?", isPresented: $leaving) {
            Button("Sign Out", role: .destructive) { Task { if await model.allowed("Sign out") { await model.signOut() } } }
        } message: { Text("Your files stay in Telegram.") }
    }

    private func count(clear: Bool = false) async {
        await model.guarded {
            kept = (try await Engine.object("kept", ["clear": clear])["bytes"] as? NSNumber)?.int64Value
            let o = try await Engine.object("overview")["offline"] as? [String: Any] ?? [:]
            here = (o["files"] as? Int ?? 0, (o["bytes"] as? NSNumber)?.int64Value ?? 0)
        }
    }
}

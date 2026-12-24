import AppKit
import SwiftUI

/// One backed-up folder, or the copy of the library: how it's going, in the engine's words.
struct Kept: Identifiable, Equatable {
    struct Past: Identifiable, Equatable { let id: Int, what: String, day: String }
    let id: String, dir: String, name: String, title: String, detail: String, folder: String
    let paused: Bool, busy: Bool, bad: Bool, part: Double?, past: [Past]

    init(_ a: [String: Any], copy: Bool = false) {
        func s(_ k: String) -> String { a[k] as? String ?? "" }
        id = s("id")
        dir = s("dir")
        name = s("name")
        title = s("title")
        folder = s("folder")
        paused = a["paused"] as? Bool ?? false
        let state = copy ? s("state") : s("level")
        busy = a["busy"] as? Bool ?? ["checking", "copying"].contains(state)
        bad = ["problem", "stopped", "error", "away"].contains(state)
        part = (a["part"] as? NSNumber)?.doubleValue
        if copy {
            let left = (a["bytes"] as? NSNumber)?.int64Value ?? 0
            detail = state == "copying" ? "\(size(left)) left" : "\(count(a["files"] as? Int ?? 0)) in the copy"
        } else {
            detail = [s("detail"), s("fix"), s("skipped")].filter { !$0.isEmpty }.joined(separator: "\n")
        }
        past = (a["runs"] as? [[String: Any]] ?? []).prefix(5).enumerated().map { n, r in
            var did: [String] = []
            let up = r["up"] as? Int ?? 0, failed = r["failed"] as? Int ?? 0
            if up > 0 { did.append("\(count(up)) uploaded") }
            if failed > 0 { did.append("\(count(failed)) didn't upload") }
            did += ["error", "hold"].compactMap { r[$0] as? String }
            let day = (r["at"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000).formatted(date: .abbreviated, time: .shortened) } ?? ""
            return Past(id: n, what: did.joined(separator: ". "), day: day)
        }
    }
}

extension Model {
    /// Files the backup stored show up in the list, and a backup that needs someone says so once.
    func followBackups() {
        guard following == nil else { return }
        following = Task { [weak self] in
            var stored = 0, news = 0, told = false
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard let self else { return }
                guard self.ready, !self.demo, let a = try? await Engine.object("backups") else { continue }
                let n = a["stored"] as? Int ?? 0
                if n != stored, n > 0 { await self.show() }
                stored = n
                // Files people sent through an upload link.
                let came = a["news"] as? [String: Any], total = came?["n"] as? Int ?? 0
                if total != news, total > 0, let words = came?["words"] as? String { self.say(Said(words: words)); Notices.say(words) }
                news = total
                let bad = a["attention"] as? Bool ?? false
                if bad, !told, let b = (a["list"] as? [[String: Any]] ?? []).map({ Kept($0) }).first(where: \.bad) {
                    self.say(Said(words: "Backup of \(b.name): \(b.title.lowercased()). See Settings, Backup."))
                }
                told = bad
            }
        }
    }
}

/// The Backup part of the settings. The engine does it all by itself while the app runs; this looks every second.
@MainActor
struct BackupSettings: View {
    @ObservedObject var model: Model
    @State private var list: [Kept] = []
    @State private var copy: Kept?
    @StateObject private var carry = Carry()

    var body: some View {
        Form {
            Section {
                ForEach(list) { b in row(b) }
                Button { if let to = Self.choose("Choose a folder to back up.", "Back Up") { send("backupAdd", ["path": to]) } } label: { Plus(words: "Add Folder…", open: false) }
            } header: { Text("Folder backup") } footer: {
                Text("Files in these folders are uploaded to Nimbus while it runs. New files are added, and a changed file becomes a new version. Deleting or moving files here changes nothing in Nimbus.").font(.caption).foregroundStyle(.secondary)
            }
            Section {
                if let c = copy { mirror(c) } else { Button("Choose Folder…") { start() } }
            } header: { Text("Copy of your library") } footer: {
                Text("Keeps a second copy of your files outside Telegram, in a folder here or on another drive. Files you delete in Nimbus stay in the copy, and changes in the copy don't change Nimbus. The vault isn't copied, and the files in the copy aren't encrypted.").font(.caption).foregroundStyle(.secondary)
            }
            CarrySections(model: model, carry: carry)
        }
        .formStyle(.grouped)
        .disabled(!model.ready)
        .sheet(isPresented: $carry.signing) { SecondSignIn(carry: carry) }
        .task {
            while !Task.isCancelled {
                await look()
                await carry.look()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }

    private func row(_ b: Kept) -> some View {
        DisclosureGroup {
            LabeledContent("Goes into") { Button(b.folder) { Task { await move(b) } }.buttonStyle(.link).help("Change the folder in Nimbus") }
            LabeledContent("On this Mac") { Button(b.dir) { Self.open(b.dir) }.buttonStyle(.link).lineLimit(1).truncationMode(.middle).help("Show in Finder") }
            ForEach(b.past) { p in LabeledContent(p.day, value: p.what) }
            Button("Stop Backing Up…") {
                if Self.sure("Stop backing up this folder?", "Files already in Nimbus stay there. Nothing on this Mac is touched.", "Stop Backing Up") { send("backupRemove", ["id": b.id]) }
            }
        } label: {
            line(b, b.name, check: "Back up now", now: { send("backupNow", ["id": b.id]) }, pause: { send("backupSet", ["id": b.id, "paused": !b.paused]) })
        }
    }
    private func mirror(_ c: Kept) -> some View {
        DisclosureGroup {
            LabeledContent("Folder") { Button(c.dir) { Self.open(c.dir) }.buttonStyle(.link).lineLimit(1).truncationMode(.middle).help("Show in Finder") }
            Button("Stop Copying…") {
                if Self.sure("Stop keeping this copy?", "The files already in the folder stay there.", "Stop Copying") { send("libraryCopyStop") }
            }
        } label: {
            line(c, "Copy of your library", check: "Check now", now: { send("libraryCopyNow") }, pause: { send("libraryCopyPause", ["on": !c.paused]) })
        }
    }
    private func line(_ b: Kept, _ name: String, check: String, now: @escaping () -> Void, pause: @escaping () -> Void) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: b.bad ? "exclamationmark.triangle.fill" : "folder").foregroundStyle(b.bad ? Color.orange : Color.secondary).frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                Text(b.title).font(.caption).foregroundStyle(b.bad ? Color.primary : Color.secondary)
                if !b.detail.isEmpty { Text(b.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                if let p = b.part { ProgressView(value: p).controlSize(.small) }
            }
            Spacer()
            Button(action: now) { Image(systemName: "arrow.clockwise") }.help(check).accessibilityLabel(check).disabled(b.busy || b.paused)
            Button(action: pause) { Image(systemName: b.paused ? "play.fill" : "pause.fill") }.help(b.paused ? "Resume" : "Pause").accessibilityLabel(b.paused ? "Resume" : "Pause")
        }
        .buttonStyle(.borderless)
    }

    private func look() async {
        guard let a = try? await Engine.object("backups") else { return }
        let now = (a["list"] as? [[String: Any]] ?? []).map { Kept($0) }
        if now != list { list = now }
        let c = (try? await Engine.object("libraryCopy")).flatMap { $0["dir"] == nil ? nil : Kept($0, copy: true) }
        if c != copy { copy = c }
    }
    private func send(_ call: String, _ fields: [String: Any] = [:]) {
        Task {
            await model.guarded { _ = try await Engine.ask(call, fields) }
            await look()
        }
    }
    private func move(_ b: Kept) async {
        let a = Logo.alert()
        a.messageText = "Back up into"
        a.informativeText = "Where the files go in Nimbus. Folders inside are kept."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = b.folder
        a.accessoryView = field
        a.addButton(withTitle: "Save")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = field
        let to = a.runModal() == .alertFirstButtonReturn ? field.stringValue.trimmingCharacters(in: .whitespaces) : ""
        if !to.isEmpty, to != b.folder { send("backupSet", ["id": b.id, "folder": to]) }
    }
    private func start() {
        guard let to = Self.choose("Choose where the copy goes.", "Choose") else { return }
        Task {
            await model.guarded {
                let a = try await Engine.object("libraryCopyTo", ["path": to])
                let need = (a["bytes"] as? NSNumber)?.int64Value ?? 0, free = (a["free"] as? NSNumber)?.int64Value ?? 0, dir = a["dir"] as? String ?? to
                let room = need > free ? "That's more than the \(size(free)) free there, so not everything will fit." : "\(size(free)) is free there."
                let words = a["again"] as? Bool == true ? "\(dir) already has a copy. Nimbus carries on with it and adds what's missing." : "\(count(a["files"] as? Int ?? 0)) (\(size(need))) will be downloaded to \(dir). \(room)"
                if Self.sure("Copy your library here?", words, "Start Copying") { _ = try await Engine.ask("libraryCopyTo", ["path": to, "go": true]) }
            }
            await look()
        }
    }

    private static func choose(_ words: String, _ yes: String) -> String? {
        let panel = NSOpenPanel()
        (panel.canChooseFiles, panel.canChooseDirectories, panel.canCreateDirectories, panel.prompt, panel.message) = (false, true, true, yes, words)
        return panel.runModal() == .OK ? panel.url?.path : nil
    }
    static func sure(_ title: String, _ words: String, _ yes: String) -> Bool {
        let a = Logo.alert()
        (a.messageText, a.informativeText) = (title, words)
        a.addButton(withTitle: yes)
        a.addButton(withTitle: "Cancel")
        return a.runModal() == .alertFirstButtonReturn
    }
    private static func open(_ dir: String) { NSWorkspace.shared.open(URL(fileURLWithPath: dir, isDirectory: true)) }
}

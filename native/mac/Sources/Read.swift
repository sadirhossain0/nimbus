import AppKit
import PDFKit
import SwiftUI

/// Reading inside files: PDFs, text, and what's in ZIP and RAR archives.
@MainActor
final class Reader: ObservableObject {
    struct Inside: Identifiable {
        let path: String, name: String, about: String, folder: Bool, locked: Bool, opens: String
        var id: String { path }
        init(_ a: [String: Any], folder: Bool) {
            path = a["path"] as? String ?? ""
            name = a["name"] as? String ?? ""
            self.folder = folder
            about = folder ? count(a["files"] as? Int ?? 0) : size((a["size"] as? NSNumber)?.int64Value ?? 0)
            locked = a["locked"] as? Bool ?? false
            opens = a["opens"] as? String ?? ""
        }
        var symbol: String {
            if folder { return "folder.fill" }
            switch opens {
            case "photo": return "photo"
            case "video": return "film"
            case "audio": return "music.note"
            case "pdf", "text": return "doc.text"
            case "archive": return "doc.zipper"
            default: return "doc"
            }
        }
    }
    struct Archive { let folder: String, count: Int, locked: Bool, all: [Inside] }
    enum Page { case pdf(PDFDocument), text(String), photo(NSImage), archive(Archive) }
    /// One thing that's open. What's opened from an archive lies on top of it.
    struct Level: Identifiable {
        let id: String, name: String, file: Item?
        var page: Page?
        var part: Double?
    }

    private unowned let model: Model
    @Published private(set) var levels: [Level] = []
    @Published var chosen: Set<String> = []
    weak var sheets: PDFView?
    private var passwords: [String: String] = [:]
    private var ops = 0
    /// For the walk through the screens: given instead of asking.
    var answer: String?

    init(_ model: Model) { self.model = model }

    var title: String {
        guard let l = levels.last else { return "" }
        if case .archive(let a)? = l.page, !a.folder.isEmpty { return (a.folder as NSString).lastPathComponent }
        return l.name
    }
    var about: String {
        switch levels.last?.page {
        case .pdf(let d)?: return d.pageCount == 1 ? "1 page" : "\(d.pageCount) pages"
        case .archive(let a)?: return count(a.count) + (a.locked ? ", with a password" : "")
        default: return ""
        }
    }

    // MARK: Opening

    /// Shows it here if this app can. False: another app has to.
    func open(_ f: Item) async -> Bool {
        guard f.complete, ["pdf", "text", "archive"].contains(f.opens) else { return false }
        model.reading = true
        await push(f.name, f) { op in
            switch f.opens {
            case "pdf": return try await self.pdf(try await Engine.object("open", ["key": f.key, "op": op])["path"] as? String ?? "")
            case "text": return .text(try await Engine.object("text", ["key": f.key, "op": op])["text"] as? String ?? "")
            default: return try await self.archive(f, "", op)
            }
        }
        return true
    }

    /// `load` answers nothing if the person didn't give a password, or if it opened in another app.
    private func push(_ name: String, _ file: Item?, _ load: @escaping (String) async throws -> Page?) async {
        ops += 1
        let op = "read\(ops)"
        levels.append(Level(id: op, name: name, file: file))
        let watch = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                let p = try? await Engine.object("progress", ["op": op])
                guard !Task.isCancelled, let i = levels.firstIndex(where: { $0.id == op }) else { continue }
                if let total = (p?["total"] as? NSNumber)?.doubleValue, total > 0 { levels[i].part = min(1, ((p?["done"] as? NSNumber)?.doubleValue ?? 0) / total) }
            }
        }
        var page: Page?
        await model.guarded { page = try await load(op) }
        watch.cancel()
        guard let i = levels.firstIndex(where: { $0.id == op }) else { return }
        if let page { levels[i].page = page } else { levels.remove(at: i); if levels.isEmpty { close() } }
    }

    private func pdf(_ path: String) async throws -> Page? {
        guard let d = PDFDocument(url: URL(fileURLWithPath: path)) else { throw Engine.Problem(text: "This PDF is damaged, or of a kind the Mac can't show.", code: "PDF") }
        var wrong = false
        while d.isLocked {
            guard let word = password(for: "This PDF needs a password", wrong: wrong) else { return nil }
            wrong = !d.unlock(withPassword: word)
        }
        return .pdf(d)
    }

    /// Back: out of a folder in an archive, then out of what's open.
    func back() {
        guard let l = levels.last else { return close() }
        if let f = l.file, case .archive(let a)? = l.page, !a.folder.isEmpty {
            enter(f, (a.folder as NSString).deletingLastPathComponent)
            return
        }
        if l.page == nil { model.cancel(l.id) }
        levels.removeLast()
        if levels.isEmpty { close() }
    }
    func close() {
        for l in levels where l.page == nil { model.cancel(l.id) }
        (levels, chosen) = ([], [])
        if model.reading { model.reading = false }
    }

    // MARK: Archives

    private func password(for title: String, wrong: Bool) -> String? {
        if let answer { return answer }
        let ask = NSAlert(), field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 230, height: 24))
        ask.messageText = title
        ask.informativeText = wrong ? "That password isn't right. Try again." : ""
        ask.accessoryView = field
        field.setAccessibilityLabel("Password")
        ask.addButton(withTitle: "Open")
        ask.addButton(withTitle: "Cancel")
        ask.window.initialFirstResponder = field
        return ask.runModal() == .alertFirstButtonReturn ? field.stringValue : nil
    }
    /// Asks the engine, and for a password when it needs one. Nothing: the person didn't give one.
    private func unlocked(_ call: String, _ f: Item, _ fields: [String: Any]) async throws -> Any? {
        while true {
            var all = fields.merging(["key": f.key]) { $1 }
            all["password"] = passwords[f.key]
            do { return try await Engine.ask(call, all) } catch let p as Engine.Problem where p.code.hasPrefix("ARCHIVE_PASSWORD") {
                guard let word = password(for: "This archive needs a password", wrong: p.code.hasSuffix("WRONG")) else { return nil }
                if model.demo, passwords[f.key] == word { throw p }
                passwords[f.key] = word
            }
        }
    }
    private func archive(_ f: Item, _ folder: String, _ op: String) async throws -> Page? {
        guard let a = try await unlocked("archive", f, ["folder": folder, "op": op]) as? [String: Any] else { return nil }
        let folders = (a["folders"] as? [[String: Any]] ?? []).map { Inside($0, folder: true) }
        let files = (a["files"] as? [[String: Any]] ?? []).map { Inside($0, folder: false) }
        let inside = (a["folders"] as? [[String: Any]] ?? []).reduce(files.count) { $0 + ($1["files"] as? Int ?? 0) }
        return .archive(Archive(folder: folder, count: folder.isEmpty ? a["count"] as? Int ?? 0 : inside, locked: a["locked"] as? Bool ?? false, all: folders + files))
    }
    private func enter(_ f: Item, _ folder: String) {
        guard let id = levels.last?.id else { return }
        Task {
            await model.guarded {
                guard let page = try await self.archive(f, folder, id), let i = self.levels.firstIndex(where: { $0.id == id }) else { return }
                (self.levels[i].page, self.chosen) = (page, [])
            }
        }
    }
    func open(_ x: Inside) async {
        guard let f = levels.last?.file else { return }
        if x.folder { enter(f, x.path); return }
        await push(x.name, nil) { op in
            guard let a = try await self.unlocked("unpack", f, ["paths": [x.path], "op": op]) as? [String: Any], let path = (a["paths"] as? [String])?.first else { return nil }
            switch x.opens {
            case "pdf": return try await self.pdf(path)
            case "text": return .text(try await Engine.object("text", ["path": path, "op": op])["text"] as? String ?? "")
            case "photo": if let image = NSImage(contentsOfFile: path) { return .photo(image) }
            default: break
            }
            if !self.model.demo, !NSWorkspace.shared.open(URL(fileURLWithPath: path)) { throw Engine.Problem(text: "No app on this Mac can open this kind of file.", code: "NO_APP") }
            return nil
        }
    }

    /// What's chosen, or everything. The page closes, so the progress can be seen.
    func take(toNimbus: Bool) {
        guard let l = levels.last, let f = l.file, case .archive(let a)? = l.page else { return }
        // In a folder without a choice, that folder.
        let paths: [String]? = !chosen.isEmpty ? Array(chosen) : a.folder.isEmpty ? nil : [a.folder]
        if toNimbus { model.asking = .unpack(f, paths); return }
        let panel = NSOpenPanel()
        (panel.canChooseFiles, panel.canChooseDirectories, panel.canCreateDirectories, panel.prompt) = (false, true, true, "Save Here")
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard panel.runModal() == .OK, let to = panel.url else { return }
        Task { await take(f, paths, ["to": to.path]) }
    }
    func take(_ f: Item, _ paths: [String]?, _ place: [String: Any]) async {
        close()
        await model.job("Taking Files out of \(f.name)") { op in
            var fields = place.merging(["op": op]) { $1 }
            fields["paths"] = paths
            guard let a = try await self.unlocked("unpack", f, fields) else { return }
            if let n = a as? Int { self.model.say(Said(words: "\(count(n)) put in Nimbus")) } else {
                self.model.say(Said(words: "\(count(((a as? [String: Any])?["paths"] as? [String])?.count ?? 0)) saved"))
            }
        }
        if place["folder"] != nil { await model.show() }
    }
}

extension Model {
    func pack(_ files: [Item], _ name: String, _ password: String, to: URL?) async {
        let called = name.lowercased().hasSuffix(".zip") ? name : name + ".zip"
        var fields: [String: Any] = ["keys": files.map(\.key), "name": called, "password": password]
        if let to { fields["to"] = to.path } else { fields["folder"] = place.view == "folder" ? place.folder : files[0].folder }
        await change("Making \(called)", "pack", fields) { _ in nil }
        if trouble == nil { say(Said(words: to == nil ? "\(called) made" : "\(called) saved")) }
    }
}

// MARK: On screen

struct ReadPage: View {
    @ObservedObject var reader: Reader

    var body: some View {
        ZStack {
            Rectangle().fill(Color(nsColor: .windowBackgroundColor))
            switch reader.levels.last?.page {
            case .pdf(let d)?: Sheets(reader: reader, document: d).id(ObjectIdentifier(d))
            case .text(let t)?: Words(text: t)
            case .photo(let i)?: Image(nsImage: i).resizable().scaledToFit().frame(maxWidth: i.size.width, maxHeight: i.size.height).padding()
            case .archive(let a)?: ArchiveView(reader: reader, archive: a)
            case nil:
                Group { if let p = reader.levels.last?.part { ProgressView(value: p) } else { ProgressView(value: nil as Double?) } }
                    .progressViewStyle(.linear).frame(width: 220).accessibilityLabel("Opening")
            }
            Button("Back") { reader.back() }.keyboardShortcut(.cancelAction).opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
        }
    }
}

struct ReadTools: View {
    @ObservedObject var reader: Reader
    let model: Model
    var body: some View {
        if case .pdf? = reader.levels.last?.page {
            Button { reader.sheets?.zoomOut(nil) } label: { Label("Smaller", systemImage: "minus.magnifyingglass") }.keyboardShortcut("-").help("Smaller (⌘−)")
            Button { reader.sheets?.zoomIn(nil) } label: { Label("Larger", systemImage: "plus.magnifyingglass") }.keyboardShortcut("+").help("Larger (⌘+)")
        }
        if let f = reader.levels.last?.file {
            Button { Task { await model.openOutside(f) } } label: { Label("Open in Another App", systemImage: "arrow.up.forward.app") }.help("Open in another app")
            Button { model.saveCopy(f) } label: { Label("Save a Copy", systemImage: "square.and.arrow.down") }.help("Save a copy")
            if !f.vault { Button { Task { await model.share(f) } } label: { Label("Share", systemImage: "square.and.arrow.up") }.help("Share") }
        }
    }
}

/// The Mac's own PDF view: selecting, links, scrolling, pinching.
private struct Sheets: NSViewRepresentable {
    let reader: Reader, document: PDFDocument
    func makeNSView(context: Context) -> PDFView {
        let v = PDFView()
        v.document = document
        v.autoScales = true
        reader.sheets = v
        DispatchQueue.main.async { v.window?.makeFirstResponder(v) }
        return v
    }
    func updateNSView(_ v: PDFView, context: Context) {}
}

private struct Words: NSViewRepresentable {
    let text: String
    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        guard let v = scroll.documentView as? NSTextView else { return scroll }
        (v.isEditable, v.isRichText, v.usesFindBar, v.textContainerInset) = (false, false, true, NSSize(width: 18, height: 14))
        v.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        v.textColor = .labelColor
        v.string = text
        DispatchQueue.main.async { v.window?.makeFirstResponder(v) }
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        if let v = scroll.documentView as? NSTextView, v.string != text { v.string = text }
    }
}

private struct ArchiveView: View {
    @ObservedObject var reader: Reader
    let archive: Reader.Archive

    var body: some View {
        VStack(spacing: 0) {
            if archive.all.isEmpty { Text("There's nothing in here.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity) } else {
                List(archive.all) { x in
                    HStack(spacing: 10) {
                        Toggle("Choose \(x.name)", isOn: Binding(get: { reader.chosen.contains(x.path) }, set: { if $0 { reader.chosen.insert(x.path) } else { reader.chosen.remove(x.path) } }))
                            .toggleStyle(Filled(bare: true)).labelsHidden()
                        Button { Task { await reader.open(x) } } label: {
                            HStack(spacing: 10) {
                                Image(systemName: x.symbol).foregroundStyle(x.folder ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary)).frame(width: 22)
                                Text(x.name).lineLimit(1).truncationMode(.middle)
                                Spacer()
                                if x.locked { Image(systemName: "lock.fill").foregroundStyle(.secondary).accessibilityLabel("With a password") }
                                Text(x.about).foregroundStyle(.secondary).font(.callout)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.vertical, 4)
                }
            }
            Divider()
            HStack {
                Spacer()
                let n = reader.chosen.isEmpty ? "All" : "\(reader.chosen.count)"
                Button("Save \(n) on This Mac…") { reader.take(toNimbus: false) }
                // Out of the vault nothing goes back unencrypted.
                if reader.levels.last?.file?.vault != true { Button("Put \(n) in Nimbus…") { reader.take(toNimbus: true) }.buttonStyle(.borderedProminent) }
            }
            .disabled(archive.all.isEmpty).padding(12)
        }
    }
}

/// A name, a password if wanted, and where to put it.
struct ZipSheet: View {
    @ObservedObject var model: Model
    let files: [Item], close: () -> Void
    @State private var name = ""
    @State private var password = ""

    var body: some View {
        let called = name.trimmingCharacters(in: .whitespaces)
        VStack(alignment: .leading, spacing: 10) {
            Text("Make a ZIP of \(of(files))").font(.headline).lineLimit(1).truncationMode(.middle)
            TextField("Name", text: $name).textFieldStyle(.roundedBorder)
            SecureField("Password, if you want one", text: $password).textFieldStyle(.roundedBorder)
            Text("Nobody can open it without the password, if you give it one.").font(.caption).foregroundStyle(.secondary)
            HStack {
                Button("Save on This Mac…") {
                    let panel = NSSavePanel()
                    panel.nameFieldStringValue = (called.lowercased().hasSuffix(".zip") ? called : called + ".zip").replacingOccurrences(of: "/", with: "_")
                    panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
                    guard panel.runModal() == .OK, let to = panel.url else { return }
                    make(to.lastPathComponent, to)
                }
                .disabled(called.isEmpty)
                Spacer()
                Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Put in Nimbus") { make(called, nil) }.keyboardShortcut(.defaultAction).disabled(called.isEmpty)
            }
        }
        .onAppear { name = files.count == 1 ? (files[0].name as NSString).deletingPathExtension + ".zip" : "Archive.zip" }
    }
    private func make(_ name: String, _ to: URL?) {
        let p = password
        close()
        Task { await model.pack(files, name, p, to: to) }
    }
}

/// Reads the whole file again, and says if it's still what was stored.
struct CheckRow: View {
    let file: Item
    @State private var said = "Reads all of it again, to see that nothing is damaged."
    @State private var part: Double?
    @State private var work: Task<Void, Never>?
    private var op: String { "check \(file.key)" }

    var body: some View {
        VStack(spacing: 6) {
            if work == nil { Button("Check This File") { work = Task { await check() } } } else { ProgressView(value: part).progressViewStyle(.linear).frame(width: 200).accessibilityLabel("Checking") }
            Text(said).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .onDisappear { if work != nil { Task { [op] in _ = try? await Engine.ask("cancel", ["op": op]) } } }
    }
    private func check() async {
        let watch = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                let p = try? await Engine.object("progress", ["op": op])
                if !Task.isCancelled, let total = (p?["total"] as? NSNumber)?.doubleValue, total > 0 { part = min(1, ((p?["done"] as? NSNumber)?.doubleValue ?? 0) / total) }
            }
        }
        do {
            switch try await Engine.object("check", ["key": file.key, "op": op])["same"] as? Bool {
            case true?: said = "It's intact: exactly what was stored."
            case false?: said = "It's damaged: not what was stored. Upload the original again."
            case nil: said = "All of it can be read. No checksum was kept to compare it with."
            }
        } catch { said = (error as? Engine.Problem)?.text ?? "It couldn't be checked." }
        watch.cancel()
        (work, part) = (nil, nil)
    }
}

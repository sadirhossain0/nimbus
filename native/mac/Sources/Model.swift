import AppKit
import SwiftUI
import SystemConfiguration

struct Folder: Identifiable, Hashable {
    let path: String, name: String, files: Int
    var id: String { path }
}

struct Item: Identifiable, Hashable {
    let key: String, name: String, size: Int64, date: Date, complete: Bool
    var id: String { key }
}

/// One line of the list.
enum Entry: Identifiable, Hashable {
    case folder(Folder), file(Item)
    var id: String {
        switch self {
        case .folder(let f): return "folder " + f.path
        case .file(let f): return f.key
        }
    }
}

struct Trouble: Identifiable {
    let id = UUID()
    let text: String, details: String
}

struct Moving {
    var title: String
    var part: Double?
}

@MainActor
final class Model: ObservableObject {
    enum Step { case loading, phone, code, password, files }

    @Published var step = Step.loading
    @Published var hint: String?
    @Published var busy = false
    @Published var trouble: Trouble?
    @Published var folder = "/"
    @Published var parent: String?
    @Published var entries: [Entry] = []
    @Published var loaded = false
    @Published var refreshing = false
    @Published var moving: Moving?

    let demo: Bool
    private var toldKeychain = false
    private let op = "move"

    init(demo: Bool) { self.demo = demo }

    static var cache: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("app.nimbus.cloud.preview/open", isDirectory: true)
    }

    // MARK: Start and problems

    func start() async {
        let saved = demo ? nil : await Task.detached { Keep.read() }.value
        // An unreadable saved sign-in shouldn't stop a new one.
        if await !begin(saved), saved != nil { _ = await begin(nil) }
        if step == .loading { step = .phone }
    }

    private func begin(_ saved: String?) async -> Bool {
        await guarded {
            var fields: [String: Any] = ["app": "nimbus", "device": SCDynamicStoreCopyComputerName(nil, nil) as String? ?? "Mac", "demo": self.demo]
            fields["saved"] = saved
            let a = try await Engine.object("start", fields)
            if a["signedIn"] as? Bool == true { await self.enter() } else { self.step = .phone }
        }
    }

    /// Shows what went wrong instead of throwing.
    @discardableResult
    private func guarded(_ work: () async throws -> Void) async -> Bool {
        do {
            try await work()
            return true
        } catch {
            let p = error as? Engine.Problem ?? Engine.Problem(text: error.localizedDescription, code: "MAC")
            if p.signedOut { await signedOut() }
            if p.code != "CANCELLED" {
                let v = ProcessInfo.processInfo.operatingSystemVersion
                trouble = Trouble(text: p.text, details: "Nimbus Preview (macOS \(v.majorVersion).\(v.minorVersion)): \(p.code)")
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
            let a = try await Engine.object(call, fields)
            switch a["step"] as? String {
            case "code": self.step = .code
            case "password":
                self.hint = a["hint"] as? String
                self.step = .password
            default:
                self.save(a["saved"])
                self.busy = false
                await self.enter()
            }
        }
        busy = false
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
        try? FileManager.default.removeItem(at: Self.cache)
        await signedOut()
    }

    private func signedOut() async {
        if !demo { Keep.clear() }
        folder = "/"
        parent = nil
        entries = []
        loaded = false
        step = .phone
        _ = try? await Engine.ask("start", ["app": "nimbus", "device": "Mac", "demo": demo])
    }

    // MARK: Files

    private func enter() async {
        step = .files
        await refresh()
    }

    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        await guarded {
            self.save(try await Engine.object("ready")["saved"])
            try await Engine.ask("refresh")
            try await self.show(self.folder)
            self.loaded = true
        }
        refreshing = false
    }

    func go(_ path: String) async { await guarded { try await self.show(path) } }

    private func show(_ path: String) async throws {
        let a = try await Engine.object("browse", ["folder": path])
        let folders = (a["folders"] as? [[String: Any]] ?? []).map {
            Entry.folder(Folder(path: $0["path"] as? String ?? "/", name: $0["name"] as? String ?? "", files: $0["files"] as? Int ?? 0))
        }
        let files = (a["files"] as? [[String: Any]] ?? []).map {
            Entry.file(Item(
                key: $0["key"] as? String ?? "", name: $0["name"] as? String ?? "", size: ($0["size"] as? NSNumber)?.int64Value ?? 0,
                date: Date(timeIntervalSince1970: (($0["date"] as? NSNumber)?.doubleValue ?? 0) / 1000), complete: $0["complete"] as? Bool ?? true))
        }
        folder = a["path"] as? String ?? path
        parent = a["parent"] as? String
        entries = folders + files
    }

    /// One upload or download at a time, with its progress.
    private func move(_ title: String, _ work: @escaping () async throws -> Void) async {
        guard moving == nil else { return }
        moving = Moving(title: title)
        let watch = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let p = try? await Engine.object("progress", ["op": op]), let total = p["total"] as? Double, total > 0, !Task.isCancelled else { continue }
                moving?.part = min(1, (p["done"] as? Double ?? 0) / total)
            }
        }
        await guarded(work)
        watch.cancel()
        moving = nil
    }

    func cancel() async { _ = try? await Engine.ask("cancel", ["op": op]) }

    func open(_ entry: Entry) async {
        switch entry {
        case .folder(let f): await go(f.path)
        case .file(let f):
            await move("Opening \(f.name)") {
                let a = try await Engine.object("open", ["key": f.key, "cache": Self.cache.path, "op": self.op])
                let url = URL(fileURLWithPath: a["path"] as? String ?? "")
                if !self.demo, !NSWorkspace.shared.open(url) {
                    throw Engine.Problem(text: "No app on this Mac can open this kind of file.", code: "NO_APP")
                }
            }
        }
    }

    func upload(_ urls: [URL]) async {
        let to = folder
        guard !urls.isEmpty else { return }
        await move("Uploading") {
            for (i, url) in urls.enumerated() {
                let name = url.lastPathComponent
                self.moving = Moving(title: urls.count > 1 ? "Uploading \(name) (\(i + 1) of \(urls.count))" : "Uploading \(name)")
                try await Engine.ask("upload", ["path": url.path, "name": name, "folder": to, "op": self.op])
                try await self.show(self.folder)
            }
        }
    }

    func pick() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.prompt = "Upload"
        guard panel.runModal() == .OK else { return }
        let urls = panel.urls
        Task { await upload(urls) }
    }
}

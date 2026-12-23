import AppKit
import SwiftUI

/// A Telegram chat of this account.
struct Chat: Identifiable, Hashable {
    let id: String, title: String, kind: String, words: String, post: Bool
    init(_ a: [String: Any]) {
        id = a["id"] as? String ?? ""
        title = a["title"] as? String ?? ""
        kind = a["kind"] as? String ?? ""
        words = a["words"] as? String ?? ""
        post = a["post"] as? Bool ?? false
    }
    var person: Bool { kind == "user" || kind == "bot" }
    func fits(_ words: String) -> Bool { words.isEmpty || title.localizedCaseInsensitiveContains(words) }
}

/// Copying a whole chat into Nimbus.
struct ChatCopy: Identifiable, Hashable {
    let id: String, title: String, state: String, about: String, part: Double?
    init(_ a: [String: Any]) {
        id = a["id"] as? String ?? ""
        title = a["title"] as? String ?? ""
        state = a["state"] as? String ?? ""
        about = a["about"] as? String ?? ""
        part = (a["part"] as? NSNumber)?.doubleValue
    }
    var over: Bool { state == "done" || state == "error" }
}

/// The chats, and what's in the one on screen.
@MainActor final class Chats: ObservableObject {
    struct Topic: Identifiable, Hashable { let id: Int, title: String }
    /// What copying everything on screen would do.
    struct Whole { let chat: String, kind: String, query: String, topic: Int?, what: String, into: String, topics: Int }

    unowned let model: Model
    @Published private(set) var all: [Chat] = []
    @Published private(set) var topics: [Topic] = []
    @Published private(set) var count: String?
    @Published private(set) var more = false
    @Published private(set) var loading = false
    @Published private(set) var failed = false
    @Published private(set) var copies: [ChatCopy] = []
    @Published var kind = "all" { didSet { if kind != oldValue { again() } } }
    @Published var topic: Int? { didSet { if topic != oldValue { again() } } }
    private var what = "", into = "", title = ""
    /// What was asked for last, and what came.
    private var asked = "", files: [Item] = [], loadingMore = false

    init(_ model: Model) { self.model = model }

    func forget() {
        (all, topics, count, more, copies, files, asked) = ([], [], nil, false, [], [], "")
        (kind, topic) = ("all", nil)
    }
    /// Nothing is kept from the chat before. The list of chats stays, and is asked for anew.
    func leave() {
        (files, asked, topics, count, more, failed, loading, title) = ([], "", [], nil, false, false, false, "")
        leaving = true
        (kind, topic) = ("all", nil)
        leaving = false
    }
    private var leaving = false
    private func again() { if model.inChat, !leaving { Task { await model.show() } } }

    func name(_ id: String) -> String { all.first { $0.id == id }?.title ?? (title.isEmpty ? "Telegram Chat" : title) }

    func load() async throws {
        failed = false
        loading = all.isEmpty
        defer { loading = false }
        do { all = (try await Engine.ask("chats") as? [[String: Any]] ?? []).map { Chat($0) } } catch {
            failed = all.isEmpty
            throw error
        }
    }

    /// The files of a chat: what's here already, unless something else was asked for.
    func list(_ chat: String, _ words: String) async throws -> [Item] {
        let ask = "\(chat) \(kind) \(topic.map(String.init) ?? "") \(words)"
        while ask == asked, loading { try await Task.sleep(nanoseconds: 50_000_000) }
        if ask == asked, !failed { return files }
        (asked, files, failed, loading) = (ask, [], false, true)
        do {
            let a = try await Engine.object("chatFiles", request(chat, words, more: false))
            guard ask == asked else { throw Engine.Problem(text: "", code: "CANCELLED") }
            take(a)
            loading = false
            return files
        } catch {
            guard ask == asked else { throw Engine.Problem(text: "", code: "CANCELLED") }
            (failed, loading) = (true, false)
            throw error
        }
    }
    private func request(_ chat: String, _ words: String, more: Bool) -> [String: Any] {
        var fields: [String: Any] = ["chat": chat, "kind": kind, "query": words, "more": more]
        fields["topic"] = topic
        return fields
    }
    private func take(_ a: [String: Any]) {
        files = (a["files"] as? [[String: Any]] ?? []).map { Item($0) }
        topics = (a["topics"] as? [[String: Any]] ?? []).map { Topic(id: ($0["id"] as? NSNumber)?.intValue ?? 0, title: $0["title"] as? String ?? "") }
        count = a["count"] as? String
        more = a["more"] as? Bool ?? false
        what = a["what"] as? String ?? "all files"
        into = a["into"] as? String ?? "/"
        title = a["title"] as? String ?? ""
    }
    func loadMore() async {
        guard model.inChat, more, !loading, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        let was = asked
        await model.guarded {
            let a = try await Engine.object("chatFiles", self.request(self.model.place.folder, self.model.words, more: true))
            guard was == self.asked else { return }
            self.take(a)
            await self.model.show()
        }
    }

    var whole: Whole { Whole(chat: model.place.folder, kind: kind, query: model.words, topic: topic, what: what, into: into, topics: topics.count) }

    func followCopies() async {
        guard let a = try? await Engine.object("chatCopies") else { return }
        let now = (a["list"] as? [[String: Any]] ?? []).map { ChatCopy($0) }
        if now != copies { copies = now }
    }
    func set(_ c: ChatCopy, _ to: String) async {
        await model.guarded { try await Engine.ask("chatCopySet", ["id": c.id, "to": to]) }
        await followCopies()
    }
}

extension Model {
    var chatting: Bool { place.view == "chat" || place.view == "chats" }
    var inChat: Bool { place.view == "chat" }
    var words: String { query.trimmingCharacters(in: .whitespaces) }

    func takeFromChat(_ files: [Item], _ folder: String) async {
        await change("Copying to Nimbus", "chatTake", ["keys": files.map(\.key), "folder": folder]) { a in Said(words: a["words"] as? String ?? "Copied to Nimbus") }
    }
    func takeAll(_ w: Chats.Whole, _ folder: String, perTopic: Bool) async {
        await guarded {
            var fields: [String: Any] = ["chat": w.chat, "kind": w.kind, "query": w.query, "folder": folder, "perTopic": perTopic]
            fields["topic"] = w.topic
            try await Engine.ask("chatTakeAll", fields)
        }
        await chats.followCopies()
    }
    /// Which chat, after asking the engine whether these can be sent.
    func sending(_ files: [Item]) async {
        await guarded {
            let a = try await Engine.object("chatSend", ["keys": files.map(\.key)])
            try await self.chats.load()
            self.asking = .send(files, what: a["what"] as? String ?? of(files), note: a["note"] as? String ?? "")
        }
    }
    func send(_ files: [Item], to c: Chat) async {
        await change("Sending", "chatSend", ["keys": files.map(\.key), "chat": c.id]) { a in Said(words: a["words"] as? String ?? "Sent") }
    }
    /// Several, into a folder on this Mac.
    func saveCopies(_ files: [Item]) {
        if files.count == 1 { saveCopy(files[0]); return }
        let panel = NSOpenPanel()
        (panel.canChooseFiles, panel.canChooseDirectories, panel.canCreateDirectories, panel.prompt) = (false, true, true, "Save Here")
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard panel.runModal() == .OK, let to = panel.url else { return }
        Task { await saveCopies(files, to) }
    }
    func saveCopies(_ files: [Item], _ to: URL) async {
        await job("Saving \(of(files))") { op in
            try await Engine.ask("downloadAll", ["keys": files.map(\.key), "folder": to.path, "op": op])
            self.say(Said(words: "\(count(files.count)) saved"))
        }
    }
}

// MARK: The list of chats

struct ChatLine: View {
    let chat: Chat
    private static let faces = ["#e17076", "#7bc862", "#65aadd", "#a695e7", "#ee7aae", "#6ec9cb", "#f0a35b"]
    private var first: String { chat.title.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined().uppercased() }
    private var colour: Color { Color(hex: Self.faces[chat.title.unicodeScalars.reduce(0) { $0 + Int($1.value) } % Self.faces.count]) }

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle().fill(colour)
                if chat.kind == "saved" { Image(systemName: "bookmark.fill") } else { Text(first).font(.system(size: 13, weight: .semibold)) }
            }
            .foregroundStyle(.white).frame(width: 34, height: 34).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(chat.title).lineLimit(1)
                Text(chat.words).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
    }
}

@MainActor struct ChatsPage: View {
    @ObservedObject var model: Model
    @ObservedObject var chats: Chats

    var body: some View {
        let some = chats.all.filter { $0.kind != "saved" && $0.fits(model.words) }
        if chats.all.isEmpty, chats.failed {
            Message(symbol: "wifi.slash", title: "Your chats couldn't be loaded") { Button("Try Again") { Task { await model.show() } } }
        } else if chats.all.isEmpty, chats.loading || model.shown?.place != model.place {
            ProgressView("Loading your chats…")
        } else if some.isEmpty {
            if model.words.isEmpty { Message(symbol: "bubble.left.and.bubble.right", title: "No chats", text: "This Telegram account has no groups, channels or chats yet.") }
            else { Message(symbol: "magnifyingglass", title: "Nothing found", text: "No chat is called “\(model.words)”.") }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    group("Groups and Channels", some.filter { !$0.person })
                    group("People and Bots", some.filter(\.person))
                }
                .padding(24).frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
        }
    }
    @ViewBuilder private func group(_ title: String, _ all: [Chat]) -> some View {
        if !all.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.headline)
                LazyVStack(spacing: 0) {
                    ForEach(all) { c in
                        if c.id != all.first?.id { Divider().padding(.leading, 60) }
                        Button { model.go(Place(view: "chat", folder: c.id)) } label: {
                            HStack { ChatLine(chat: c); Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary) }
                                .padding(.horizontal, 14).padding(.vertical, 8).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 10))
            }
        }
    }
}

// MARK: Over a chat's files

/// Kinds, topics and copying everything. Below it, how copying whole chats is going.
@MainActor struct ChatBar: View {
    @ObservedObject var model: Model
    @ObservedObject var chats: Chats

    var body: some View {
        if ["chat", "chats"].contains(model.place.view) {
            VStack(spacing: 0) {
                if model.inChat { bar; Divider() }
                ForEach(chats.copies) { c in copy(c); Divider() }
            }
            .task {
                while !Task.isCancelled {
                    await chats.followCopies()
                    try? await Task.sleep(nanoseconds: 700_000_000)
                }
            }
        }
    }
    private var bar: some View {
        HStack(spacing: 10) {
            Picker("Kind", selection: $chats.kind) {
                Text("All").tag("all")
                Text("Videos").tag("video")
                Text("Photos").tag("photo")
                Text("Files").tag("file")
                Text("Music").tag("music")
            }
            .pickerStyle(.segmented).labelsHidden().fixedSize()
            if !chats.topics.isEmpty {
                Picker("Topic", selection: $chats.topic) {
                    Text("All Topics").tag(Int?.none)
                    ForEach(chats.topics) { t in Text(t.title).tag(Int?.some(t.id)) }
                }
                .labelsHidden().fixedSize()
            }
            Spacer(minLength: 0)
            if let n = chats.count { Text(n).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            if chats.more { Button("Load More") { Task { await chats.loadMore() } } }
            Button("Copy All to Nimbus…") { model.asking = .takeAll(chats.whole) }.disabled(chats.loading || model.entries.isEmpty)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
    }
    private func copy(_ c: ChatCopy) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(c.title).lineLimit(1).truncationMode(.middle)
                if !c.over, let part = c.part { ProgressView(value: min(1, max(0, part))) }
                Text(c.about).font(.caption).foregroundStyle(c.state == "error" ? Color.red : Color.secondary)
            }
            Spacer(minLength: 0)
            if c.state == "running" || c.state == "waiting" { act("Pause", "pause.fill", c, "pause") }
            if c.state == "paused" { act("Go On", "play.fill", c, "go") }
            if c.state == "error" { act("Try Again", "arrow.clockwise", c, "go") }
            act(c.over ? "Close" : "Stop. What was copied stays", "xmark", c, "stop")
        }
        .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.4))
    }
    private func act(_ words: String, _ symbol: String, _ c: ChatCopy, _ to: String) -> some View {
        Button { Task { await chats.set(c, to) } } label: { Image(systemName: symbol) }.buttonStyle(.borderless).help(words).accessibilityLabel(words)
    }
}

/// While a chat's files aren't there yet.
@MainActor struct ChatWait: View {
    @ObservedObject var model: Model
    @ObservedObject var chats: Chats
    var body: some View {
        if chats.failed { Message(symbol: "wifi.slash", title: "This chat couldn't be loaded") { Button("Try Again") { Task { await model.show() } } } } else { ProgressView("Loading…") }
    }
}

// MARK: Windows that ask

@MainActor struct TakeAllSheet: View {
    @ObservedObject var model: Model
    let whole: Chats.Whole, close: () -> Void
    @State private var into = ""
    @State private var each = true
    @State private var folders: [String] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Copy \(whole.what) to Nimbus?").font(.headline)
            Text("Telegram copies them itself, so nothing is downloaded or uploaded. It goes on by itself, also after the app was closed.").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                TextField("Folder", text: $into).textFieldStyle(.roundedBorder)
                Menu("Inside…") {
                    ForEach(folders, id: \.self) { p in
                        Button(p == "/" ? "My Files" : String(p.dropFirst())) {
                            let name = into.split(separator: "/").last.map(String.init) ?? ""
                            into = String((p == "/" ? "/\(name)" : "\(p)/\(name)").dropFirst())
                        }
                    }
                }
                .fixedSize().help("Put it inside a folder")
            }
            if whole.topics > 1, whole.topic == nil { Toggle("Each topic in its own folder (\(whole.topics) topics)", isOn: $each) }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Copy") {
                    let (folder, per) = (into, each && whole.topics > 1 && whole.topic == nil)
                    close()
                    Task { await model.takeAll(whole, folder, perTopic: per) }
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .onAppear { into = String(whole.into.drop { $0 == "/" }) }
        .task { folders = (try? await Engine.ask("folders")) as? [String] ?? [] }
    }
}

@MainActor struct SendSheet: View {
    @ObservedObject var model: Model
    let files: [Item], what: String, note: String, close: () -> Void
    @State private var words = ""
    @State private var to: String?

    var body: some View {
        let all = model.chats.all.filter { $0.post && $0.fits(words.trimmingCharacters(in: .whitespaces)) }
        VStack(alignment: .leading, spacing: 12) {
            Text("Send \(what) to a chat").font(.headline).lineLimit(1).truncationMode(.middle)
            TextField("Find a chat", text: $words).textFieldStyle(.roundedBorder)
            List(all, selection: $to) { c in ChatLine(chat: c).padding(.vertical, 2) }.frame(height: 280)
            Text(["It arrives as your own message, straight from Telegram: nothing is uploaded again.", note].filter { !$0.isEmpty }.joined(separator: " "))
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Send") {
                    guard let c = all.first(where: { $0.id == to }) else { return }
                    close()
                    Task { await model.send(files, to: c) }
                }
                .keyboardShortcut(.defaultAction).disabled(!all.contains { $0.id == to })
            }
        }
        .onChange(of: words) { w in
            let fit = model.chats.all.filter { $0.post && $0.fits(w.trimmingCharacters(in: .whitespaces)) }
            if !w.isEmpty, !fit.contains(where: { $0.id == to }) { to = fit.first?.id }
        }
    }
}

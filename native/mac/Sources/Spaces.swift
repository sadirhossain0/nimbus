import AppKit
import SwiftUI

/// A folder kept together with other people.
struct Space: Identifiable, Hashable {
    let id: String, title: String, path: String, words: String, mine: Bool, open: Bool, add: Bool
    init(_ a: [String: Any]) {
        id = a["id"] as? String ?? ""
        title = a["title"] as? String ?? ""
        path = a["path"] as? String ?? ""
        words = a["words"] as? String ?? ""
        mine = a["mine"] as? Bool ?? false
        open = a["open"] as? Bool ?? false
        add = a["add"] as? Bool ?? false
    }
}

/// Someone in a space.
struct Sharer: Identifiable, Hashable {
    let id: String, name: String, owner: Bool
    init(_ a: [String: Any]) {
        id = a["id"].map { "\($0)" } ?? ""
        name = a["name"] as? String ?? ""
        owner = a["owner"] as? Bool ?? false
    }
}

extension Place {
    /// A folder. A shared space's have its number in their path.
    static func at(_ path: String) -> Place { Place(view: path.hasPrefix("/space:") ? "space" : "folder", folder: path) }
    /// The parts of a path in a shared space: its number first.
    var shared: [String]? { folder.hasPrefix("/space:") ? folder.dropFirst(7).split(separator: "/").map(String.init) : nil }
}

/// The shared spaces, and the one on screen.
@MainActor final class Spaces: ObservableObject {
    unowned let model: Model
    @Published private(set) var all: [Space]?
    @Published private(set) var now: Space?
    @Published private(set) var failed = false
    /// What's typed as a link.
    @Published var link = ""
    /// Read since the app started: they show at once, and are brought up to date behind it.
    private var known: Set<String> = []
    private var reading = false

    init(_ model: Model) { self.model = model }

    func forget() { (all, now, failed, link, known) = (nil, nil, false, "", []) }
    func load() async throws {
        failed = false
        do { all = (try await Engine.ask("spaces") as? [[String: Any]] ?? []).map { Space($0) } } catch {
            failed = all == nil
            throw error
        }
    }
    func show(_ s: Space?) { if now != s { now = s } }

    func title(_ p: Place) -> String {
        guard let parts = p.shared, let id = parts.first else { return "Shared Space" }
        return parts.count > 1 ? parts[parts.count - 1] : name(id)
    }
    func about(_ p: Place) -> String {
        guard let parts = p.shared, let id = parts.first else { return "" }
        return parts.count == 1 ? (now?.id == id ? now?.words ?? "" : "") : ([name(id)] + parts[1..<(parts.count - 1)]).joined(separator: "/")
    }
    func name(_ id: String) -> String { (now?.id == id ? now?.title : nil) ?? all?.first { $0.id == id }?.title ?? "Shared Space" }

    /// Before its files are listed the first time, they're asked for.
    func ready(_ p: Place) async throws {
        guard let id = p.shared?.first, !known.contains(id) else { return }
        failed = false
        do {
            try await Engine.ask("spaceRefresh", ["path": p.folder])
            known.insert(id)
        } catch let e as Engine.Problem {
            if e.code == "OFFLINE" { failed = true } else if !e.signedOut { gone(id) }
            throw e
        }
    }
    /// Brings the one on screen up to date.
    func read() async {
        guard model.inSpace, !reading, let id = model.place.shared?.first else { return }
        reading = true
        defer { reading = false }
        do {
            let a = try await Engine.object("spaceRefresh", ["path": model.place.folder])
            if a["changed"] as? Bool == true, model.place.shared?.first == id { await model.show() }
        } catch let e as Engine.Problem where e.code == "OFFLINE" {
        } catch {
            if (error as? Engine.Problem)?.signedOut != true { gone(id) }
            await model.guarded { throw error }
        }
    }
    /// It isn't there any more for this account. What was asked before it is, so the places in it go too.
    func gone(_ id: String) {
        all = nil
        old(id)
        if now?.id == id { now = nil }
        model.moved("/space:\(id)", nil)
        model.showNow()
    }
    /// The next time it's shown, it's read again.
    func old(_ id: String) { known.remove(id) }
}

extension Model {
    var inSpace: Bool { place.view == "space" }
    /// On a page where nothing can be put.
    var closed: Bool { place.view == "spaces" || inSpace && spaces.now?.add != true }
    /// The folder that new files go in from here.
    var here: String { inSpace || place.view == "folder" ? place.folder : "/" }
    func folderName(_ path: String) -> String { path.hasPrefix("/space:") ? spaces.title(.at(path)) : placeName(path) }
    var canRename: Bool { !picked.isEmpty && !inTrash && !inChat && (!inSpace || picked.count == 1 && pickedFiles.first?.mine == true) }
    var canTrash: Bool { !picked.isEmpty && !inTrash && !inChat && (!inSpace || pickedFiles.count == picked.count && pickedFiles.allSatisfy(\.canRemove)) }

    private func toSpace(_ title: String, _ call: String, _ fields: [String: Any], _ words: @escaping (String) -> String) async {
        await job(title) { op in
            let s = Space(try await Engine.object(call, fields.merging(["op": op]) { $1 }))
            self.spaces.link = ""
            self.go(.at(s.path))
            self.say(Said(words: words(s.title)))
        }
    }
    func makeSpace(_ name: String) async { await toSpace("Making a Space", "spaceMake", ["name": name]) { "“\($0)” is ready. Invite people with its link." } }
    func joinSpace() async {
        let link = spaces.link.trimmingCharacters(in: .whitespaces)
        if !link.isEmpty { await toSpace("Joining", "spaceJoin", ["link": link]) { "You joined “\($0)”" } }
    }
    func invite(_ s: Space, fresh: Bool = false) async {
        await guarded {
            let a = try await Engine.object("spaceLink", ["id": s.id, "fresh": fresh])
            self.asking = .invite(s, link: a["link"] as? String ?? "", words: a["words"] as? String ?? "")
        }
    }
    func sharers(_ s: Space) async {
        await guarded { self.asking = .sharers(s, (try await Engine.ask("spacePeople", ["id": s.id]) as? [[String: Any]] ?? []).map { Sharer($0) }) }
    }
    func openSpace(_ s: Space, _ on: Bool) async {
        await change("Changing the Space", "spaceOpen", ["id": s.id, "open": on]) { _ in Said(words: on ? "Everyone in the space can add files now" : "Only you can add files now") }
    }
    func leaveSpace(_ s: Space) async {
        await job(s.mine ? "Deleting" : "Leaving") { op in
            try await Engine.ask("spaceLeave", ["id": s.id, "delete": s.mine, "op": op])
            self.spaces.gone(s.id)
            self.say(Said(words: s.mine ? "“\(s.title)” deleted" : "You left “\(s.title)”"))
        }
    }
    /// Which space, for the person's own files.
    func sharing(_ files: [Item]) async {
        await guarded {
            try await self.spaces.load()
            self.asking = .share(files, (self.spaces.all ?? []).filter(\.add))
        }
    }
    func share(_ files: [Item], in s: Space) async {
        spaces.old(s.id)
        await change("Adding to the Space", "copy", ["keys": files.map(\.key), "folder": s.path]) { a in Said(words: a["words"] as? String ?? "Added to “\(s.title)”") }
    }
}

// MARK: The list of them

private struct SpaceLine: View {
    let space: Space
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.2.circle.fill").font(.system(size: 26)).foregroundStyle(.tint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(space.title).lineLimit(1)
                Text(space.words).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
    }
}

@MainActor struct SpacesPage: View {
    @ObservedObject var model: Model
    @ObservedObject var spaces: Spaces

    var body: some View {
        if let all = spaces.all {
            let some = all.filter { model.words.isEmpty || $0.title.localizedCaseInsensitiveContains(model.words) }
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text("Folders you keep together with other people. Everyone in a space sees what the others added. Each space is a Telegram group, so the people in it can see each other's Telegram names.")
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 10) {
                        Button { model.asking = .newSpace } label: { Plus(words: "New Shared Space…", open: model.asking != nil) }
                        TextField("Paste an invite link to join a space", text: $spaces.link).textFieldStyle(.roundedBorder).onSubmit { join() }
                        Button("Join") { join() }.disabled(spaces.link.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    if some.isEmpty {
                        VStack(spacing: 6) {
                            Text(all.isEmpty ? "No shared spaces yet" : "Nothing found").font(.title3.weight(.semibold))
                            Text(all.isEmpty ? "Make one and send its link, or paste a link someone sent you." : "No space is called “\(model.words)”.").foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity).padding(.top, 60)
                    } else {
                        list(some)
                    }
                }
                .padding(24).frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
        } else if spaces.failed {
            Message(symbol: "wifi.slash", title: "Your shared spaces couldn't be loaded") { Button("Try Again") { Task { await model.show() } } }
        } else {
            ProgressView("Loading…")
        }
    }
    private func join() { Task { await model.joinSpace() } }
    private func list(_ some: [Space]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(some) { s in
                if s.id != some.first?.id { Divider().padding(.leading, 52) }
                Button { model.go(.at(s.path)) } label: {
                    HStack { SpaceLine(space: s); Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary) }
                        .padding(.horizontal, 14).padding(.vertical, 8).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 10))
    }
}

/// While a space's files aren't there yet.
@MainActor struct SpaceWait: View {
    @ObservedObject var model: Model
    @ObservedObject var spaces: Spaces
    var body: some View {
        if spaces.failed { Message(symbol: "wifi.slash", title: "This space couldn't be loaded") { Button("Try Again") { Task { await model.show() } } } } else { ProgressView("Loading…") }
    }
}

/// The button above a space's files.
@MainActor struct SpaceMenu: View {
    @ObservedObject var model: Model
    @ObservedObject var spaces: Spaces
    var body: some View {
        if let s = spaces.now {
            Menu {
                if s.mine { Button("Invite People…") { Task { await model.invite(s) } } }
                Button("People…") { Task { await model.sharers(s) } }
                if s.mine { Button(s.open ? "Only I Can Add Files" : "Everyone Can Add Files") { Task { await model.openSpace(s, !s.open) } } }
                Divider()
                Button(s.mine ? "Delete Space…" : "Leave Space…") { model.sure = .leaveSpace(s) }
            } label: { Label("Shared Space", systemImage: "person.2") }.help("This shared space")
        }
    }
}

/// What can be done with a space's files.
@MainActor struct SpaceActs: View {
    let model: Model, files: [Item]
    var body: some View {
        if files.count > 1 { Button { model.saveCopies(files) } label: { Label("Save Copies…", systemImage: "square.and.arrow.down") }.help("Save copies on this Mac") }
        Button { model.asking = .take(files) } label: { Label("Copy to My Files…", systemImage: "doc.on.doc") }.help("Copy to a folder in your own files")
        if files.allSatisfy(\.mine) {
            if files.count == 1 { Button { model.asking = .rename(files[0]) } label: { Label("Rename…", systemImage: "pencil") }.help("Rename") }
            Button { model.asking = .put(files, copy: false) } label: { Label("Move to…", systemImage: "folder") }.help("Move to another folder of this space")
        }
        if files.allSatisfy(\.canRemove) { Button { model.sure = .unshare(files) } label: { Label("Delete…", systemImage: "trash") }.help("Delete from the space (⌘⌫)") }
    }
}

// MARK: Windows that ask

@MainActor struct InviteSheet: View {
    @ObservedObject var model: Model
    let space: Space, link: String, words: String, close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Invite people to “\(space.title)”").font(.headline).lineLimit(1).truncationMode(.middle)
            Text(words).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text(link).font(.body.monospaced()).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
            HStack {
                Button("Make Another Link") { Task { await model.invite(space, fresh: true) } }.help("The one before goes on working")
                Spacer()
                Button("Close", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                Button("Copy Link") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(link, forType: .string)
                    close()
                    model.say(Said(words: "Link copied"))
                }
                .keyboardShortcut(.defaultAction)
            }
        }
    }
}

@MainActor struct SharersSheet: View {
    let space: Space, people: [Sharer], close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("People in “\(space.title)”").font(.headline).lineLimit(1).truncationMode(.middle)
            List(people) { p in
                ChatLine(chat: Chat(["id": p.id, "title": p.name, "kind": "user", "words": p.owner ? "Owner" : "Can see every file"])).padding(.vertical, 2)
            }
            .frame(height: 240)
            HStack { Spacer(); Button("Close", action: close).keyboardShortcut(.defaultAction) }
        }
    }
}

@MainActor struct ShareSheet: View {
    @ObservedObject var model: Model
    let files: [Item], all: [Space], close: () -> Void
    @State private var to: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(all.isEmpty ? "No shared spaces yet" : "Add \(of(files)) to a space").font(.headline).lineLimit(1).truncationMode(.middle)
            if all.isEmpty {
                Text("A shared space is a folder you keep together with other people. Make one first, or join one with its invite link.").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            } else {
                List(all, selection: $to) { s in SpaceLine(space: s).padding(.vertical, 2) }.frame(height: 220)
                Text("Everyone in the space can see it. Nothing is uploaded again.").font(.caption).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                if all.isEmpty {
                    Button("Shared Spaces") { close(); model.go(Place(view: "spaces")) }.keyboardShortcut(.defaultAction)
                } else {
                    Button("Add") {
                        guard let s = all.first(where: { $0.id == to }) else { return }
                        close()
                        Task { await model.share(files, in: s) }
                    }
                    .keyboardShortcut(.defaultAction).disabled(to == nil)
                }
            }
        }
        .onAppear { to = all.first?.id }
    }
}

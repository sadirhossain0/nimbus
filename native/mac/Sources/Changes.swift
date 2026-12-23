import AppKit
import SwiftUI

/// A window that asks something before files are changed.
enum Asking: Identifiable {
    case newFolder(String), renameFolder(Folder), rename(Item), renameMany([Item]), tags([Item]), put([Item], copy: Bool), details(Details), zip([Item]), unpack(Item, [String]?), unfinished, recovery(String), whatsNew(String, [Note]), newer, report, person(Person), send([Item], what: String, note: String), takeAll(Chats.Whole), take([Item]), samePerson(Person, [Person]), uploadLink(Folder), album(String, String), newSpace, invite(Space, link: String, words: String), sharers(Space, [Sharer]), share([Item], [Space])
    var id: String {
        switch self {
        case .newFolder(let inside): return "new " + inside
        case .renameFolder(let f): return "folder " + f.path
        case .rename(let f): return "rename " + f.key
        case .renameMany: return "many"
        case .tags: return "tags"
        case .put(_, let copy): return copy ? "copy" : "move"
        case .details(let d): return "details " + d.file.key
        case .zip: return "zip"
        case .unpack: return "unpack"
        case .unfinished: return "unfinished"
        case .recovery: return "recovery"
        case .whatsNew: return "what's new"
        case .newer: return "newer"
        case .report: return "report"
        case .person(let p): return "person " + p.id
        case .samePerson: return "same person"
        case .send: return "send"
        case .takeAll: return "take all"
        case .take: return "take"
        case .uploadLink(let f): return "upload link " + f.path
        case .album(let path, _): return "album " + path
        case .newSpace: return "new space"
        case .invite(_, let link, _): return "invite " + link
        case .sharers: return "sharers"
        case .share: return "share"
        }
    }
}

/// Something that takes files away and asks first.
enum Sure {
    case folder(Folder), trash([Entry]), forever([Item]), empty, version(String), versions, hide(Person), leaveSpace(Space), unshare([Item])
    var title: String {
        switch self {
        case .folder(let f): return "Delete “\(f.name)”?"
        case .trash(let all): return "Move \(things(all)) to the Trash?"
        case .forever(let files): return "Delete \(of(files)) for good?"
        case .empty: return "Empty the Trash?"
        case .version: return "Delete this version?"
        case .versions: return "Delete all earlier versions?"
        case .hide(let p): return "Hide \(p.them)?"
        case .leaveSpace(let s): return s.mine ? "Delete “\(s.title)”?" : "Leave “\(s.title)”?"
        case .unshare(let files): return "Delete \(of(files))?"
        }
    }
    var text: String {
        if case .leaveSpace(let s) = self {
            return s.mine ? "The space and all its files are deleted for everyone in it. Files people copied to their own Nimbus stay there." : "You won't see its files any more. You can join again with an invite link."
        }
        if case .unshare(let files) = self {
            let others = files.filter { !$0.mine }
            if files.count == 1 { return "It's removed from the space for everyone." + (others.isEmpty ? "" : " \(others[0].by) added it; as the space's owner you can remove it.") }
            return "They're removed from the space for everyone." + (others.isEmpty ? "" : " Other people added some of them; as the space's owner you can remove them.")
        }
        if case .hide = self { return "They won't be shown in People. Their photos stay where they are." }
        if case .versions = self { return "The files as they are now stay. This can't be undone." }
        if case .folder = self { return "Everything in it goes to the Trash." }
        if case .trash = self { return "You can put it back from there." }
        if case .forever(let files) = self, files.first?.vault == true { return "The vault has no trash. This deletes from Telegram and can't be undone." }
        return "This deletes from Telegram and can't be undone."
    }
    var yes: String {
        switch self {
        case .folder: return "Delete"
        case .trash: return "Move to Trash"
        case .forever, .version, .versions: return "Delete for Good"
        case .empty: return "Empty Trash"
        case .hide: return "Hide"
        case .leaveSpace(let s): return s.mine ? "Delete Space" : "Leave Space"
        case .unshare: return "Delete"
        }
    }
}

/// What a change says when it worked, and what takes it back.
struct Said: Identifiable {
    let id = UUID()
    let words: String
    var undo: [String: Any]?
}

func of(_ files: [Item]) -> String { files.count == 1 ? "“\(files[0].name)”" : count(files.count) }
func things(_ all: [Entry]) -> String { all.count == 1 ? "“\(all[0].name)”" : Model.files(all).count == all.count ? count(all.count) : "\(all.count) things" }
func placeName(_ path: String) -> String { Place(view: "folder", folder: path).title }

extension Model {
    var inTrash: Bool { place.view == "trash" }
    var canAdd: Bool { loaded && ["home", "folder"].contains(place.view) || loaded && inSpace && !closed }
    /// Whether there are tiles or lines to choose from.
    var listing: Bool { step == .files && !reading && shown?.start == false }
    /// While a photo is open, that one: the menus are about what's on screen.
    var picked: [Entry] { viewing.indices.contains(at) ? [.file(viewing[at])] : listing ? entries.filter { chosen.contains($0.id) } : [] }
    var pickedFiles: [Item] { Self.files(picked) }
    nonisolated static func files(_ all: [Entry]) -> [Item] {
        all.compactMap { e -> Item? in
            if case .file(let f) = e { return f }
            return nil
        }
    }

    /// Like in Finder: alone, with ⌘ one more or less, with ⇧ everything between.
    func pick(_ e: Entry, _ held: NSEvent.ModifierFlags = []) {
        if held.contains(.shift), let from = entries.firstIndex(where: { $0.id == anchor }), let to = entries.firstIndex(where: { $0.id == e.id }) {
            chosen = Set(entries[min(from, to)...max(from, to)].map(\.id))
            return
        }
        anchor = e.id
        if held.contains(.command) { chosen.formSymmetricDifference([e.id]) } else { chosen = [e.id] }
    }
    func pickAll() { if listing { chosen = Set(entries.map(\.id)) } }

    // MARK: Changes

    /// Asks the engine for a change, and shows what's there after it: also after a problem half-way.
    func change(_ title: String, _ call: String, _ fields: [String: Any], _ done: @escaping ([String: Any]) -> Said? = { _ in nil }) async {
        await job(title) { op in
            let a = try await Engine.ask(call, fields.merging(["op": op]) { $1 })
            if let s = done(a as? [String: Any] ?? [:]) { self.say(s) }
        }
        await show()
    }

    func say(_ s: Said) {
        said = s
        Task {
            try? await Task.sleep(nanoseconds: s.undo == nil ? 3_000_000_000 : 8_000_000_000)
            if self.said?.id == s.id { self.said = nil }
        }
    }
    func undo() async {
        guard let fields = said?.undo else { return }
        said = nil
        await change("Restoring", "restore", fields)
    }

    func favorite(_ files: [Item]) async {
        let on = files.contains { !$0.favorite }
        await change("Changing Favorites", "favorite", ["keys": files.map(\.key), "on": on]) { _ in Said(words: on ? "Added to Favorites" : "Removed from Favorites") }
    }
    /// Copies on this Mac, or none of them any more if they're all here.
    func keepOffline(_ files: [Item]) async {
        let one = files.count == 1
        if files.allSatisfy(\.offline) {
            await change("Removing Offline Copies", "dropOffline", ["keys": files.map(\.key)]) { _ in Said(words: one ? "Offline copy removed" : "Offline copies removed") }
        } else {
            await change("Saving for Offline", "keepOffline", ["keys": files.map(\.key)]) { _ in Said(words: one ? "“\(files[0].name)” opens without internet now" : "\(count(files.count)) open without internet now") }
        }
    }
    func trash(_ all: [Entry]) async {
        let files = Self.files(all)
        if inSpace {
            if !files.isEmpty, files.count == all.count, files.allSatisfy(\.canRemove) { sure = .unshare(files) }
            return
        }
        if files.first?.chat == true { return }
        if files.first?.vault == true { sure = .forever(files) }
        else if all.count == 1, case .folder(let f) = all[0] { sure = .folder(f) }
        else if wear.confirmDelete || files.count < all.count { sure = .trash(all) }
        else { await toTrash(all) }
    }
    private func toTrash(_ all: [Entry]) async {
        guard !all.isEmpty, await allowed("Delete \(things(all))") else { return }
        await job("Moving to the Trash") { op in
            var keys = Self.files(all).map(\.key)
            var folders: [Any] = []
            if !keys.isEmpty { try await Engine.ask("trash", ["keys": keys, "op": op]) }
            for case .folder(let f) in all {
                let a = try await Engine.object("deleteFolder", ["path": f.path, "op": op])
                self.moved(f.path, nil)
                keys += a["keys"] as? [String] ?? []
                folders += a["folders"] as? [Any] ?? []
            }
            self.say(Said(words: "\(things(all)) moved to the Trash", undo: folders.isEmpty ? ["keys": keys] : ["keys": keys, "folders": folders]))
        }
        await show()
    }
    func restore(_ files: [Item]) async {
        await change("Restoring", "restore", ["keys": files.map(\.key)]) { _ in Said(words: "\(of(files)) restored") }
    }
    func go(ahead s: Sure) async {
        switch s {
        case .folder(let f): await toTrash([.folder(f)])
        case .trash(let all): await toTrash(all)
        case .forever(let files):
            guard await allowed("Delete forever") else { return }
            await change("Deleting", files.first?.vault == true ? "vaultDelete" : "deleteForever", ["keys": files.map(\.key)]) { _ in Said(words: "Deleted for good") }
        case .empty:
            guard await allowed("Empty the Trash") else { return }
            await change("Deleting", "deleteForever", [:]) { _ in Said(words: "Deleted for good") }
        case .hide(let p): await hide(p, true)
        case .leaveSpace(let s): await leaveSpace(s)
        case .unshare(let files): await change("Deleting", "deleteForever", ["keys": files.map(\.key)]) { _ in Said(words: "\(of(files)) deleted") }
        case .versions:
            guard await allowed("Delete earlier versions") else { return }
            await change("Deleting", "deleteVersions", [:]) { _ in Said(words: "Earlier versions deleted") }
        case .version(let key):
            guard await allowed("Delete forever") else { return }
            await change("Deleting", "deleteVersion", ["key": key]) { _ in Said(words: "Version deleted") }
        }
    }

    func newFolder(_ name: String, in inside: String) async {
        await change("Making a Folder", "newFolder", ["folder": inside, "name": name]) { _ in Said(words: "“\(name)” made") }
    }
    func rename(_ f: Folder, _ name: String) async {
        guard await allowed("Rename the folder") else { return }
        await change("Renaming", "renameFolder", ["path": f.path, "name": name]) { a in
            self.moved(f.path, a["path"] as? String ?? f.path)
            return nil
        }
    }
    func rename(_ f: Item, _ name: String) async {
        guard await allowed("Rename the file") else { return }
        await change("Renaming", "rename", ["key": f.key, "name": name])
    }
    func rename(_ files: [Item], how: [String: Any]) async {
        guard await allowed("Rename \(count(files.count))") else { return }
        await change("Renaming", "renameMany", ["keys": files.map(\.key), "how": how, "go": true]) { _ in Said(words: "\(count(files.count)) renamed") }
    }
    /// With a note, these are all of the file's tags. Without, they're added.
    func tag(_ files: [Item], _ words: String, note: String?) async {
        let tags = words.split(whereSeparator: { $0 == " " || $0 == "," }).map { String($0.drop(while: { $0 == "#" })) }.filter { !$0.isEmpty }
        var fields: [String: Any] = ["keys": files.map(\.key), "tags": tags]
        fields["note"] = note
        await change("Saving", "tag", fields)
    }
    func put(_ files: [Item], in folder: String, copy: Bool) async {
        await change(copy ? "Copying" : "Moving", copy ? "copy" : "move", ["keys": files.map(\.key), "folder": folder]) { _ in
            Said(words: "\(of(files)) \(copy ? "copied" : "moved") to \(self.folderName(folder))")
        }
    }

    func rename(_ all: [Entry]) {
        let files = Self.files(all)
        if all.count == 1, case .folder(let f) = all[0] { asking = .renameFolder(f) }
        else if files.count == 1, all.count == 1 { asking = .rename(files[0]) }
        else if !files.isEmpty, files.count == all.count { asking = .renameMany(files) }
    }
}

// MARK: The bar with what can be done

/// What can be done with these: in the bar as pictures, in menus as words.
struct Acts: View {
    let model: Model
    let all: [Entry]

    var body: some View {
        let files = Model.files(all)
        if model.inTrash {
            Button { Task { await model.restore(files) } } label: { Label("Restore", systemImage: "arrow.uturn.backward") }.help("Restore")
            Button { model.sure = .forever(files) } label: { Label("Delete for Good…", systemImage: "trash.slash") }.help("Delete for good")
        } else if model.inSpace {
            if !files.isEmpty, files.count == all.count { SpaceActs(model: model, files: files) }
        } else if files.first?.chat == true {
            if files.count > 1 { Button { model.saveCopies(files) } label: { Label("Save Copies…", systemImage: "square.and.arrow.down") }.help("Save copies on this Mac") }
            Button { model.asking = .take(files) } label: { Label("Copy to Nimbus…", systemImage: "doc.on.doc") }.help("Copy to a folder in Nimbus")
        } else {
            if files.count > 1 { Button { model.saveCopies(files) } label: { Label("Save Copies…", systemImage: "square.and.arrow.down") }.help("Save copies on this Mac") }
            if !files.isEmpty {
                let on = files.allSatisfy(\.favorite)
                Button { Task { await model.favorite(files) } } label: { Label(on ? "Remove from Favorites" : "Add to Favorites", systemImage: on ? "star.fill" : "star") }.help(on ? "Remove from Favorites" : "Add to Favorites")
                Button { model.asking = .tags(files) } label: { Label(files.count == 1 ? "Tags and Note…" : "Add Tags…", systemImage: "tag") }.help("Tags")
                if files.allSatisfy(\.complete) { OfflineAct(model: model, files: files) }
                if !files[0].vault {
                Button { model.asking = .put(files, copy: false) } label: { Label("Move to…", systemImage: "folder") }.help("Move to another folder")
                Button { model.asking = .put(files, copy: true) } label: { Label("Copy to…", systemImage: "doc.on.doc") }.help("Copy to a folder")
                Button { model.asking = .zip(files) } label: { Label("Make a ZIP…", systemImage: "doc.zipper") }.help("Make a ZIP")
                Button { Task { await model.sending(files) } } label: { Label("Send to a Chat…", systemImage: "paperplane") }.help("Send to a Telegram chat")
                Button { Task { await model.sharing(files) } } label: { Label("Add to a Space…", systemImage: "person.2.circle") }.help("Add to a shared space")
                }
            }
            if model.place.view == "person", let p = model.person, !files.isEmpty {
                let words = p.name.isEmpty ? "This Is Someone Else" : "This Isn't \(p.name)"
                Button { Task { await model.not(p, files) } } label: { Label(words, systemImage: "person.crop.circle.badge.xmark") }.help(words)
            }
            if all.count == 1 || files.count == all.count {
                Button { model.rename(all) } label: { Label("Rename…", systemImage: "pencil") }.help("Rename")
            }
            if all.count == 1, case .folder(let d) = all[0] {
                Button { model.asking = .uploadLink(d) } label: { Label("Upload Link…", systemImage: "square.and.arrow.down.on.square") }.help("Let people send files into this folder")
                Button { model.asking = .album(d.path, d.name) } label: { Label("Album Link…", systemImage: "photo.on.rectangle.angled") }.help("Share the photos in this folder")
            }
            if all.count == 1, let f = files.first {
                Button { Task { await model.details(f) } } label: { Label("Get Info", systemImage: "info.circle") }.help("Get Info (⌘I)")
            }
            if files.first?.vault == true {
                Button { Task { await model.trash(all) } } label: { Label("Delete for Good…", systemImage: "trash.slash") }.help("Delete for good (⌘⌫)")
            } else {
                Button { Task { await model.trash(all) } } label: { Label("Move to Trash", systemImage: "trash") }.help("Move to Trash (⌘⌫)")
            }
        }
    }
}

private struct OfflineAct: View {
    let model: Model, files: [Item]
    var body: some View {
        let here = files.allSatisfy(\.offline)
        let words = !here ? "Keep Offline" : files.count == 1 ? "Remove Offline Copy" : "Remove Offline Copies"
        Button { Task { await model.keepOffline(files) } } label: { Label(words, systemImage: here ? "minus.circle" : "arrow.down.circle") }.help(words)
    }
}

struct PickedBar: View {
    @ObservedObject var model: Model
    var body: some View {
        let all = model.viewing.isEmpty ? model.picked : []
        if all.count > 0 {
            let files = Model.files(all).count, folders = all.count - files
            Divider()
            HStack(spacing: 14) {
                Text([folders == 0 ? nil : folders == 1 ? "1 folder" : "\(folders) folders", files == 0 ? nil : count(files)].compactMap { $0 }.joined(separator: ", ") + " chosen").fontWeight(.semibold).lineLimit(1)
                Spacer()
                Acts(model: model, all: all)
                Button { model.chosen = [] } label: { Label("Choose Nothing", systemImage: "xmark") }.help("Choose nothing")
            }
            .labelStyle(.iconOnly).buttonStyle(.borderless).imageScale(.large)
            .padding(.horizontal, 16).padding(.vertical, 9)
        }
    }
}

struct SaidView: View {
    @ObservedObject var model: Model
    var body: some View {
        if let s = model.said {
            HStack(spacing: 14) {
                Text(s.words).lineLimit(1).truncationMode(.middle)
                if s.undo != nil { Button("Undo") { Task { await model.undo() } } }
            }
            .padding(.horizontal, 16).padding(.vertical, 9).background(.regularMaterial, in: Capsule()).overlay(Capsule().strokeBorder(.quaternary)).shadow(radius: 6, y: 2).padding(16)
        }
    }
}

// MARK: Windows that ask

struct AskSheet: View {
    @ObservedObject var model: Model
    let asking: Asking

    var body: some View {
        Group {
            switch asking {
            case .newFolder(let inside): NameSheet(title: "New Folder", yes: "Create", now: "", file: false, close: close) { name in await model.newFolder(name, in: inside) }
            case .renameFolder(let f): NameSheet(title: "Rename Folder", yes: "Rename", now: f.name, file: false, close: close) { name in await model.rename(f, name) }
            case .rename(let f): NameSheet(title: "Rename", yes: "Rename", now: f.name, file: true, close: close) { name in await model.rename(f, name) }
            case .renameMany(let files): ManySheet(model: model, files: files, close: close)
            case .tags(let files): TagsSheet(model: model, files: files, close: close)
            case .put(let files, let copy): 
                PutSheet(title: "\(copy ? "Copy" : "Move") \(of(files)) to…", yes: copy ? "Copy" : "Move", from: from(files), also: copy || from(files) != files[0].folder, space: files[0].folder.hasPrefix("/space:") ? model.folderName(top(files[0].folder)) : nil, close: close) { to in await model.put(files, in: to, copy: copy) }
            case .zip(let files): ZipSheet(model: model, files: files, close: close)
            case .unpack(let f, let paths): PutSheet(title: "Put in…", yes: "Put Here", from: nil, also: true, close: close) { to in await model.reader.take(f, paths, ["folder": to]) }
            case .details(let d): DetailsSheet(model: model, details: d, close: close)
            case .recovery(let code): RecoverySheet(code: code, close: close).interactiveDismissDisabled()
            case .unfinished: UnfinishedSheet(model: model, close: close)
            case .whatsNew(let version, let notes): WhatsNewSheet(version: version, notes: notes, close: close)
            case .newer: NewerSheet(model: model, close: close)
            case .report: ReportSheet(model: model, close: close)
            case .person(let p): NameSheet(title: p.name.isEmpty ? "Add a Name" : "Rename", yes: "Save", now: p.name, file: false, about: "If someone else already has this name, they're joined into one person.", close: close) { name in await model.name(p, name) }
            case .send(let files, let what, let note): SendSheet(model: model, files: files, what: what, note: note, close: close)
            case .takeAll(let w): TakeAllSheet(model: model, whole: w, close: close)
            case .take(let files): PutSheet(title: "Copy \(of(files)) to…", yes: "Copy", from: nil, also: true, close: close) { to in await model.takeFromChat(files, to) }
            case .newSpace: NameSheet(title: "New Shared Space", yes: "Create", now: "", file: false, close: close) { name in await model.makeSpace(name) }
            case .invite(let s, let link, let words): InviteSheet(model: model, space: s, link: link, words: words, close: close)
            case .sharers(let s, let people): SharersSheet(space: s, people: people, close: close)
            case .share(let files, let all): ShareSheet(model: model, files: files, all: all, close: close)
            case .uploadLink(let f): UploadLinkSheet(model: model, folder: f, close: close)
            case .album(let path, let name): AlbumSheet(model: model, folder: path, name: name, close: close)
            case .samePerson(let p, let others): SameSheet(model: model, person: p, others: others, close: close)
            }
        }
        .padding(20).frame(width: wide ? 480 : 400).tint(model.wear.colour)
    }
    private var wide: Bool {
        switch asking {
        case .whatsNew, .newer, .report, .uploadLink, .album: return true
        default: return false
        }
    }
    private func close() { model.asking = nil }
    /// A shared space's own folder.
    private func top(_ path: String) -> String { "/" + (path.split(separator: "/").first.map(String.init) ?? "") }
    /// The folder they're all in. In a shared space, else that space.
    private func from(_ files: [Item]) -> String? {
        if Set(files.map(\.folder)).count == 1 { return files[0].folder }
        return files[0].folder.hasPrefix("/space:") ? top(files[0].folder) : nil
    }
}

private struct Buttons: View {
    let yes: String, fine: Bool, close: () -> Void, act: () -> Void
    var body: some View {
        Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
        Button(yes, action: act).keyboardShortcut(.defaultAction).disabled(!fine)
    }
}

private struct NameSheet: View {
    let title: String, yes: String, now: String, file: Bool
    var about: String?
    let close: () -> Void
    let act: (String) async -> Void
    @State private var name = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(title).font(.headline)
            TextField("Name", text: $name).textFieldStyle(.roundedBorder).focused($focused)
            if let about { Text(about).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Buttons(yes: yes, fine: !trimmed.isEmpty && trimmed != now, close: close) { let n = trimmed; close(); Task { await act(n) } }
            }
        }
        .onAppear {
            name = now
            focused = true
            // The ending of a file's name isn't selected, so typing keeps it.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                let stem = file ? (now as NSString).deletingPathExtension : now
                if let field = NSApp.keyWindow?.firstResponder as? NSText { field.selectedRange = NSRange(location: 0, length: (stem as NSString).length) }
            }
        }
    }
    private var trimmed: String { name.trimmingCharacters(in: .whitespaces) }
}

private struct TagsSheet: View {
    @ObservedObject var model: Model
    let files: [Item], close: () -> Void
    @State private var tags = ""
    @State private var note = ""

    var body: some View {
        let one = files.count == 1
        let typed = tags.split(separator: " ").map(String.init)
        let offer = model.overview.tags.filter { !typed.contains($0) }.prefix(12)
        VStack(alignment: .leading, spacing: 10) {
            Text(one ? "Tags and Note" : "Add Tags to \(count(files.count))").font(.headline)
            Text("Tags, with a space between").font(.caption).foregroundStyle(.secondary)
            TextField("Tags", text: $tags).textFieldStyle(.roundedBorder)
            if !offer.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack { ForEach(Array(offer), id: \.self) { t in Button("#\(t)") { tags = (typed + [t]).joined(separator: " ") + " " }.controlSize(.small) } }
                }
            }
            if one {
                Text("Note").font(.caption).foregroundStyle(.secondary)
                TextEditor(text: $note).font(.body).frame(height: 80).overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(.quaternary)).accessibilityLabel("Note")
            }
            HStack {
                Spacer()
                Buttons(yes: "Save", fine: one || !typed.isEmpty, close: close) {
                    let (t, n) = (tags, one ? note : nil)
                    close()
                    Task { await model.tag(files, t, note: n) }
                }
            }
        }
        .onAppear { if one { tags = files[0].tags.joined(separator: " "); note = files[0].note } }
    }
}

private struct ManySheet: View {
    @ObservedObject var model: Model
    let files: [Item], close: () -> Void
    @State private var mode = "number"
    @State private var text = ""
    @State private var with = ""
    @State private var start = 1
    @State private var plan: [(from: String, to: String)] = []
    @State private var problem: String?
    @State private var fine = false

    private var how: [String: Any] {
        switch mode {
        case "number": return ["mode": "number", "text": text, "start": max(0, start)]
        case "replace": return ["mode": "replace", "find": text, "with": with]
        default: return ["mode": "add", "text": text, "before": mode == "before"]
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Rename \(count(files.count))").font(.headline)
            Picker("Rename by", selection: $mode) {
                Text("Name and Number").tag("number")
                Text("Replacing Text").tag("replace")
                Text("Adding Before the Name").tag("before")
                Text("Adding After the Name").tag("after")
            }
            TextField(mode == "number" ? "Name" : mode == "replace" ? "Find" : "Text to add", text: $text).textFieldStyle(.roundedBorder)
            if mode == "number" { Stepper("Start at \(start)", value: $start, in: 0...999_999) }
            if mode == "replace" { TextField("Replace with", text: $with).textFieldStyle(.roundedBorder) }
            VStack(alignment: .leading, spacing: 3) {
                if let problem { Text(problem).foregroundStyle(.red) } else {
                    ForEach(plan.prefix(4).indices, id: \.self) { i in Text("\(plan[i].from)  →  \(plan[i].to)").lineLimit(1).truncationMode(.middle) }
                    if plan.count > 4 { Text("and \(plan.count - 4) more") }
                }
            }
            .font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
            HStack {
                Spacer()
                Buttons(yes: "Rename", fine: fine, close: close) { let h = how; close(); Task { await model.rename(files, how: h) } }
            }
        }
        .task(id: "\(mode)|\(text)|\(with)|\(start)") {
            try? await Task.sleep(nanoseconds: 80_000_000)
            guard !Task.isCancelled else { return }
            do {
                let a = try await Engine.object("renameMany", ["keys": files.map(\.key), "how": how])
                guard !Task.isCancelled else { return }
                plan = (a["names"] as? [[String: Any]] ?? []).map { ($0["from"] as? String ?? "", $0["to"] as? String ?? "") }
                problem = a["problem"] as? String
                fine = problem == nil && (a["changes"] as? Int ?? 0) > 0
            } catch {
                problem = (error as? Engine.Problem)?.text ?? "The new names couldn't be made."
                fine = false
            }
        }
    }
}

/// Every folder, each a little further in than the one it's in.
private struct PutSheet: View {
    /// `from` is where new folders go at first. It can only be picked with `also`.
    let title: String, yes: String, from: String?, also: Bool
    /// The name of the shared space whose folders these are.
    var space: String?
    let close: () -> Void
    let act: (String) async -> Void
    @State private var all: [String] = []
    @State private var to: String?
    @State private var naming = false
    @State private var name = ""
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline).lineLimit(1).truncationMode(.middle)
            List(all, id: \.self, selection: $to) { p in
                Label(label(p), systemImage: root(p) ? "house" : "folder")
                    .padding(.leading, root(p) ? 0 : CGFloat(p.filter { $0 == "/" }.count - (space == nil ? 0 : 1)) * 16)
                    .foregroundStyle(!also && p == from ? .tertiary : .primary)
            }
            .frame(height: 280)
            if let problem { Text(problem).font(.caption).foregroundStyle(.red) }
            HStack {
                if naming {
                    TextField("New folder in \(label(to ?? from ?? "/"))", text: $name).textFieldStyle(.roundedBorder).onSubmit { make(in: to ?? from ?? "/") }
                    Button("Create") { make(in: to ?? from ?? "/") }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                } else {
                    Button("New Folder") { naming = true }
                }
                Spacer()
                Buttons(yes: yes, fine: !naming && to != nil && (also || to != from), close: close) {
                    guard let to else { return }
                    close()
                    Task { await act(to) }
                }
            }
        }
        .task { await load() }
    }

    private func root(_ p: String) -> Bool { space == nil ? p == "/" : p.filter { $0 == "/" }.count == 1 }
    private func label(_ p: String) -> String { root(p) ? space ?? "My Files" : placeName(p) }
    private func load() async { all = (try? await Engine.ask("folders", space == nil ? [:] : ["space": from ?? ""])) as? [String] ?? [] }
    private func make(in inside: String) {
        Task {
            do {
                let made = try await Engine.object("newFolder", ["folder": inside, "name": name.trimmingCharacters(in: .whitespaces)])["path"] as? String
                await load()
                (to, naming, name, problem) = (made, false, "", nil)
            } catch { problem = (error as? Engine.Problem)?.text ?? "The folder couldn't be made." }
        }
    }
}

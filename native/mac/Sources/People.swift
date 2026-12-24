import SwiftUI

/// Someone in the photos.
struct Person: Identifiable, Hashable {
    let id: String, name: String, hidden: Bool, face: Item, photos: String
    init?(_ a: [String: Any]) {
        guard let id = a["id"] as? String else { return nil }
        self.id = id
        name = a["name"] as? String ?? ""
        hidden = a["hidden"] as? Bool ?? false
        photos = a["photos"] as? String ?? ""
        face = Item(["key": a["face"] as? String ?? "", "category": "photo", "hasThumb": true])
    }
    var title: String { name.isEmpty ? "No name yet" : name }
    /// In the middle of a sentence.
    var them: String { name.isEmpty ? "this person" : name }
}

/// How far one of the three ways to look inside files is.
struct Smart: Identifiable {
    let id: String, name: String, about: String, hint: String, removeTitle: String, removeAbout: String, removed: String
    let on: Bool, kept: Bool, ready: Bool, title: String, part: Double?, error: String?, mb: Int
    init(_ id: String, _ a: [String: Any]) {
        self.id = id
        func words(_ k: String) -> String { a[k] as? String ?? "" }
        (name, about, hint) = (words("name"), words("about"), words("hint"))
        (removeTitle, removeAbout, removed) = (words("removeTitle"), words("removeAbout"), words("removed"))
        (on, kept, ready, title) = (a["on"] as? Bool ?? false, a["kept"] as? Bool ?? false, words("state") == "ready", words("title"))
        part = (a["part"] as? NSNumber)?.doubleValue
        error = a["error"] as? String
        mb = (a["mb"] as? NSNumber)?.intValue ?? 0
    }
    static func all() async throws -> [Smart] {
        let a = try await Engine.object("smart")
        return ["photos", "people", "text"].map { Smart($0, a[$0] as? [String: Any] ?? [:]) }
    }
}

/// What a search found inside files: photos that show the words, and files they're written in.
struct Inside {
    struct Written: Identifiable {
        let file: Item, before: String, word: String, after: String
        var id: String { file.key }
    }
    let words: String, photos: [Item], written: [Written], looked: String?, read: String?
    init(_ words: String, _ a: [String: Any]) {
        self.words = words
        photos = (a["photos"] as? [[String: Any]] ?? []).map { Item($0) }
        written = (a["written"] as? [[String: Any]] ?? []).map { w in
            Written(file: Item(w["file"] as? [String: Any] ?? [:]), before: w["before"] as? String ?? "", word: w["word"] as? String ?? "", after: w["after"] as? String ?? "")
        }
        (looked, read) = (a["looked"] as? String, a["read"] as? String)
    }
    var any: Bool { !photos.isEmpty || !written.isEmpty }
}

extension Model {
    func everyone() async throws -> [Person] { (try await Engine.ask("people") as? [[String: Any]] ?? []).compactMap { Person($0) } }

    func open(_ p: Person) {
        person = p
        go(Place(view: "person", folder: p.id))
    }
    /// They may be someone else now, who was there before.
    private func became(_ id: String?) async {
        if let id, place.view == "person", id != place.folder { swap(Place(view: "person", folder: id)) }
        await show()
    }
    func name(_ p: Person, _ name: String) async {
        await guarded { await self.became(try await Engine.object("personName", ["id": p.id, "name": name])["id"] as? String) }
    }
    func join(_ p: Person, _ into: Person) async {
        await guarded {
            await self.became(try await Engine.object("personJoin", ["id": p.id, "into": into.id])["id"] as? String)
            self.say(Said(words: "Joined with \(into.name.isEmpty ? "that person" : into.name)"))
        }
    }
    func joining(_ p: Person) async {
        await guarded {
            let others = try await self.everyone().filter { $0.id != p.id && !$0.hidden }
            if others.isEmpty { self.say(Said(words: "There's nobody else in your photos yet")) } else { self.asking = .samePerson(p, others) }
        }
    }
    /// These photos don't show them.
    func not(_ p: Person, _ files: [Item]) async {
        if files.isEmpty { say(Said(words: "Choose the photos that aren't \(p.them) first")); return }
        await guarded {
            try await Engine.ask("personNot", ["id": p.id, "keys": files.map(\.key)])
            self.say(Said(words: "\(files.count == 1 ? "1 photo" : "\(files.count) photos") removed from \(p.them)"))
        }
        await show()
    }
    func hide(_ p: Person, _ hidden: Bool) async {
        let done = await guarded { try await Engine.ask("personHide", ["id": p.id, "hidden": hidden]) }
        if done, hidden { back() } else { await show() }
    }
}

// MARK: Everyone

struct Face: View {
    let person: Person, side: CGFloat
    var body: some View { Preview(file: person.face, small: side < 60).frame(width: side, height: side).clipShape(Circle()) }
}

/// Everyone, looked at again while it's on screen: faces are still being found.
@MainActor struct PeoplePage: View {
    @ObservedObject var model: Model
    @State private var state: Smart?
    @State private var all: [Person] = []
    @State private var hidden = false

    var body: some View {
        Group {
            if let s = state { if s.on { page(s) } else { start(s) } } else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            while !Task.isCancelled {
                await look()
                try? await Task.sleep(nanoseconds: state?.ready == false ? 1_000_000_000 : 3_000_000_000)
            }
        }
    }

    private func look() async {
        guard let s = try? await Smart.all().first(where: { $0.id == "people" }), let p = try? await model.everyone(), !Task.isCancelled else { return }
        if p != all { all = p }
        state = s
    }
    private func turnOn() {
        Task {
            await model.guarded { try await Engine.ask("smartSet", ["what": "people", "on": true]) }
            await look()
        }
    }

    private func start(_ s: Smart) -> some View {
        VStack(spacing: 10) {
            Image(systemName: "person.2").font(.system(size: 40)).foregroundStyle(model.wear.colour)
            Text("See your photos by who's in them").font(.title2)
            Text("Nimbus finds the faces in your photos and puts photos of the same person together. It all happens on this Mac: your photos and faces aren't sent anywhere. The first time, about \(s.mb) MB is downloaded once.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 420)
            Button("Turn On", action: turnOn).buttonStyle(.borderedProminent).controlSize(.large).padding(.top, 6)
        }
        .padding()
    }

    private func page(_ s: Smart) -> some View {
        let gone = all.filter(\.hidden).count
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let e = s.error {
                    Text(e)
                    Button("Try Again", action: turnOn)
                } else if !s.ready {
                    Text(s.title).foregroundStyle(.secondary)
                    if let p = s.part { ProgressView(value: p) }
                } else if all.isEmpty {
                    Text("No one yet. People seen in at least two photos show up here.").foregroundStyle(.secondary)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 128, maximum: 170), spacing: 12, alignment: .top)], spacing: 18) {
                    ForEach(all.filter { hidden || !$0.hidden }) { p in
                        Button { model.open(p) } label: {
                            VStack(spacing: 3) {
                                Face(person: p, side: 104).padding(.bottom, 5)
                                if p.name.isEmpty { Text("Add a name").foregroundStyle(.secondary) } else { Text(p.name).fontWeight(.semibold).lineLimit(1) }
                                Text(p.photos).font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity).contentShape(Rectangle()).opacity(p.hidden ? 0.5 : 1)
                        }
                        .buttonStyle(.plain).accessibilityLabel("\(p.title), \(p.photos)")
                    }
                }
                if gone > 0 { Toggle("Show hidden people (\(gone))", isOn: $hidden) }
                Text("Faces are found on this Mac and stay here. Names you give are only on this Mac too.").font(.caption).foregroundStyle(.secondary)
            }
            .padding(20).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: One person

struct PersonMenu: View {
    let model: Model, person: Person
    var body: some View {
        Menu {
            Button(person.name.isEmpty ? "Add a Name…" : "Rename…") { model.asking = .person(person) }
            Button("Same Person as…") { Task { await model.joining(person) } }
            Button("The Chosen Photos Aren't \(person.name.isEmpty ? "This Person" : person.name)") { Task { await model.not(person, model.pickedFiles) } }
            Divider()
            if person.hidden { Button("Show in People") { Task { await model.hide(person, false) } } } else { Button("Hide from People…") { model.sure = .hide(person) } }
        } label: { Label("This Person", systemImage: "person.crop.circle") }.help("This person")
    }
}

struct SameSheet: View {
    let model: Model, person: Person, others: [Person], close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Same Person as…").font(.headline)
            ScrollView {
                VStack(spacing: 2) {
                    ForEach(others) { p in
                        Button { close(); Task { await model.join(person, p) } } label: {
                            HStack(spacing: 12) {
                                Face(person: p, side: 40)
                                VStack(alignment: .leading) {
                                    Text(p.title)
                                    Text(p.photos).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                            }
                            .padding(6).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(height: min(320, CGFloat(others.count) * 56))
            HStack { Spacer(); Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction) }
        }
    }
}

// MARK: What a search finds in files

@MainActor struct InsideStrips: View {
    @ObservedObject var model: Model
    var body: some View {
        if let f = model.inside, f.any {
            VStack(alignment: .leading, spacing: 8) {
                if !f.photos.isEmpty {
                    head("Photos showing “\(f.words)”", f.looked)
                    strip {
                        ForEach(f.photos) { p in
                            Button { model.view(p, in: f.photos) } label: { Preview(file: p).frame(width: 116, height: 88).clipShape(RoundedRectangle(cornerRadius: 8)) }
                                .buttonStyle(.plain).help(p.name).accessibilityLabel(p.name)
                        }
                    }
                }
                if !f.written.isEmpty {
                    head("Written in photos and PDFs", f.read)
                    strip {
                        ForEach(f.written) { w in
                            Button { Task { await model.open(.file(w.file)) } } label: {
                                HStack(spacing: 10) {
                                    Preview(file: w.file, small: true).frame(width: 40, height: 40).clipShape(RoundedRectangle(cornerRadius: 6))
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(w.file.name).lineLimit(1).truncationMode(.middle)
                                        (Text(w.before) + Text(w.word).bold() + Text(w.after)).font(.caption).lineLimit(1)
                                    }
                                    .frame(maxWidth: 230, alignment: .leading)
                                }
                                .padding(8).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(.vertical, 10)
            Divider()
        }
    }
    private func head(_ words: String, _ far: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(words).font(.headline)
            if let far { Text(far).font(.caption).foregroundStyle(.secondary) }
        }
        .padding(.horizontal, 20)
    }
    private func strip<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 8, content: content).padding(.horizontal, 20) }.fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: Settings

@MainActor struct SmartSettings: View {
    @ObservedObject var model: Model
    @State private var all: [Smart] = []
    @State private var removing: Smart?

    var body: some View {
        Form {
            ForEach(all) { s in
                Section {
                    Toggle(isOn: Binding(get: { s.on }, set: { turn(s, $0) })) {
                        Text(s.name)
                        Text(s.about).font(.caption).foregroundStyle(.secondary)
                    }
                    if s.kept {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(s.error ?? (s.on ? s.title : "Turned off, and still on this Mac"))
                            if s.on, s.error == nil, !s.hint.isEmpty { Text(s.hint).font(.caption).foregroundStyle(.secondary) }
                            if let p = s.part { ProgressView(value: p) }
                            HStack {
                                if s.error != nil { Button("Try Again") { turn(s, true) } }
                                Button("Remove from This Mac…") { removing = s }
                            }
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .disabled(!model.ready)
        .task {
            while !Task.isCancelled {
                if let a = try? await Smart.all() { all = a }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        .alert(removing?.removeTitle ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { s in
            Button("Remove", role: .destructive) { Task { await model.guarded { try await Engine.ask("smartRemove", ["what": s.id]) } } }
            Button("Cancel", role: .cancel) {}
        } message: { Text($0.removeAbout) }
    }
    private func turn(_ s: Smart, _ on: Bool) {
        Task {
            await model.guarded { try await Engine.ask("smartSet", ["what": s.id, "on": on]) }
            if let a = try? await Smart.all() { all = a }
        }
    }
}

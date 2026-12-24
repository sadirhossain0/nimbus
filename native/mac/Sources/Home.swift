import SwiftUI

/// The first page. The engine says what's on it, in one of four looks.
struct Front {
    struct Kind: Identifiable { let id: String, badge: String, colour: String, query: String, files: Int }
    struct Offer: Identifiable { let id: String, query: String }
    struct Part: Identifiable {
        let id: Int, `is`: String, title: String, big: Bool, folders: [Folder], files: [Item], types: [Kind], chips: [Offer], room: Room?
    }
    /// The engine's name for a look, ours, and what it's like.
    static let looks = [
        ("drive", "Drive", "Folders, and the files you're likely to open next"), ("dashboard", "Dashboard", "Storage, backups and quick actions at a glance"),
        ("types", "Browse by Type", "Documents, photos, videos, PDFs and more, with counts"), ("search", "Search First", "A big search field, and where you left off"),
    ]
    let look: String, title: String?, status: String?, parts: [Part]
    var files: [Item] { parts.flatMap(\.files) }

    init(_ a: [String: Any]) {
        look = a["layout"] as? String ?? "drive"
        title = a["title"] as? String
        status = a["status"] as? String
        parts = (a["parts"] as? [[String: Any]] ?? []).enumerated().map { n, p in
            func all(_ k: String) -> [[String: Any]] { p[k] as? [[String: Any]] ?? [] }
            func s(_ x: [String: Any], _ k: String) -> String { x[k] as? String ?? "" }
            let kind = s(p, "is")
            return Part(
                id: n, is: kind, title: s(p, "title"), big: p["big"] as? Bool ?? false, folders: kind == "folders" ? all("folders").map { Folder($0) } : [], files: kind == "files" ? all("files").map { Item($0) } : [],
                types: all("types").map { Kind(id: s($0, "name"), badge: s($0, "badge"), colour: s($0, "colour"), query: s($0, "query"), files: $0["files"] as? Int ?? 0) },
                chips: all("chips").map { Offer(id: s($0, "label"), query: s($0, "query")) }, room: kind == "storage" ? Room(p) : nil)
        }
    }
}

extension Model {
    /// Someone looks for this: like typing it into the search field.
    func look(for words: String) {
        query = words
        find()
    }
}

@MainActor struct Home: View {
    @ObservedObject var model: Model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let title = model.front.title {
                    let middle = model.front.look == "search"
                    VStack(alignment: middle ? .center : .leading, spacing: 2) {
                        Text(title).font(.largeTitle.bold())
                        if let s = model.front.status { Text(s).foregroundStyle(.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: middle ? .center : .leading).padding(.top, middle ? 36 : 0)
                }
                ForEach(model.front.parts) { p in part(p) }
            }
            .padding(20)
        }
    }

    @ViewBuilder private func part(_ p: Front.Part) -> some View {
        switch p.is {
        case "folders":
            if !p.folders.isEmpty {
                Text(p.title).font(.title3.bold())
                LazyVGrid(columns: tileColumns, spacing: 16) {
                    ForEach(p.folders) { f in
                        Button { model.go(Place(view: "folder", folder: f.path)) } label: { FolderCard(folder: f) }.buttonStyle(.plain).contextMenu { Choices(model: model, all: [.folder(f)]) }
                    }
                }
                .padding(.bottom, 12)
            }
        case "memories": if !model.memories.isEmpty { MemoriesRow(model: model).padding(.bottom, 12) }
        case "files":
            if !p.files.isEmpty {
                Text(p.title).font(.title3.bold())
                LazyVGrid(columns: tileColumns, spacing: 16) {
                    ForEach(p.files) { f in
                        Button { Task { await model.open(.file(f)) } } label: { Tile(file: f) }.buttonStyle(.plain).contextMenu { Choices(model: model, all: [.file(f)]) }
                    }
                }
                .padding(.bottom, 12)
            }
        case "types":
            Text(p.title).font(.title3.bold())
            LazyVGrid(columns: tileColumns, spacing: 16) { ForEach(p.types) { type($0) } }.padding(.bottom, 12)
        case "chips":
            // Two lines when one is too narrow.
            ViewThatFits(in: .horizontal) {
                HStack { offers(p.chips) }
                VStack(spacing: 8) { HStack { offers(p.chips.prefix(3)) }; HStack { offers(p.chips.dropFirst(3)) } }
            }
            .frame(maxWidth: .infinity).padding(.vertical, 8)
        case "search": search(p.big)
        case "actions": actions
        case "storage": if let r = p.room { room(r) }
        default: EmptyView()
        }
    }

    private func type(_ t: Front.Kind) -> some View {
        Button { model.look(for: t.query) } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) { Text(t.badge).font(.caption2.bold()).foregroundStyle(Color(hex: t.colour)).padding(.horizontal, 7).padding(.vertical, 8)
                    .background(Color(hex: t.colour).opacity(0.16), in: RoundedRectangle(cornerRadius: 7)); Relay(size: 11).foregroundStyle(.secondary) }.padding(.bottom, 6)
                Text(t.id).fontWeight(.semibold).lineLimit(1)
                Text(count(t.files)).font(.caption).foregroundStyle(.secondary)
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle()).modifier(Pointing(card: true))
        }
        .buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
    }
    private func offers<C: RandomAccessCollection>(_ all: C) -> some View where C.Element == Front.Offer {
        ForEach(all) { c in Button(c.id) { model.look(for: c.query) }.buttonStyle(.bordered).pill().fixedSize() }
    }
    /// Looks like the search field, and goes to the one on top: that has the suggestions and filters.
    private func search(_ big: Bool) -> some View {
        Button { model.look(for: "") } label: {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                Text("Search files, photos and text inside documents").lineLimit(1)
                Spacer(minLength: 0)
            }
            .font(big ? .title3 : .body).foregroundStyle(.secondary).padding(.horizontal, big ? 18 : 12).padding(.vertical, big ? 13 : 8)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: big ? 14 : 8)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel("Search").frame(maxWidth: big ? 620 : .infinity).frame(maxWidth: .infinity).padding(.vertical, 8)
    }
    private var actions: some View {
        HStack(spacing: 10) {
            action("Upload", "arrow.up.doc", main: true) { model.pick() }
            action("New Folder", "plus") { model.asking = .newFolder("/") }
            action("Private Vault", "lock") { model.go(Place(view: "vault")) }
            action("Telegram Chats", "bubble.left.and.bubble.right") { model.go(Place(view: "chats")) }
            action("Shared Spaces", "person.2") { model.go(Place(view: "spaces")) }
        }
        .padding(.vertical, 6)
    }
    private func action(_ name: String, _ symbol: String, main: Bool = false, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            VStack(spacing: 6) {
                Turning(icon: symbol, pressed: true).environment(\.opened, model.asking != nil).font(.title2).frame(height: 24)
                if main { Roll(words: name) } else { Text(name).lineLimit(1).minimumScaleFactor(0.8) }
            }
            .foregroundStyle(main ? Color.white : Color.primary).padding(.vertical, 12).padding(.horizontal, 6).frame(maxWidth: .infinity)
            .background(main ? AnyShapeStyle(model.wear.colour) : AnyShapeStyle(.quaternary.opacity(0.5)), in: RoundedRectangle(cornerRadius: 10)).modifier(Traced(on: !main)).contentShape(Rectangle()).modifier(Pointing())
        }
        .buttonStyle(.plain)
    }
    /// How much there is and the largest kinds. The rest is one press away.
    private func room(_ r: Room) -> some View {
        Button { model.go(Place(view: "storage")) } label: {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("\(size(r.bytes)) · \(count(r.files))").font(.headline)
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                }
                ForEach(r.kinds.prefix(3)) { PartBar(model: model, part: $0, most: Double(r.kinds.map(\.bytes).max() ?? 0)) }
            }
            .padding(16).background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).padding(.bottom, 12)
    }
}

private extension View {
    /// Round ends, where the system has them for buttons.
    @ViewBuilder func pill() -> some View {
        if #available(macOS 14, *) { buttonBorderShape(.capsule) } else { self }
    }
}

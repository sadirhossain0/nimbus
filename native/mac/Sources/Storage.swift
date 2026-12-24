import SwiftUI

/// How the library is doing, what takes the room, and what could go.
struct Room {
    struct Health: Identifiable { let id: String, tone: String, title: String, about: String, open: String? }
    struct Tip: Identifiable { let id: String, title: String, about: String }
    struct Part: Identifiable { let id: String, name: String, files: Int, bytes: Int64, colour: String?, path: String? }
    let files: Int, bytes: Int64, health: [Health], tips: [Tip], kinds: [Part], folders: [Part], months: [Part], largest: [Item]

    init(_ a: [String: Any]) {
        func all(_ k: String) -> [[String: Any]] { a[k] as? [[String: Any]] ?? [] }
        func words(_ x: [String: Any], _ k: String) -> String { x[k] as? String ?? "" }
        func much(_ x: [String: Any]) -> Int64 { (x["bytes"] as? NSNumber)?.int64Value ?? 0 }
        // "{}" is where the size goes.
        func said(_ x: [String: Any], _ k: String) -> String { words(x, k).replacingOccurrences(of: "{}", with: size(much(x))) }
        files = a["files"] as? Int ?? 0
        bytes = much(a)
        health = all("health").map { Health(id: words($0, "id"), tone: words($0, "tone"), title: words($0, "title"), about: words($0, "about"), open: $0["open"] as? String) }
        tips = all("tips").map { Tip(id: words($0, "id"), title: said($0, "title"), about: said($0, "about")) }
        let colours = ["photo": "#2bb3c9", "video": "#9a6bf2", "audio": "#e45fa5", "document": "#4b8df8", "archive": "#f08a3c"]
        kinds = all("kinds").map { Part(id: words($0, "category"), name: words($0, "name"), files: $0["files"] as? Int ?? 0, bytes: much($0), colour: colours[words($0, "category")] ?? "#8a8f98", path: nil) }
        folders = all("folders").map { Part(id: words($0, "path"), name: words($0, "name"), files: $0["files"] as? Int ?? 0, bytes: much($0), colour: words($0, "colour"), path: $0["path"] as? String) }
        let read = DateFormatter()
        (read.locale, read.dateFormat) = (Locale(identifier: "en_US_POSIX"), "yyyy-MM")
        months = all("months").map { m in
            let name = read.date(from: words(m, "month")).map { $0.formatted(.dateTime.month(.wide).year()) } ?? words(m, "month")
            return Part(id: words(m, "month"), name: name, files: m["files"] as? Int ?? 0, bytes: much(m), colour: nil, path: nil)
        }
        largest = all("largest").map { Item($0) }
    }
}

extension Model {
    /// In Videos, with the filter for them.
    func showBigVideos() {
        go(Place(view: "videos"))
        picks.size = Picks.sizes.count - 1
    }
}

@MainActor struct StoragePage: View {
    @ObservedObject var model: Model
    let room: Room

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(size(room.bytes)).font(.largeTitle.bold())
                        Text("\(count(room.files)) on Telegram").foregroundStyle(.secondary)
                    }
                    .id("top")
                    group("Health", room.health) { h in
                        row(h.open == nil ? nil : { open(h.open ?? "") }) { line(sign(h.tone), colour(h.tone), h.title, h.about) }
                    }
                    group("Free Up Space", room.tips) { t in
                        row({ open(t.id) }) { line(symbol(t.id), .secondary, t.title, t.about) }
                    }
                    parts("By Kind", room.kinds)
                    parts("Biggest Folders", room.folders)
                    parts("Added Each Month", room.months)
                    group("Largest Files", room.largest) { f in
                        row({ Task { await model.open(.file(f)) } }, goes: false) {
                            HStack(spacing: 12) {
                                Preview(file: f, small: true).frame(width: 34, height: 34).clipShape(RoundedRectangle(cornerRadius: 6))
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(f.name).lineLimit(1).truncationMode(.middle)
                                    Text(placeName(f.folder)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(size(f.size)).foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                        .contextMenu { Choices(model: model, all: [.file(f)]) }
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(24).frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
            .onChange(of: model.storageEnd) { to in if let to { scroll.scrollTo(to, anchor: .bottom) } }
        }
    }

    private func open(_ what: String) {
        switch what {
        case "backups": model.openSettings()
        case "versions": model.sure = .versions
        case "videos": model.showBigVideos()
        default: model.go(Place(view: what))
        }
    }
    private func sign(_ tone: String) -> String {
        switch tone { case "ok": return "checkmark.circle.fill"; case "busy": return "arrow.triangle.2.circlepath"; case "warn": return "exclamationmark.triangle.fill"; default: return "xmark.octagon.fill" }
    }
    private func colour(_ tone: String) -> Color {
        switch tone { case "ok": return .green; case "busy": return .blue; case "warn": return .orange; default: return .red }
    }
    private func symbol(_ tip: String) -> String {
        switch tip { case "missing": return "exclamationmark.triangle"; case "duplicates": return "doc.on.doc"; case "trash": return "trash"; case "versions": return "clock.arrow.circlepath"; default: return "film" }
    }

    @ViewBuilder private func group<T: Identifiable, Row: View>(_ title: String, _ all: [T], @ViewBuilder _ each: @escaping (T) -> Row) -> some View {
        if !all.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.headline)
                VStack(spacing: 0) {
                    ForEach(Array(all.enumerated()), id: \.element.id) { i, x in
                        if i > 0 { Divider().padding(.leading, 14) }
                        each(x)
                    }
                }
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 10))
            }
        }
    }
    @ViewBuilder private func row<Look: View>(_ act: (() -> Void)?, goes: Bool = true, @ViewBuilder _ look: () -> Look) -> some View {
        let inside = HStack { look(); if act != nil && goes { Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary) } }.padding(.horizontal, 14).padding(.vertical, 10).contentShape(Rectangle())
        if let act { Button(action: act) { inside }.buttonStyle(.plain) } else { inside }
    }
    private func line(_ symbol: String, _ colour: Color, _ title: String, _ about: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(colour).frame(width: 20)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                if !about.isEmpty { Text(about).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
        }
    }
    @ViewBuilder private func parts(_ title: String, _ all: [Room.Part]) -> some View {
        let most = Double(all.map(\.bytes).max() ?? 0)
        group(title, all) { p in
            row(p.path.map { path in { model.go(Place(view: "folder", folder: path)) } }) {
                PartBar(model: model, part: p, most: most)
            }
        }
    }
}

/// A name, how much, and how that compares with the largest.
@MainActor struct PartBar: View {
    @ObservedObject var model: Model
    let part: Room.Part, most: Double
    var body: some View {
        VStack(spacing: 6) {
            HStack {
                Text(part.name).lineLimit(1)
                Text(count(part.files)).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Text(size(part.bytes)).monospacedDigit()
            }
            ProgressView(value: Double(part.bytes), total: max(most, 1)).tint(part.colour.map { Color(hex: $0) } ?? model.wear.colour).accessibilityLabel(part.name)
        }
    }
}

/// Over the files that are stored twice.
@MainActor struct CopiesBar: View {
    @ObservedObject var model: Model
    var body: some View {
        if model.place.view == "duplicates", !model.entries.isEmpty {
            HStack {
                Text("Deleting extra copies frees \(size(model.freed))")
                Spacer()
                Button("Choose Extra Copies") { model.chosen = Set(Model.files(model.entries).filter(\.copy).map(\.key)) }
            }
            .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.5))
            Divider()
        }
    }
}

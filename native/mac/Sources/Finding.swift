import SwiftUI

/// What's picked in the filter window. The numbers are places in the lists here.
struct Picks: Hashable {
    static let kinds = [("", "Any"), ("photo", "Photos"), ("video", "Videos"), ("audio", "Audio"), ("document", "Documents"), ("archive", "Archives")]
    /// The last one shows two days to pick.
    static let whens = ["Any Time", "Today", "This Week", "This Month", "Last Month", "This Year", "Between Days"]
    private static let mb = 1 << 20
    static let sizes: [(String, Int?, Int?)] = [("Any Size", nil, nil), ("Under 10 MB", nil, 10 * mb), ("Over 100 MB", 100 * mb, nil), ("Over 1 GB", 1024 * mb, nil)]

    var kind = 0, when = 0, size = 0, ext = "", tag = "", favorites = false, offline = false
    /// The day, not this moment: two empty ones must be the same.
    var since = Calendar.current.startOfDay(for: Date()), until = Calendar.current.startOfDay(for: Date())

    var days: Bool { when == Self.whens.count - 1 }
    var any: Bool { !parts.isEmpty }

    var request: [String: Any] {
        var a: [String: Any] = ["cats": kind > 0 ? [Self.kinds[kind].0] : [], "exts": ext.isEmpty ? [] : [ext], "tags": tag.isEmpty ? [] : [tag], "fav": favorites, "offline": offline]
        a["minSize"] = Self.sizes[size].1
        a["maxSize"] = Self.sizes[size].2
        if days {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "yyyy-MM-dd"
            (a["since"], a["until"]) = (f.string(from: min(since, until)), f.string(from: max(since, until)))
        } else if when > 0 { a["when"] = Self.whens[when].lowercased() }
        return a
    }

    /// Words for each, and what's left without it.
    var parts: [(words: String, left: Picks)] {
        var all: [(words: String, left: Picks)] = []
        func add(_ on: Bool, _ words: String, _ change: (inout Picks) -> Void) {
            guard on else { return }
            var left = self
            change(&left)
            all.append((words, left))
        }
        func day(_ d: Date) -> String { d.formatted(date: .abbreviated, time: .omitted) }
        add(kind > 0, Self.kinds[kind].1) { $0.kind = 0 }
        add(when > 0, days ? "\(day(min(since, until))) – \(day(max(since, until)))" : Self.whens[when]) { $0.when = 0 }
        add(size > 0, Self.sizes[size].0) { $0.size = 0 }
        add(!ext.isEmpty, "." + ext) { $0.ext = "" }
        add(!tag.isEmpty, "#" + tag) { $0.tag = "" }
        add(favorites, "Favorites") { $0.favorites = false }
        add(offline, "Available Offline") { $0.offline = false }
        return all
    }
}

/// Something the engine understood in what was typed, and the words without it.
struct Understood: Hashable { let label: String, left: String }

/// A chip for each thing that's looked for; a click takes it away.
struct Chips: View {
    @ObservedObject var model: Model
    var body: some View {
        let parts = model.picks.parts
        if !parts.isEmpty || !model.understood.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(parts, id: \.words) { p in chip(p.words) { model.picks = p.left } }
                    ForEach(model.understood, id: \.self) { u in chip(u.label) { model.query = u.left } }
                }
                .padding(.horizontal, 16).padding(.vertical, 8)
            }
            .fixedSize(horizontal: false, vertical: true)
            Divider()
        }
    }
    private func chip(_ words: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: 5) {
                Text(words)
                Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary)
            }
            .font(.callout).padding(.horizontal, 10).padding(.vertical, 4).background(.quaternary, in: Capsule())
        }
        .buttonStyle(.plain).help("Don't look for “\(words)”").accessibilityLabel("Don't look for \(words)")
    }
}

/// The files behind it follow every change.
struct FilterView: View {
    @ObservedObject var model: Model
    var body: some View {
        VStack(spacing: 14) {
            Form {
                Picker("Kind:", selection: $model.picks.kind) { ForEach(Picks.kinds.indices, id: \.self) { Text(Picks.kinds[$0].1) } }
                Picker("Day:", selection: $model.picks.when) { ForEach(Picks.whens.indices, id: \.self) { Text(Picks.whens[$0]) } }
                if model.picks.days {
                    DatePicker("From:", selection: $model.picks.since, displayedComponents: .date)
                    DatePicker("Until:", selection: $model.picks.until, displayedComponents: .date)
                }
                Picker("Size:", selection: $model.picks.size) { ForEach(Picks.sizes.indices, id: \.self) { Text(Picks.sizes[$0].0) } }
                Picker("File Type:", selection: $model.picks.ext) {
                    Text("Any").tag("")
                    ForEach(offer(model.overview.exts, model.picks.ext), id: \.self) { Text($0).tag($0) }
                }
                if !model.overview.tags.isEmpty || !model.picks.tag.isEmpty {
                    Picker("Tag:", selection: $model.picks.tag) {
                        Text("Any").tag("")
                        ForEach(offer(model.overview.tags, model.picks.tag), id: \.self) { Text($0).tag($0) }
                    }
                }
                Toggle("Favorites only", isOn: $model.picks.favorites)
                Toggle("Available offline", isOn: $model.picks.offline)
            }
            HStack {
                Button("Clear") { model.picks = Picks() }.disabled(!model.picks.any)
                Spacer()
                Button("Done") { model.filtering = false }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(18).frame(width: 300)
    }
    /// What's picked stays in the list, even when no file has it any more.
    private func offer(_ all: [String], _ now: String) -> [String] { now.isEmpty || all.contains(now) ? all : [now] + all }
}

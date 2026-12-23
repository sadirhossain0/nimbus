import SwiftUI
import UniformTypeIdentifiers

/// Everything there is to know about one file, and its earlier versions.
struct Details {
    struct Version: Identifiable { let id: String, size: Int64, replaced: String }
    let file: Item, rows: [(name: String, words: String)], versions: [Version]

    init(_ a: [String: Any]) {
        file = Item(a)
        func moment(_ x: Any?) -> String? {
            (x as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue / 1000).formatted(date: .long, time: .shortened) }
        }
        func number(_ k: String) -> Int { (a[k] as? NSNumber)?.intValue ?? 0 }
        var all: [(name: String, words: String)] = []
        func row(_ name: String, _ words: String?) { if let words, !words.isEmpty { all.append((name, words)) } }
        row("Kind", UTType(filenameExtension: (file.name as NSString).pathExtension)?.localizedDescription)
        row("Size", file.complete ? size(file.size) : "Parts are missing")
        if number("width") > 0, number("height") > 0 { row("Dimensions", "\(number("width")) × \(number("height"))") }
        if file.seconds > 0 { row("Length", Duration.seconds(file.seconds).formatted(.time(pattern: file.seconds >= 3600 ? .hourMinuteSecond : .minuteSecond))) }
        row("Folder", file.vault ? "Private Vault" : file.folder == "/" ? "My Files" : String(file.folder.dropFirst()))
        row("Taken", moment(a["taken"]))
        row("Uploaded", moment(a["uploaded"]))
        row("In the Trash since", moment(a["trashed"]))
        row("People", a["who"] as? String)
        row("Tags", file.tags.map { "#" + $0 }.joined(separator: " "))
        row("Note", file.note)
        if number("parts") > 1 { row("Stored as", number("missing") > 0 ? "\(number("parts")) parts, \(number("missing")) missing" : "\(number("parts")) parts") }
        rows = all
        versions = (a["versions"] as? [[String: Any]] ?? []).map { v in
            Version(id: v["key"] as? String ?? "", size: (v["size"] as? NSNumber)?.int64Value ?? 0, replaced: moment(v["replaced"]) ?? "")
        }
    }
}

extension Model {
    func details(_ f: Item) async {
        await guarded { self.asking = .details(Details(try await Engine.object("details", ["key": f.key]))) }
    }
    func makeCurrent(_ version: String) async {
        await change("Restoring", "restoreVersion", ["key": version]) { _ in Said(words: "The earlier version is the current one again") }
    }
}

struct DetailsSheet: View {
    @ObservedObject var model: Model
    let details: Details, close: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            ScrollView {
                VStack(spacing: 14) {
                    Preview(file: details.file).frame(width: 240, height: 170).clipShape(RoundedRectangle(cornerRadius: 10))
                    Text(details.file.name).font(.title3.bold()).multilineTextAlignment(.center).textSelection(.enabled)
                    SwiftUI.Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 7) {
                        ForEach(details.rows, id: \.name) { r in
                            GridRow {
                                Text(r.name).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
                                Text(r.words).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    if details.file.complete { CheckRow(file: details.file) }
                    if !details.versions.isEmpty { versions }
                }
                .frame(maxWidth: .infinity)
            }
            .frame(height: details.versions.isEmpty ? 400 : 500)
            HStack { Spacer(); Button("Done", action: close).keyboardShortcut(.defaultAction) }
        }
    }

    private var versions: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Earlier Versions").font(.headline)
            Text("Kept when a file is replaced by one with the same name. The ten newest stay.").font(.caption).foregroundStyle(.secondary)
            ForEach(details.versions) { v in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Replaced \(v.replaced)").lineLimit(1)
                        Text(size(v.size)).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Menu {
                        let old = details.file.version(v.id)
                        Button("Open") { after { await model.open(.file(old)) } }
                        Button("Quick Look") { after { await model.peek(old) } }
                        Button("Save a Copy…") { after { model.saveCopy(old) } }
                        Divider()
                        Button("Make It the Current One") { after { await model.makeCurrent(v.id) } }
                        Button("Delete for Good…") { after { model.sure = .version(v.id) } }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("What to do with this version")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Once this window is gone: only one can be open at a time.
    private func after(_ act: @escaping () async -> Void) {
        close()
        Task {
            try? await Task.sleep(nanoseconds: 400_000_000)
            await act()
        }
    }
}

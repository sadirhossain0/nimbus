import AppKit
import QuickLook
import SwiftUI

func count(_ n: Int) -> String { n == 1 ? "1 file" : "\(n) files" }
func size(_ bytes: Int64) -> String { ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file) }

struct Files: View {
    @ObservedObject var model: Model
    @State private var leaving = false
    @State private var dropping = false
    @State private var keys: Any?

    var body: some View {
        NavigationSplitView {
            Side(model: model, leaving: $leaving).navigationSplitViewColumnWidth(min: 180, ideal: 210, max: 300)
        } detail: {
            VStack(spacing: 0) {
                NewerBar(model: model)
                if model.offline { OfflineBar(model: model) }
                LeftBar(model: model)
                Chips(model: model)
                InsideStrips(model: model)
                CopiesBar(model: model)
                ChatBar(model: model, chats: model.chats)
                Content(model: model).frame(maxWidth: .infinity, maxHeight: .infinity)
                PickedBar(model: model)
                MusicBar(music: model.music)
                Jobs(model: model)
            }
            .accessibilityHidden(model.film || model.reading || !model.viewing.isEmpty)
            .overlay { if !model.viewing.isEmpty { PhotoPage(model: model) } else if model.film { FilmPage(films: model.films) } else if model.reading { ReadPage(reader: model.reader) } }
            .overlay(alignment: .bottom) { SaidView(model: model).padding(.bottom, model.picked.isEmpty || !model.viewing.isEmpty ? 0 : 40).animation(.easeOut(duration: 0.15), value: model.said?.id) }
            .overlay { if dropping { RoundedRectangle(cornerRadius: 8).strokeBorder(model.wear.colour, lineWidth: 3).padding(4).allowsHitTesting(false) } }
            .onDrop(of: [.fileURL], isTargeted: $dropping) { items in
                guard model.loaded, !model.inTrash else { return false }
                Task { @MainActor in
                    var urls: [URL] = []
                    for i in items { if let u = await i.fileURL() { urls.append(u) } }
                    await model.upload(urls)
                }
                return true
            }
            .navigationTitle(model.photo?.name ?? (model.film ? "Video" : model.reading ? model.reader.title : model.place.view == "person" ? model.person?.title ?? "No name yet" : model.inChat ? model.chats.name(model.place.folder) : model.inSpace ? model.spaces.title(model.place) : model.place.title))
            .navigationSubtitle(subtitle)
            .toolbar { tools }
        }
        .searchable(text: $model.query, placement: .toolbar, prompt: model.inSpace ? "Search this space" : model.place.view == "spaces" ? "Find a space" : model.inChat ? "Search this chat" : model.place.view == "chats" ? "Find a chat" : "Search names and tags")
        .quickLookPreview($model.preview)
        .onAppear {
            // ⌘V outside a text field: files copied in Finder, or a picture.
            keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
                guard e.modifierFlags.intersection([.command, .shift, .option, .control]) == .command, e.charactersIgnoringModifiers == "v", let w = e.window, w.attachedSheet == nil, w.sheetParent == nil, !model.filtering, !(w.firstResponder is NSText) else { return e }
                Task { await model.paste() }
                return nil
            }
        }
        .onDisappear { if let k = keys { NSEvent.removeMonitor(k) } }
        // What others put in the space on screen shows up by itself.
        .task(id: model.place.shared?.first) {
            while model.inSpace {
                do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                if NSApp.isActive { await model.spaces.read() }
            }
        }
        .sheet(item: $model.editing) { EditSheet(model: model, file: $0) }
        .sheet(isPresented: $model.scanning) { ScanSheet(model: model, scanner: model.scanner) }
        .sheet(item: $model.asking) { AskSheet(model: model, asking: $0) }
        .alert(model.sure?.title ?? "", isPresented: Binding(get: { model.sure != nil }, set: { if !$0 { model.sure = nil } }), presenting: model.sure) { s in
            Button(s.yes, role: .destructive) { Task { await model.go(ahead: s) } }
            Button("Cancel", role: .cancel) {}
        } message: { Text($0.text) }
        .confirmationDialog("Sign out of this Mac?", isPresented: $leaving) {
            Button("Sign Out", role: .destructive) { Task { if await model.allowed("Sign out") { await model.signOut() } } }
        } message: { Text("Your files stay in Telegram.") }
    }

    private var subtitle: String {
        if model.film { return "" }
        if model.reading { return model.reader.about }
        if !model.viewing.isEmpty { return model.viewing.count > 1 ? "\(model.at + 1) of \(model.viewing.count)" : "" }
        if model.inSpace { return model.spaces.about(model.place) }
        guard let s = model.shown, s.place == model.place, !s.start, !s.map, !s.people, !s.storage, !s.chats, !s.spaces, !model.inChat else { return "" }
        let folders = model.entries.filter { if case .folder = $0 { return true } else { return false } }.count
        let files = model.entries.count - folders
        return folders == 0 ? count(files) : "\(folders == 1 ? "1 folder" : "\(folders) folders"), \(count(files))"
    }

    @ToolbarContentBuilder private var tools: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button { model.back() } label: { Label("Back", systemImage: "chevron.left") }.disabled(!model.canGoBack).help("Back")
        }
        ToolbarItemGroup {
            if model.photo != nil { PhotoTools(model: model) } else if model.film { FilmTools(films: model.films) } else if model.reading { ReadTools(reader: model.reader, model: model) } else { fileTools }
        }
    }

    @ViewBuilder private var fileTools: some View {
        if model.place.view == "person", let p = model.person { PersonMenu(model: model, person: p) }
        if model.inSpace { SpaceMenu(model: model, spaces: model.spaces) }
        if model.place.view == "vault", model.vault == "open" { Button { Task { await model.lockVault() } } label: { Label("Lock Vault", systemImage: "lock") }.help("Lock the vault") }
        Button { model.filtering.toggle() } label: { Label("Filters", systemImage: model.picks.any ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle") }
            .disabled(!model.loaded || model.chatting || model.place.view == "spaces").help("Filters (⇧⌘F)")
            .popover(isPresented: $model.filtering, arrowEdge: .bottom) { FilterView(model: model) }
        Picker("View", selection: $model.look) {
            Label("Icons", systemImage: "square.grid.2x2").tag(Look.grid)
            Label("List", systemImage: "list.bullet").tag(Look.list)
        }
        .pickerStyle(.segmented).help("Show as icons or as a list")
        Menu {
            Picker("Sort By", selection: $model.sort) {
                Text("Newest First").tag("newest")
                Text("Oldest First").tag("oldest")
                Text("Name").tag("name")
                Text("Largest First").tag("largest")
            }
            .pickerStyle(.inline)
        } label: { Label("Sort", systemImage: "arrow.up.arrow.down") }.disabled(model.chatting || model.place.view == "spaces").help("Sort")
        if model.place.view == "trash" {
            Button("Empty Trash") { model.sure = .empty }.disabled(model.overview.counts["trash"] ?? 0 == 0).help("Delete everything here for good")
        } else {
            Button { model.asking = .newFolder(model.place.folder) } label: { Label("New Folder", systemImage: "folder.badge.plus") }.disabled(!model.canAdd).help("New folder")
            Button { model.scanner.start(model.here) } label: { Label("Scan", systemImage: "doc.viewfinder") }.disabled(!model.canAdd).help("Scan a document")
            Button { model.pick() } label: { Label("Upload", systemImage: "arrow.up.doc") }.disabled(!model.loaded || model.shut || model.chatting || model.closed).help("Upload files or folders to this folder")
        }
    }
}

private struct Side: View {
    @ObservedObject var model: Model
    @Binding var leaving: Bool

    var body: some View {
        List(selection: Binding<Place?>(get: { model.place.view == "person" ? Place(view: "people") : ["duplicates", "missing"].contains(model.place.view) ? Place(view: "storage") : model.inChat ? Place(view: "chats") : model.inSpace ? Place(view: "spaces") : model.place }, set: { if let p = $0 { model.go(p) } })) {
            ForEach(Place.views.prefix(3), id: \.self) { row($0) }
            Section("Library") { ForEach(Place.views.dropFirst(3).dropLast(2), id: \.self) { row($0) } }
            Section("Sharing") { ForEach(Place.views.suffix(2), id: \.self) { row($0) } }
            if !model.overview.folders.isEmpty {
                Section("Folders") {
                    ForEach(model.overview.folders) { f in
                        Label { Text(f.name) } icon: { Image(systemName: "folder.fill").foregroundStyle(Color(hex: f.colour)) }
                            .badge(f.files).tag(Place(view: "folder", folder: f.path))
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    if !model.account.isEmpty { Text(model.account).font(.callout).lineLimit(1) }
                    if model.loaded { Text("\(size(model.overview.bytes)) · \(count(model.overview.files))").font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if model.refreshing { ProgressView().controlSize(.small) }
                Menu {
                    Button("Refresh") { Task { await model.refresh() } }
                    Button("Settings…") { model.openSettings() }
                    Button("Report a Problem…") { model.asking = .report }
                    Divider()
                    Button("Sign Out…") { leaving = true }
                } label: { Image(systemName: "ellipsis.circle") }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("Account")
            }
            .padding(12)
        }
    }

    private func row(_ p: Place) -> some View {
        Label { Text(p.title) } icon: { Image(systemName: p.symbol).foregroundStyle(model.wear.colour) }.badge(p.view == "all" ? model.overview.files : model.overview.counts[p.view] ?? 0).tag(p)
    }
}

private struct OfflineBar: View {
    @ObservedObject var model: Model
    var body: some View {
        HStack {
            Image(systemName: "wifi.slash")
            Text("You're offline. These are your files from last time.")
            Spacer()
            Button("Try Again") { Task { await model.refresh() } }.disabled(model.refreshing)
        }
        .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.5))
        Divider()
    }
}

private struct Jobs: View {
    @ObservedObject var model: Model
    var body: some View {
        let going = model.jobs.filter(\.visible)
        if !going.isEmpty {
            Divider()
            VStack(spacing: 8) {
                ForEach(going) { j in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 12) {
                                Text(j.title).lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                                Text(j.about).font(.callout.monospacedDigit()).foregroundStyle(.secondary).fixedSize()
                            }
                            ProgressView(value: j.part ?? 0)
                        }
                        Button { model.cancel(j.id) } label: { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain).foregroundStyle(.secondary).help("Cancel").accessibilityLabel("Cancel")
                    }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
        }
    }
}

private struct Content: View {
    @ObservedObject var model: Model

    var body: some View {
        if !model.loaded && !model.refreshing {
            Message(symbol: "wifi.slash", title: "Your files couldn't be loaded") { Button("Try Again") { Task { await model.refresh() } } }
        } else if model.place.view == "chats" {
            ChatsPage(model: model, chats: model.chats)
        } else if model.place.view == "spaces" {
            SpacesPage(model: model, spaces: model.spaces)
        } else if model.inSpace, model.shown?.place != model.place {
            SpaceWait(model: model, spaces: model.spaces)
        } else if model.inChat, model.shown?.place != model.place || model.shown?.words != model.words || model.chats.loading || model.chats.failed {
            ChatWait(model: model, chats: model.chats)
        } else if let s = model.shown {
            let home = s.start
            if s.map {
                PlacesPage(atlas: model.atlas, shown: s)
            } else if s.people {
                PeoplePage(model: model)
            } else if s.storage {
                if let room = model.room { StoragePage(model: model, room: room) }
            } else if s.place.view == "vault", model.vault != "open" {
                VaultDoor(model: model)
            } else if home ? model.overview.files == 0 && model.overview.folders.isEmpty : model.entries.isEmpty {
                empty(s)
            } else if home {
                Home(model: model)
            } else if model.look == .grid {
                Grid(model: model).id(s)
            } else {
                Lines(model: model, places: s.place.view != "chat" && s.place.view != "folder" || !s.words.isEmpty || s.picks.any).id(s)
            }
        } else {
            ProgressView()
        }
    }

    @ViewBuilder private func empty(_ s: Shown) -> some View {
        if s.place.view == "chat" {
            Message(symbol: s.words.isEmpty ? "bubble.left.and.bubble.right" : "magnifyingglass", title: s.words.isEmpty ? "Nothing here yet" : "Nothing found", text: s.words.isEmpty ? "There are no files of this kind in this chat." : "No file in this chat fits “\(s.words)”.")
        } else if !s.words.isEmpty || s.picks.any {
            Message(symbol: "magnifyingglass", title: model.inside?.any == true ? "No names match" : "Nothing found", text: s.picks.any || !model.understood.isEmpty ? "No file here is like that." : "No file here is called “\(s.words)”.")
        } else if s.place.view == "space" {
            Message(symbol: "person.2.circle", title: s.place.shared?.count == 1 ? "Nothing here yet" : "This folder is empty", text: model.closed ? "Files the owner adds show up here." : "Drop files here, press Upload, or choose “Add to a Space” for files you have.")
        } else if ["home", "folder"].contains(s.place.view) {
            Message(symbol: "arrow.up.doc", title: s.place.view == "home" ? "No files yet" : "This folder is empty", text: "Drop files here, or press Upload.") {
                Button("Upload…") { model.pick() }
            }
        } else if s.place.view == "vault" {
            Message(symbol: "lock", title: "Your vault is empty", text: "Files you add here are encrypted on this Mac before they're uploaded.") { Button("Upload…") { model.pick() } }
        } else if s.place.view == "offline" {
            Message(symbol: "arrow.down.circle", title: "No offline files", text: "Right-click a file and choose “Keep Offline” to use it without internet.")
        } else if s.place.view == "person" {
            Message(symbol: "person.2", title: "Nobody here", text: "This person isn't in your photos any more.")
        } else if ["duplicates", "missing"].contains(s.place.view) {
            Message(symbol: "checkmark.circle", title: s.place.view == "missing" ? "Every file is complete" : "Nothing is stored twice")
        } else if s.place.view == "trash" {
            Message(symbol: "trash", title: "The Trash is empty")
        } else {
            Message(symbol: s.place.symbol, title: "No \(s.place.title.lowercased()) yet")
        }
    }
}

struct Message<More: View>: View {
    let symbol: String, title: String
    var text: String?
    @ViewBuilder var more: () -> More

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 40)).foregroundStyle(.tertiary)
            Text(title).font(.title2)
            if let text { Text(text).foregroundStyle(.secondary) }
            more()
        }
        .padding()
    }
}
extension Message where More == EmptyView {
    init(symbol: String, title: String, text: String? = nil) {
        self.init(symbol: symbol, title: title, text: text) { EmptyView() }
    }
}

// MARK: Tiles

private let columns = [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 16, alignment: .top)]

private struct Home: View {
    @ObservedObject var model: Model
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !model.overview.folders.isEmpty {
                    Text("Folders").font(.title3.bold())
                    LazyVGrid(columns: columns, spacing: 16) {
                        ForEach(model.overview.folders) { f in
                            Button { model.go(Place(view: "folder", folder: f.path)) } label: { FolderCard(folder: f) }.buttonStyle(.plain).contextMenu { Choices(model: model, all: [.folder(f)]) }
                        }
                    }
                    .padding(.bottom, 12)
                }
                if !model.memories.isEmpty { MemoriesRow(model: model).padding(.bottom, 12) }
                if !model.overview.recent.isEmpty {
                    Text("Recent").font(.title3.bold())
                    LazyVGrid(columns: columns, spacing: 16) {
                        ForEach(model.overview.recent) { f in
                            Button { Task { await model.open(.file(f)) } } label: { Tile(file: f) }.buttonStyle(.plain).contextMenu { Choices(model: model, all: [.file(f)]) }
                        }
                    }
                }
            }
            .padding(20)
        }
    }
}

/// Like Finder: a click chooses, a double click opens, Space looks inside.
private struct Grid: View {
    @ObservedObject var model: Model
    @State private var keys: Any?
    @State private var across = 1
    @State private var cursor: Entry.ID?

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVGrid(columns: columns, spacing: 16) {
                    ForEach(model.entries) { e in
                        Group {
                            switch e {
                            case .folder(let f): FolderCard(folder: f)
                            case .file(let f): Tile(file: f)
                            }
                        }
                        .padding(6)
                        .background(model.chosen.contains(e.id) ? model.wear.colour.opacity(0.22) : .clear, in: RoundedRectangle(cornerRadius: 14))
                        .contentShape(Rectangle())
                        .onTapGesture(count: 2) { Task { await model.open(e) } }
                        .simultaneousGesture(TapGesture().onEnded { model.pick(e, NSEvent.modifierFlags) })
                        .contextMenu { Choices(model: model, all: model.chosen.contains(e.id) ? model.picked : [e]) }
                        .onAppear { if model.inChat, e.id == model.entries.last?.id { Task { await model.chats.loadMore() } } }
                        .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityAction { Task { await model.open(e) } }
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background { Color.clear.contentShape(Rectangle()).onTapGesture { model.chosen = [] } }
                .background(GeometryReader { g in
                    Color.clear.onAppear { fit(g.size.width) }.onChange(of: g.size.width) { fit($0) }
                })
            }
            .onAppear { keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { press($0, scroll) ? nil : $0 } }
            .onDisappear { if let k = keys { NSEvent.removeMonitor(k) } }
        }
    }

    private func fit(_ width: CGFloat) { across = max(1, Int((width - 28 + 16) / (150 + 16))) }

    /// Arrows, Return and Space, unless they're meant for a text field, the side list or a dialog.
    private func press(_ e: NSEvent, _ scroll: ScrollViewProxy) -> Bool {
        guard let w = e.window, w.isKeyWindow, w.attachedSheet == nil, !model.filtering, model.preview == nil, !model.film, !model.reading, model.viewing.isEmpty, e.modifierFlags.intersection([.option, .control]).isEmpty else { return false }
        let held = e.modifierFlags.intersection([.command, .shift])
        guard !(w.firstResponder is NSText), !(w.firstResponder is NSTableView), !model.entries.isEmpty else { return false }
        if held == .command, e.charactersIgnoringModifiers == "a" { model.pickAll(); return true }
        if held.isEmpty, e.keyCode == 53, !model.chosen.isEmpty { model.chosen = []; return true }
        if held.contains(.command) { return false }
        // The last one moved to: with Shift that isn't where the row started.
        let now = model.entries.firstIndex { $0.id == (model.chosen.count > 1 ? cursor : model.chosen.first) }
        let step: Int
        switch e.keyCode {
        case 123: step = -1
        case 124: step = 1
        case 125: step = across
        case 126: step = -across
        case 36, 49:
            guard let now, held.isEmpty, model.chosen.count == 1 else { return false }
            let entry = model.entries[now]
            Task { if e.keyCode == 49, case .file(let f) = entry { await model.peek(f) } else { await model.open(entry) } }
            return true
        default: return false
        }
        let to = now.map { min(max($0 + step, 0), model.entries.count - 1) } ?? 0
        cursor = model.entries[to].id
        model.pick(model.entries[to], held)
        withAnimation(.easeOut(duration: 0.15)) { scroll.scrollTo(model.entries[to].id) }
        return true
    }
}

private struct FolderCard: View {
    let folder: Folder
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Image(systemName: "folder.fill").font(.system(size: 32)).foregroundStyle(Color(hex: folder.colour)).padding(.bottom, 4)
            Text(folder.name).fontWeight(.semibold).lineLimit(1)
            Text("\(count(folder.files)) · \(size(folder.bytes))").font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
        .contentShape(Rectangle())
    }
}

private struct Tile: View {
    let file: Item
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Preview(file: file).aspectRatio(4 / 3, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 10)).padding(.bottom, 4)
            Text(file.name).lineLimit(1).truncationMode(.middle)
            HStack(spacing: 4) {
                if file.favorite { Image(systemName: "star.fill").foregroundStyle(.yellow).accessibilityLabel("Favorite") }
                if file.offline { Image(systemName: "arrow.down.circle.fill").accessibilityLabel("Kept offline").help("Kept offline") }
                Text(!file.by.isEmpty ? "\(file.by) · \(size(file.size)) · \(file.date.formatted(.dateTime.day().month().year()))" : file.copy ? "\(size(file.size)) · Extra copy" : file.complete ? "\(size(file.size)) · \(file.date.formatted(.dateTime.day().month().year()))" : "Parts are missing").lineLimit(1)
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
    }
}

// MARK: Lines

private struct Lines: View {
    @ObservedObject var model: Model
    /// Whether lines say which folder a file is in.
    let places: Bool
    @State private var keys: Any?

    var body: some View {
        Table(model.entries, selection: $model.chosen) {
            TableColumn("Name") { (e: Entry) in
                HStack(spacing: 8) {
                    switch e {
                    case .folder(let f): Image(systemName: "folder.fill").foregroundStyle(Color(hex: f.colour)).frame(width: 24, height: 24)
                    case .file(let f): Preview(file: f, small: true).frame(width: 24, height: 24).clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                    Text(e.name).lineLimit(1).truncationMode(.middle).onAppear { if model.inChat, e.id == model.entries.last?.id { Task { await model.chats.loadMore() } } }
                    if case .file(let f) = e {
                        if f.favorite { Image(systemName: "star.fill").font(.caption).foregroundStyle(.yellow).accessibilityLabel("Favorite") }
                        if f.offline { Image(systemName: "arrow.down.circle.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Kept offline").help("Kept offline") }
                        if places, !f.by.isEmpty || f.folder != "/" { Text(f.by.isEmpty ? String(f.folder.dropFirst()) : f.by).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    }
                }
            }
            TableColumn("Date") { (e: Entry) in
                if case .file(let f) = e { Text(f.date, format: .dateTime.day().month().year()).foregroundStyle(.secondary) }
            }
            .width(min: 90, ideal: 120, max: 180)
            TableColumn("Size") { (e: Entry) in
                switch e {
                case .folder(let f): Text(count(f.files)).foregroundStyle(.secondary)
                case .file(let f): Text(f.complete ? size(f.size) : "Parts missing").foregroundStyle(.secondary)
                }
            }
            .width(min: 70, ideal: 100, max: 160)
        }
        .contextMenu(forSelectionType: Entry.ID.self) { ids in
            let all = model.entries.filter { ids.contains($0.id) }
            if !all.isEmpty { Choices(model: model, all: all) }
        } primaryAction: { ids in
            if let e = find(ids) { Task { await model.open(e) } }
        }
        .onAppear {
            keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
                guard e.keyCode == 49, let w = e.window, w.isKeyWindow, !(w.firstResponder is NSText), !model.filtering, model.preview == nil, !model.film, !model.reading, model.viewing.isEmpty, model.chosen.count == 1, case .file(let f)? = find(model.chosen) else { return e }
                Task { await model.peek(f) }
                return nil
            }
        }
        .onDisappear { if let k = keys { NSEvent.removeMonitor(k) } }
    }

    private func find(_ ids: Set<Entry.ID>) -> Entry? { model.entries.first { ids.contains($0.id) } }
}

struct Choices: View {
    let model: Model
    let all: [Entry]
    var body: some View {
        if all.count == 1, !model.inTrash {
            Button("Open") { Task { await model.open(all[0]) } }
            if case .file(let f) = all[0] {
                Button("Quick Look") { Task { await model.peek(f) } }
                Divider()
                Button("Save a Copy…") { model.saveCopy(f) }
                if !f.vault { Button("Share…") { Task { await model.share(f) } } }
                if !f.vault, !f.chat, model.place != Place(view: "folder", folder: f.folder) { Button("Show in Its Folder") { model.go(Place(view: "folder", folder: f.folder)) } }
            }
            Divider()
        }
        Acts(model: model, all: all).labelStyle(.titleOnly)
    }
}

extension NSItemProvider {
    func fileURL() async -> URL? {
        await withCheckedContinuation { done in
            _ = loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) }
        }
    }
}

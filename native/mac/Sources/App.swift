import AppKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct NimbusApp: App {
    @StateObject private var model: Model

    init() {
        _model = StateObject(wrappedValue: Model(demo: ProcessInfo.processInfo.environment["NIMBUS_DEMO"] != nil))
    }

    var body: some Scene {
        Window("Nimbus", id: "main") {
            Main(model: model)
                .frame(minWidth: 480, minHeight: 360)
                .task {
                    await model.start()
                    await Shots.takeIfAsked(model)
                }
        }
        .defaultSize(width: 820, height: 560)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Upload…") { model.pick() }.keyboardShortcut("o").disabled(!model.canUpload)
                Button("Refresh") { Task { await model.refresh() } }.keyboardShortcut("r").disabled(model.step != .files || model.refreshing)
            }
        }
    }
}

extension Model {
    var canUpload: Bool { step == .files && loaded && moving == nil }
}

struct Main: View {
    @ObservedObject var model: Model

    var body: some View {
        Group {
            switch model.step {
            case .loading: ProgressView()
            case .files: Files(model: model)
            default: SignIn(model: model).id(model.step)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .alert(model.trouble?.text ?? "", isPresented: Binding(get: { model.trouble != nil }, set: { if !$0 { model.trouble = nil } }), presenting: model.trouble) { t in
            Button("OK") {}.keyboardShortcut(.defaultAction)
            Button("Copy Details") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString("\(t.text)\n\(t.details)", forType: .string)
            }
        }
    }
}

struct SignIn: View {
    @ObservedObject var model: Model
    @State private var value = ""
    @FocusState private var focused: Bool

    private var words: (title: String, about: String, field: String) {
        switch model.step {
        case .code: return ("Enter the code", "Telegram sent a code to your Telegram app.", "Code")
        case .password: return ("Enter your password", "Your account has two-step verification." + (model.hint.map { " Hint: \($0)" } ?? ""), "Telegram password")
        default: return ("Sign in to Nimbus", "Use the phone number of your Telegram account.", "+1 555 0100")
        }
    }

    var body: some View {
        VStack(spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 72, height: 72).accessibilityHidden(true)
            Text(words.title).font(.title2.bold())
            Text(words.about).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Group {
                if model.step == .password { SecureField(words.field, text: $value) } else { TextField(words.field, text: $value) }
            }
            .textFieldStyle(.roundedBorder).controlSize(.large).focused($focused).onSubmit(send)
            HStack {
                if model.step != .phone { Button("Use Another Number") { model.step = .phone } }
                Button(model.step == .phone ? "Next" : "Sign In", action: send).keyboardShortcut(.defaultAction).disabled(value.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .controlSize(.large)
            ProgressView().controlSize(.small).opacity(model.busy ? 1 : 0)
        }
        .disabled(model.busy)
        .frame(width: 320)
        .padding()
        .onAppear { focused = true }
    }

    private func send() {
        guard !value.trimmingCharacters(in: .whitespaces).isEmpty, !model.busy else { return }
        Task { await model.submit(value) }
    }
}

struct Files: View {
    @ObservedObject var model: Model
    @State private var chosen: Entry.ID?
    @State private var leaving = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                table
                if model.loaded && model.entries.isEmpty { Text("This folder is empty.").foregroundStyle(.secondary) }
                if !model.loaded {
                    if model.refreshing { ProgressView() } else {
                        VStack(spacing: 12) {
                            Text("Your files couldn't be loaded.").foregroundStyle(.secondary)
                            Button("Try Again") { Task { await model.refresh() } }
                        }
                    }
                }
            }
            if let m = model.moving {
                Divider()
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(m.title).lineLimit(1).truncationMode(.middle)
                        ProgressView(value: m.part ?? 0)
                    }
                    Button("Cancel") { Task { await model.cancel() } }
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
            }
        }
        .navigationTitle(model.parent == nil ? "My Files" : (model.folder as NSString).lastPathComponent)
        .toolbar {
            ToolbarItem(placement: .navigation) {
                Button { if let p = model.parent { Task { await model.go(p) } } } label: { Label("Back", systemImage: "chevron.left") }.disabled(model.parent == nil).help("Back")
            }
            ToolbarItemGroup {
                Button { Task { await model.refresh() } } label: { Label("Refresh", systemImage: "arrow.clockwise") }.disabled(model.refreshing).help("Refresh")
                Button { model.pick() } label: { Label("Upload", systemImage: "square.and.arrow.up") }.disabled(!model.canUpload).help("Upload files to this folder")
                Menu { Button("Sign Out…") { leaving = true } } label: { Label("Account", systemImage: "person.crop.circle") }.help("Account")
            }
        }
        .onDrop(of: [.fileURL], isTargeted: nil) { items in
            guard model.canUpload else { return false }
            Task { @MainActor in
                var urls: [URL] = []
                for i in items { if let u = await i.fileURL() { urls.append(u) } }
                await model.upload(urls)
            }
            return true
        }
        .confirmationDialog("Sign out of this Mac?", isPresented: $leaving) {
            Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
        } message: { Text("Your files stay in Telegram.") }
    }

    private var table: some View {
        Table(model.entries, selection: $chosen) {
            TableColumn("Name") { (e: Entry) in
                switch e {
                case .folder(let f): Label { Text(f.name) } icon: { Image(systemName: "folder.fill").foregroundStyle(.blue) }
                case .file(let f): Label { Text(f.name) } icon: { Image(nsImage: icon(f.name)) }
                }
            }
            TableColumn("Date") { (e: Entry) in
                if case .file(let f) = e { Text(f.date, format: .dateTime.day().month().year()).foregroundStyle(.secondary) }
            }
            .width(min: 90, ideal: 120, max: 180)
            TableColumn("Size") { (e: Entry) in
                switch e {
                case .folder(let f): Text(f.files == 1 ? "1 file" : "\(f.files) files").foregroundStyle(.secondary)
                case .file(let f): Text(f.complete ? ByteCountFormatter.string(fromByteCount: f.size, countStyle: .file) : "Parts missing").foregroundStyle(.secondary)
                }
            }
            .width(min: 70, ideal: 100, max: 160)
        }
        .contextMenu(forSelectionType: Entry.ID.self) { ids in
            Button("Open") { open(ids) }
        } primaryAction: { open($0) }
    }

    private func open(_ ids: Set<Entry.ID>) {
        guard let e = model.entries.first(where: { ids.contains($0.id) }) else { return }
        Task { await model.open(e) }
    }

    /// The system's own icon for this kind of file.
    private func icon(_ name: String) -> NSImage {
        let image = NSWorkspace.shared.icon(for: UTType(filenameExtension: (name as NSString).pathExtension) ?? .data)
        image.size = NSSize(width: 16, height: 16)
        return image
    }
}

extension NSItemProvider {
    func fileURL() async -> URL? {
        await withCheckedContinuation { done in
            _ = loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) }
        }
    }
}

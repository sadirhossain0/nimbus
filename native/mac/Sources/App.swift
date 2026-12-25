import AppKit
import SwiftUI

/// The chosen theme, before the first window is drawn.
@MainActor
final class Starting: NSObject, NSApplicationDelegate {
    static var appearance: NSAppearance?
    func applicationWillFinishLaunching(_ notification: Notification) { NSApp.appearance = Self.appearance; Logo.follow() }
    func applicationDidFinishLaunching(_ notification: Notification) {
        // Started by the Mac at login: only the icon in the menu bar.
        let e = NSAppleEventManager.shared().currentAppleEvent
        guard Desk.shared.keeps, e?.eventID == kAEOpenApplication, e?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem else { return }
        DispatchQueue.main.async { DispatchQueue.main.async { Desk.shared.hide() } }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !Desk.shared.keeps }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if Desk.shared.keeps, !hasVisibleWindows { Desk.shared.open(); return false }
        return true
    }
}

@main
struct NimbusApp: App {
    @NSApplicationDelegateAdaptor(Starting.self) private var starting
    @StateObject private var model: Model
    private let keys = BackKeys()

    init() {
        let model = Model(demo: ProcessInfo.processInfo.environment["NIMBUS_DEMO"] != nil)
        Starting.appearance = model.wear.appearance
        Desk.shared.begin(model)
        _model = StateObject(wrappedValue: model)
    }

    var body: some Scene {
        Window("Nimbus", id: "main") {
            Main(model: model)
                .frame(minWidth: 640, minHeight: 420)
                .tint(model.wear.colour)
                .modifier(LogoInDialogs())
                .background(Grip())
                .task {
                    // A photo, a film and what's asked have their own ways out.
                    keys.start(may: { model.canGoBack && model.viewing.isEmpty && !model.film && !model.scanning && model.asking == nil && model.preview == nil }) { model.back() }
                    await model.start()
                    await Shots.takeIfAsked(model)
                }
        }
        .defaultSize(width: 1080, height: 720)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Check for Updates…") { Task { await model.checkForNewer() } }.disabled(!model.ready || model.asking != nil)
            }
            CommandGroup(replacing: .help) {
                Button("What's New in Nimbus") { Task { await model.whatsNew() } }.disabled(!model.ready || model.asking != nil)
                Button("Report a Problem…") { model.asking = .report }.disabled(!model.ready || model.asking != nil)
            }
            CommandGroup(replacing: .newItem) {
                Button("New Folder") { model.asking = .newFolder(model.place.folder) }.keyboardShortcut("n", modifiers: [.command, .shift]).disabled(!model.canAdd)
                Button("Upload…") { model.pick() }.keyboardShortcut("o").disabled(!model.loaded || model.inTrash || model.shut || model.chatting || model.closed)
                Button("Scan a Document…") { model.scanner.start(model.here) }.disabled(!model.canAdd || model.scanning)
                Button("Get Info") { if let f = model.pickedFiles.first { Task { await model.details(f) } } }.keyboardShortcut("i").disabled(model.picked.count != 1 || model.pickedFiles.count != 1 || model.pickedFiles[0].chat)
                Button("Refresh") { Task { await model.refresh() } }.keyboardShortcut("r").disabled(!model.ready || model.refreshing)
            }
            CommandGroup(after: .pasteboard) {
                Divider()
                Button("Rename…") { model.rename(model.picked) }.disabled(!model.canRename)
                Button(model.place.view == "vault" ? "Delete for Good…" : model.inSpace ? "Delete…" : "Move to Trash") { let all = model.picked; Task { await model.trash(all) } }.keyboardShortcut(.delete).disabled(!model.canTrash)
                Divider()
                Button("Find") { model.find() }.keyboardShortcut("f").disabled(!model.ready)
                Button("Filters…") { model.filtering = true }.keyboardShortcut("f", modifiers: [.command, .shift]).disabled(!model.loaded || model.chatting || model.place.view == "spaces")
            }
            CommandGroup(before: .toolbar) {
                Button("As Icons") { model.look = .grid }.keyboardShortcut("1").disabled(!model.ready)
                Button("As List") { model.look = .list }.keyboardShortcut("2").disabled(!model.ready)
                Divider()
            }
            CommandMenu("Go") {
                Button("Back") { model.back() }.keyboardShortcut("[").disabled(!model.canGoBack)
                Button("Enclosing Folder") { model.up() }.keyboardShortcut(.upArrow).disabled(!model.ready || model.place.view != "folder" && !model.inSpace)
                Divider()
                ForEach(Place.views, id: \.view) { p in Button(p.title) { model.go(p) }.disabled(!model.ready) }
            }
        }
        Settings { SettingsView(model: model).modifier(LogoInDialogs()) }
    }
}

struct Main: View {
    @ObservedObject var model: Model
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            switch model.step {
            case .files: Files(model: model).transition(.arrives(still))
            case .lock: LockPage(model: model).transition(.arrives(still))
            default: SignIn(model: model).transition(.arrives(still))
            }
        }
        .animation(.settles, value: model.step == .files || model.step == .lock)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // Hidden, minimised, covered, or behind the Mac's own lock.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeOcclusionStateNotification)) { _ in model.away(!NSApp.occlusionState.contains(.visible)) }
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
    /// What it shows: while this page goes, it stays as it was.
    @State private var step = Model.Step.loading
    @State private var late = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    private var words: (title: String, about: String, field: String) {
        switch step {
        case .qr: return ("Sign in with your phone", "In Telegram on your phone, open Settings, Devices, Link Desktop Device, and point it at this code.", "")
        case .code: return ("Enter the code", "Telegram sent a code to your Telegram app.", "Code")
        case .password: return ("Enter your password", "Your account has two-step verification." + (model.hint.map { " Hint: \($0)" } ?? ""), "Telegram password")
        default: return ("Sign in to Nimbus", "Use the phone number of your Telegram account.", "+1 555 0100")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            LogoView().frame(width: 80, height: 80)
                // Only when it takes long, and over the page, so nothing makes room for it.
                .overlay(alignment: .bottom) { if step == .loading { ProgressView().controlSize(.small).offset(y: 34).opacity(late ? 0.7 : 0).animation(.easeOut(duration: 0.4), value: late) } }
            if step != .loading {
                VStack(spacing: 14) {
                    VStack(spacing: 14) {
                        Text(words.title).font(.title2.bold())
                        Text(words.about).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    }
                    .id(step).transition(.turns)
                    if step == .qr { Dots(rows: model.dots).transition(.turns) } else { typing.transition(.turns) }
                    Button(step == .qr ? "Use a Phone Number" : step == .phone ? "Use a QR Code" : "Use Another Number") {
                        if step == .phone { model.useQR() } else if step == .qr { model.usePhone() } else { model.step = .phone }
                    }
                    .controlSize(.large).disabled(model.busy)
                }
                .padding(.top, 14)
                .transition(still ? .turns : .opacity.animation(.easeOut(duration: 0.3).delay(0.09)).combined(with: .offset(y: 26)))
            }
        }
        .frame(width: 320)
        .padding()
        .onAppear { follow(model.step) }
        .onChange(of: model.step) { now in withAnimation(still ? .easeOut(duration: 0.2) : .settles) { follow(now) } }
        .task(id: step) {
            late = false
            if step == .loading { try? await Task.sleep(nanoseconds: 1_200_000_000); late = !Task.isCancelled }
        }
    }

    private func follow(_ now: Model.Step) {
        guard now != .files, now != .lock else { return }
        if now != step { value = "" }
        step = now
        // The field is there first.
        Task { @MainActor in focused = true }
    }

    private var typing: some View {
        VStack(spacing: 14) {
            Group {
                if step == .password { SecureField(words.field, text: $value) } else { TextField(words.field, text: $value) }
            }
            .textFieldStyle(.roundedBorder).controlSize(.large).focused($focused).onSubmit(send).disabled(model.busy)
            SendButton(words: step == .phone ? "Next" : "Sign In", busy: model.busy, able: !value.trimmingCharacters(in: .whitespaces).isEmpty, go: send)
        }
    }

    private func send() {
        guard !value.trimmingCharacters(in: .whitespaces).isEmpty, !model.busy else { return }
        Task { await model.submit(value) }
    }
}

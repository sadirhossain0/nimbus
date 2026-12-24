import AppKit
import ServiceManagement
import SwiftUI
import UserNotifications

/// What Nimbus does besides its window: an icon in the menu bar that keeps it running with the window closed, and starting when someone logs in.
@MainActor
final class Desk: NSObject, ObservableObject, NSWindowDelegate, NSMenuDelegate {
    static let shared = Desk()
    @Published private(set) var keeps = false
    @Published private(set) var atLogin = false
    weak var model: Model?
    private var item: NSStatusItem?
    private weak var window: NSWindow?
    /// SwiftUI's own: it still hears everything this doesn't answer.
    nonisolated(unsafe) private weak var first: NSWindowDelegate?

    func begin(_ model: Model) {
        self.model = model
        keep(Engine.now("settings", [:])["keepRunning"] as? Bool ?? false)
        atLogin = SMAppService.mainApp.status == .enabled
    }
    func mind(_ w: NSWindow) {
        guard window !== w else { return }
        window = w
        first = w.delegate
        w.delegate = self
    }
    nonisolated override func responds(to s: Selector!) -> Bool { super.responds(to: s) || first?.responds(to: s) == true }
    nonisolated override func forwardingTarget(for s: Selector!) -> Any? { first }

    func windowShouldClose(_ w: NSWindow) -> Bool {
        guard keeps else { return first?.windowShouldClose?(w) ?? true }
        // A full-screen window has to leave that first, or a black screen stays.
        if w.styleMask.contains(.fullScreen) {
            leaving = true
            w.toggleFullScreen(nil)
        } else { hide() }
        return false
    }
    private var leaving = false
    func windowDidExitFullScreen(_ n: Notification) {
        first?.windowDidExitFullScreen?(n)
        if leaving { hide() }
        leaving = false
    }
    func hide() {
        model?.hush()
        model?.away(true)
        window?.orderOut(nil)
    }
    @objc func open() {
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        model?.away(false)
    }

    func keep(_ on: Bool) {
        keeps = on
        if on, item == nil {
            let i = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            i.button?.image = NSImage(systemSymbolName: "cloud.fill", accessibilityDescription: "Nimbus")
            let menu = NSMenu()
            menu.delegate = self
            menu.autoenablesItems = false
            i.menu = menu
            item = i
        } else if !on, let i = item {
            NSStatusBar.system.removeStatusItem(i)
            item = nil
        }
    }
    /// The first line says how the backups are doing, at the moment it's opened.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let a = Engine.now("line", [:])
        var line = a["words"] as? String ?? ""
        if let at = a["at"] as? NSNumber { line += " " + Date(timeIntervalSince1970: at.doubleValue / 1000).formatted(date: .abbreviated, time: .shortened) }
        if !line.isEmpty {
            menu.addItem(withTitle: line, action: nil, keyEquivalent: "").isEnabled = false
            menu.addItem(.separator())
        }
        menu.addItem(withTitle: "Open Nimbus", action: #selector(open), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Nimbus", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "").target = NSApp
    }

    func set(keep on: Bool) {
        model?.set("keepRunning", on)
        keep(on)
        if !on, atLogin { set(login: false) }
    }
    func set(login on: Bool) {
        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { model?.trouble = .init(text: "The Mac didn't allow that. You can change it in System Settings, General, Login Items.", details: error.localizedDescription) }
        atLogin = SMAppService.mainApp.status == .enabled
    }
}

/// Finds the window it's in.
struct Grip: NSViewRepresentable {
    final class Finder: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            // SwiftUI sets the window up right after this.
            DispatchQueue.main.async { [weak self] in if let w = self?.window { Desk.shared.mind(w) } }
        }
    }
    func makeNSView(context: Context) -> NSView { Finder() }
    func updateNSView(_ v: NSView, context: Context) {}
}

/// Two lines in the general settings.
struct RunningSettings: View {
    @ObservedObject private var desk = Desk.shared

    var body: some View {
        Section("Running in the background") {
            Toggle(isOn: Binding(get: { desk.keeps }, set: { desk.set(keep: $0) })) {
                Text("Keep running when the window is closed")
                Text("Folder backup, uploads and the drive carry on. Open or quit Nimbus from its icon in the menu bar.").font(.caption).foregroundStyle(.secondary)
            }
            Toggle(isOn: Binding(get: { desk.atLogin }, set: { desk.set(login: $0) })) {
                Text("Start when I log in")
                Text(desk.keeps ? "Starts without a window" : "Turn on “Keep running” first").font(.caption).foregroundStyle(.secondary)
            }
            .disabled(!desk.keeps)
        }
    }
}

/// The files as a drive in the Finder and other apps.
struct DriveSettings: View {
    @ObservedObject var model: Model
    @State private var on = false
    @State private var url = ""
    @State private var wrong: String?
    @State private var copied = false
    @State private var renewing = false

    var body: some View {
        Form {
            Section {
                Toggle(isOn: Binding(get: { on }, set: { to in on = to; set(["on": to]) })) {
                    Text("Open Nimbus as a drive")
                    Text("Your folders show up in the Finder, and other apps can open files straight from Nimbus.").font(.caption).foregroundStyle(.secondary)
                }
                if let w = wrong { Label(w, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
            }
            if !url.isEmpty {
                Section {
                    LabeledContent("Address") { Text(url).textSelection(.enabled).lineLimit(1).truncationMode(.middle) }
                    HStack {
                        // The Finder asks how to connect: as a guest.
                        Button("Open in Finder") { if let u = URL(string: url) { NSWorkspace.shared.open([u], withApplicationAt: URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app"), configuration: NSWorkspace.OpenConfiguration()) } }
                        Button(copied ? "Copied" : "Copy") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(url, forType: .string)
                            copied = true
                        }
                        Spacer()
                        Button("New Address…") { renewing = true }
                    }
                } footer: {
                    Text("If that doesn't open it: in the Finder choose Go, Connect to Server (⌘K), paste the address and choose Connect. If it asks, connect as Guest.\n\nIt's only for reading: open and copy files from it, and add or change files in Nimbus. It works while Nimbus is running, only on this Mac. Trash, earlier versions and your vault aren't in it, and it's closed while Nimbus is locked.").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .disabled(!model.ready)
        .task { if let a = try? await Engine.object("drive") { show(a) } }
        .confirmationDialog("New drive address?", isPresented: $renewing) {
            Button("New Address", role: .destructive) { set(["on": true, "renew": true]) }
        } message: { Text("The current address stops working. Drives you added with it need the new one.") }
    }
    private func show(_ a: [String: Any]) {
        (on, url, wrong, copied) = (a["on"] as? Bool ?? false, a["url"] as? String ?? "", a["error"] as? String, false)
    }
    private func set(_ fields: [String: Any]) {
        Task { await model.guarded { show(try await Engine.object("driveSet", fields)) } }
    }
}

/// What Nimbus says outside its own window.
enum Notices {
    @MainActor private static var asked = false

    /// macOS remembers the answer and doesn't ask again.
    @MainActor static func ask(_ demo: Bool) {
        guard !asked, !demo else { return }
        asked = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }
    /// Only when another app is in front.
    @MainActor static func say(_ words: String) {
        guard !NSApp.isActive else { return }
        let c = UNMutableNotificationContent()
        (c.title, c.body) = ("Nimbus", words)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "finished", content: c, trigger: nil), withCompletionHandler: nil)
    }
}

import AppKit
import LocalAuthentication
import SwiftUI

func digits(_ t: String) -> Bool { (4...8).contains(t.count) && t.allSatisfy { ("0"..."9").contains($0) } }
private func longEnough(_ t: [String]) -> Bool { t[0].count >= 8 && t[0] == t[1] }

/// A Mac dialog with password fields, over whichever window is in front.
@MainActor
final class Secret: NSObject, NSTextFieldDelegate {
    /// The one that's open. The walk through the app types into it.
    static private(set) var now: Secret?
    private let alert = Logo.alert(), fits: ([String]) -> Bool, fields: [NSSecureTextField]
    private var words: [String] { fields.map(\.stringValue) }

    private init(_ title: String, _ about: String, _ names: [String], _ yes: String, _ fits: @escaping ([String]) -> Bool) {
        self.fits = fits
        fields = names.map { n in
            let f = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 230, height: 24))
            f.placeholderString = n
            f.setAccessibilityLabel(n)
            return f
        }
        super.init()
        (alert.messageText, alert.informativeText) = (title, about)
        alert.addButton(withTitle: yes).isEnabled = false
        alert.addButton(withTitle: "Cancel")
        // From the top down; the box is measured from the bottom.
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 230, height: CGFloat(fields.count) * 32 - 8))
        for (i, f) in fields.enumerated() {
            f.setFrameOrigin(NSPoint(x: 0, y: CGFloat(fields.count - 1 - i) * 32))
            f.delegate = self
            f.nextKeyView = fields[(i + 1) % fields.count]
            box.addSubview(f)
        }
        alert.accessoryView = box
        alert.window.initialFirstResponder = fields.first
    }

    nonisolated func controlTextDidChange(_ n: Notification) { MainActor.assumeIsolated { check() } }
    private func check() { alert.buttons[0].isEnabled = fits(words) }
    func fill(_ words: [String]) {
        for (f, w) in zip(fields, words) { f.stringValue = w }
        check()
    }
    func done(_ yes: Bool) { alert.window.sheetParent?.endSheet(alert.window, returnCode: yes ? .alertFirstButtonReturn : .alertSecondButtonReturn) }

    /// What was typed, or nil.
    static func ask(_ title: String, _ about: String, _ names: [String], _ yes: String, _ fits: @escaping ([String]) -> Bool) async -> [String]? {
        // Not over a window that's just closing.
        for _ in 0..<20 where NSApp.keyWindow?.sheetParent != nil { try? await Task.sleep(nanoseconds: 50_000_000) }
        let front = NSApp.keyWindow.flatMap { $0.styleMask.contains(.titled) ? $0 : nil }
        guard let window = front?.sheetParent ?? front ?? Model.window ?? NSApp.windows.first(where: { $0.isVisible && $0.styleMask.contains(.titled) }) else { return nil }
        let s = Secret(title, about, names, yes, fits)
        now = s
        defer { if now === s { now = nil } }
        return await s.alert.beginSheetModal(for: window) == .alertFirstButtonReturn ? s.words : nil
    }
}

/// The finger on a Mac that has a reader for it.
enum Touch {
    static var there: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) }
    static func ask(_ why: String) async -> Bool {
        let c = LAContext()
        c.localizedFallbackTitle = "Use PIN"
        return (try? await c.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: why.prefix(1).lowercased() + why.dropFirst())) ?? false
    }
}

extension Model {
    /// At the vault's closed door.
    var shut: Bool { place.view == "vault" && vault != "open" }

    // MARK: The vault

    func openVault(_ with: [String: Any]) async {
        guard !unlocking else { return }
        (unlocking, wrong) = (true, nil)
        var forgot = false
        await guarded {
            do {
                try await Engine.ask("vaultOpen", with)
                forgot = with["code"] != nil
            } catch let p as Engine.Problem where p.code == "VAULT_WRONG" {
                self.wrong = with["code"] != nil ? "That recovery key doesn't open this vault." : "Wrong password"
            }
        }
        unlocking = false
        await show()
        await lookForUnfinished()
        if forgot { await newVaultPassword(forgot: true) }
    }
    func openWithKey() async {
        guard let t = await Secret.ask("Use your recovery key", "The key you saved when you set up the vault.", ["Recovery key"], "Open Vault", { !$0[0].trimmingCharacters(in: .whitespaces).isEmpty }) else { return }
        await openVault(["code": t[0].trimmingCharacters(in: .whitespaces)])
    }
    func makeVault() async {
        guard !unlocking, let t = await Secret.ask("Choose a vault password", "At least 8 characters. Use something you don't use anywhere else.", ["Password", "Password again"], "Set Up Vault", longEnough) else { return }
        unlocking = true
        await job("Setting up your vault") { op in
            // The recovery key is shown this one time.
            self.asking = .recovery(try await Engine.object("vaultCreate", ["password": t[0], "op": op])["code"] as? String ?? "")
        }
        unlocking = false
        await show()
    }
    func newVaultPassword(forgot: Bool = false) async {
        let about = forgot ? "You opened the vault with the recovery key. The recovery key stays the same." : "Files stay as they are; only the password that opens the vault changes."
        guard let t = await Secret.ask(forgot ? "Choose a new vault password" : "Change vault password", about, ["New password", "New password again"], "Save", longEnough) else { return }
        if await guarded({ try await Engine.ask("vaultPassword", ["password": t[0]]) }) { say(Said(words: "Vault password changed")) }
    }

    /// Nothing from the vault stays on screen, or on this Mac.
    func lockVault() async {
        guard vault == "open" else { return }
        (vault, vaultLeft, wrong) = ("locked", [], nil)
        if place.view == "vault" {
            (chosen, sure, preview, filtering) = ([], nil, nil, false)
            // The recovery key is shown once: saving it somewhere can well take longer than a minute.
            if case .recovery? = asking {} else { asking = nil }
            query = ""
        }
        if case .details(let d)? = asking, d.file.vault { asking = nil }
        if editing?.vault == true { editing = nil }
        if viewing.contains(where: \.vault) { viewing = [] }
        if films.now?.vault == true { films.close() }
        if music.now?.vault == true { music.stop() }
        if reader.levels.contains(where: { $0.file?.vault == true }) { reader.close() }
        Pictures.forget()
        await guarded { try await Engine.ask("vaultLock") }
        await show()
    }
    /// Out of sight for a minute, and the vault is locked. A sleeping Mac doesn't count, so it's also looked at on coming back.
    func away(_ on: Bool) {
        guard on != (left != nil) else { return }
        leaving?.cancel()
        if on {
            left = Date()
            leaving = Task {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                if !Task.isCancelled { await lockVault() }
            }
        } else {
            let long = -(left?.timeIntervalSinceNow ?? 0) > 60
            left = nil
            if long { Task { await lockVault() } }
        }
    }
    func forgetPrivate() async {
        await guarded { try await Engine.ask("vaultDropUnfinished") }
        await lookForUnfinished()
    }

    // MARK: The PIN

    /// Nil when it's right, else what to say.
    func checkPin(_ pin: String) async -> String? {
        do { try await Engine.ask("pinCheck", ["pin": pin]); return nil } catch { return (error as? Engine.Problem)?.text ?? "Wrong PIN" }
    }
    /// At once, or after the PIN for whoever wants to be asked. `always`: also when they don't.
    func allowed(_ why: String, always: Bool = false) async -> Bool {
        guard wear.pin, always || wear.protect else { return true }
        if wear.biometric, Touch.there, await Touch.ask(why) { return true }
        var about = why
        while let t = await Secret.ask("Enter your PIN", about, ["PIN"], "OK", { $0[0].count >= 4 }) {
            guard let wrong = await checkPin(t[0]) else { return true }
            about = "\(why)\n\(wrong)"
        }
        return false
    }
    func changePin() async {
        let had = wear.pin
        let n = had ? 3 : 2
        guard let t = await Secret.ask(had ? "Change your PIN" : "Choose a PIN", "4 to 8 digits", had ? ["The PIN now", "New PIN", "New PIN again"] : ["PIN", "PIN again"], "Save", { digits($0[n - 1]) && $0[n - 1] == $0[n - 2] }) else { return }
        await setPin(had ? t[0] : nil, t[n - 1], "PIN set")
    }
    func removePin() async {
        guard let t = await Secret.ask("Remove your PIN?", "Nimbus won't ask for it any more, anywhere.", ["The PIN now"], "Remove", { !$0[0].isEmpty }) else { return }
        await setPin(t[0], nil, "PIN removed")
    }
    private func setPin(_ now: String?, _ new: String?, _ words: String) async {
        var fields: [String: Any] = [:]
        fields["pin"] = now
        fields["new"] = new
        if await guarded({
            try await Engine.ask("pinSet", fields)
            self.wear = Wear(try await Engine.object("settings"))
        }) { say(Said(words: words)) }
    }
}

/// In place of the files while the vault isn't open.
struct VaultDoor: View {
    @ObservedObject var model: Model
    @State private var password = ""
    @FocusState private var focused: Bool

    var body: some View {
        let new = model.vault == "none"
        VStack(spacing: 12) {
            Image(systemName: "lock.fill").font(.system(size: 38)).foregroundStyle(model.wear.colour)
            Text(new ? "Your private vault" : "Vault is locked").font(.title2.bold())
            Text(new ? "A locked space for files only you can open." : "Enter your vault password to see your private files.").foregroundStyle(.secondary).multilineTextAlignment(.center)
            if new {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(["Encrypted on this Mac before anything is uploaded", "Not even Telegram can see the names or what's inside", "Opens with a password only you know", "Without the password or the recovery key, nobody can open it"], id: \.self) { t in
                        Label { Text(t) } icon: { Image(systemName: "checkmark").foregroundStyle(model.wear.colour) }
                    }
                }
                .padding(.vertical, 6)
                Button("Set Up Vault…") { Task { await model.makeVault() } }.buttonStyle(.borderedProminent).controlSize(.large)
            } else {
                SecureField("Vault password", text: $password).textFieldStyle(.roundedBorder).controlSize(.large).focused($focused).frame(width: 260).onSubmit(open)
                if let wrong = model.wrong { Text(wrong).font(.callout).foregroundStyle(.red) }
                Button("Unlock", action: open).buttonStyle(.borderedProminent).controlSize(.large).disabled(password.isEmpty)
                Button("Forgot password? Use recovery key") { Task { await model.openWithKey() } }.buttonStyle(.link)
            }
            ProgressView().controlSize(.small).opacity(model.unlocking ? 1 : 0)
        }
        .disabled(model.unlocking).padding()
        .onAppear { focused = true }
    }
    private func open() { if !password.isEmpty { Task { await model.openVault(["password": password]) } } }
}

/// It's shown this one time, so it doesn't close by accident.
struct RecoverySheet: View {
    let code: String, close: () -> Void
    @State private var saved = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Save your recovery key").font(.headline)
            Text("If you forget the password, this key is the only other way in. Nimbus can't show it again.").fixedSize(horizontal: false, vertical: true)
            Text(code).font(.body.monospaced()).textSelection(.enabled).multilineTextAlignment(.center)
                .padding(12).frame(maxWidth: .infinity).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
            Toggle("I saved my recovery key somewhere safe", isOn: $saved)
            HStack {
                Button(copied ? "Copied" : "Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copied = true
                }
                Spacer()
                Button("Done", action: close).keyboardShortcut(.defaultAction).disabled(!saved)
            }
        }
    }
}

/// In front of the files until the PIN is right.
struct LockPage: View {
    @ObservedObject var model: Model
    @State private var pin = ""
    @State private var wrong: String?
    @State private var leaving = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "lock.fill").font(.system(size: 34)).foregroundStyle(model.wear.colour)
            Text("Nimbus is locked").font(.title2.bold())
            SecureField("PIN", text: $pin).textFieldStyle(.roundedBorder).controlSize(.large).focused($focused).frame(width: 180).onSubmit(open)
            if let wrong { Text(wrong).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center) }
            HStack {
                if model.wear.biometric, Touch.there { Button("Use Touch ID", action: touch) }
                Button("Unlock", action: open).keyboardShortcut(.defaultAction).disabled(pin.count < 4)
            }
            .controlSize(.large)
            Button("Forgot your PIN? Sign out") { leaving = true }.buttonStyle(.link)
        }
        .padding()
        .onAppear {
            focused = true
            if model.wear.biometric, Touch.there { touch() }
        }
        .confirmationDialog("Sign out of this Mac?", isPresented: $leaving) {
            Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
        } message: { Text("Your files stay in Telegram.") }
    }
    private func touch() {
        Task {
            guard await Touch.ask("Open Nimbus") else { return }
            _ = try? await Engine.ask("unlocked")
            model.unlocked()
        }
    }
    private func open() {
        let typed = pin
        guard typed.count >= 4 else { return }
        pin = ""
        Task {
            wrong = await model.checkPin(typed)
            if wrong == nil { model.unlocked() }
        }
    }
}

/// The part of the settings about the PIN and the vault.
struct Protection: View {
    @ObservedObject var model: Model

    var body: some View {
        let w = model.wear
        Form {
            Section {
                LabeledContent {
                    if w.pin { Button("Remove…") { Task { await model.removePin() } } }
                    Button(w.pin ? "Change…" : "Set a PIN…") { Task { await model.changePin() } }
                } label: {
                    Text("PIN")
                    Text(w.pin ? "Set" : "None").font(.caption).foregroundStyle(.secondary)
                }
                Toggle("Ask for the PIN when Nimbus opens", isOn: bind(w.lockOnOpen, "lockOnOpen")).disabled(!w.pin)
                Toggle(isOn: bind(w.protect, "protect")) {
                    Text("Ask for the PIN before changes")
                    Text("Deleting, renaming and signing out").font(.caption).foregroundStyle(.secondary)
                }
                .disabled(!w.pin)
                if Touch.there { Toggle("Use Touch ID instead", isOn: bind(w.biometric, "biometric")).disabled(!w.pin) }
            } footer: { Text("The PIN protects this app on this Mac. Your files are still visible in Telegram itself.").font(.caption).foregroundStyle(.secondary) }
            Section {
                Toggle("Ask before moving to the Trash", isOn: Binding(get: { w.confirmDelete }, set: { model.set("confirmDelete", $0) }))
            }
            if model.vault == "open" {
                Section {
                    LabeledContent {
                        Button("Change Password…") { Task { await model.newVaultPassword() } }
                    } label: {
                        Text("Private vault")
                        Text("Open. It locks a minute after you leave Nimbus.").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .formStyle(.grouped)
    }

    /// Whoever sits at the Mac could turn these off otherwise.
    private func bind(_ on: Bool, _ name: String) -> Binding<Bool> {
        Binding(get: { on }, set: { new in Task { if await model.allowed("Change protection", always: true) { model.set(name, new) } } })
    }
}

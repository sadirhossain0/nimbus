import AppKit
import SwiftUI

/// The logo, light or dark like the app. From macOS 26 on the Mac does it itself, unless someone chose the other look in Nimbus.
@MainActor
enum Logo {
    private static var watching: NSKeyValueObservation?
    static func picture(dark: Bool) -> NSImage? { NSImage(named: dark ? "logo-dark" : "logo-light") }
    static func follow() {
        watching = NSApp.observe(\.effectiveAppearance, options: [.initial]) { _, _ in DispatchQueue.main.async { wear() } }
    }
    /// For what's asked: the Mac puts the icon there that Nimbus was built with, whatever's in the Dock. Nothing: the Mac's own choice.
    static func forDialogs(dark: Bool) -> NSImage? {
        if #available(macOS 26, *), NSApp.appearance == nil { return nil }
        return picture(dark: dark)
    }
    static func alert() -> NSAlert {
        let a = NSAlert()
        a.icon = forDialogs(dark: dark)
        return a
    }
    private static var dark: Bool { NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }
    private static func wear() {
        if #available(macOS 26, *), NSApp.appearance == nil {
            NSApp.applicationIconImage = nil
        } else {
            NSApp.applicationIconImage = picture(dark: dark)
        }
    }
}
struct LogoView: View {
    @Environment(\.colorScheme) private var look
    var body: some View { Image(nsImage: Logo.picture(dark: look == .dark) ?? NSApp.applicationIconImage).resizable().accessibilityHidden(true) }
}
/// The same for what SwiftUI asks inside a view.
struct LogoInDialogs: ViewModifier {
    @Environment(\.colorScheme) private var look
    func body(content: Content) -> some View { content.dialogIcon(Logo.forDialogs(dark: look == .dark).map { Image(nsImage: $0) }) }
}

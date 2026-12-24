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
    private static func wear() {
        if #available(macOS 26, *), NSApp.appearance == nil {
            NSApp.applicationIconImage = nil
        } else {
            NSApp.applicationIconImage = picture(dark: NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
        }
    }
}
struct LogoView: View {
    @Environment(\.colorScheme) private var look
    var body: some View { Image(nsImage: Logo.picture(dark: look == .dark) ?? NSApp.applicationIconImage).resizable().accessibilityHidden(true) }
}

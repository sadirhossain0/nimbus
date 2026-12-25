import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Small pictures: from memory at once, from the Mac or Telegram a moment later.
@MainActor
enum Pictures {
    private static let seen: NSCache<NSString, NSImage> = {
        let c = NSCache<NSString, NSImage>()
        c.countLimit = 600
        return c
    }()

    static func known(_ f: Item) -> NSImage? { seen.object(forKey: f.picture as NSString) }
    static func forget() { seen.removeAllObjects() }

    /// - again: the internet may have been away for a moment: it's asked for again after 5, 20 and 80 seconds, while it's in view.
    static func small(_ f: Item, again: Bool = false) async -> NSImage? {
        if let i = known(f) { return i }
        // Only for what stays in view: flicking past a thousand photos shouldn't fetch them all.
        try? await Task.sleep(nanoseconds: 60_000_000)
        var path: String?
        for wait in again ? [5.0, 20, 80, 0] : [0] {
            guard !Task.isCancelled else { return nil }
            do { path = try await Engine.ask("thumb", ["key": f.key]) as? String; break } catch {
                if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            }
        }
        guard !Task.isCancelled, let path, let image = NSImage(contentsOfFile: path) else { return nil }
        seen.setObject(image, forKey: f.picture as NSString)
        return image
    }
}

/// A file's picture, or a sign for its kind. Fills the space it's given.
struct Preview: View {
    let file: Item
    var small = false
    @State private var image: NSImage?
    @State private var away = false

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary.opacity(0.5))
            if let image = image ?? Pictures.known(file) {
                // In an overlay, so a wide photo doesn't make its tile wider.
                Color.clear.overlay { Image(nsImage: image).resizable().scaledToFill() }.clipped().transition(.opacity)
            } else {
                Image(systemName: symbol).font(.system(size: small ? 12 : 32)).foregroundStyle(.secondary)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if file.seconds > 0 && !small {
                Text(Duration.seconds(file.seconds).formatted(.time(pattern: file.seconds >= 3600 ? .hourMinuteSecond : .minuteSecond)))
                    .font(.caption2.monospacedDigit()).foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 2).background(.black.opacity(0.65), in: Capsule()).padding(6)
            }
        }
        .opacity(away ? 0 : 1)
        .background { if file.kind == "photo" { SpotMark(key: file.key) { away = $0 } } }
        .task(id: file.picture) {
            image = Pictures.known(file)
            guard image == nil, file.hasThumb else { return }
            let found = await Pictures.small(file, again: true)
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.15)) { image = found } }
        }
        .accessibilityHidden(true)
    }

    private var symbol: String {
        switch file.kind {
        case "photo": return "photo"
        case "video": return "film"
        case "audio": return "music.note"
        case "document": return "doc.text"
        case "archive": return "doc.zipper"
        default: return "doc"
        }
    }
}

extension Color {
    /// "#4b8df8"
    init(hex: String) {
        let n = Int(hex.dropFirst(), radix: 16) ?? 0x4b8df8
        self.init(red: Double(n >> 16 & 255) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255)
    }
}

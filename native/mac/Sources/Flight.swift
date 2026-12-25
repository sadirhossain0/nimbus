import AppKit
import SwiftUI

/// Where a picture is on screen. A larger one grows out of it, and goes back into it.
struct SpotMark: NSViewRepresentable {
    let key: String
    /// The picture as it's there now, for one that travels on from here.
    var image: NSImage? = nil
    /// It's in the air: it isn't in its place meanwhile.
    let away: (Bool) -> Void
    func makeNSView(context: Context) -> FlightSpot { let s = FlightSpot(); updateNSView(s, context: context); return s }
    func updateNSView(_ s: FlightSpot, context: Context) { (s.key, s.image, s.away) = (key, image, away) }
}
final class FlightSpot: NSView {
    var key = "", image: NSImage?, away: (Bool) -> Void = { _ in }
    /// On screen, and not mostly scrolled away.
    var there: Bool { window != nil && !isHiddenOrHasHiddenAncestor && bounds.width > 1 && visibleRect.width * visibleRect.height > bounds.width * bounds.height * 0.6 }
    private static let all = NSHashTable<FlightSpot>.weakObjects()
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if window == nil { Self.all.remove(self) } else { Self.all.add(self) } }
    /// Clicks are for what's drawn over it.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
    private var underMouse: Bool { window.map { bounds.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false }
    /// Not one that's mostly scrolled away. The one under the mouse, if there's more than one of the same.
    static func of(_ key: String, in w: NSWindow?) -> FlightSpot? {
        let there = all.allObjects.filter { $0.key == key && $0.window === w && $0.there }
        return there.first(where: \.underMouse) ?? there.first
    }
}

/// Whether it stays itself, turns into what's there already, or comes out of it.
enum Melts { case no, into, outOf }

/// Over the pages: the picture on its way between them. The system moves it by itself, so it stays smooth while the page is made.
struct Air: NSViewRepresentable {
    func makeNSView(context: Context) -> AirView { AirView() }
    func updateNSView(_ v: AirView, context: Context) {}
}
final class AirView: NSView {
    static private(set) weak var now: AirView?
    private let black = CALayer(), picture = CALayer()
    private var then: (() -> Void)?, turn = 0

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        black.backgroundColor = .black
        picture.contentsGravity = .resizeAspectFill
        picture.masksToBounds = true
        picture.minificationFilter = .trilinear
    }
    required init?(coder: NSCoder) { fatalError("not from a file") }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if window != nil { Self.now = self } }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
    static var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    /// All of a picture this size, as large as it fits here.
    func fitting(_ size: CGSize) -> CGRect {
        guard size.width > 0, size.height > 0 else { return bounds }
        let k = min(bounds.width / size.width, bounds.height / size.height)
        let (w, h) = (size.width * k, size.height * k)
        return CGRect(x: bounds.midX - w / 2, y: bounds.midY - h / 2, width: w, height: h)
    }
    /// - leaves: it comes from a black page, which fades. `done` runs when it's there, also when something else comes in between.
    func go(_ image: NSImage, from: CGRect, to: CGRect, round: (CGFloat, CGFloat), leaves: Bool, melts: Melts = .no, done: @escaping () -> Void) {
        land()
        turn += 1
        let mine = turn
        then = done
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        picture.contents = image.layerContents(forContentsScale: window?.backingScaleFactor ?? 2)
        (picture.frame, picture.cornerRadius, picture.opacity) = (to, round.1, melts == .into ? 0 : 1)
        if leaves { (black.frame, black.opacity) = (bounds, 0); layer?.addSublayer(black) }
        layer?.addSublayer(picture)
        CATransaction.setCompletionBlock { [weak self] in if self?.turn == mine { self?.land() } }
        func move(_ l: CALayer, _ what: String, _ a: Any, _ b: Any, _ seconds: Double = 0.36) {
            let m = CABasicAnimation(keyPath: what)
            (m.fromValue, m.toValue, m.duration) = (a, b, seconds)
            m.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
            l.add(m, forKey: what)
        }
        move(picture, "position", NSValue(point: CGPoint(x: from.midX, y: from.midY)), NSValue(point: CGPoint(x: to.midX, y: to.midY)))
        move(picture, "bounds.size", NSValue(size: from.size), NSValue(size: to.size))
        move(picture, "cornerRadius", round.0, round.1)
        if melts == .into { move(picture, "opacity", 1, 0, 0.28) }
        if melts == .outOf { move(picture, "opacity", 0, 1, 0.12) }
        if leaves { move(black, "opacity", 1, 0, 0.26) }
        CATransaction.commit()
    }
    /// It's there at once.
    func land() {
        turn += 1
        let done = then
        then = nil
        done?()
        for l in [black, picture] { l.removeAllAnimations(); l.removeFromSuperlayer() }
        picture.contents = nil
    }
}

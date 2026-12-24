import AppKit

/// Back in the ways a Mac has besides ⌘[: the mouse's own button, and two fingers to the right on the trackpad.
@MainActor final class BackKeys {
    private var watching: Any?
    /// How far the fingers went, and whether that's Back: not decided yet, or no when what's under them goes that way itself.
    private var far = CGSize.zero
    private var counts: Bool?
    /// Full, in points.
    private let full = 140.0

    /// `may`: there's something to go back to, and nothing over it.
    func start(may: @escaping @MainActor () -> Bool, back: @escaping @MainActor () -> Void) {
        guard watching == nil else { return }
        watching = NSEvent.addLocalMonitorForEvents(matching: [.otherMouseUp, .scrollWheel]) { [weak self] e in
            guard let self, let w = e.window, w.isKeyWindow, w.attachedSheet == nil, w.identifier?.rawValue.contains("Settings") != true, may() else { return e }
            switch e.type {
            case .otherMouseUp:
                guard e.buttonNumber == 3 else { return e }
                back()
                return nil
            default:
                if self.swiped(e, w) { back() }
                return e
            }
        }
    }
    private func swiped(_ e: NSEvent, _ w: NSWindow) -> Bool {
        if e.phase == .began { (far, counts) = (.zero, nil) }
        // The glide after the fingers are gone doesn't count.
        guard !e.phase.isEmpty, counts != false else { return false }
        let was = far.width
        far.width += e.isDirectionInvertedFromDevice ? e.scrollingDeltaX : -e.scrollingDeltaX
        far.height += abs(e.scrollingDeltaY)
        if counts == nil, abs(far.width) + far.height > 8 { counts = far.width > far.height * 1.5 && !goesLeft(w.contentView?.hitTest(e.locationInWindow)) }
        guard counts == true else { return false }
        // Felt under the fingers: letting go now goes back.
        if was < full, far.width >= full { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
        guard e.phase == .ended else { return false }
        counts = false
        return far.width >= full
    }
    /// A row of cards that isn't at its start.
    private func goesLeft(_ v: NSView?) -> Bool {
        var v = v
        while let x = v {
            if let s = x as? NSScrollView, let d = s.documentView, d.frame.width > s.contentSize.width + 1, s.documentVisibleRect.minX > 1 { return true }
            v = x.superview
        }
        return false
    }
}

import SwiftUI

// The first page: the logo waits in the middle, then the rest opens under it, which takes the logo to its place. Between the steps
// only what differs comes and goes. With "Reduce motion" on the Mac, things fade and nothing moves.
extension Animation {
    static let settles = Animation.timingCurve(0.2, 0.8, 0.2, 1, duration: 0.42)
}
extension AnyTransition {
    /// Gone at once, and there again a little later: words and fields take turns.
    static var turns: AnyTransition {
        .asymmetric(insertion: .opacity.animation(.easeOut(duration: 0.24).delay(0.1)), removal: .opacity.animation(.easeOut(duration: 0.1)))
    }
    /// The next page comes up a little, and the one before is out of its way.
    static func arrives(_ still: Bool) -> AnyTransition {
        let comes = AnyTransition.opacity.animation(.easeOut(duration: 0.3).delay(0.09))
        return .asymmetric(insertion: still ? comes : comes.combined(with: .offset(y: 24)), removal: .opacity.animation(.easeOut(duration: 0.13)))
    }
}

/// The page's main button. While something is on its way it's a small round one, in the same place.
struct SendButton: View {
    let words: String, busy: Bool, able: Bool
    let go: () -> Void

    var body: some View {
        Button { if !busy { go() } } label: {
            ZStack {
                if busy { ProgressView().controlSize(.small).transition(.turns) } else { Text(words).fixedSize().transition(.turns) }
            }
            .frame(width: busy ? 18 : 84, height: 18)
        }
        .keyboardShortcut(.defaultAction).controlSize(.large).disabled(!able && !busy)
        .accessibilityLabel(busy ? "One moment…" : words)
    }
}

import AVKit
import MediaPlayer
import SwiftUI
import UniformTypeIdentifiers

func clock(_ seconds: Double) -> String {
    let s = Int(max(0, seconds.isFinite ? seconds : 0))
    return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
}
private let speeds: [Float] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
private func speedWords(_ r: Float) -> String { (r.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(r))" : "\(r)") + "×" }

/// One file being played, from the address the engine gives.
@MainActor
final class Deck: ObservableObject {
    let player: AVPlayer
    /// The person wants it to play; it may still be waiting for more of the file.
    @Published private(set) var on = true
    @Published private(set) var filling = true
    @Published private(set) var at = 0.0
    @Published private(set) var long = 0.0
    @Published private(set) var broken = false { didSet { if broken, !oldValue, !closed { failed?() } } }
    /// What to do when this Mac can't play it.
    var failed: (@MainActor () -> Void)?
    private let key: String
    private var clock: Any?
    private var watch: [NSObjectProtocol] = []
    private var seen: [NSKeyValueObservation] = []
    private var kept = Date()
    private var closed = false
    /// Where a jump goes that isn't done.
    private var aim: Double?, jumping = false

    init(_ f: Item, _ answer: [String: Any], speed: Float, ended: @escaping @MainActor () -> Void) {
        (key, self.speed) = (f.key, speed)
        let item = AVPlayerItem(url: URL(string: answer["url"] as? String ?? "") ?? URL(fileURLWithPath: "/"))
        player = AVPlayer(playerItem: item)
        let from = (answer["from"] as? NSNumber)?.doubleValue ?? 0
        if from > 0 { player.seek(to: Self.time(from), toleranceBefore: .zero, toleranceAfter: .zero) }
        player.defaultRate = speed
        player.play()
        clock = player.addPeriodicTimeObserver(forInterval: Self.time(0.25), queue: .main) { [weak self] _ in Task { @MainActor in self?.look() } }
        // Its own controls start and stop it too.
        seen = [
            player.observe(\.timeControlStatus) { [weak self] _, _ in Task { @MainActor in self?.look() } },
            item.observe(\.status) { [weak self] _, _ in Task { @MainActor in self?.look() } },
        ]
        let center = NotificationCenter.default
        watch = [
            center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, !self.closed else { return }
                    self.keep(0, 0)
                    self.look()
                    ended()
                }
            },
            center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] _ in Task { @MainActor in self?.broken = true } },
        ]
    }
    var speed: Float { didSet { player.defaultRate = speed; if on { player.rate = speed } } }
    private static func time(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 600) }

    private func look() {
        guard !closed, let item = player.currentItem else { return }
        func set<T: Equatable>(_ what: ReferenceWritableKeyPath<Deck, T>, _ to: T) { if self[keyPath: what] != to { self[keyPath: what] = to } }
        let was = on
        set(\.on, player.timeControlStatus != .paused)
        set(\.filling, item.status == .unknown || player.timeControlStatus == .waitingToPlayAtSpecifiedRate)
        set(\.broken, item.status == .failed)
        let t = player.currentTime().seconds
        if aim == nil, t.isFinite { set(\.at, t) }
        if item.duration.isNumeric { set(\.long, item.duration.seconds) }
        if was && !on || on && Date().timeIntervalSince(kept) > 5 { keep(at, long) }
    }
    func toggle() {
        if on { player.pause() } else {
            // From its end it starts again.
            if long > 0, at >= long - 0.3 { jump(0) }
            player.play()
        }
    }
    /// Not before it says how long it is: it would start again from the beginning.
    func jump(_ to: Double) {
        guard long > 0 else { return }
        at = min(max(0, to), max(0, long - 0.1))
        aim = at
        chase()
    }
    /// One jump at a time: a second one while the first is under way can get lost. When it's there, on to the last place asked for.
    /// The player sometimes says it's there and plays on from where it was: then it's asked again, a few times at most.
    private func chase(_ tries: Int = 5) {
        guard !closed, !jumping, let to = aim else { return }
        jumping = true
        player.seek(to: Self.time(to), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.jumping = false
                if self.aim != to { return self.chase() }
                // It may have played on a little since.
                let t = self.player.currentTime().seconds
                if t < to - 1 || t > to + 5, tries > 1 { return self.chase(tries - 1) }
                self.aim = nil
                self.look()
            }
        }
    }
    /// Remembers where it is.
    private func keep(_ at: Double, _ of: Double) {
        kept = Date()
        guard of > 0 || at == 0 else { return }
        let key = key
        Task { _ = try? await Engine.ask("stopped", ["key": key, "at": at, "of": of]) }
    }
    func close() async {
        guard !closed else { return }
        look()
        closed = true
        player.pause()
        if let c = clock { player.removeTimeObserver(c) }
        watch.forEach(NotificationCenter.default.removeObserver)
        seen = []
        player.replaceCurrentItem(with: nil)
        // The end was told already. Waited for, so opening it again goes on from here.
        if long > 0, at < long - 0.3 { _ = try? await Engine.ask("stopped", ["key": key, "at": at, "of": long]) }
    }
}

// MARK: Films

struct Subtitle: Equatable { let from: Double, to: Double, text: String }

@MainActor
final class Films: ObservableObject {
    @Published private(set) var list: [Item] = []
    @Published private(set) var at = 0
    @Published private(set) var deck: Deck?
    @Published private(set) var known: [(key: String, name: String)] = []
    /// Which subtitles: "" none, "file" the person's own.
    @Published private(set) var using = ""
    @Published private(set) var lines: [Subtitle] = []
    /// Where it went on from, till that's been seen.
    @Published var from: Double?
    /// Nothing more can be tried: it's said that it doesn't play.
    @Published private(set) var helpless = false
    /// For a film that's converted while it plays: what it is, the names of its sound tracks, and the one that's heard.
    @Published private(set) var converted: String?
    @Published private(set) var sounds: [String] = []
    @Published private(set) var sound = 0
    /// Going on to the next one by itself.
    private var goesOn = true
    private var turn = 0
    unowned let model: Model
    init(_ model: Model) { self.model = model }

    var now: Item? { list.indices.contains(at) ? list[at] : nil }

    func open(_ f: Item, in all: [Item]) async {
        let films = all.filter { $0.kind == "video" && $0.complete }
        list = films.contains { $0.key == f.key } ? films : [f]
        await show(list.firstIndex { $0.key == f.key } ?? 0)
    }
    func move(_ by: Int) { if list.indices.contains(at + by) { Task { await show(at + by) } } }
    func show(_ n: Int) async {
        at = n
        turn += 1
        let mine = turn
        guard let f = now else { return }
        // The window is named after it.
        model.objectWillChange.send()
        let was = deck
        (deck, known, using, lines, from) = (nil, [], "", [], nil)
        (helpless, converted, sounds, sound) = (false, nil, [], 0)
        await was?.close()
        let there = await model.guarded {
            let s = try await Engine.object("settings"), a = try await Engine.object("stream", ["key": f.key])
            guard mine == self.turn else { return }
            self.goesOn = s["autoplayNext"] as? Bool ?? true
            // What a Mac opens by itself starts at once. For the rest, a look inside says what has to be converted.
            var made: [String: Any]?
            if !["mp4", "m4v", "mov"].contains((f.name as NSString).pathExtension.lowercased()) {
                made = try? await Engine.ask("convert", ["key": f.key]) as? [String: Any]
                guard mine == self.turn else { return }
            }
            let from = (a["from"] as? NSNumber)?.doubleValue
            self.put(f, made, a["url"] as? String, from: from, speed: (s["speed"] as? NSNumber)?.floatValue ?? 1)
            self.from = from
            let subs = a["subtitles"] as? [[String: Any]] ?? []
            self.known = subs.map { ($0["key"] as? String ?? "", $0["name"] as? String ?? "") }
            // Without them the film still plays.
            if let fits = subs.first(where: { $0["fits"] as? Bool == true })?["key"] as? String { try? await self.read(fits, ["key": fits]) }
        }
        if !there, mine == turn { close() }
        Task {
            try? await Task.sleep(nanoseconds: 7_000_000_000)
            if mine == turn { from = nil }
        }
    }
    private func put(_ f: Item, _ made: [String: Any]?, _ url: String?, from: Double?, speed: Float) {
        if let m = made { (converted, sounds) = (m["why"] as? String ?? "", m["sounds"] as? [String] ?? []) }
        let d = Deck(f, ["url": made?["url"] as? String ?? url ?? "", "from": from ?? 0], speed: speed) { [weak self] in if self?.goesOn == true { self?.move(1) } }
        d.failed = { [weak self, weak d] in Task { if let d { await self?.mend(f, d) } } }
        deck = d
    }
    /// It doesn't play as it is: then it's converted, or more of it is.
    private func mend(_ f: Item, _ d: Deck) async {
        let mine = turn
        guard deck === d else { return }
        let made = try? await Engine.ask("convert", ["key": f.key, "again": true]) as? [String: Any]
        guard mine == turn, deck === d else { return }
        guard let made else { helpless = true; return }
        let at = d.at > 1 ? d.at : from
        await d.close()
        guard mine == turn else { return }
        put(f, made, nil, from: at, speed: d.speed)
    }
    /// Another sound track of a converted film: made anew from where it is.
    func hear(_ n: Int) {
        guard let f = now, let d = deck, converted != nil, n != sound, sounds.indices.contains(n) else { return }
        sound = n
        let mine = turn
        Task {
            let at = d.at
            await d.close()
            await model.guarded {
                try await Engine.ask("convertSound", ["track": n])
                let a = try await Engine.object("stream", ["key": f.key])
                guard mine == self.turn, let url = a["url"] as? String, let u = URL(string: url) else { return }
                self.put(f, nil, u.deletingLastPathComponent().appendingPathComponent("play.m3u8").absoluteString, from: at, speed: d.speed)
            }
        }
    }
    private func read(_ name: String, _ which: [String: Any]) async throws {
        let mine = turn
        let a = try await Engine.ask("subtitles", which) as? [[String: Any]] ?? []
        guard mine == turn else { return }
        lines = a.map { Subtitle(from: ($0["from"] as? NSNumber)?.doubleValue ?? 0, to: ($0["to"] as? NSNumber)?.doubleValue ?? 0, text: $0["text"] as? String ?? "") }
        using = name
    }
    func use(_ key: String) { if key.isEmpty { (using, lines) = ("", []) } else { Task { await model.guarded { try await self.read(key, ["key": key]) } } } }
    func useOwn() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = ["srt", "vtt"].compactMap { UTType(filenameExtension: $0) }
        guard panel.runModal() == .OK, let url = panel.url else { return }
        Task { await model.guarded { try await self.read("file", ["path": url.path]) } }
    }
    func fast(_ r: Float) { deck?.speed = r; objectWillChange.send(); model.set("speed", Double(r)) }
    func close() {
        turn += 1
        let was = deck
        (deck, list, at, from, lines) = (nil, [], 0, nil, [])
        if model.film { model.film = false }
        let made = converted != nil
        (helpless, converted, sounds, sound) = (false, nil, [], 0)
        Task {
            await was?.close()
            if made, deck == nil { _ = try? await Engine.ask("convertStop") }
        }
    }
    func saying(_ t: Double) -> String { lines.filter { $0.from <= t && t < $0.to }.map(\.text).joined(separator: "\n") }
}

/// The Mac's own player, with its controls: volume, picture in picture, full screen.
private struct Screen: NSViewRepresentable {
    let player: AVPlayer
    func makeNSView(context: Context) -> AVPlayerView {
        let v = AVPlayerView()
        v.controlsStyle = .floating
        v.showsFullScreenToggleButton = true
        v.allowsPictureInPicturePlayback = true
        v.player = player
        return v
    }
    func updateNSView(_ v: AVPlayerView, context: Context) { if v.player !== player { v.player = player } }
    static func dismantleNSView(_ v: AVPlayerView, coordinator: ()) { v.player = nil }
}

struct FilmPage: View {
    @ObservedObject var films: Films
    @State private var keys: Any?
    var body: some View {
        ZStack {
            Color.black
            if let d = films.deck { FilmView(films: films, deck: d).id(ObjectIdentifier(d)) } else { ProgressView().colorScheme(.dark) }
        }
        .onAppear { keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { press($0) ? nil : $0 } }
        .onDisappear { if let k = keys { NSEvent.removeMonitor(k) } }
    }
    private func press(_ e: NSEvent) -> Bool {
        guard let w = e.window, w.isKeyWindow, w.attachedSheet == nil, w.sheetParent == nil, w.identifier?.rawValue.contains("Settings") != true, films.model.trouble == nil, films.model.sure == nil, !(w.firstResponder is NSText), e.modifierFlags.intersection([.command, .option, .control]).isEmpty, let d = films.deck else { return false }
        switch e.keyCode {
        case 49: d.toggle()
        case 123: d.jump(d.at - 10)
        case 124: d.jump(d.at + 10)
        case 126: d.player.volume = min(1, d.player.volume + 0.05)
        case 125: d.player.volume = max(0, d.player.volume - 0.05)
        case 53: films.close()
        default:
            switch e.charactersIgnoringModifiers?.lowercased() {
            case "m": d.player.isMuted.toggle()
            case "n": films.move(1)
            case "p": films.move(-1)
            default: return false
            }
        }
        return true
    }
}
private struct FilmView: View {
    @ObservedObject var films: Films
    @ObservedObject var deck: Deck
    var body: some View {
        ZStack {
            if deck.broken && films.helpless {
                VStack(spacing: 14) {
                    Text("This Mac can't play this kind of video.").foregroundStyle(.white)
                    Button("Open in Another App") { if let f = films.now { films.close(); Task { await films.model.openOutside(f) } } }
                }
            } else {
                Screen(player: deck.player)
                if deck.filling || deck.broken { ProgressView().colorScheme(.dark).allowsHitTesting(false) }
            }
            let words = films.saying(deck.at)
            if !words.isEmpty {
                Text(words).font(.title2.weight(.medium)).foregroundStyle(.white).multilineTextAlignment(.center)
                    .padding(.horizontal, 12).padding(.vertical, 5).background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 6))
                    .frame(maxHeight: .infinity, alignment: .bottom).padding(.horizontal, 32).padding(.bottom, 96).allowsHitTesting(false)
            }
            if let from = films.from {
                HStack(spacing: 12) {
                    Text("Continuing from \(clock(from))").foregroundStyle(.white)
                    Button("Start Over") { films.from = nil; deck.jump(0) }
                }
                .padding(.horizontal, 14).padding(.vertical, 8).background(Color(white: 0.17), in: RoundedRectangle(cornerRadius: 8))
                .frame(maxHeight: .infinity, alignment: .top).padding(.top, 16)
            }
        }
    }
}

struct FilmTools: View {
    @ObservedObject var films: Films
    var body: some View {
        if films.list.count > 1 {
            Button { films.move(-1) } label: { Label("Previous Video", systemImage: "backward.end.fill") }.disabled(films.at == 0).help("Previous Video (P)")
            Button { films.move(1) } label: { Label("Next Video", systemImage: "forward.end.fill") }.disabled(films.at + 1 >= films.list.count).help("Next Video (N)")
        }
        Menu {
            Picker("Subtitles", selection: Binding(get: { films.using }, set: { films.use($0) })) {
                Text("Off").tag("")
                ForEach(films.known, id: \.key) { Text($0.name).tag($0.key) }
                if films.using == "file" { Text("From this Mac").tag("file") }
            }
            .pickerStyle(.inline)
            Button("Choose a File…") { films.useOwn() }
        } label: { Label("Subtitles", systemImage: "captions.bubble") }.help("Subtitles")
        if films.sounds.count > 1 {
            Menu {
                Picker("Sound", selection: Binding(get: { films.sound }, set: { films.hear($0) })) {
                    ForEach(Array(films.sounds.enumerated()), id: \.offset) { Text($0.element).tag($0.offset) }
                }
                .pickerStyle(.inline)
            } label: { Label("Sound", systemImage: "waveform") }.help("Sound")
        }
        SpeedMenu(now: films.deck?.speed ?? 1) { films.fast($0) }
        if let f = films.now, !f.vault {
            Button { Task { await films.model.share(f) } } label: { Label("Share", systemImage: "square.and.arrow.up") }.help("Share")
        }
    }
}
private struct SpeedMenu: View {
    let now: Float, act: (Float) -> Void
    var body: some View {
        Menu {
            Picker("Speed", selection: Binding(get: { now }, set: { act($0) })) { ForEach(speeds, id: \.self) { Text(speedWords($0)).tag($0) } }.pickerStyle(.inline)
        } label: { Label("Speed", systemImage: "speedometer") }.help("Speed")
    }
}

// MARK: Music

/// Goes on while you look around. The keyboard's play keys and Control Center work too.
@MainActor
final class Music: ObservableObject {
    @Published private(set) var list: [Item] = []
    @Published private(set) var at = 0
    @Published private(set) var deck: Deck?
    @Published var shuffle = false
    /// "off", "all" or "one".
    @Published var again = "off"
    @Published var whole = false
    @Published private(set) var speed: Float = 1
    private var turn = 0
    private var listening = false
    unowned let model: Model
    init(_ model: Model) { self.model = model }

    var now: Item? { list.indices.contains(at) ? list[at] : nil }

    func open(_ f: Item, in all: [Item]) async {
        let songs = all.filter { $0.kind == "audio" && $0.complete }
        list = songs.contains { $0.key == f.key } ? songs : [f]
        await play(list.firstIndex { $0.key == f.key } ?? 0)
    }
    func play(_ n: Int) async {
        at = n
        turn += 1
        let mine = turn
        guard let f = now else { return }
        await deck?.close()
        let there = await model.guarded {
            let a = try await Engine.object("stream", ["key": f.key])
            guard mine == self.turn else { return }
            self.deck = Deck(f, a, speed: self.speed) { [weak self] in self?.step("ended") }
        }
        if !there, mine == turn { stop(); return }
        listen()
        tell()
    }
    func step(_ how: String) {
        Task {
            guard let to = (try? await Engine.ask("queue", ["count": list.count, "index": at, "shuffle": shuffle, "repeat": again, "step": how, "at": deck?.at ?? 0]) as? NSNumber)?.intValue else { return }
            if to == at, let d = deck, !d.broken { d.jump(0); d.player.play() } else { await play(to) }
            tell()
        }
    }
    func fast(_ r: Float) { speed = r; deck?.speed = r; tell() }
    func toggle() { deck?.toggle(); tell() }
    func pause() { if deck?.on == true { toggle() } }
    func stop() {
        turn += 1
        let was = deck
        (deck, list, at, whole) = (nil, [], 0, false)
        Task { await was?.close() }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
    }

    private func listen() {
        guard !listening else { return }
        listening = true
        let c = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ act: @escaping @MainActor (Music) -> Void) {
            command.addTarget { [weak self] _ in
                // Under a film the keys are for that one.
                Task { @MainActor in if let self, self.deck != nil, !self.model.film { act(self) } }
                return .success
            }
        }
        on(c.togglePlayPauseCommand) { $0.toggle() }
        on(c.playCommand) { if $0.deck?.on == false { $0.toggle() } }
        on(c.pauseCommand) { $0.pause() }
        on(c.nextTrackCommand) { $0.step("next") }
        on(c.previousTrackCommand) { $0.step("back") }
    }
    /// What Control Center shows.
    func tell() {
        guard let f = now, let d = deck else { return }
        let on = d.player.timeControlStatus != .paused
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: f.title, MPMediaItemPropertyPlaybackDuration: d.long > 0 ? d.long : Double(f.seconds),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: d.at, MPNowPlayingInfoPropertyPlaybackRate: on ? Double(speed) : 0,
        ]
        MPNowPlayingInfoCenter.default().playbackState = on ? .playing : .paused
    }
}

extension Item {
    /// The name without its ending.
    var title: String { (name as NSString).deletingPathExtension }
}

private struct Art: View {
    let file: Item, side: CGFloat
    @State private var image: NSImage?
    var body: some View {
        ZStack {
            Color.pink.opacity(0.18)
            if let i = image ?? Pictures.known(file) { Image(nsImage: i).resizable().aspectRatio(contentMode: .fill) } else { Image(systemName: "music.note").font(.system(size: side * 0.42)).foregroundStyle(.pink) }
        }
        .frame(width: side, height: side).clipShape(RoundedRectangle(cornerRadius: side > 60 ? 10 : 6)).accessibilityHidden(true)
        .task(id: file.key) { image = file.hasThumb ? await Pictures.small(file, again: true) : nil }
    }
}

/// Under the files, while there's music.
struct MusicBar: View {
    @ObservedObject var music: Music
    var body: some View {
        if let d = music.deck, let f = music.now { Bar(music: music, deck: d, file: f) }
    }
    private struct Bar: View {
        @ObservedObject var music: Music
        @ObservedObject var deck: Deck
        let file: Item
        var body: some View {
            VStack(spacing: 0) {
                Divider()
                HStack(spacing: 10) {
                    Button { music.whole.toggle() } label: {
                        HStack(spacing: 10) {
                            Art(file: file, side: 36)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(file.title).lineLimit(1)
                                Text(deck.broken ? "This Mac can't play this file" : "\(clock(deck.at)) / \(clock(deck.long))").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).help("Now Playing").accessibilityLabel("Now Playing, \(file.title)")
                    .popover(isPresented: $music.whole, arrowEdge: .top) { NowPlaying(music: music, deck: deck, file: file) }
                    Press("backward.fill", "Previous") { music.step("back") }
                    Press(deck.on ? "pause.fill" : "play.fill", deck.on ? "Pause" : "Play", 18) { music.toggle() }
                    Press("forward.fill", "Next") { music.step("next") }
                    Press("xmark", "Stop", 12) { music.stop() }
                }
                .padding(.horizontal, 14).padding(.vertical, 7)
            }
            .background(.bar)
        }
    }
}
private struct Press: View {
    let symbol: String, words: String, size: CGFloat, act: () -> Void
    init(_ symbol: String, _ words: String, _ size: CGFloat = 14, _ act: @escaping () -> Void) { (self.symbol, self.words, self.size, self.act) = (symbol, words, size, act) }
    var body: some View {
        Button(action: act) { Image(systemName: symbol).font(.system(size: size)).frame(width: 28, height: 28).contentShape(Rectangle()) }.buttonStyle(.plain).help(words).accessibilityLabel(words)
    }
}

private struct NowPlaying: View {
    @ObservedObject var music: Music
    @ObservedObject var deck: Deck
    let file: Item
    @State private var pulled: Double?
    var body: some View {
        VStack(spacing: 10) {
            Art(file: file, side: 150)
            Text(file.title).font(.headline).lineLimit(2).multilineTextAlignment(.center)
            Text(file.folder == "/" ? "My Files" : String(file.folder.dropFirst())).font(.caption).foregroundStyle(.secondary)
            Slider(value: Binding(get: { min(pulled ?? deck.at, max(1, deck.long)) }, set: { pulled = $0 }), in: 0...max(1, deck.long)) { pulling in
                if !pulling, let p = pulled { deck.jump(p); pulled = nil; music.tell() }
            }
            .controlSize(.small).accessibilityLabel("Position")
            HStack {
                Text(clock(pulled ?? deck.at))
                Spacer()
                Text(clock(deck.long))
            }
            .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            HStack(spacing: 12) {
                Press("shuffle", music.shuffle ? "Shuffle is on" : "Shuffle is off") { music.shuffle.toggle() }.foregroundStyle(music.shuffle ? Color.accentColor : .primary)
                Press("backward.fill", "Previous", 17) { music.step("back") }
                Press(deck.on ? "pause.circle.fill" : "play.circle.fill", deck.on ? "Pause" : "Play", 34) { music.toggle() }.frame(width: 44, height: 44)
                Press("forward.fill", "Next", 17) { music.step("next") }
                Press(music.again == "one" ? "repeat.1" : "repeat", music.again == "off" ? "Repeat is off" : music.again == "all" ? "Repeats all" : "Repeats this one") { music.again = ["off": "all", "all": "one"][music.again] ?? "off" }
                    .foregroundStyle(music.again == "off" ? .primary : Color.accentColor)
            }
            HStack {
                Text("Queue").font(.subheadline.bold())
                Spacer()
                Picker("Speed", selection: Binding(get: { music.speed }, set: { music.fast($0) })) { ForEach(speeds, id: \.self) { Text(speedWords($0)).tag($0) } }.labelsHidden().fixedSize()
            }
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(music.list.enumerated()), id: \.element.key) { i, f in
                        Button { Task { await music.play(i) } } label: {
                            HStack {
                                Text(f.title).lineLimit(1).fontWeight(i == music.at ? .semibold : .regular)
                                Spacer()
                                if f.seconds > 0 { Text(clock(Double(f.seconds))).font(.caption.monospacedDigit()).foregroundStyle(.secondary) }
                            }
                            .padding(.vertical, 5).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(i == music.at ? Color.accentColor : .primary)
                    }
                }
            }
            .frame(height: 130)
        }
        .padding(16).frame(width: 290)
    }
}

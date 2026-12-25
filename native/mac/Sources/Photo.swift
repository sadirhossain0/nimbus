import AppKit
import ImageIO
import SwiftUI

/// This day in one earlier year.
struct Memory: Identifiable {
    let title: String, date: Date, files: [Item]
    var id: String { title }
    init?(_ a: [String: Any]) {
        title = a["title"] as? String ?? ""
        date = Date(timeIntervalSince1970: ((a["date"] as? NSNumber)?.doubleValue ?? 0) / 1000)
        files = (a["files"] as? [[String: Any]] ?? []).map { Item($0) }
        if files.isEmpty { return nil }
    }
}

struct Edit: Equatable {
    var turn = 0, straighten = 0.0, crop = CGRect(x: 0, y: 0, width: 1, height: 1), light = 0.0, contrast = 0.0, colour = 0.0
    static func parts(_ r: CGRect) -> [String: Any] { ["x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height)] }
    var request: [String: Any] { ["turn": turn, "straighten": straighten, "crop": Self.parts(crop), "light": light, "contrast": contrast, "colour": colour] }
}

extension Pictures {
    /// A whole photo, the right way up and no larger than a screen can show. Read away from the thread that draws.
    static func whole(_ path: String, most: Int = 4096) async -> CGImage? {
        await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
            let how: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: most]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, how as CFDictionary)
        }.value
    }
}

extension Model {
    /// The photo on screen.
    var photo: Item? { viewing.indices.contains(at) ? viewing[at] : nil }

    /// A photo in the viewer, with the others from there to go on to.
    func view(_ f: Item, in all: [Item]) {
        let photos = all.filter { $0.kind == "photo" && $0.complete }
        // It grows out of its place among the others.
        if viewing.isEmpty, !AirView.still, let air = AirView.now, let small = Pictures.known(f), let spot = FlightSpot.of(f.key, in: air.window) {
            flying = true
            air.go(small, from: air.convert(spot.bounds, from: spot), to: air.fitting(small.size), round: (10, 0), leaves: false) { [weak self] in self?.flying = false }
        }
        viewing = photos.contains { $0.key == f.key } ? photos : [f]
        at = viewing.firstIndex { $0.key == f.key } ?? 0
    }
    /// It goes back into its place, if that's on screen.
    func leavePhoto() {
        let f = photo
        viewing = []
        guard let f, !AirView.still, let air = AirView.now, let small = Pictures.known(f), let spot = FlightSpot.of(f.key, in: air.window) else { return }
        air.go(small, from: air.fitting(small.size), to: air.convert(spot.bounds, from: spot), round: (0, 10), leaves: true) { spot.away(false) }
        spot.away(true)
    }
    func look(by step: Int) { if viewing.indices.contains(at + step) { at += step } }

    /// The viewer after a change: turned, renamed or starred ones stay, ones that are gone go.
    func follow() async {
        guard !viewing.isEmpty, turning == 0 else { return }
        let keys = viewing.map(\.key)
        guard let now = try? await Engine.ask("look", ["keys": keys]) as? [[String: Any]], viewing.map(\.key) == keys, turning == 0 else { return }
        let was = photo?.key
        let files = now.map { Item($0) }
        // Both at once, so nothing between them is drawn.
        at = files.firstIndex { $0.key == was } ?? max(0, min(at, files.count - 1))
        viewing = files
    }
    func turn() {
        guard let f = photo, !f.chat else { return }
        viewing[at].turn = (f.turn + 90) % 360
        turning += 1
        Task {
            await guarded { _ = try await Engine.ask("turn", ["keys": [f.key], "by": 90]) }
            turning -= 1
            if turning == 0 { await show() }
        }
    }
    /// Whether it worked. The one before stays as an earlier version.
    func saveEdit(_ f: Item, _ edit: Edit) async -> Bool {
        let done = await guarded {
            let key = try await Engine.object("saveEdit", ["key": f.key, "edit": edit.request])["key"] as? String ?? ""
            let made = try await Engine.ask("look", ["keys": [key]]) as? [[String: Any]] ?? []
            if let i = self.viewing.firstIndex(where: { $0.key == f.key }), let new = made.first { self.viewing[i] = Item(new) }
            self.editing = nil
            self.say(Said(words: "Saved. The one before is under Get Info."))
        }
        if done { await show() }
        return done
    }
    func slideshow() {
        guard viewing.count > 1 else { return }
        SlidesWindow.open(self)
    }
}

// MARK: One photo

/// A photo from its file: the small one at once, the whole one as soon as it's there.
private struct PhotoView: View {
    let file: Item
    var done: () -> Void = {}
    @State private var image: CGImage?
    @State private var problem: String?

    var body: some View {
        GeometryReader { g in
            ZStack {
                if let image {
                    // Laid out turned, so it fits the window either way.
                    let side = file.turn % 180 != 0
                    Image(decorative: image, scale: 1).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                        .frame(width: side ? g.size.height : g.size.width, height: side ? g.size.width : g.size.height)
                        .rotationEffect(.degrees(Double(file.turn)))
                } else {
                    if let small = Pictures.known(file) { Image(nsImage: small).resizable().interpolation(.high).aspectRatio(contentMode: .fit) }
                    if let problem {
                        Text(problem).foregroundStyle(.white).multilineTextAlignment(.center).padding(24)
                    } else { ProgressView().controlSize(.small).colorScheme(.dark) }
                }
            }
            .frame(width: g.size.width, height: g.size.height)
        }
        .task {
            defer { done() }
            do {
                let path = try await Engine.object("open", ["key": file.key])["path"] as? String ?? ""
                image = await Pictures.whole(path)
                if image == nil { problem = "This photo's format can't be shown here. Try Quick Look." }
            } catch { problem = (error as? Engine.Problem)?.text ?? "This photo couldn't be loaded." }
        }
        .accessibilityElement().accessibilityLabel(file.name).accessibilityAddTraits(.isImage)
    }
}

struct PhotoPage: View {
    @ObservedObject var model: Model
    @State private var keys: Any?
    @State private var zoom: CGFloat = 1
    @State private var from: CGFloat = 1
    @State private var move = CGSize.zero
    @State private var was = CGSize.zero
    @State private var room = CGSize.zero
    @State private var seen = false

    var body: some View {
        GeometryReader { g in
            ZStack {
                Color.black
                if let f = model.photo {
                    PhotoView(file: f).id(f.key).opacity(model.flying ? 0 : 1).scaleEffect(zoom).offset(move)
                        .contextMenu { Choices(model: model, all: [.file(f)]) }
                }
            }
            .contentShape(Rectangle())
            .onTapGesture(count: 2) { zoom > 1 ? whole() : closer(2.5, g.size) }
            .gesture(DragGesture().onChanged { d in
                if zoom > 1 { move = inside(CGSize(width: was.width + d.translation.width, height: was.height + d.translation.height), g.size) }
            }.onEnded { d in
                was = move
                if zoom <= 1, abs(d.translation.width) > 70, abs(d.translation.width) > 2 * abs(d.translation.height) { model.look(by: d.translation.width < 0 ? 1 : -1) }
            })
            .simultaneousGesture(MagnificationGesture().onChanged { zoom = min(8, max(1, from * $0)); move = inside(move, g.size) }.onEnded { _ in (from, was) = (zoom, move) })
            .overlay {
                if model.viewing.count > 1 {
                    HStack {
                        side("chevron.left", "Previous", -1)
                        Spacer()
                        side("chevron.right", "Next", 1)
                    }
                    .padding(12)
                }
            }
            .onAppear { room = g.size }
            .onChange(of: g.size) { room = $0; whole() }
        }
        .clipped()
        // The page fades in under the photo that comes.
        .opacity(seen ? 1 : 0)
        .onAppear { withAnimation(model.flying ? .easeOut(duration: 0.22) : nil) { seen = true } }
        .onAppear { keys = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .scrollWheel]) { press($0) ? nil : $0 } }
        .onDisappear { if let k = keys { NSEvent.removeMonitor(k) } }
        .onChange(of: model.photo?.picture) { _ in whole() }
    }

    private func side(_ symbol: String, _ words: String, _ step: Int) -> some View {
        Button { model.look(by: step) } label: { Image(systemName: symbol).font(.title3.weight(.semibold)).foregroundStyle(.white).frame(width: 36, height: 36).background(.black.opacity(0.45), in: Circle()).contentShape(Circle()) }
            .buttonStyle(.plain).disabled(!model.viewing.indices.contains(model.at + step)).opacity(model.viewing.indices.contains(model.at + step) ? 1 : 0).help(words).accessibilityLabel(words)
    }
    private func whole() { (zoom, from, move, was) = (1, 1, .zero, .zero) }
    private func closer(_ by: CGFloat, _ size: CGSize) {
        zoom = min(8, max(1, zoom * by))
        move = inside(move, size)
        (from, was) = (zoom, move)
    }
    /// Never further than the edges.
    private func inside(_ m: CGSize, _ size: CGSize) -> CGSize {
        let (w, h) = (size.width * (zoom - 1) / 2, size.height * (zoom - 1) / 2)
        return CGSize(width: min(w, max(-w, m.width)), height: min(h, max(-h, m.height)))
    }

    /// Unless it's meant for a text field, a dialog or the menu.
    private func press(_ e: NSEvent) -> Bool {
        guard let w = e.window, w.isKeyWindow, w.attachedSheet == nil, w.sheetParent == nil, !(w is SlidesWindow), w.identifier?.rawValue.contains("Settings") != true, model.preview == nil, model.sure == nil, model.trouble == nil else { return false }
        if e.type == .scrollWheel {
            guard zoom > 1 else { return false }
            move = inside(CGSize(width: move.width + e.scrollingDeltaX, height: move.height + e.scrollingDeltaY), room)
            was = move
            return true
        }
        guard !(w.firstResponder is NSText) else { return false }
        let held = e.modifierFlags.intersection([.command, .shift, .option, .control])
        guard held.isEmpty || held == .shift else { return false }
        switch e.keyCode {
        case 123: model.look(by: -1)
        case 124: model.look(by: 1)
        case 53: model.back()
        case 49: if let f = model.photo { Task { await model.peek(f) } }
        default:
            switch e.charactersIgnoringModifiers?.lowercased() {
            case "r": model.turn()
            case "e": if model.photo?.vault == false, model.photo?.chat == false { model.editing = model.photo }
            case "s": if let f = model.photo, !f.chat { Task { await model.favorite([f]) } }
            case "+", "=": closer(1.4, room)
            case "-": closer(1 / 1.4, room)
            case "0": whole()
            default: return false
            }
        }
        return true
    }
}

struct PhotoTools: View {
    @ObservedObject var model: Model
    var body: some View {
        if let f = model.photo, f.chat {
            Button { model.slideshow() } label: { Label("Slideshow", systemImage: "play.fill") }.disabled(model.viewing.count < 2).help("Slideshow")
            Button { Task { await model.share(f) } } label: { Label("Share", systemImage: "square.and.arrow.up") }.help("Share")
            Button { model.asking = .take([f]) } label: { Label("Copy to Nimbus…", systemImage: "doc.on.doc") }.help("Copy to a folder in Nimbus")
        } else if let f = model.photo {
            Button { Task { await model.favorite([f]) } } label: { Label(f.favorite ? "Remove from Favorites" : "Add to Favorites", systemImage: f.favorite ? "star.fill" : "star") }.help(f.favorite ? "Remove from Favorites (S)" : "Add to Favorites (S)")
            Button { model.turn() } label: { Label("Turn", systemImage: "rotate.right") }.help("Turn (R)")
            if !f.vault { Button { model.editing = f } label: { Label("Edit", systemImage: "slider.horizontal.3") }.help("Edit (E)") }
            Button { model.slideshow() } label: { Label("Slideshow", systemImage: "play.fill") }.disabled(model.viewing.count < 2).help("Slideshow")
            if !f.vault { Button { Task { await model.share(f) } } label: { Label("Share", systemImage: "square.and.arrow.up") }.help("Share") }
            Button { Task { await model.trash([.file(f)]) } } label: { Label(f.vault ? "Delete for Good" : "Move to Trash", systemImage: "trash") }.help(f.vault ? "Delete for good" : "Move to Trash")
        }
    }
}

// MARK: Slideshow

/// Over the whole screen, until a key or a click.
final class SlidesWindow: NSWindow {
    private static var now: SlidesWindow?
    override var canBecomeKey: Bool { true }

    static func open(_ model: Model) {
        guard let screen = NSApp.keyWindow?.screen ?? NSScreen.main else { return }
        let w = SlidesWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.backgroundColor = .black
        w.level = .screenSaver
        w.contentView = NSHostingView(rootView: Slides(model: model))
        w.setFrame(screen.frame, display: true)
        w.makeKeyAndOrderFront(nil)
        NSCursor.setHiddenUntilMouseMoves(true)
        now = w
    }
    static func close() {
        now?.orderOut(nil)
        now?.contentView = nil
        now = nil
    }
    override func keyDown(with event: NSEvent) { Self.close() }
    override func mouseDown(with event: NSEvent) { Self.close() }
    override func cancelOperation(_ sender: Any?) { Self.close() }
}

private struct Slides: View {
    @ObservedObject var model: Model
    @State private var there = false
    @State private var awake: NSObjectProtocol?

    var body: some View {
        ZStack {
            Color.black
            if let f = model.photo { PhotoView(file: f) { there = true }.id(f.key).transition(.opacity) }
        }
        .ignoresSafeArea()
        .contentShape(Rectangle()).onTapGesture { SlidesWindow.close() }
        .task {
            // The screen stays on meanwhile.
            awake = ProcessInfo.processInfo.beginActivity(options: [.idleDisplaySleepDisabled, .userInitiated], reason: "Slideshow")
            defer { if let a = awake { ProcessInfo.processInfo.endActivity(a) } }
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                // Until then the one before stays, however long it takes.
                while !there, !Task.isCancelled { try? await Task.sleep(nanoseconds: 200_000_000) }
                guard !Task.isCancelled else { return }
                // The vault was locked, or they're gone.
                if model.viewing.isEmpty { SlidesWindow.close(); return }
                there = false
                withAnimation(.easeInOut(duration: 0.7)) { model.at = (model.at + 1) % model.viewing.count }
            }
        }
    }
}

// MARK: Editing

/// Crop, turn, straighten, light, contrast and colour. The engine draws it.
struct EditSheet: View {
    @ObservedObject var model: Model
    let file: Item
    @State private var edit = Edit()
    @State private var ratio = 0.0
    @State private var cropping = true
    @State private var drawn: CGImage?
    @State private var saving = false
    /// Whether one is being drawn. Meanwhile only the last change waits, so it never falls behind.
    @State private var drawing = false
    @State private var again = false
    @State private var drag: (from: CGRect, grip: String)?

    private static let ratios: [(String, Double)] = [("Free", 0), ("Original", -1), ("Square", 1), ("4:3", 4 / 3), ("3:4", 0.75), ("16:9", 16 / 9)]
    private var start: Edit { Edit(turn: file.turn) }
    private var shape: Double { drawn.map { Double($0.width) / Double($0.height) } ?? 1 }

    var body: some View {
        VStack(spacing: 14) {
            GeometryReader { g in
                if let drawn {
                    let aspect = CGFloat(shape)
                    let wide: CGFloat = min(g.size.width, g.size.height * aspect)
                    let size = CGSize(width: wide, height: wide / aspect)
                    ZStack {
                        Image(decorative: drawn, scale: 1).resizable().interpolation(.high)
                        if cropping { box(size) }
                    }
                    .frame(width: size.width, height: size.height)
                    .contentShape(Rectangle().inset(by: -20))
                    .gesture(DragGesture(minimumDistance: 1).onChanged { pull($0, size) }.onEnded { _ in drag = nil }, including: cropping && !saving ? .all : .none)
                    .frame(width: g.size.width, height: g.size.height)
                } else {
                    ProgressView().frame(width: g.size.width, height: g.size.height)
                }
            }
            .padding(10)
            Picker("", selection: $cropping) {
                Text("Crop").tag(true)
                Text("Adjust").tag(false)
            }
            .pickerStyle(.segmented).labelsHidden().frame(width: 200)
            VStack(spacing: 10) {
                if cropping {
                    HStack {
                        Button { left() } label: { Label("Turn Left", systemImage: "rotate.left") }.labelStyle(.iconOnly).help("Turn left")
                        Picker("Shape", selection: Binding(get: { ratio }, set: { ratio = $0; crop(nil, "inside", 0, 0, shape) })) {
                            ForEach(Self.ratios, id: \.1) { Text($0.0).tag($0.1) }
                        }
                        .pickerStyle(.segmented).labelsHidden()
                    }
                    line("Straighten", $edit.straighten, 45)
                } else {
                    line("Light", $edit.light, 100)
                    line("Contrast", $edit.contrast, 100)
                    line("Colour", $edit.colour, 100)
                }
            }
            .frame(width: 480, height: 96, alignment: .top)
            HStack {
                Text("The photo as it is now stays under Get Info, Earlier versions.").font(.caption).foregroundStyle(.secondary)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button("Reset") { (edit, ratio) = (start, 0) }.disabled(edit == start)
                Button("Cancel") { model.editing = nil }.keyboardShortcut(.cancelAction)
                Button("Save") {
                    saving = true
                    Task { _ = await model.saveEdit(file, edit); saving = false }
                }
                .keyboardShortcut(.defaultAction).disabled(edit == start || drawn == nil)
            }
        }
        .disabled(saving)
        .padding(20)
        .frame(minWidth: 720, idealWidth: 820, minHeight: 540, idealHeight: 620)
        .onAppear { edit = start; draw() }
        .onChange(of: look) { _ in draw() }
        .alert(model.trouble?.text ?? "", isPresented: Binding(get: { model.trouble != nil }, set: { if !$0 { model.trouble = nil; if drawn == nil { model.editing = nil } } })) { Button("OK") {} }
    }

    /// Everything but the crop, which is only a frame over it.
    private var look: Edit {
        var e = edit
        e.crop = start.crop
        return e
    }
    private func draw() {
        again = true
        guard !drawing else { return }
        drawing = true
        Task {
            while again {
                again = false
                await model.guarded {
                    let path = try await Engine.object("preview", ["key": file.key, "edit": look.request])["path"] as? String ?? ""
                    if let image = await Pictures.whole(path) { drawn = image }
                }
            }
            drawing = false
        }
    }

    private func line(_ words: String, _ value: Binding<Double>, _ most: Double) -> some View {
        let fine = most == 45
        return HStack {
            Text(words).frame(width: 80, alignment: .leading)
            Slider(value: Binding(get: { value.wrappedValue }, set: { value.wrappedValue = fine ? ($0 * 2).rounded() / 2 : $0.rounded() }), in: -most...most).accessibilityLabel(words)
            Text(fine ? String(format: "%.1f°", value.wrappedValue) : String(Int(value.wrappedValue))).monospacedDigit().foregroundStyle(.secondary).frame(width: 48, alignment: .trailing)
        }
    }
    private func left() {
        edit.turn = (edit.turn + 270) % 360
        crop(nil, "inside", 0, 0, 1 / shape)
    }
    private func crop(_ from: CGRect?, _ grip: String, _ dx: Double, _ dy: Double, _ shape: Double) {
        var fields: [String: Any] = ["shape": shape, "grip": grip, "dx": dx, "dy": dy]
        if ratio != 0 { fields["ratio"] = ratio < 0 ? shape : ratio }
        if let from { fields["from"] = Edit.parts(from) }
        let c = Engine.now("crop", fields)
        guard let x = c["x"] as? Double, let y = c["y"] as? Double, let w = c["w"] as? Double, let h = c["h"] as? Double else { return }
        edit.crop = CGRect(x: x, y: y, width: w, height: h)
    }
    /// A corner is caught from a little around it; anywhere else inside moves the box.
    private func pull(_ d: DragGesture.Value, _ size: CGSize) {
        if drag == nil {
            let r = shown(size), p = d.startLocation
            let corners: [(CGPoint, String)] = [
                (CGPoint(x: r.minX, y: r.minY), "topLeft"), (CGPoint(x: r.maxX, y: r.minY), "topRight"), (CGPoint(x: r.minX, y: r.maxY), "bottomLeft"), (CGPoint(x: r.maxX, y: r.maxY), "bottomRight"),
            ]
            func away(_ c: CGPoint) -> CGFloat { hypot(c.x - p.x, c.y - p.y) }
            guard let near = corners.min(by: { away($0.0) < away($1.0) }) else { return }
            if away(near.0) < 28 { drag = (edit.crop, near.1) } else if r.contains(p) { drag = (edit.crop, "inside") } else { return }
        }
        if let drag { crop(drag.from, drag.grip, Double(d.translation.width / size.width), Double(d.translation.height / size.height), shape) }
    }
    /// The crop's box, in points.
    private func shown(_ size: CGSize) -> CGRect {
        CGRect(x: edit.crop.minX * size.width, y: edit.crop.minY * size.height, width: edit.crop.width * size.width, height: edit.crop.height * size.height)
    }
    private func box(_ size: CGSize) -> some View {
        let r = shown(size)
        return ZStack {
            Path { p in p.addRect(CGRect(origin: .zero, size: size)); p.addRect(r) }.fill(Color.black.opacity(0.6), style: FillStyle(eoFill: true))
            Path { p in
                for i in 1..<3 {
                    let part = CGFloat(i) / 3, x = r.minX + r.width * part, y = r.minY + r.height * part
                    p.move(to: CGPoint(x: x, y: r.minY)); p.addLine(to: CGPoint(x: x, y: r.maxY))
                    p.move(to: CGPoint(x: r.minX, y: y)); p.addLine(to: CGPoint(x: r.maxX, y: y))
                }
            }
            .stroke(Color.white.opacity(0.45), lineWidth: 1)
            Path { $0.addRect(r) }.stroke(Color.white, lineWidth: 1)
            Path { p in
                let corners: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [(r.minX, r.minY, 1, 1), (r.maxX, r.minY, -1, 1), (r.minX, r.maxY, 1, -1), (r.maxX, r.maxY, -1, -1)]
                for (x, y, sx, sy) in corners {
                    p.move(to: CGPoint(x: x + sx * 20, y: y)); p.addLine(to: CGPoint(x: x, y: y)); p.addLine(to: CGPoint(x: x, y: y + sy * 20))
                }
            }
            .stroke(Color.white, lineWidth: 4)
        }
        .accessibilityHidden(true)
    }
}

// MARK: Memories

struct MemoriesRow: View {
    @ObservedObject var model: Model
    var body: some View {
        Text(model.day).font(.title3.bold())
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 16) {
                ForEach(model.memories) { y in
                    let cover = y.files.first { $0.kind == "photo" } ?? y.files[0]
                    Button { if cover.kind == "photo" { model.view(cover, in: y.files) } else { Task { await model.open(.file(cover)) } } } label: { card(y, cover) }.buttonStyle(.plain)
                }
            }
        }
    }
    private func card(_ y: Memory, _ cover: Item) -> some View {
        Preview(file: cover).frame(width: 230, height: 140)
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(y.title).font(.headline)
                    Text("\(y.date.formatted(date: .long, time: .omitted)) · \(count(y.files.count))").font(.caption).lineLimit(1)
                }
                .foregroundStyle(.white).padding(EdgeInsets(top: 28, leading: 12, bottom: 10, trailing: 12)).frame(maxWidth: .infinity, alignment: .leading)
                .background(LinearGradient(colors: [.clear, .black.opacity(0.75)], startPoint: .top, endPoint: .bottom))
            }
            .clipShape(RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
    }
}

import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// One photo of a page, and the finished page once it's made.
struct Paper: Identifiable {
    let id: String
    let photo: String
    var corners: [CGPoint]
    var look: String
    var made: [String: Any]?

    init(_ a: [String: Any]) {
        id = a["id"] as? String ?? ""
        photo = a["photo"] as? String ?? ""
        corners = Self.points(a["corners"]) ?? Self.all
        look = a["look"] as? String ?? "color"
    }
    static let all = [CGPoint(x: 0, y: 0), CGPoint(x: 1, y: 0), CGPoint(x: 1, y: 1), CGPoint(x: 0, y: 1)]
    static func points(_ a: Any?) -> [CGPoint]? {
        guard let all = a as? [[Double]], all.count == 4 else { return nil }
        return all.map { CGPoint(x: $0[0], y: $0[1]) }
    }
    var parts: [[Double]] { corners.map { [Double($0.x), Double($0.y)] } }
}

/// Paper to one PDF: photos of pages, whose edges are checked by the person. The engine does the drawing.
@MainActor
final class Scanner: ObservableObject {
    static let looks = [("color", "Color"), ("gray", "Grayscale"), ("bw", "Black & White"), ("photo", "As Photographed")]
    private unowned let model: Model
    @Published var pages: [Paper] = []
    /// Photos still to be checked.
    @Published private(set) var queue: [Paper] = []
    @Published var now: Paper?
    /// The page's place, when it was there already.
    @Published private(set) var editing: Int?
    @Published var name = ""
    /// What it's doing.
    @Published private(set) var busy: String?
    @Published private(set) var saving: String?
    @Published var leaving = false
    private var folder = "/"
    /// Goes up when it closes: answers that come later are for nobody.
    private var turn = 0
    private var ops = 0

    init(_ model: Model) { self.model = model }

    func start(_ folder: String) {
        forget()
        self.folder = folder
        model.scanning = true
    }
    /// Nothing of the last scan stays.
    func forget() {
        turn += 1
        (pages, queue, now, editing, name, busy, saving, leaving) = ([], [], nil, nil, "", nil, nil, false)
        model.scanning = false
    }
    func close() {
        forget()
        Task { _ = try? await Engine.ask("scanClose") }
    }
    /// This photo isn't used; a page that was opened again stays as it was.
    func back() {
        guard busy == nil else { return }
        if now != nil {
            (now, editing) = (nil, nil)
            next()
        } else if pages.isEmpty { close() } else { leaving = true }
    }
    private func next() { if now == nil, !queue.isEmpty { now = queue.removeFirst() } }
    func change(_ i: Int) { (now, editing) = (pages[i], i) }
    func move(_ i: Int, by step: Int) { if pages.indices.contains(i + step) { pages.swapAt(i, i + step) } }

    private func doing(_ words: String, _ work: () async throws -> Void) async {
        guard busy == nil else { return }
        let mine = turn
        busy = words
        await model.guarded(work)
        guard mine == turn else { return }
        (busy, saving) = (nil, nil)
        next()
    }

    func choose() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.image]
        panel.message = "Choose a photo of each page."
        guard panel.runModal() == .OK else { return }
        let all = panel.urls.map(\.path)
        Task { await add(all) }
    }
    /// Nil, on the made-up account: a made-up page.
    func add(_ paths: [String?]) async {
        let mine = turn
        await doing("Opening…") {
            for path in paths {
                await model.guarded {
                    let a: [String: Any]
                    do {
                        a = try await Engine.object("scanAdd", path.map { ["path": $0] } ?? [:])
                    } catch let p as Engine.Problem where p.code == "SCAN_PICTURE" && path != nil {
                        // The Mac knows more kinds, like HEIC.
                        guard let path, let copy = await Self.drawn(path) else { throw p }
                        defer { try? FileManager.default.removeItem(atPath: copy) }
                        a = try await Engine.object("scanAdd", ["path": copy])
                    }
                    guard mine == turn else { return }
                    if name.isEmpty { name = a["name"] as? String ?? "" }
                    queue.append(Paper(a))
                }
            }
        }
    }
    private static func drawn(_ path: String) async -> String? {
        guard let image = await Pictures.whole(path) else { return nil }
        return await Task.detached(priority: .userInitiated) { () -> String? in
            let to = FileManager.default.temporaryDirectory.appendingPathComponent("scan-\(UUID().uuidString).jpg")
            guard let out = CGImageDestinationCreateWithURL(to as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
            return CGImageDestinationFinalize(out) ? to.path : nil
        }.value
    }

    func turnPage() async {
        guard let p = now else { return }
        await doing("Turning…") {
            var a = Paper(try await Engine.object("scanTurn", ["id": p.id, "corners": p.parts]))
            a.look = p.look
            if now?.id == p.id { now = a }
        }
    }
    /// The engine says where the corner may go.
    func put(_ i: Int, _ x: Double, _ y: Double) {
        guard let p = now, let to = Paper.points(Engine.value("scanCorner", ["corners": p.parts, "at": i, "to": [x, y]])) else { return }
        now?.corners = to
    }
    func keep() async {
        guard var p = now else { return }
        await doing("Making the page…") {
            p.made = try await Engine.object("scanPage", ["id": p.id, "corners": p.parts, "look": p.look])
            guard now?.id == p.id else { return }
            // The next ones look the same, until another look is picked.
            for i in queue.indices { queue[i].look = p.look }
            if let i = editing, pages.indices.contains(i) { pages[i] = p } else { pages.append(p) }
            (now, editing) = (nil, nil)
        }
    }
    func save() async {
        ops += 1
        let (op, mine) = ("scan\(ops)", turn)
        await doing("Saving…") {
            saving = op
            try await Engine.ask("scanSave", ["pages": pages.compactMap(\.made), "name": name, "folder": folder, "op": op])
            guard mine == turn else { return }
            close()
            model.say(Said(words: "The scan is saved"))
            await model.show()
        }
    }
    func stop() {
        guard let op = saving else { return }
        Task { _ = try? await Engine.ask("cancel", ["op": op]) }
    }
}

struct ScanSheet: View {
    @ObservedObject var model: Model
    @ObservedObject var scanner: Scanner

    private var title: String {
        if scanner.now == nil { return "Scan a Document" }
        if scanner.editing != nil { return "Edit Page" }
        return scanner.queue.isEmpty ? "Check the Edges" : "Check the Edges (\(scanner.queue.count + 1) to go)"
    }

    var body: some View {
        VStack(spacing: 14) {
            Text(title).font(.headline)
            Group {
                if let busy = scanner.busy {
                    VStack(spacing: 14) {
                        ProgressView()
                        Text(busy)
                    }
                } else if let p = scanner.now {
                    Edges(scanner: scanner, paper: p).id(p.id)
                } else if scanner.pages.isEmpty { start } else { pages }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            buttons
        }
        .padding(20)
        .frame(minWidth: 720, idealWidth: 820, minHeight: 540, idealHeight: 620)
        .interactiveDismissDisabled()
        .alert("Leave the scanner?", isPresented: $scanner.leaving) {
            Button("Leave", role: .destructive) { scanner.close() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The pages you scanned haven't been saved.") }
        .alert(model.trouble?.text ?? "", isPresented: Binding(get: { model.trouble != nil }, set: { if !$0 { model.trouble = nil } })) { Button("OK") {} }
    }

    private var start: some View {
        VStack(spacing: 12) {
            Image(systemName: "doc.viewfinder").font(.system(size: 52)).foregroundStyle(.secondary).accessibilityHidden(true)
            Text("Choose a photo of each page. The edges are found and straightened, and the pages become one PDF. It all happens on this Mac.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
            Button("Choose Photos…") { scanner.choose() }.controlSize(.large).keyboardShortcut(.defaultAction)
        }
    }

    private var pages: some View {
        VStack(spacing: 14) {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 190), spacing: 14)], spacing: 14) {
                    ForEach(Array(scanner.pages.enumerated()), id: \.element.id) { i, p in
                        VStack(spacing: 6) {
                            Button { scanner.change(i) } label: { Photo(path: p.made?["path"] as? String ?? "").frame(height: 190).frame(maxWidth: .infinity) }
                                .buttonStyle(.plain).help("Change this page").accessibilityLabel("Change page \(i + 1)")
                            HStack(spacing: 10) {
                                tool("Move Earlier", "chevron.left", i) { scanner.move(i, by: -1) }.disabled(i == 0)
                                Text("\(i + 1)").monospacedDigit()
                                tool("Move Later", "chevron.right", i) { scanner.move(i, by: 1) }.disabled(i == scanner.pages.count - 1)
                                tool("Remove", "trash", i) { scanner.pages.remove(at: i) }
                            }
                        }
                    }
                }
                .padding(4)
            }
            HStack {
                Text("Name")
                TextField("Name", text: $scanner.name).textFieldStyle(.roundedBorder).labelsHidden()
                Button("Add Photos…") { scanner.choose() }
            }
            .frame(maxWidth: 520)
        }
    }
    private func tool(_ words: String, _ symbol: String, _ i: Int, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Image(systemName: symbol) }.buttonStyle(.borderless).help(words).accessibilityLabel("\(words), page \(i + 1)")
    }

    private var buttons: some View {
        HStack {
            Spacer()
            if scanner.busy != nil {
                Button("Cancel") { scanner.stop() }.keyboardShortcut(.cancelAction).disabled(scanner.saving == nil)
            } else {
                Button("Cancel") { scanner.back() }.keyboardShortcut(.cancelAction)
                if scanner.now != nil {
                    Button("Done") { Task { await scanner.keep() } }.keyboardShortcut(.defaultAction)
                } else if !scanner.pages.isEmpty {
                    Button("Save") { Task { await scanner.save() } }.keyboardShortcut(.defaultAction)
                }
            }
        }
    }

    /// A picture the engine made, once it's read.
    private struct Photo: View {
        let path: String
        @State private var image: CGImage?
        var body: some View {
            ZStack {
                if let image { Image(decorative: image, scale: 1).resizable().interpolation(.high).scaledToFit().shadow(radius: 2) }
            }
            .task(id: path) { image = await Pictures.whole(path, most: 800) }
        }
    }
}

/// The photo with its four corners, and what the page should look like.
private struct Edges: View {
    @ObservedObject var scanner: Scanner
    let paper: Paper
    @State private var image: CGImage?
    @State private var drag: (corner: Int, from: CGPoint)?

    var body: some View {
        VStack(spacing: 12) {
            GeometryReader { g in
                if let image {
                    let aspect = CGFloat(image.width) / CGFloat(image.height)
                    let wide: CGFloat = max(1, min(g.size.width - 40, (g.size.height - 40) * aspect))
                    let size = CGSize(width: wide, height: wide / aspect)
                    ZStack {
                        Image(decorative: image, scale: 1).resizable().interpolation(.high)
                        outline(size)
                    }
                    .frame(width: size.width, height: size.height)
                    .contentShape(Rectangle().inset(by: -20))
                    .gesture(DragGesture(minimumDistance: 0).onChanged { pull($0, size) }.onEnded { _ in drag = nil })
                    .frame(width: g.size.width, height: g.size.height)
                } else {
                    ProgressView().frame(width: g.size.width, height: g.size.height)
                }
            }
            HStack(spacing: 14) {
                Button { Task { await scanner.turnPage() } } label: { Label("Turn", systemImage: "rotate.right") }.keyboardShortcut("r")
                Picker("Look", selection: Binding(get: { paper.look }, set: { scanner.now?.look = $0 })) {
                    ForEach(Scanner.looks, id: \.0) { Text($0.1).tag($0.0) }
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                Button("Whole Photo") { scanner.now?.corners = Paper.all }
            }
        }
        .task { image = await Pictures.whole(paper.photo) }
    }

    private func at(_ size: CGSize) -> [CGPoint] { paper.corners.map { CGPoint(x: $0.x * size.width, y: $0.y * size.height) } }
    private func pull(_ d: DragGesture.Value, _ size: CGSize) {
        if drag == nil {
            let all = at(size), p = d.startLocation
            func away(_ i: Int) -> CGFloat { hypot(all[i].x - p.x, all[i].y - p.y) }
            guard let near = (0..<4).min(by: { away($0) < away($1) }), away(near) < 40 else { return }
            drag = (near, all[near])
        }
        if let drag { scanner.put(drag.corner, Double((drag.from.x + d.translation.width) / size.width), Double((drag.from.y + d.translation.height) / size.height)) }
    }
    private func outline(_ size: CGSize) -> some View {
        let all = at(size)
        let blue = Color(red: 0.18, green: 0.44, blue: 0.88)
        return ZStack {
            Path { p in p.addRect(CGRect(origin: .zero, size: size)); p.addLines(all); p.closeSubpath() }.fill(Color.black.opacity(0.5), style: FillStyle(eoFill: true))
            Path { p in p.addLines(all); p.closeSubpath() }.stroke(blue, lineWidth: 2)
            ForEach(0..<4, id: \.self) { i in
                Circle().fill(Color.white).overlay(Circle().strokeBorder(blue, lineWidth: 3))
                    .frame(width: drag?.corner == i ? 24 : 18, height: drag?.corner == i ? 24 : 18)
                    .position(all[i])
                    .accessibilityElement()
                    .accessibilityLabel(["Top left corner", "Top right corner", "Bottom right corner", "Bottom left corner"][i])
                    .accessibilityValue("\(Int(paper.corners[i].x * 100))% across, \(Int(paper.corners[i].y * 100))% down")
            }
        }
    }
}

import AppKit
import MapKit
import SwiftUI

/// Photos taken near each other: either `bounds` (south, west, north, east) to go closer to, or the `keys` of what to open.
struct Pin: Hashable {
    let lat: Double, lon: Double, count: Int, cover: Item, bounds: [Double], keys: [String]
    init(_ a: [String: Any]) {
        lat = (a["lat"] as? NSNumber)?.doubleValue ?? 0
        lon = (a["lon"] as? NSNumber)?.doubleValue ?? 0
        count = a["count"] as? Int ?? 1
        cover = Item(a["cover"] as? [String: Any] ?? [:])
        bounds = numbers(a["bounds"])
        keys = a["keys"] as? [String] ?? []
    }
    var words: String { count == 1 ? cover.name : "\(count) photos" }
}
private func numbers(_ a: Any?) -> [Double] { (a as? [NSNumber] ?? []).map(\.doubleValue) }

/// What the map shows, and reading older photos for where they were taken.
@MainActor
final class Atlas: ObservableObject {
    /// Somewhere to go: all of it on screen, but no nearer than this.
    struct Aim: Equatable {
        let id = UUID()
        let bounds: [Double]
        let most: Double
        let moving: Bool
    }

    private unowned let model: Model
    @Published private(set) var pins: [Pin] = []
    @Published private(set) var count = 0
    @Published private(set) var waiting = 0
    @Published private(set) var bytes: Int64 = 0
    @Published private(set) var asked = false
    @Published private(set) var aim: Aim?
    /// The name to stop it by, and how far it is.
    @Published private(set) var finding: String?
    @Published private(set) var far = ""
    private var stopped = false
    private var turn = 0
    private var ops = 0
    private var zoom = 1

    init(_ model: Model) { self.model = model }

    func near(_ zoom: Int) {
        guard zoom != self.zoom, aim != nil else { return }
        self.zoom = zoom
        Task { await load() }
    }
    func load() async {
        turn += 1
        let mine = turn
        await model.guarded {
            let a = try await Engine.object("places", ["zoom": self.zoom])
            guard mine == self.turn else { return }
            self.pins = (a["pins"] as? [[String: Any]] ?? []).map { Pin($0) }
            (self.count, self.waiting, self.bytes) = (a["count"] as? Int ?? 0, a["waiting"] as? Int ?? 0, (a["bytes"] as? NSNumber)?.int64Value ?? 0)
            self.asked = true
            // The first look is at all of them.
            let all = numbers(a["bounds"])
            if self.aim == nil, all.count == 4 { self.aim = Aim(bounds: all, most: 12, moving: false) }
        }
        // Many of them: the person is asked first.
        if mine == turn, (1...40).contains(waiting), finding == nil, !stopped { Task { await find() } }
    }

    func find() async {
        guard finding == nil else { return }
        ops += 1
        let op = "map\(ops)"
        (finding, far) = (op, "Finding places in your photos…")
        let watch = Task {
            var i = 0
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 400_000_000)
                let p = try? await Engine.object("progress", ["op": op])
                guard !Task.isCancelled, finding == op else { return }
                if let total = p?["total"] as? Int, total > 0 { far = "Finding places in your photos… \(p?["done"] as? Int ?? 0) of \(total)" }
                i += 1
                // Those found so far, now and then.
                if i % 12 == 0 { await load() }
            }
        }
        let fine = await model.guarded { try await Engine.ask("findPlaces", ["op": op]) }
        watch.cancel()
        guard finding == op else { return }
        finding = nil
        // Not over and over by itself.
        if !fine { stopped = true }
        await load()
    }
    func stop() {
        stopped = true
        cancel()
    }
    private func cancel() {
        guard let op = finding else { return }
        Task { _ = try? await Engine.ask("cancel", ["op": op]) }
    }
    /// Another place: reading photos stops.
    func leave() {
        turn += 1
        cancel()
        (finding, stopped, aim, zoom, asked) = (nil, false, nil, 1, false)
    }
    /// Nothing of the last account stays.
    func forget() {
        leave()
        (pins, count, waiting) = ([], 0, 0)
    }

    func press(_ p: Pin) async {
        if p.bounds.count == 4 {
            aim = Aim(bounds: p.bounds, most: 17, moving: true)
            return
        }
        await model.guarded {
            let files = (try await Engine.ask("look", ["keys": p.keys]) as? [[String: Any]] ?? []).map { Item($0) }
            if let first = files.first { self.model.view(first, in: files) }
        }
    }
}

/// Photos on Apple's map, by where they were taken.
struct PlacesPage: View {
    @ObservedObject var atlas: Atlas
    let shown: Shown

    var body: some View {
        Group {
            if atlas.asked && atlas.count == 0 && atlas.waiting == 0 && atlas.finding == nil {
                Message(symbol: "mappin.and.ellipse", title: "No photos with a location yet", text: "Photos taken with location turned on (most phones do this) show up here.")
            } else {
                VStack(spacing: 0) {
                    if atlas.finding != nil || atlas.waiting > 0 {
                        HStack {
                            if atlas.finding != nil {
                                Text(atlas.far)
                                Spacer()
                                Button("Stop") { atlas.stop() }
                            } else {
                                Text("\(atlas.waiting) older photo\(atlas.waiting == 1 ? "" : "s") may have a location. Finding it reads the start of each one (about \(size(atlas.bytes))).")
                                Spacer()
                                Button("Find Places") { Task { await atlas.find() } }
                            }
                        }
                        .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.5))
                        Divider()
                    }
                    MapView(atlas: atlas, pins: atlas.pins, aim: atlas.aim)
                    Text("The map comes from Apple, which sees the area you look at, never your photos.").font(.caption).foregroundStyle(.secondary).padding(6)
                }
            }
        }
        .task(id: shown) { await atlas.load() }
    }
}

private final class Mark: NSObject, MKAnnotation {
    let pin: Pin
    let coordinate: CLLocationCoordinate2D
    init(_ pin: Pin) {
        self.pin = pin
        coordinate = CLLocationCoordinate2D(latitude: pin.lat, longitude: pin.lon)
    }
}

/// A small picture with a white edge, and how many there are.
private struct PinPicture: View {
    let pin: Pin
    var body: some View {
        Preview(file: pin.cover, small: true).frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 9))
            .padding(3).background(.white, in: RoundedRectangle(cornerRadius: 12)).shadow(color: .black.opacity(0.35), radius: 4, y: 2)
            .overlay(alignment: .topTrailing) {
                if pin.count > 1 {
                    Text(pin.count > 999 ? "999+" : "\(pin.count)").font(.caption.bold().monospacedDigit()).foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 1).background(Color.accentColor, in: Capsule()).offset(x: 6, y: -6)
                }
            }
            .frame(width: 72, height: 72)
    }
}

private final class PinView: MKAnnotationView {
    private var picture: NSHostingView<PinPicture>?
    func show(_ pin: Pin) {
        picture?.removeFromSuperview()
        let v = NSHostingView(rootView: PinPicture(pin: pin))
        v.frame = NSRect(x: 0, y: 0, width: 72, height: 72)
        frame.size = v.frame.size
        addSubview(v)
        picture = v
        canShowCallout = false
        collisionMode = .none
        displayPriority = .required
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(pin.words)
        toolTip = pin.words
    }
    /// The picture doesn't take the click: the map does.
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
}

/// Says when it has a size: only then can it be told where to look.
private final class SizedMap: MKMapView {
    var sized: (() -> Void)?
    override func layout() {
        super.layout()
        if bounds.width > 0 { sized?() }
    }
}

private struct MapView: NSViewRepresentable {
    let atlas: Atlas, pins: [Pin], aim: Atlas.Aim?

    @MainActor
    final class Coordinator: NSObject, MKMapViewDelegate {
        let atlas: Atlas
        private var marks: [Pin: Mark] = [:]
        private var aimed: UUID?
        init(_ atlas: Atlas) { self.atlas = atlas }

        func put(_ pins: [Pin], on map: MKMapView) {
            let now = Set(pins)
            let gone = marks.filter { !now.contains($0.key) }
            map.removeAnnotations(Array(gone.values))
            for p in gone.keys { marks[p] = nil }
            let new = now.filter { marks[$0] == nil }.map(Mark.init)
            for m in new { marks[m.pin] = m }
            map.addAnnotations(new)
        }
        func go(_ aim: Atlas.Aim?, on map: MKMapView) {
            guard let aim, aim.id != aimed, map.bounds.width > 0, map.bounds.height > 0 else { return }
            aimed = aim.id
            let (south, west, north, east) = (aim.bounds[0], aim.bounds[1], aim.bounds[2], aim.bounds[3])
            let center = CLLocationCoordinate2D(latitude: (south + north) / 2, longitude: (west + east) / 2)
            // How much is on screen at the nearest it may go.
            let (across, down) = (Double(map.bounds.width), Double(map.bounds.height))
            let wide: Double = 360 * across / (512 * pow(2, aim.most))
            let high: Double = wide * down / across * cos(center.latitude * .pi / 180)
            let span = MKCoordinateSpan(latitudeDelta: min(150, max(high, (north - south) * 1.5)), longitudeDelta: min(300, max(wide, (east - west) * 1.5)))
            map.setRegion(map.regionThatFits(MKCoordinateRegion(center: center, span: span)), animated: aim.moving)
        }

        func mapView(_ map: MKMapView, regionDidChangeAnimated animated: Bool) {
            guard aimed != nil, map.bounds.width > 0, map.region.span.longitudeDelta > 0 else { return }
            let zoom: Double = log2(360 * Double(map.bounds.width) / 512 / map.region.span.longitudeDelta)
            atlas.near(Int(zoom.rounded()))
        }
        func mapView(_ map: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            guard let m = annotation as? Mark else { return nil }
            let v = map.dequeueReusableAnnotationView(withIdentifier: "pin") as? PinView ?? PinView(annotation: m, reuseIdentifier: "pin")
            v.annotation = m
            v.show(m.pin)
            return v
        }
        func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
            guard let m = view.annotation as? Mark else { return }
            map.deselectAnnotation(m, animated: false)
            Task { await atlas.press(m.pin) }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(atlas) }
    func makeNSView(context: Context) -> SizedMap {
        let map = SizedMap()
        map.delegate = context.coordinator
        map.showsZoomControls = true
        map.showsScale = true
        map.isPitchEnabled = false
        map.isRotateEnabled = false
        map.pointOfInterestFilter = .excludingAll
        return map
    }
    func updateNSView(_ map: SizedMap, context: Context) {
        let (it, aim) = (context.coordinator, aim)
        map.sized = { [weak map] in if let map { it.go(aim, on: map) } }
        it.go(aim, on: map)
        it.put(pins, on: map)
    }
}

import AppKit
import AVFoundation
import QuickLookThumbnailing
import SwiftUI
import UniformTypeIdentifiers

/// An upload that stopped half-way.
struct Unfinished: Identifiable {
    let id = UUID()
    let fields: [String: Any]
    var name: String { fields["name"] as? String ?? "" }
    /// Whether the file is still where it was, and the same.
    var there: Bool { fields["there"] as? Bool ?? false }
    var about: String {
        func n(_ k: String) -> String { size((fields[k] as? NSNumber)?.int64Value ?? 0) }
        return there ? "\(n("done")) of \(n("size")) sent" : "The file changed, or isn't where it was"
    }
}

/// Uploading: files, whole folders, what's pasted, and going on with what stopped.
extension Model {
    static var window: NSWindow? { NSApp.mainWindow ?? NSApp.windows.first { $0.isVisible && $0.sheetParent == nil && $0.toolbar != nil } }

    func pick() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = true
        panel.message = "Choose files or whole folders."
        panel.prompt = "Upload"
        guard panel.runModal() == .OK else { return }
        let urls = panel.urls
        Task { await upload(urls) }
    }

    /// Finds the files, asks about names that are taken, and uploads one after the other. Answers whether all of it is stored.
    @discardableResult
    func upload(_ urls: [URL]) async -> Bool {
        guard loaded, !inTrash, !urls.isEmpty else { return false }
        let hidden = place.view == "vault"
        if shut {
            say(Said(words: "Unlock the vault first"))
            return false
        }
        if inSpace, closed {
            say(Said(words: "Only the owner adds files to this space"))
            return false
        }
        var plan: [[String: Any]] = []
        // Outside a folder they go to the top one.
        let folder = here
        guard await guarded({ plan = try await Engine.ask("plan", ["paths": urls.map(\.path), "folder": folder, "vault": hidden]) as? [[String: Any]] ?? [] }) else { return false }
        if plan.isEmpty {
            say(Said(words: "There are no files in it"))
            return false
        }
        let taken = plan.filter { $0["existing"] is String }
        if !taken.isEmpty, let window = Self.window {
            let ask = Logo.alert()
            ask.messageText = taken.count == 1 ? "“\(taken[0]["name"] as? String ?? "")” is already here" : "\(count(taken.count)) are already here"
            ask.informativeText = "Replacing keeps the ones that are here as earlier versions."
            for words in ["Replace", "Keep Both", "Cancel"] { ask.addButton(withTitle: words) }
            switch await ask.beginSheetModal(for: window) {
            case .alertFirstButtonReturn: break
            case .alertSecondButtonReturn: for i in plan.indices { plan[i]["existing"] = nil }
            default: return false
            }
        }
        return await send(plan)
    }

    @discardableResult
    func send(_ plan: [[String: Any]]) async -> Bool {
        sending += 1
        (unfinished, vaultLeft) = ([], [])
        var sent = 0
        let sizes = plan.compactMap { ($0["size"] as? NSNumber)?.int64Value }
        await job("Uploading") { op in
            // As many at once as the settings say. To the person it's one job: the engine adds up what has the same name.
            var (next, stored, wrong) = (0, Int64(0), nil as Error?)
            var left: [[String: String]] = []
            let whole = sizes.count == plan.count ? sizes.reduce(0, +) : nil
            if let whole { self.batch(op, 0, whole) }
            @MainActor func work() async {
                while wrong == nil, next < plan.count {
                    let p = plan[next]
                    next += 1
                    let (path, name) = (p["path"] as? String ?? "", p["name"] as? String ?? "")
                    // The vault can be locked while it's still going: then its names aren't for everyone.
                    let hidden = p["vault"] as? Bool ?? false
                    let called = hidden ? "a private file" : name
                    self.retitle(op, plan.count > 1 ? "Uploading \(called) (\(next) of \(plan.count))" : "Uploading \(called)")
                    let film = await Film.look(URL(fileURLWithPath: path))
                    defer { if let t = film.picture { try? FileManager.default.removeItem(atPath: t) } }
                    var fields: [String: Any] = ["path": path, "name": name, "folder": p["folder"] ?? "/", "vault": hidden, "op": op]
                    fields["replace"] = p["existing"] as? String
                    fields["thumb"] = film.picture
                    fields["video"] = film.video
                    do { try await Engine.ask("upload", fields) } catch {
                        // Only this one can't go: the others do.
                        if let x = error as? Engine.Problem, x.code == "APP" { left.append(["name": called, "text": x.text]); continue }
                        if wrong == nil { wrong = error }
                        return
                    }
                    sent += 1
                    stored += (p["size"] as? NSNumber)?.int64Value ?? 0
                    if let whole { self.batch(op, stored, whole) }
                    await self.show()
                }
            }
            let workers = (0..<min(max(self.wear.uploads, 1), 4, plan.count)).map { _ in Task { @MainActor in await work() } }
            for w in workers { await w.value }
            if let x = wrong as? Engine.Problem, x.code == "CANCELLED" {
                self.say(Said(words: "Upload stopped"))
                return
            }
            if let wrong { throw wrong }
            if !left.isEmpty {
                if sent > 0 { self.say(Said(words: "Uploaded \(count(sent))")) }
                throw Engine.Problem(text: try await Engine.ask("notSent", ["of": plan.count, "all": left]) as? String ?? left[0]["text"]!, code: "APP")
            }
            self.arrived(op, "Uploaded \(count(sent))")
            self.say(Said(words: "Uploaded \(count(sent))"))
        }
        sending -= 1
        await lookForUnfinished()
        return sent == plan.count
    }

    /// Files copied in Finder, or a picture copied anywhere.
    func paste() async {
        guard loaded, !inTrash else { return }
        let board = NSPasteboard.general
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            await upload(urls)
            return
        }
        guard let png = board.data(forType: .png) ?? NSImage(pasteboard: board)?.tiffRepresentation.flatMap({ NSBitmapImageRep(data: $0) })?.representation(using: .png, properties: [:]) else {
            return say(Said(words: "There's no file or picture to paste"))
        }
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let at = Self.cache.appendingPathComponent("pasted", isDirectory: true).appendingPathComponent("Pasted \(day.string(from: Date())).png")
        guard await guarded({
            try FileManager.default.createDirectory(at: at.deletingLastPathComponent(), withIntermediateDirectories: true)
            try png.write(to: at)
        }) else { return }
        if await upload([at]) { try? FileManager.default.removeItem(at: at) }
    }

    // MARK: What stopped

    /// Not while something uploads: that one isn't finished either.
    func lookForUnfinished() async {
        guard let all = try? await Engine.ask("unfinished") as? [[String: Any]] else { return }
        let v = try? await Engine.object("vault")
        unfinished = sending == 0 ? all.map { Unfinished(fields: $0) } : []
        vaultLeft = sending == 0 && v?["state"] as? String == "open" ? (v?["unfinished"] as? [[String: Any]] ?? []).map { (($0["done"] as? NSNumber)?.int64Value ?? 0, ($0["size"] as? NSNumber)?.int64Value ?? 0) } : []
    }
    func forget(_ u: Unfinished) async {
        await guarded { try await Engine.ask("dropUnfinished", u.fields.filter { ["name", "folder", "changed"].contains($0.key) }) }
        await lookForUnfinished()
    }
}

/// A small picture of a film, its size and its length. Also of photos the engine can't read by itself, like HEIC.
struct Film {
    var picture: String?, video: [Double]?

    static func look(_ url: URL) async -> Film {
        guard let type = UTType(filenameExtension: url.pathExtension) else { return Film() }
        let film = type.conforms(to: .movie)
        guard film || type.conforms(to: .image) && !["jpg", "jpeg", "png", "gif", "webp", "bmp"].contains(url.pathExtension.lowercased()) else { return Film() }
        var found = Film()
        if film {
            // Without these it's uploaded all the same.
            let asset = AVURLAsset(url: url)
            if let track = try? await asset.loadTracks(withMediaType: .video).first, let (natural, turn) = try? await track.load(.naturalSize, .preferredTransform), let length = try? await asset.load(.duration) {
                let s = natural.applying(turn)
                found.video = [abs(s.width).rounded(), abs(s.height).rounded(), length.seconds.isFinite ? length.seconds : 0]
            }
        }
        let ask = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 320, height: 320), scale: 1, representationTypes: .thumbnail)
        if let image = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: ask).cgImage, let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) {
            let to = await Model.cache.appendingPathComponent("film-\(UUID().uuidString).png")
            if (try? png.write(to: to)) != nil { found.picture = to.path }
        }
        return found
    }
}

struct LeftBar: View {
    @ObservedObject var model: Model
    var body: some View {
        let n = model.unfinished.count + model.vaultLeft.count
        if n > 0 {
            HStack {
                Image(systemName: "exclamationmark.arrow.circlepath")
                Text(n == 1 ? "An upload didn't finish." : "\(n) uploads didn't finish.")
                Spacer()
                Button("Show") { model.asking = .unfinished }
            }
            .padding(.horizontal, 16).padding(.vertical, 8).background(.quaternary.opacity(0.5))
            Divider()
        }
    }
}

struct UnfinishedSheet: View {
    @ObservedObject var model: Model
    let close: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Unfinished Uploads").font(.headline)
            ScrollView {
                VStack(spacing: 10) {
                    ForEach(model.vaultLeft.indices, id: \.self) { i in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Private file")
                                Text("\(size(model.vaultLeft[i].done)) of \(size(model.vaultLeft[i].size)) sent. Add the same file to the vault again to go on.").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer()
                            Button("Forget It") {
                                if model.unfinished.isEmpty { close() }
                                Task { await model.forgetPrivate() }
                            }
                        }
                    }
                    ForEach(model.unfinished) { u in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(u.name).lineLimit(1).truncationMode(.middle)
                                Text(u.about).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if u.there { Button("Go On") { close(); Task { await model.send([u.fields]) } } }
                            Button("Forget It") {
                                if model.unfinished.count + model.vaultLeft.count == 1 { close() }
                                Task { await model.forget(u) }
                            }
                        }
                    }
                }
            }
            .frame(maxHeight: 300).fixedSize(horizontal: false, vertical: true)
            HStack { Spacer(); Button("Done", action: close).keyboardShortcut(.defaultAction) }
        }
    }
}

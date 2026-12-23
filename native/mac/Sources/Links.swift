import AppKit
import SwiftUI

private let publicWarning = "Anyone who gets the link, or finds it, can see these photos in a web browser without Telegram. The link may be forwarded or picked up by search engines. Videos keep their file names and any location stored in them."

/// A link people can send files into a folder with.
struct UploadLink: Identifiable, Hashable {
    let code: String, url: String, label: String, folder: String, on: Bool, works: Bool, ends: String, words: String
    var id: String { code }
    init(_ a: [String: Any]) {
        code = a["code"] as? String ?? ""
        url = a["url"] as? String ?? ""
        label = a["label"] as? String ?? ""
        folder = a["folder"] as? String ?? ""
        on = a["on"] as? Bool ?? false
        works = a["works"] as? Bool ?? false
        ends = a["ends"] as? String ?? ""
        words = a["words"] as? String ?? ""
    }
}
/// The bot people send files to.
struct UploadBot: Hashable {
    let username: String, words: String, rejected: Bool
    init?(_ a: Any?) {
        guard let a = a as? [String: Any] else { return nil }
        username = a["username"] as? String ?? ""
        words = a["words"] as? String ?? ""
        rejected = a["status"] as? String == "rejected"
    }
}
/// A folder's photos, shown to people with a link.
struct Album: Identifiable, Hashable {
    let id: String, folder: String, title: String, link: String, open: Bool, page: String, words: String, add: String?
    init?(_ a: Any?) {
        guard let a = a as? [String: Any] else { return nil }
        id = a["id"] as? String ?? ""
        folder = a["folder"] as? String ?? ""
        title = a["title"] as? String ?? ""
        link = a["link"] as? String ?? ""
        open = a["public"] as? Bool ?? false
        page = a["page"] as? String ?? ""
        words = a["words"] as? String ?? ""
        add = a["add"] as? String
    }
}

private func said(_ e: Error) -> String { (e as? Engine.Problem)?.text ?? e.localizedDescription }

/// Copies the words, and says so for a moment.
private struct CopyButton: View {
    let words: String, label: String
    var symbol = false
    @State private var copied = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(words, forType: .string)
            copied = true
            Task {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                copied = false
            }
        } label: {
            if symbol { Image(systemName: copied ? "checkmark" : "doc.on.doc") } else { Text(copied ? "Copied" : "Copy") }
        }
        .help(label).accessibilityLabel(copied ? "Copied" : label)
    }
}
private struct LinkBox: View {
    let url: String
    var body: some View {
        HStack {
            Text(url).font(.system(.callout, design: .monospaced)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
        HStack {
            CopyButton(words: url, label: "Copy the link")
            if let u = URL(string: url) { ShareLink(item: u) { Text("Share…") } }
        }
    }
}
private struct WarningBox: View {
    let words: String
    var body: some View {
        Label { Text(words).font(.caption).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
            .padding(10).background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
    }
}
private struct WrongLine: View {
    let words: String?
    var body: some View {
        if let w = words { Text(w).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
    }
}

// MARK: Upload link of one folder

@MainActor struct UploadLinkSheet: View {
    @ObservedObject var model: Model
    let folder: Folder, close: () -> Void
    @State private var loaded = false
    @State private var bot: UploadBot?
    @State private var links: [UploadLink] = []
    @State private var made: UploadLink?
    @State private var name = ""
    @State private var days = 7
    @State private var working = false
    @State private var wrong: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Upload Link for “\(folder.name)”").font(.headline).lineLimit(1).truncationMode(.middle)
            if !loaded {
                if wrong == nil { ProgressView().controlSize(.small) }
            } else if let bot {
                if let made {
                    note("Send this link to the people who should add files. They open it in Telegram and send their photos, videos or files to @\(bot.username).")
                    LinkBox(url: made.url)
                    Text("\(made.ends). Turn it off or delete it any time in Settings, Sharing.").font(.caption).foregroundStyle(.secondary)
                } else {
                    note("Anyone with the link can send files into this folder through @\(bot.username). They can't see what's already here.")
                    TextField("Name people see", text: $name).textFieldStyle(.roundedBorder)
                    Picker("Link works for", selection: $days) {
                        Text("Until I turn it off").tag(0)
                        Text("1 day").tag(1)
                        Text("7 days").tag(7)
                        Text("30 days").tag(30)
                    }
                }
                let before = links.filter { $0.works && $0.folder == folder.path && $0.code != made?.code }
                if !before.isEmpty {
                    Text("Links already made for this folder").font(.subheadline.bold()).padding(.top, 6)
                    ForEach(before) { l in
                        HStack {
                            Text("\(l.label) · \(l.ends)").lineLimit(1)
                            Spacer()
                            CopyButton(words: l.url, label: "Copy link for \(l.label)")
                        }
                    }
                }
            } else {
                note("People send files to your own Telegram bot, and they land in this folder. Connect the bot first: it takes a minute.")
            }
            WrongLine(words: wrong)
            HStack {
                if working { ProgressView().controlSize(.small) }
                Spacer()
                if loaded, bot == nil {
                    Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                    Button("Set Up") { close(); model.tab = "sharing"; model.openSettings() }.keyboardShortcut(.defaultAction)
                } else if loaded, made == nil {
                    Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                    Button("Make Link") { Task { await make() } }.keyboardShortcut(.defaultAction).disabled(working)
                } else {
                    Button("Done", action: close).keyboardShortcut(.defaultAction)
                }
            }
        }
        .task {
            name = folder.name
            do { take(try await Engine.object("uploadLinks")) } catch { wrong = said(error) }
        }
    }
    private func note(_ words: String) -> some View { Text(words).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    private func take(_ a: [String: Any]) {
        bot = UploadBot(a["bot"])
        links = (a["links"] as? [[String: Any]] ?? []).map { UploadLink($0) }
        loaded = true
    }
    private func make() async {
        (working, wrong) = (true, nil)
        defer { working = false }
        do { made = UploadLink(try await Engine.object("uploadLinkMake", ["folder": folder.path, "name": name, "days": days])) } catch { wrong = said(error) }
    }
}

// MARK: Album link of one folder

@MainActor struct AlbumSheet: View {
    @ObservedObject var model: Model
    let folder: String, name: String, close: () -> Void
    @State private var loaded = false
    @State private var album: Album?
    @State private var photos = 0
    @State private var title = ""
    @State private var open = false
    /// What's being done, and how far it is.
    @State private var working: String?
    @State private var part: Double?
    @State private var wrong: String?
    @State private var switching = false
    @State private var stopping = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Album Link for “\(name)”").font(.headline).lineLimit(1).truncationMode(.middle)
            if !loaded {
                if wrong == nil { ProgressView().controlSize(.small) }
            } else if let album {
                note(album.words)
                LinkBox(url: album.link)
                if album.open {
                    Text("In a browser the photos are at \(album.page)").font(.caption).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    WarningBox(words: publicWarning)
                }
                HStack {
                    if let add = album.add { Button(add) { act("Adding to the album…", "albumAdd", ["id": album.id]) } }
                    Button(album.open ? "Make Private…" : "Make Public…") { switching = true }
                    Button("Stop Sharing…", role: .destructive) { stopping = true }
                }
                .disabled(working != nil)
                .confirmationDialog(album.open ? "Make this album private?" : "Make this album public?", isPresented: $switching) {
                    Button(album.open ? "Make Private" : "Make Public") { act(album.open ? "Making the album private…" : "Making the album public…", "albumPublic", ["id": album.id, "on": !album.open]) }
                } message: { Text(album.open ? "The public link stops working. You get a new private link that opens in Telegram." : publicWarning) }
                .confirmationDialog("Stop sharing this album?", isPresented: $stopping) {
                    Button("Stop Sharing", role: .destructive) {
                        close()
                        Task { await model.change("Stopping the Album Link", "albumStop", ["id": album.id]) { _ in Said(words: "The album isn't shared any more") } }
                    }
                } message: { Text("The link for “\(album.title)” stops working and the copies in it are deleted. Your own files stay.") }
            } else if photos == 0 {
                note("There are no photos or videos directly in this folder.")
            } else {
                note("Nimbus copies the photos and videos in this folder (\(photos)) into an album you can send to people. Your notes and tags stay private. Photos added later can be added with one click.")
                TextField("Album name", text: $title).textFieldStyle(.roundedBorder)
                Picker("Link", selection: $open) {
                    VStack(alignment: .leading) {
                        Text("Private link")
                        Text("Opens in Telegram. Only people you send it to can join.").font(.caption).foregroundStyle(.secondary)
                    }
                    .tag(false)
                    VStack(alignment: .leading) {
                        Text("Public link")
                        Text("Opens in any web browser, no Telegram needed.").font(.caption).foregroundStyle(.secondary)
                    }
                    .tag(true)
                }
                .pickerStyle(.radioGroup).labelsHidden()
                if open { WarningBox(words: publicWarning) }
            }
            if let working {
                VStack(alignment: .leading, spacing: 4) {
                    Text(working).font(.caption).foregroundStyle(.secondary)
                    if let part { ProgressView(value: part) } else { ProgressView().progressViewStyle(.linear) }
                }
            }
            WrongLine(words: wrong)
            HStack {
                Spacer()
                if loaded, album == nil, photos > 0 {
                    Button("Cancel", role: .cancel, action: close).keyboardShortcut(.cancelAction)
                    Button("Make Link") { act("Making the album…", "albumMake", ["folder": folder, "title": title, "public": open]) }.keyboardShortcut(.defaultAction).disabled(working != nil)
                } else {
                    Button("Done", action: close).keyboardShortcut(.defaultAction)
                }
            }
        }
        .task {
            await load()
            title = name
        }
    }
    private func note(_ words: String) -> some View { Text(words).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    private func load() async {
        do {
            let a = try await Engine.object("albumOf", ["folder": folder])
            (album, photos, loaded) = (Album(a["album"]), a["count"] as? Int ?? 0, true)
        } catch { wrong = said(error) }
    }
    /// The engine goes on with it when this window is closed.
    private func act(_ words: String, _ call: String, _ fields: [String: Any]) {
        (working, part, wrong) = (words, nil, nil)
        let op = "album\(UUID().uuidString)"
        let watch = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 300_000_000)
                guard let p = try? await Engine.object("progress", ["op": op]), !Task.isCancelled, let total = (p["total"] as? NSNumber)?.doubleValue, total > 0 else { continue }
                part = min(1, ((p["done"] as? NSNumber)?.doubleValue ?? 0) / total)
            }
        }
        Task {
            do { wrong = (try await Engine.object(call, fields.merging(["op": op]) { $1 }))["problem"] as? String } catch { wrong = said(error) }
            watch.cancel()
            let was = wrong
            await load()
            if was != nil { wrong = was }
            working = nil
        }
    }
}

// MARK: Settings

@MainActor struct SharingSettings: View {
    @ObservedObject var model: Model
    @State private var bot: UploadBot?
    @State private var links: [UploadLink] = []
    @State private var loaded = false
    @State private var wrong: String?
    @State private var token = ""
    @State private var working = false
    @State private var albums: [Album]?
    @State private var noAlbums: String?
    @State private var downloader = ""
    @State private var added: String?
    @State private var env = ""
    @State private var gone: UploadLink?
    @State private var leaving = false
    @State private var checked: [Check]?
    struct Check: Identifiable { let id: Int, ok: Bool, text: String }

    var body: some View {
        Form {
            Section {
                if let bot { connected(bot) } else if loaded { connect }
                WrongLine(words: wrong)
            } header: { Text("Upload links") } footer: {
                footer("Anyone with a link can send files into one of your folders through your own Telegram bot. They only need Telegram. Files arrive while Nimbus or Nimbus TV is open on one of your devices; Telegram holds them for up to a day.")
            }
            Section {
                if let e = noAlbums { Text(e).foregroundStyle(.secondary) }
                if albums?.isEmpty == true { Text("No album links yet").foregroundStyle(.secondary) }
                ForEach(albums ?? []) { a in
                    LabeledContent {
                        Button("Manage…") {
                            model.asking = .album(a.folder, a.folder == "/" ? "My Files" : String(a.folder.split(separator: "/").last ?? ""))
                            NSApp.windows.first { $0.canBecomeMain && $0 !== NSApp.keyWindow }?.makeKeyAndOrderFront(nil)
                        }
                    } label: {
                        Text(a.title)
                        Text("\(a.folder) · \(a.words)").font(.caption).foregroundStyle(.secondary)
                    }
                }
            } header: { Text("Album links") } footer: {
                footer("Share a folder's photos as an album: right-click the folder and choose Album Link. Private links open in Telegram; public ones open in any browser.")
            }
            Section {
                HStack {
                    TextField("1. The bot's username", text: $downloader, prompt: Text("@your_downloader_bot"))
                    Button("Make Admin") { Task { await admin() } }.disabled(downloader.trimmingCharacters(in: CharacterSet(charactersIn: "@ ")).count < 4 || working)
                }
                if let added { Text(added).font(.caption).foregroundStyle(.secondary) }
                LabeledContent("2. Put these in the bot's .env, then restart it") { CopyButton(words: env, label: "Copy the two lines") }
                Text(env).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
            } header: { Text("Downloader bot") } footer: {
                footer("Your Telegram downloader bot can post what it downloads into your Nimbus channel. Files appear in Downloads, and big split files are joined back together.")
            }
        }
        .formStyle(.grouped)
        .disabled(!model.ready)
        .task {
            env = (try? await Engine.object("downloaderBot"))?["env"] as? String ?? ""
            while !Task.isCancelled {
                do { take(try await Engine.object("uploadLinks")); if !working { wrong = nil } } catch { if !loaded { wrong = said(error) } }
                do {
                    albums = (try await Engine.ask("albumLinks") as? [Any] ?? []).compactMap { Album($0) }
                    noAlbums = nil
                } catch { if albums == nil { noAlbums = said(error) } }
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
        .confirmationDialog("Disconnect the bot?", isPresented: $leaving) {
            Button("Disconnect", role: .destructive) { ask("uploadBotDisconnect") }
        } message: { Text("On every device and in both apps. Your upload links stop working until you connect a bot again. Files already sent stay.") }
        .confirmationDialog("Delete this upload link?", isPresented: Binding(get: { gone != nil }, set: { if !$0 { gone = nil } }), presenting: gone) { l in
            Button("Delete", role: .destructive) { ask("uploadLinkSet", ["code": l.code]) }
        } message: { l in Text("People who have the link for “\(l.label)” won't be able to send files with it any more. Files already sent stay.") }
    }
    private func footer(_ words: String) -> some View { Text(words).font(.caption).foregroundStyle(.secondary) }

    @ViewBuilder private var connect: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("1. Copy your bot's token")
            Text("In Telegram, on the account that made the bot: @BotFather, /mybots, your bot, API Token.").font(.caption).foregroundStyle(.secondary)
        }
        HStack {
            SecureField("2. Paste it here", text: $token)
            if working { ProgressView().controlSize(.small) }
            Button("Connect") { ask("uploadBotConnect", ["token": token]) { token = "" } }.disabled(token.trimmingCharacters(in: .whitespacesAndNewlines).count < 30 || working)
        }
        Text("The token stays on your devices and in a note in your Saved Messages, so your other devices and Nimbus TV pick it up.").font(.caption).foregroundStyle(.secondary)
    }
    @ViewBuilder private func connected(_ bot: UploadBot) -> some View {
        LabeledContent {
            HStack {
                if working { ProgressView().controlSize(.small) }
                Button("Check Setup") { Task { await check() } }.disabled(working)
                Button("Disconnect…") { leaving = true }.disabled(working)
            }
        } label: {
            Label("@\(bot.username)", systemImage: bot.rejected ? "xmark.octagon.fill" : "checkmark.circle.fill").foregroundStyle(bot.rejected ? Color.red : Color.primary)
            Text(bot.words).font(.caption).foregroundStyle(.secondary)
        }
        ForEach(checked ?? []) { c in
            Label { Text(c.text).font(.callout) } icon: { Image(systemName: c.ok ? "checkmark" : "xmark").foregroundStyle(c.ok ? Color.green : Color.red).accessibilityLabel(c.ok ? "Good" : "Not right") }
        }
        if links.isEmpty { Text("No links yet. Right-click a folder and choose Upload Link.").foregroundStyle(.secondary) }
        ForEach(links) { l in
            LabeledContent {
                HStack(spacing: 10) {
                    CopyButton(words: l.url, label: "Copy link for \(l.label)", symbol: true).buttonStyle(.borderless).disabled(!l.works)
                    Toggle("\(l.label) link on", isOn: Binding(get: { l.on }, set: { ask("uploadLinkSet", ["code": l.code, "on": $0]) })).toggleStyle(.switch).controlSize(.small).labelsHidden()
                    Button { gone = l } label: { Image(systemName: "trash") }.buttonStyle(.borderless).help("Delete link").accessibilityLabel("Delete link for \(l.label)")
                }
            } label: {
                Text(l.label)
                Text(l.words).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func take(_ a: [String: Any]) {
        let (b, l) = (UploadBot(a["bot"]), (a["links"] as? [[String: Any]] ?? []).map { UploadLink($0) })
        if b != bot { bot = b }
        if l != links { links = l }
        loaded = true
    }
    /// Each of these answers with how things are then.
    private func ask(_ call: String, _ fields: [String: Any] = [:], _ then: @escaping () -> Void = {}) {
        (working, wrong, checked) = (true, nil, nil)
        Task {
            do {
                take(try await Engine.object(call, fields))
                then()
            } catch { wrong = said(error) }
            working = false
        }
    }
    private func check() async {
        (working, wrong) = (true, nil)
        do { checked = (try await Engine.ask("uploadBotCheck") as? [[String: Any]] ?? []).enumerated().map { Check(id: $0.offset, ok: $0.element["ok"] as? Bool ?? false, text: $0.element["text"] as? String ?? "") } } catch { wrong = said(error) }
        working = false
    }
    private func admin() async {
        working = true
        do { added = "\(try await Engine.object("downloaderBot", ["username": downloader])["added"] as? String ?? "The bot") can now post into your Nimbus channel" } catch { added = said(error) }
        working = false
    }
}

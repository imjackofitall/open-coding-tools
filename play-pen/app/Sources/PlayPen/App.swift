import AppKit
import PlayPenCore
import CoreImage

/// The window: a title bar, the sidebar, and the shown pane. Panes keep their Ghostty surface once made, so switching
/// only changes which one is visible.
@MainActor
final class PlayPen: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let kitchen: String, root: String
    var panes: [Pane] = []
    var selected: String?
    var surfaces: [String: TerminalView] = [:]
    /// Made the first time the Board is opened (R-PPUI-11), so launch never pays for it (R-PPUI-1).
    var board: BoardView?

    let window: NSWindow
    let sidebar = Sidebar()
    let paneTitle = NSTextField(labelWithString: "")
    let paneGlyph = GlyphView(frame: NSRect(x: 0, y: 0, width: 12, height: 12))
    let paneStep = NSTextField(labelWithString: "")
    let bell = NSToolbarItem(itemIdentifier: PlayPen.bellItem)
    let stage = NSView()
    var server: Server?
    let port = UInt16(ProcessInfo.processInfo.environment["PLAY_PEN_PORT"] ?? "") ?? 7357

    init(root: String) {
        self.root = root
        kitchen = URL(fileURLWithPath: root).lastPathComponent.split(separator: "-").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        trace("launched")
        // Fonts and the pane list were read on other threads while AppKit started; the window shows first, with
        // the sidebar filled, and the terminal follows on the next turn of the run loop.
        early.wait()
        trace("fonts and panes")
        buildWindow()
        trace("built")
        refresh(prefetched)
        trace("sidebar")
        window.makeKeyAndOrderFront(nil)
        trace("window")
        DispatchQueue.main.async { [self] in
            trace("painted")
            Terminal.shared = Terminal()
            Terminal.shared.onTitle = { [weak self] view, title in self?.titled(view.pane, title) }
            Terminal.shared.onClose = { [weak self] view in self?.closed(view.pane) }
            trace("ghostty")
            if !panes.contains(where: { $0.kind == .chat }) { _ = try? start(chiperus()) }
            select(selected ?? panes.first?.id)
            trace("first pane")
            // The other panes' surfaces are made next, so switching to any of them is instant.
            DispatchQueue.main.async { [self] in
                for p in panes { _ = surface(p.id) }
                trace("all panes")
            }
        }
        server = try? Server(port: port, host: Host(app: self))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    // MARK: Panes

    func chiperus() -> Pane {
        let chipolata = [NSHomeDirectory() + "/.chipolata/bin/chipolata", "/opt/homebrew/bin/chipolata", "/usr/local/bin/chipolata"]
            .first { FileManager.default.isExecutableFile(atPath: $0) } ?? "chipolata"
        return Pane(id: "chiperus", kind: .chat, title: "Chat", cwd: root, command: Sessions.shell([chipolata, "--executive-chef"]))
    }

    /// Reads the panes back from tmux. A live pane keeps the status its agent last set; tmux says which have exited,
    /// and a session that is gone takes its surface with it.
    func refresh(_ read: [Pane] = Tmux.panes()) {
        let status = Dictionary(panes.map { ($0.id, $0.status) }, uniquingKeysWith: { a, _ in a })
        panes = read.map { p in
            var p = p
            if p.status.kind != .stopped, let last = status[p.id], last.kind != .stopped { p.status = last }
            return p
        }
        for id in surfaces.keys where !panes.contains(where: { $0.id == id }) { surfaces.removeValue(forKey: id).map { $0.free(); $0.removeFromSuperview() } }
        sidebar.show(kitchen: kitchen, panes: panes, selected: selected)
        if let selected, selected != Sidebar.board, !panes.contains(where: { $0.id == selected }) { self.selected = nil; select(panes.first?.id) }
    }

    func applicationDidBecomeActive(_ note: Notification) { if Terminal.shared != nil { refresh() } }

    func start(_ pane: Pane) throws -> Pane {
        Tmux.ensureServer()
        try Tmux.run(Sessions.create(pane, mcp: "http://127.0.0.1:\(port)/mcp"))
        refresh()
        return pane
    }

    func surface(_ id: String) -> TerminalView {
        if let s = surfaces[id] { return s }
        let view = TerminalView(pane: id, command: Tmux.attachLine(id), cwd: root)
        view.frame = stage.bounds
        view.autoresizingMask = [.width, .height]
        view.shown = false
        view.isHidden = true
        stage.addSubview(view)
        surfaces[id] = view
        return view
    }

    func select(_ id: String?) {
        if id == Sidebar.board { return showBoard() }
        guard let id, let pane = panes.first(where: { $0.id == id }) else { return }
        let view = surface(id)
        if let old = selected, old != id, let prev = surfaces[old] { prev.isHidden = true; prev.shown = false }
        board?.shown = false
        view.isHidden = false
        view.shown = true
        selected = id
        sidebar.select(id)
        paneTitle.stringValue = "\(kitchen) · \(pane.kind == .chat ? "Chat" : pane.title)"
        showStatus(pane)
        window.makeFirstResponder(view)
    }

    func showBoard() {
        if let old = selected, let prev = surfaces[old] { prev.isHidden = true; prev.shown = false }
        let view = board ?? {
            let made = BoardView(root: root, frame: stage.bounds)
            made.autoresizingMask = [.width, .height]
            stage.addSubview(made)
            board = made
            return made
        }()
        view.shown = true
        selected = Sidebar.board
        sidebar.select(Sidebar.board)
        paneTitle.stringValue = "\(kitchen) · Board"
        paneGlyph.isHidden = true
        paneStep.isHidden = true
        layoutPaneBar()
        window.makeFirstResponder(view.web)
    }

    /// The sidebar's rows in order: the kitchen's Chat, its Board, then cooks.
    var rows: [String] { Sessions.rows(panes, board: Sidebar.board) }

    func move(_ by: Int) {
        let rows = rows
        guard let i = rows.firstIndex(of: selected ?? "") else { return }
        select(rows[(i + by + rows.count) % rows.count])
    }

    func titled(_ id: String, _ title: String) {
        guard let i = panes.firstIndex(where: { $0.id == id }) else { return }
        guard let status = Status(title: title), panes[i].status != status else { return }
        panes[i].status = status
        sidebar.setStatus(panes[i])
        if id == selected { showStatus(panes[i]) }
        updateBell()
    }

    func closed(_ id: String) {
        surfaces.removeValue(forKey: id).map { $0.free(); $0.removeFromSuperview() }
        refresh()
        if selected == id { selected = nil; select(panes.first?.id) }
    }

    func showStatus(_ pane: Pane) {
        let cook = pane.kind == .cook
        paneGlyph.isHidden = !cook || pane.status.kind == .ready
        paneStep.isHidden = !cook
        paneGlyph.kind = pane.status.kind
        paneStep.stringValue = pane.status.step
        layoutPaneBar()
    }

    func updateBell() {
        let waiting = panes.filter { $0.status.kind == .needsYou }
        bell.toolTip = waiting.isEmpty ? "Nothing needs you" : "Needs you: " + waiting.map { $0.kind == .chat ? "Chiperus" : $0.title }.joined(separator: ", ")
        bell.badge = waiting.isEmpty ? nil : .count(waiting.count)
    }

    @objc func bellClicked() { if let first = panes.first(where: { $0.status.kind == .needsYou }) { select(first.id) } }

    // MARK: Window

    func buildWindow() {
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.appearance = NSAppearance(named: .aqua)
        window.title = "Play Pen"
        window.backgroundColor = Style.paper
        window.delegate = self
        // A native unified toolbar is the title bar: the traffic lights on the left, the bell and Settings on the right.
        let toolbar = NSToolbar(identifier: "play-pen")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unifiedCompact
        trace("  toolbar")
        window.titlebarSeparatorStyle = .line
        window.center()
        window.setFrameAutosaveName("Play Pen")
        let content = Flipped(frame: NSRect(origin: .zero, size: window.contentLayoutRect.size))
        window.contentView = content
        bell.image = NSImage(systemSymbolName: "bell", accessibilityDescription: "Needs you")
        bell.label = "Needs you"
        bell.target = self
        bell.action = #selector(bellClicked)
        updateBell()

        trace("  content")
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: Style.sidebar, height: content.bounds.height))
        scroll.autoresizingMask = [.height]
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.documentView = sidebar
        sidebar.frame = NSRect(x: 0, y: 0, width: Style.sidebar, height: scroll.bounds.height)
        sidebar.onSelect = { [weak self] id in self?.select(id) }
        content.addSubview(scroll)

        let main = Flipped(frame: NSRect(x: Style.sidebar, y: 0, width: content.bounds.width - Style.sidebar, height: content.bounds.height))
        main.autoresizingMask = [.width, .height]
        content.addSubview(main)
        let paneBar = Bar(frame: NSRect(x: 0, y: 0, width: main.bounds.width, height: Style.paneBar))
        paneBar.autoresizingMask = [.width]
        main.addSubview(paneBar)
        paneTitle.font = Style.body(14.4, "Bold")
        paneTitle.textColor = Style.ink
        paneStep.font = Style.body(12.5)
        paneStep.textColor = Style.inkSoft
        [paneTitle, paneGlyph, paneStep].forEach(paneBar.addSubview)
        stage.frame = NSRect(x: 0, y: Style.paneBar, width: main.bounds.width, height: main.bounds.height - Style.paneBar)
        stage.autoresizingMask = [.width, .height]
        stage.wantsLayer = true
        stage.layer?.backgroundColor = Style.terminal.cgColor
        main.addSubview(stage)
        layoutPaneBar()
    }

    func windowDidResize(_ note: Notification) { layoutPaneBar() }

    func layoutPaneBar() {
        guard let bar = paneTitle.superview else { return }
        paneTitle.sizeToFit()
        paneTitle.frame.origin = NSPoint(x: 14, y: (Style.paneBar - paneTitle.frame.height) / 2)
        paneStep.sizeToFit()
        paneStep.frame.origin = NSPoint(x: bar.bounds.width - 14 - paneStep.frame.width, y: (Style.paneBar - paneStep.frame.height) / 2)
        paneGlyph.frame.origin = NSPoint(x: paneStep.frame.minX - 18, y: (Style.paneBar - 12) / 2)
    }

    // MARK: Screenshots

    /// The pane's last frame, read from the IOSurface Ghostty draws into, so it needs no screen recording permission
    /// and is exactly what Ghostty drew; the Board's, WebKit's own snapshot of its page. With `window`, the whole
    /// window: AppKit draws the title bar and sidebar, and the pane's frame goes where the pane sits.
    func screenshot(_ id: String, window whole: Bool) async throws -> Data {
        select(id)
        try await Task.sleep(for: .milliseconds(50))
        let (pane, view) = try await frame(id)
        guard whole, let chrome = window.contentView?.superview else { return try png(NSBitmapImageRep(cgImage: pane)) }
        guard let rep = chrome.bitmapImageRepForCachingDisplay(in: chrome.bounds) else { throw PaneError("Could not draw the window") }
        chrome.cacheDisplay(in: chrome.bounds, to: rep)
        guard let context = NSGraphicsContext(bitmapImageRep: rep) else { throw PaneError("Could not draw the window") }
        // The context counts in points, as the window does; the rep holds the backing pixels.
        context.cgContext.draw(pane, in: view.convert(view.bounds, to: nil))
        context.flushGraphics()
        return try png(rep)
    }

    private func frame(_ id: String) async throws -> (CGImage, NSView) {
        // The page goes where the web view sits, so the note above it, drawn by AppKit, stays in a window shot.
        if id == Sidebar.board, let board { return (try await board.snapshot(), board.web) }
        let view = surface(id)
        guard let contents = view.layer?.contents, CFGetTypeID(contents as CFTypeRef) == IOSurfaceGetTypeID() else { throw PaneError("The pane has not drawn yet") }
        let frame = CIImage(ioSurface: unsafeBitCast(contents as AnyObject, to: IOSurfaceRef.self))
        let size = view.convertToBacking(view.bounds).size
        let crop = CGRect(x: 0, y: frame.extent.height - size.height, width: size.width, height: size.height).intersection(frame.extent)
        guard let pane = CIContext().createCGImage(frame, from: crop) else { throw PaneError("Could not read the pane's frame") }
        return (pane, view)
    }

    private func png(_ rep: NSBitmapImageRep) throws -> Data {
        guard let data = rep.representation(using: .png, properties: [:]) else { throw PaneError("Could not encode the PNG") }
        return data
    }
}

/// A view with its origin at the top left, as the layout above counts.
class Flipped: NSView { override var isFlipped: Bool { true } }

/// A paper strip with a hairline under it: the title bar and the pane bar.
final class Bar: Flipped {
    override func draw(_ dirtyRect: NSRect) {
        Style.paper.setFill(); bounds.fill()
        Style.inkFaint.setFill(); NSRect(x: 0, y: bounds.maxY - 1, width: bounds.width, height: 1).fill()
    }
    override var mouseDownCanMoveWindow: Bool { true }
}

extension PlayPen: NSToolbarDelegate {
    static let bellItem = NSToolbarItem.Identifier("bell"), gearItem = NSToolbarItem.Identifier("settings")

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [.flexibleSpace, Self.bellItem, Self.gearItem] }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        if id == Self.bellItem { return bell }
        // Settings has no screen yet in the spec, so its button is shown but does nothing.
        let item = NSToolbarItem(itemIdentifier: id)
        item.image = NSImage(systemSymbolName: "gearshape", accessibilityDescription: "Settings")
        item.label = "Settings"
        item.toolTip = "Settings"
        item.isEnabled = false
        return item
    }
}

/// MCP's view of the app. Every call hops to the main thread, where the panes live.
struct Host: PaneHost {
    let app: PlayPen
    func panes() async -> [Pane] { await MainActor.run { app.refresh(); return app.panes } }
    func open(_ id: String, new: Pane?, show: Bool) async throws -> Pane {
        // ":board/UD-12" opens that card on the Board, through the link the Board itself gives each card.
        if id.hasPrefix(":board/") {
            let card = String(id.dropFirst(":board/".count))
            let board = try await open(":board", new: nil, show: true)
            let hash = "#board/" + (card.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(["-", "_"])) ?? card)
            let link = String(decoding: try JSONSerialization.data(withJSONObject: hash, options: .fragmentsAllowed), as: UTF8.self)
            for _ in 0..<150 {
                if let view = await MainActor.run(body: { app.board }), await view.evaluate("document.readyState === 'complete' && !!document.querySelector('.board-lanes, [data-id]')") as? Bool == true {
                    _ = await view.evaluate("location.hash = \(link)")
                    return board
                }
                try await Task.sleep(for: .milliseconds(200))
            }
            throw PaneError("The Board did not load in thirty seconds")
        }
        return try await MainActor.run {
            if id == Sidebar.board {
                if show { app.select(id) }
                return Pane(id: id, kind: .cook, title: "Board", cwd: app.root, command: "")
            }
            // tmux is the record: a session ended outside the app must not read as open.
            app.refresh()
            if let pane = app.panes.first(where: { $0.id == id }) { if show { app.select(pane.id) }; return pane }
            guard var pane = new else { throw PaneError("No pane \(id). Give command and cwd to start one.") }
            pane.id = Sessions.name(id)
            let started = try app.start(pane)
            if show { app.select(started.id) }
            return started
        }
    }
    func screen(_ id: String) async throws -> String { try Tmux.run(Sessions.capture(id)) }
    func screenshot(_ id: String, window: Bool) async throws -> Data { try await app.screenshot(id, window: window) }
    func send(_ id: String, text: String, enter: Bool) async throws {
        if await MainActor.run(body: { id == Sidebar.board }) { return try await board(Array(text).map(String.init) + (enter ? ["Enter"] : []), text: text) }
        try Tmux.run(Sessions.sendText(id, text))
        if enter { try Tmux.run(Sessions.sendKeys(id, ["Enter"])) }
    }
    func keys(_ id: String, _ keys: [String]) async throws {
        if await MainActor.run(body: { id == Sidebar.board }) { return try await board(keys, text: nil) }
        try Tmux.run(Sessions.sendKeys(id, keys))
    }

    /// Keys for the Board's page, as the chef's keyboard would send them: text goes into a focused field, and
    /// otherwise each key is a keydown the Board's own shortcuts hear, so typing a card's ID opens it.
    @MainActor private func board(_ keys: [String], text: String?) async throws {
        guard let board = app.board else { throw PaneError("The Board is not open. Open :board first.") }
        let args: [String: Any] = ["keys": keys, "text": text.map { $0 as Any } ?? NSNull()]
        let json = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        _ = await board.evaluate("""
            (() => { const a = \(json), t = document.activeElement;
              if (a.text !== null && t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) { document.execCommand("insertText", false, a.text); return; }
              for (const key of a.keys) for (const type of ["keydown", "keyup"]) (t || document.body).dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); })()
            """)
    }
}

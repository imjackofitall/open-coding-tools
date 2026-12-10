import AppKit
import PlayPenCore

/// The kitchen's Board (R-PPUI-11): the kitchen display's own Board at /embed/board, holding the chef's owner key, in a
/// web view. Made the first time it is opened, never at launch (R-PPUI-1). Board.open in PlayPenCore says the steps and
/// BoardState what each one leaves on screen; here they touch the world. The display's pages stay in the Board; any
/// other link opens in the browser.
@MainActor
final class BoardView: NSView {
    let web: NSView
    private let root: String
    private var state = BoardState()
    /// The display the page came from: its pages stay in the Board. Nil until the first page.
    private var display: URL?
    /// WebKit holds its delegates weakly.
    private let links = Links()
    /// Says why the Board is read only, above it, when the display refused the owner key.
    private let note = NSTextField(wrappingLabelWithString: "")

    var shown = false {
        didSet {
            guard shown != oldValue else { return }
            isHidden = !shown
            if shown { open() }
        }
    }

    init(root: String, frame: NSRect) {
        self.root = root
        // Play Pen never links WebKit, and makes its web view, with WebKit's own processes, only when the Board first
        // opens (R-PPUI-1). AppKit may have loaded WebKit's code already; dlopen makes sure of it.
        dlopen("/System/Library/Frameworks/WebKit.framework/WebKit", RTLD_NOW)
        guard let type = NSClassFromString("WKWebView") as? NSView.Type else { fatalError("WebKit has no WKWebView") }
        web = type.init(frame: NSRect(origin: .zero, size: frame.size))
        super.init(frame: frame)
        wantsLayer = true
        layer?.backgroundColor = Style.paperShade.cgColor
        web.setValue(false, forKey: "drawsBackground")
        links.board = self
        web.setValue(links, forKey: "navigationDelegate")
        web.setValue(links, forKey: "UIDelegate")
        note.font = Style.body(12.5)
        note.textColor = Style.inkSoft
        note.isHidden = true
        [web, note].forEach(addSubview)
        isHidden = true
    }
    required init?(coder: NSCoder) { fatalError() }

    /// The WKWebView calls the Board makes, sent by name to the class WebKit made.
    private var calls: WebPage { unsafeBitCast(web, to: WebPage.self) }

    override func resizeSubviews(withOldSize old: NSSize) { place() }

    /// The note, when there is one, across the top; the page below it.
    private func place() {
        let pad: CGFloat = 14
        note.preferredMaxLayoutWidth = bounds.width - 2 * pad
        let height = note.isHidden ? 0 : note.intrinsicContentSize.height + 2 * 8
        note.frame = NSRect(x: pad, y: bounds.height - height + 8, width: bounds.width - 2 * pad, height: max(0, height - 16))
        web.frame = NSRect(x: 0, y: 0, width: bounds.width, height: bounds.height - height)
    }

    /// Shown, or Try again on a notice: one opening at a time, and none once the page holds the key.
    private func open() {
        guard state.show() else { return }
        if !state.loaded { notice("Opening the kitchen display…", "Play Pen shows the display's own Board, and starts the display when it is not running. macOS may ask for your fingerprint to unlock your owner key for it.", retry: false) }
        let world = Self.world(root)
        let root = root
        DispatchQueue.global(qos: .userInitiated).async {
            let opened = Board.open(root: root, world)
            DispatchQueue.main.async { MainActor.assumeIsolated { self.finish(opened) } }
        }
    }

    private func finish(_ opened: Board.Opened) {
        var offered = false, why: String?
        if case .page(let url, let keyed, let said) = opened {
            display = URL(string: "/", relativeTo: url)?.absoluteURL
            (offered, why) = (keyed, said)
        }
        note.stringValue = why ?? ""
        note.isHidden = why == nil
        place()
        switch state.opened(opened) {
        case .notice(let what, let why): notice(what, why, retry: true)
        case .page(let url): _ = calls.load(URLRequest(url: url))
        // The page trades a code that arrives in its fragment; a fragment change reloads nothing.
        case .offer(let url): calls.evaluateJavaScript("location.hash = \(Self.js("#" + (url.fragment ?? "")))", completionHandler: nil)
        case .keep: break
        }
        if offered { confirmKey() }
    }

    /// The page holds the key only once it has traded the code: until then a show asks again. It trades within a
    /// moment of loading, so ten seconds of asking it is plenty.
    private func confirmKey() {
        Task {
            for _ in 0..<50 {
                try? await Task.sleep(for: .milliseconds(200))
                if calls.isLoading { continue }
                if await evaluate("!!sessionStorage.getItem('dash.owner')") as? Bool == true { return state.held(true) }
            }
        }
    }

    func evaluate(_ script: String) async -> Any? {
        await withCheckedContinuation { done in calls.evaluateJavaScript(script) { value, _ in done.resume(returning: value) } }
    }

    /// Where a navigation in the web view goes; true lets it happen here.
    fileprivate func follow(_ url: URL, mainFrame: Bool) -> Bool {
        switch Board.route(url, display: display, mainFrame: mainFrame) {
        case .stay: return true
        case .retry: open(); return false
        case .browser: NSWorkspace.shared.open(url); return false
        }
    }

    private func notice(_ what: String, _ why: String, retry: Bool) {
        let esc = { (s: String) in s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: "\n", with: "<br>") }
        let again = retry ? "<p><a href=\"\(Board.retry.absoluteString)\" style=\"display:inline-block;padding:.35rem .8rem;border:1.5px solid #26313D;border-radius:.5rem;background:#FBF9F1;color:#26313D;font-weight:700;text-decoration:none\">Try again</a></p>" : ""
        _ = calls.loadHTMLString("<html><body style=\"margin:0;padding:2rem;background:#F1EDDF;color:#26313D;font:16px/1.45 -apple-system\"><p><strong>\(esc(what))</strong></p><p style=\"color:#616D7A\">\(esc(why))</p>\(again)</body></html>", baseURL: nil)
    }

    /// A string as a JavaScript literal.
    private static func js(_ text: String) -> String {
        String(data: (try? JSONEncoder().encode([text])) ?? Data(), encoding: .utf8).map { String($0.dropFirst().dropLast()) } ?? "\"\""
    }

    // MARK: The world

    nonisolated private static let bun = [NSHomeDirectory() + "/.bun/bin/bun", "/opt/homebrew/bin/bun", "/usr/local/bin/bun"]
        .first { FileManager.default.isExecutableFile(atPath: $0) } ?? "bun"

    nonisolated private static func world(_ root: String) -> Board.World {
        Board.World(
            exists: { FileManager.default.fileExists(atPath: $0) },
            dash: { dash, args in run(root, [bun, "--no-env-file", dash] + args) },
            status: { url in
                var request = URLRequest(url: url, timeoutInterval: 2)
                request.httpMethod = "HEAD"
                return wait { done in URLSession.shared.dataTask(with: request) { _, response, _ in done((response as? HTTPURLResponse)?.statusCode) }.resume() }
            },
            key: { ownerKey($0) },
            code: { display, seed in
                var request = URLRequest(url: display.appending(path: "api/owner"), timeoutInterval: 10)
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try? JSONSerialization.data(withJSONObject: ["seed": seed])
                return wait { done in
                    URLSession.shared.dataTask(with: request) { data, _, error in
                        let reply = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
                        if let code = reply?["code"] as? String { return done(.success(code)) }
                        done(.failure(PaneError(reply?["why"] as? String ?? error?.localizedDescription ?? "no code came back")))
                    }.resume()
                }
            })
    }

    /// Blocks this background thread until a URLSession reply.
    nonisolated private static func wait<T: Sendable>(_ ask: (@escaping @Sendable (T) -> Void) -> Void) -> T {
        let got = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var value: T?
        ask { value = $0; got.signal() }
        got.wait()
        return value!
    }

    nonisolated private static func run(_ root: String, _ argv: [String]) -> Board.Ran {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: argv[0])
        p.arguments = Array(argv.dropFirst())
        p.currentDirectoryURL = URL(fileURLWithPath: root)
        // Opened from Finder, the app has the system's bare PATH; the display's commands need bun, git and grep.
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = [(bun as NSString).deletingLastPathComponent, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", env["PATH"] ?? ""].joined(separator: ":")
        p.environment = env
        let out = Pipe(), err = Pipe()
        (p.standardInput, p.standardOutput, p.standardError) = (FileHandle.nullDevice, out, err)
        do { try p.run() } catch { return Board.Ran(status: -1, out: Data(), err: "Could not run \(argv[0]): \(error.localizedDescription)") }
        // Both pipes drain at once, so a full one never stalls dash.
        nonisolated(unsafe) var errData = Data()
        let drained = DispatchGroup()
        DispatchQueue.global().async(group: drained) { errData = err.fileHandleForReading.readDataToEndOfFile() }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        drained.wait()
        p.waitUntilExit()
        return Board.Ran(status: p.terminationStatus, out: outData, err: String(decoding: errData, as: UTF8.self))
    }

    /// The seed of the chef's owner key, from jstack's owner-key helper beside the account's launcher, which asks for his
    /// fingerprint, naming Play Pen, before it unseals it (R-JSTK-51); or why not, in the helper's words.
    nonisolated private static func ownerKey(_ account: String) -> Result<String, PaneError> {
        let seed = { (text: String) -> Result<String, PaneError> in
            let key = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return key.isEmpty ? .failure(PaneError("no owner key came back")) : .success(key)
        }
        #if DEBUG
        // A debug build reads a test kitchen's seed from the file PLAY_PEN_OWNER_KEY names, so checking the Board never
        // asks for the chef's key. Release builds, which build.sh makes, have no such way in.
        if let file = ProcessInfo.processInfo.environment["PLAY_PEN_OWNER_KEY"] { return seed((try? String(contentsOfFile: file, encoding: .utf8)) ?? "") }
        #endif
        let helper = NSHomeDirectory() + "/Library/Application Support/jstack/bin/owner-key"
        let ran = run(NSHomeDirectory(), [helper, "read", "--account", account])
        guard ran.status == 0 else {
            let why = ran.err.trimmingCharacters(in: .whitespacesAndNewlines)
            return .failure(PaneError(why.isEmpty ? "the owner-key helper exited with status \(ran.status)" : why))
        }
        return seed(String(decoding: ran.out, as: UTF8.self))
    }

    // MARK: Screenshots

    /// The page as WebKit draws it, once it has loaded and the Board has read its sources (ten seconds at most):
    /// WebKit draws in its own process, so caching the window's display would leave the Board blank.
    func snapshot() async throws -> CGImage {
        for _ in 0..<100 {
            if await ready() { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        try await Task.sleep(for: .milliseconds(300))
        return try await withCheckedThrowingContinuation { done in
            calls.takeSnapshot(nil) { image, error in
                guard let cg = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                    return done.resume(throwing: PaneError("Could not read the Board's page: \(error?.localizedDescription ?? "no image")"))
                }
                done.resume(returning: cg)
            }
        }
    }

    /// Nothing is opening or loading, and a loaded Board's sheet is no longer busy reading.
    private func ready() async -> Bool {
        if state.opening || calls.isLoading { return false }
        if !state.loaded { return true }
        return await evaluate("!!document.querySelector('.sheet[aria-busy=\"false\"]')") as? Bool ?? false
    }
}

/// WebKit's navigation and UI delegate for the Board, by selector, so Play Pen never links WebKit. WebKit calls both
/// on the main thread.
@MainActor
private final class Links: NSObject {
    weak var board: BoardView?

    /// WKNavigationActionPolicy: 0 cancels, 1 allows.
    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func decide(_ web: NSObject, action: NSObject, handler: @escaping (Int) -> Void) {
        guard let url = (action.value(forKey: "request") as? URLRequest)?.url, let board else { return handler(1) }
        // No target frame is a new window, as a target=_blank link asks for: it never stays in the Board.
        let main = (action.value(forKey: "targetFrame") as? NSObject).map { $0.value(forKey: "mainFrame") as? Bool ?? true } ?? true
        handler(board.follow(url, mainFrame: main) ? 1 : 0)
    }

    /// A target=_blank link to one of the display's own pages: the browser, never a second web view.
    @objc(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:)
    func create(_ web: NSObject, configuration: NSObject, action: NSObject, features: NSObject) -> NSObject? {
        if let url = (action.value(forKey: "request") as? URLRequest)?.url { NSWorkspace.shared.open(url) }
        return nil
    }
}

/// WKWebView's calls the Board makes, declared here so Play Pen never links WebKit.
@objc private protocol WebPage {
    var isLoading: Bool { get }
    @objc(loadRequest:) func load(_ request: URLRequest) -> AnyObject?
    func loadHTMLString(_ string: String, baseURL: URL?) -> AnyObject?
    func evaluateJavaScript(_ script: String, completionHandler: ((Any?, Error?) -> Void)?)
    @objc(takeSnapshotWithConfiguration:completionHandler:)
    func takeSnapshot(_ configuration: AnyObject?, completionHandler: @escaping (NSImage?, Error?) -> Void)
}

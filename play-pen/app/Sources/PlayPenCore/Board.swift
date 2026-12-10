import Foundation

/// How Play Pen opens a kitchen's Board (R-PPUI-11): the kitchen display's own Board, never a copy. It finds the
/// display's dash, reads the display's port and the owner key's account from `dash config --json`, starts the
/// display with `dash start` when nothing answers (start never builds: with no build it fails naming `dash install`),
/// and hands the page the chef's owner key as `dash open` does: the seed to the display's /api/owner for a one-time
/// code, then the Board's address with #code=. The steps that touch the world are given, so their order is tested.
public enum Board {
    /// What opening ends in: the Board's page, offering the owner key or not, with a note to show beside it; or a
    /// notice in its place.
    public enum Opened: Equatable, Sendable {
        case page(URL, keyed: Bool, note: String? = nil)
        case notice(String, String)
    }

    /// What one run of dash gave back.
    public struct Ran: Sendable {
        public let status: Int32, out: Data, err: String
        public init(status: Int32, out: Data, err: String) { (self.status, self.out, self.err) = (status, out, err) }
    }

    /// The steps that touch the world.
    public struct World: Sendable {
        public var exists: @Sendable (String) -> Bool
        /// Runs this dash with these arguments, from the kitchen's root.
        public var dash: @Sendable (String, [String]) -> Ran
        /// The HTTP status the display gives this address, or nil when nothing answers.
        public var status: @Sendable (URL) -> Int?
        /// The seed of the chef's owner key for this account, or why not: jstack's owner-key helper asks him first.
        public var key: @Sendable (String) -> Result<String, PaneError>
        /// Registers the seed with the display at this address: the one-time code, or why not.
        public var code: @Sendable (URL, String) -> Result<String, PaneError>

        public init(exists: @escaping @Sendable (String) -> Bool, dash: @escaping @Sendable (String, [String]) -> Ran, status: @escaping @Sendable (URL) -> Int?,
                    key: @escaping @Sendable (String) -> Result<String, PaneError>, code: @escaping @Sendable (URL, String) -> Result<String, PaneError>) {
            (self.exists, self.dash, self.status, self.key, self.code) = (exists, dash, status, key, code)
        }
    }

    /// The display's dash under a kitchen's root: jstack's own checkout keeps the display in jstack/dashboard, a kitchen
    /// jstack is synced into keeps it in dashboard.
    public static func dash(root: String, exists: (String) -> Bool) -> String? {
        ["jstack/dashboard/bin/dash", "dashboard/bin/dash"].map { "\(root)/\($0)" }.first(where: exists)
    }

    public static func open(root: String, _ world: World) -> Opened {
        guard let dash = dash(root: root, exists: world.exists) else {
            return .notice("This kitchen has no kitchen display.", "Play Pen shows the Board from the kitchen display, which is not in \(root). Add it with jstack sync, then run dashboard/bin/dash install.")
        }
        let config = world.dash(dash, ["config", "--json"])
        guard config.status == 0, let (port, account) = settings(config.out) else {
            return .notice("Play Pen could not read the kitchen display's config.", why(config))
        }
        let display = URL(string: "http://127.0.0.1:\(port)/")!
        if world.status(display) == nil {
            let started = world.dash(dash, ["start"])
            guard started.status == 0 else { return .notice("The kitchen display is not running, and Play Pen could not start it.", why(started)) }
        }
        let board = display.appending(path: "embed/board")
        // A display built before the Board could be shown alone has no /embed/board: Next's bare 404 is no Board.
        let here = String(dash.dropFirst(root.count + 1).dropLast("/bin/dash".count))
        if world.status(board) == 404 {
            return .notice("The kitchen display is older than Play Pen's Board.", "It cannot show the Board on its own yet. Update it (jstack sync, in a kitchen), rebuild it with \(here)/bin/dash install, then restart it with \(here)/bin/dash stop and \(here)/bin/dash start.")
        }
        let seed: String
        switch world.key(account) {
        case .failure(let e): return .page(board, keyed: false, note: "Read only: your owner key was not unlocked (\(e.description)). Open the Board again to be asked again.")
        case .success(let key): seed = key
        }
        switch world.code(display, seed) {
        case .failure(let e):
            return .page(board, keyed: false, note: "Read only: the kitchen display did not take your owner key (\(e.description)). Run \(here)/bin/dash open once, which writes this clone's owner.pub from your key, then open the Board again.")
        case .success(let code): return .page(URL(string: "\(board.absoluteString)#code=\(code)")!, keyed: true)
        }
    }

    /// Where a navigation in the Board's web view goes: the display's own pages and the notices stay; a notice's Try
    /// again opens the Board again; any other address, such as a card's evidence link, opens in the browser.
    public enum Route: Equatable, Sendable { case stay, retry, browser }
    public static let retry = URL(string: "playpen-board:retry")!

    public static func route(_ url: URL, display: URL?, mainFrame: Bool) -> Route {
        if url.scheme == retry.scheme { return .retry }
        if !mainFrame || url.scheme == "about" { return .stay }
        guard let display, url.scheme == display.scheme, url.host == display.host, url.port == display.port else { return .browser }
        return .stay
    }

    /// The port and the owner key's account from `dash config --json`'s envelope: `ownerKey`, or `keychain` from a
    /// display synced before the key was sealed.
    static func settings(_ json: Data) -> (Int, String)? {
        guard let envelope = try? JSONSerialization.jsonObject(with: json) as? [String: Any], let data = envelope["data"] as? [String: Any],
              let port = data["port"] as? Int, let account = ((data["ownerKey"] ?? data["keychain"]) as? [String: Any])?["account"] as? String else { return nil }
        return (port, account)
    }

    /// Why dash failed, in its own words: the envelope's error and fix, else what it printed, else its status.
    static func why(_ ran: Ran) -> String {
        if let envelope = try? JSONSerialization.jsonObject(with: ran.out) as? [String: Any],
           let error = (envelope["errors"] as? [[String: Any]])?.first, let message = error["message"] as? String {
            return [message, (error["fix"] as? String).map { "Fix: \($0)" }].compactMap { $0 }.joined(separator: "\n")
        }
        let said = ran.err.trimmingCharacters(in: .whitespacesAndNewlines)
        return said.isEmpty ? "dash exited with status \(ran.status)." : said
    }
}

/// What the Board's view does as it is shown and as each opening ends. One opening at a time, so macOS asks for the
/// owner key once. The page holds the key only once it says so: a refused key or a code it never traded is asked for
/// again the next time the Board is shown, and a page already loaded keeps its place rather than loading again.
public struct BoardState: Equatable, Sendable {
    public private(set) var opening = false, loaded = false, keyed = false
    public init() {}

    /// What to do with the web view when an opening ends.
    public enum Load: Equatable, Sendable {
        /// Load this page, or this notice, in place of what is shown.
        case page(URL), notice(String, String)
        /// Hand the loaded page a code by its fragment, which reloads nothing.
        case offer(URL)
        /// Leave the loaded page as it is.
        case keep
    }

    /// The Board is shown, or Try again was pressed: open, unless an opening runs or the page holds the key.
    public mutating func show() -> Bool {
        guard !opening, !keyed else { return false }
        opening = true
        return true
    }

    public mutating func opened(_ result: Board.Opened) -> Load {
        opening = false
        switch result {
        case .notice(let what, let why):
            (loaded, keyed) = (false, false)
            return .notice(what, why)
        case .page(let url, let offered, _):
            if !loaded {
                loaded = true
                return .page(url)
            }
            return offered ? .offer(url) : .keep
        }
    }

    /// The page said whether it holds the owner key.
    public mutating func held(_ yes: Bool) { keyed = yes }
}

extension Sessions {
    /// The sidebar's rows in order, as ⌘↑, ⌘↓ and ⌘1 to ⌘9 step through them: the kitchen's Chat, its Board, then cooks.
    public static func rows(_ panes: [Pane], board: String) -> [String] {
        panes.filter { $0.kind == .chat }.map(\.id) + [board] + CookGroup.group(panes).flatMap { $0.cooks.map(\.id) }
    }
}

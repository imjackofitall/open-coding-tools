import Foundation
import Testing
@testable import PlayPenCore

@Suite struct StatusTests {
    @Test func readsEachGlyph() {
        #expect(Status(title: "⠹ Editing examples/edited.txt") == Status(kind: .working, step: "Editing examples/edited.txt"))
        #expect(Status(title: "✓ Done") == Status(kind: .done, step: "Done"))
        #expect(Status(title: "? Choose a guide") == Status(kind: .needsYou, step: "Choose a guide"))
        #expect(Status(title: "✗ Stopped: check failed") == Status(kind: .stopped, step: "Stopped: check failed"))
        #expect(Status(title: "‖ Parked by Chiperus") == Status(kind: .parked, step: "Parked by Chiperus"))
    }

    @Test func aTitleWithNoGlyphIsNoStatus() {
        #expect(Status(title: "/Users/chef/src/kitchen") == nil)
        #expect(Status(title: "") == .ready)
    }

    @Test func readsOmpsTitleAndItsIdleOneAsReady() {
        #expect(Status(title: "π ⠙ \u{F0A07} SCRN: Build screens") == Status(kind: .working, step: "SCRN: Build screens"))
        #expect(Status(title: "π pp-board") == .ready)
    }
}

@Suite struct PaneTests {
    @Test func theBellCountsPanesThatNeedYou() {
        let waiting = Status(kind: .needsYou, step: "Choose a guide")
        var chat = Pane(id: "chat", kind: .chat, title: "Chat", cwd: "", command: "", status: waiting)
        var cook = Pane(id: "cook", kind: .cook, title: "Cook", cwd: "", command: "", status: waiting)
        let ready = Pane(id: "ready", kind: .cook, title: "Ready", cwd: "", command: "")

        #expect(PaneBell([chat, ready, cook]).count == 2)
        chat.status = .ready
        #expect(PaneBell([chat, ready, cook]).count == 1)
        cook.status = .ready
        #expect(PaneBell([chat, ready, cook]).count == nil)
    }
    @Test func namesModelsAsTheBadgeDoes() {
        #expect(Pane(id: "a", kind: .cook, title: "", cwd: "", command: "", model: "openai-codex/gpt-6.2-sol").modelName == "6.2 Sol")
        #expect(Pane(id: "a", kind: .cook, title: "", cwd: "", command: "", model: "anthropic/claude-sonnet-5-5").modelName == "Sonnet 5.5")
        #expect(Pane(id: "a", kind: .cook, title: "", cwd: "", command: "", model: "anthropic/claude-opus-5-5").provider == "claude")
    }

    @Test func namesTheAgentFromItsProgramSoOnlyChipolataShowsChip() {
        func agent(_ command: String) -> String { Pane(id: "a", kind: .cook, title: "", cwd: "", command: command).agent }
        #expect(agent("/Users/me/.chipolata/bin/chipolata --workspace /tmp/w") == "chipolata")
        #expect(agent("omp --restore '/x/y.jsonl'") == "omp")
        #expect(agent("/usr/local/bin/codex") == "codex")
        // jstack's cook launcher, quoted because its path has a space, runs Chipolata.
        #expect(agent("'/Users/me/Library/Application Support/jstack/bin/jstack' __launch-cook /k a1") == "chipolata")
        #expect(agent("'/Users/me/Library/Application Support/jstack/bin/jstack' card list") == "jstack")
    }
}

@Suite struct SessionTests {
    @Test func readsPanesBackChatFirstThenCooksInOpeningOrder() {
        let out = """
            stu-2\tcook\tSecond\t/s2\tomp\topenai-codex/gpt-6.2-sol\tmedium\t200\t0\t
            stu-1\tcook\tFirst\t/s1\tomp\t\t\t100\t1\t⠹ Editing
            chiperus\tchat\tChat\t/k\tchipolata --executive-chef\t\t\t300\t0\t
            stu-3\tcook\tThird\t/s3\tchipolata\t\t\t201\t1\t✗ Blocked
            stu-4\tcook\tFourth\t/s4\tchipolata\t\t\t202\t1\t✓ Checks passed
            stray\t\t\t\t\t\t\t50\t0\t
            """
        let panes = Sessions.parse(out)
        #expect(panes.map(\.id) == ["chiperus", "stu-1", "stu-2", "stu-3", "stu-4"])
        #expect(panes[2].model == "openai-codex/gpt-6.2-sol")
        #expect(panes[2].title == "Second")
        #expect(panes[1].status == Status(kind: .stopped, step: "Stopped"))
        #expect(panes[3].status == Status(kind: .stopped, step: "Blocked"))
        #expect(panes[4].status == Status(kind: .done, step: "Checks passed"))
        #expect(panes[0].status == .ready)
    }

    @Test func closesOnlyExitedCooksALaterCookInTheSameStationReplaced() {
        func cook(_ id: String, _ cwd: String, exited: Bool, title: String = "✗ Blocked") -> Pane {
            Sessions.parse("\(id)\tcook\tTitle\t\(cwd)\tchipolata\t\t\t100\t\(exited ? 1 : 0)\t\(title)")[0]
        }
        let panes = [cook("old", "/s/UD-24", exited: true), cook("other", "/s/UD-25", exited: true),
                     cook("older", "/s/UD-24", exited: true, title: "✓ Cook parked"),
                     cook("still-closing", "/s/UD-24", exited: false),
                     cook("now", "/s/UD-24", exited: false)]
        // UD-25's last cook keeps its last words; UD-24's replaced cooks go, its live one stays.
        #expect(Sessions.superseded(panes) == ["old", "older"])
        #expect(Sessions.superseded([cook("last", "/s/UD-24", exited: true)]).isEmpty)
    }

    @Test func opensTheRunningChatsKitchenWhenGivenNoFolder() {
        let panes = [Pane(id: "stu-1", kind: .cook, title: "First", cwd: "/s1", command: "omp"), Pane(id: "chiperus", kind: .chat, title: "Chat", cwd: "/k", command: "chipolata")]
        #expect(Sessions.kitchen(nil, panes, "/") == "/k")
        #expect(Sessions.kitchen("/given", panes, "/") == "/given")
        #expect(Sessions.kitchen(nil, [], "/here") == "/here")
    }

    @Test func startsTheServerAsALaunchdAgentThatOutlivesPlayPen() throws {
        let plist = try PropertyListSerialization.propertyList(from: Data(Sessions.agent(job: Sessions.job(tmpdir: nil), tmux: "/t", config: "/c & d", path: "/u/bin:/bin").utf8), format: nil) as! [String: Any]
        #expect(plist["Label"] as? String == "app.playpen.tmux")
        #expect(plist["ProgramArguments"] as? [String] == ["/t", "-D", "-L", "play-pen", "-f", "/c & d"])
        #expect(plist["KeepAlive"] as? Bool == false)
        // launchd's clean environment would leave panes without the user's tools.
        #expect(plist["EnvironmentVariables"] as? [String: String] == ["PATH": "/u/bin:/bin"])
        // A test copy on its own socket folder gets its own job, so it never replaces the real server.
        #expect(Sessions.job(tmpdir: "/tmp/pp-test") == "app.playpen.tmux.tmp-pp-test")
        let test = try PropertyListSerialization.propertyList(from: Data(Sessions.agent(job: "j", tmux: "/t", config: "/c", path: "/p", tmpdir: "/tmp/pp-test").utf8), format: nil) as! [String: Any]
        #expect(test["EnvironmentVariables"] as? [String: String] == ["PATH": "/p", "TMUX_TMPDIR": "/tmp/pp-test"])
        #expect(Sessions.config.contains("set -g exit-empty off"))
    }

    @Test func createsTheSessionAndItsRecordInOneCall() {
        let args = Sessions.create(Pane(id: "stu-1", kind: .cook, title: "Index the notes", cwd: "/s", command: "omp", model: "m", effort: "high"), mcp: "http://127.0.0.1:7357/mcp")
        #expect(Array(args.prefix(9)) == ["new-session", "-d", "-s", "stu-1", "-c", "/s", "-e", "PLAY_PEN_MCP=http://127.0.0.1:7357/mcp", "omp"])
        #expect(args.filter { $0 == ";" }.count == 6)
        #expect(args.contains("Index the notes"))
    }

    @Test func quotesOnlyWhatTheShellWouldSplit() {
        #expect(Sessions.shell(["/bin/tmux", "-L", "play-pen", "attach-session", "-t", "it's mine"]) == "/bin/tmux -L play-pen attach-session -t 'it'\\''s mine'")
    }
    @Test func aCookStaysDisabledUntilItsStopIsConfirmed() {
        let id = "77777777-7777-4777-8777-777777777777"
        var cook = Sessions.parse("\(id)\tcook\tRecovery\t/k/.stations/recovery\t'/path with spaces/jstack' __launch-cook /k \(id)\t\t\t100\t0\t⠹ Working")[0]
        #expect(cook.managedRoot == "/k")
        #expect(cook.cookAction == .stop)
        cook.stopping = true
        #expect(cook.visibleStatus.step == "Stopping…")
        #expect(cook.cookAction == .stopping)
        cook.exited = true
        cook.status = Status(kind: .done, step: "Checks passed")
        #expect(cook.cookAction == .stopping)
        cook.stopping = false
        #expect(cook.cookAction == .close)
        #expect(cook.visibleStatus.step == "Checks passed")
    }


    @Test func namesSessionsTmuxAccepts() {
        #expect(Sessions.name("STU-13-S1") == "stu-13-s1")
        #expect(Sessions.name("Index the refusal notes!") == "index-the-refusal-notes")
    }
}

/// A host that records what MCP asked it to do.
final class FakeHost: PaneHost, @unchecked Sendable {
    var list = [Pane(id: "chiperus", kind: .chat, title: "Chat", cwd: "/k", command: "c", status: .ready),
                Pane(id: "stu-1", kind: .cook, title: "Index the notes", cwd: "/s", command: "omp", status: Status(kind: .working, step: "Reading notes"))]
    var sent: [String] = []
    func panes() async -> [Pane] { list }
    func open(_ id: String, new: Pane?, show: Bool) async throws -> Pane {
        if let p = list.first(where: { $0.id == id }) { return p }
        guard let new else { throw PaneError("No pane \(id)") }
        list.append(new)
        return new
    }
    func screen(_ id: String) async throws -> String { "screen of \(id)" }
    func screenshot(_ id: String, window: Bool) async throws -> Data { Data(window ? [0x89, 0x50, 0x57] : [0x89, 0x50]) }
    func send(_ id: String, text: String, enter: Bool) async throws { sent.append("\(id):\(text):\(enter)") }
    func keys(_ id: String, _ keys: [String]) async throws { sent.append("\(id):\(keys.joined(separator: ","))") }
}

@Suite struct MCPTests {
    func call(_ host: FakeHost, _ method: String, _ params: [String: Any] = [:], id: Any? = 1) async -> [String: Any]? {
        var req: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
        if let id { req["id"] = id }
        guard let out = await MCP.handle(try! JSONSerialization.data(withJSONObject: req), host: host) else { return nil }
        return try? JSONSerialization.jsonObject(with: out) as? [String: Any]
    }
    func text(_ reply: [String: Any]?) -> String {
        (((reply?["result"] as? [String: Any])?["content"] as? [[String: Any]])?.first?["text"] as? String) ?? ""
    }

    @Test func listsTheSixTools() async {
        let tools = ((await call(FakeHost(), "tools/list"))?["result"] as? [String: Any])?["tools"] as? [[String: Any]]
        #expect(tools?.compactMap { $0["name"] as? String } == ["list_panes", "open_pane", "read_screen", "screenshot", "send_text", "send_keys"])
    }

    @Test func aNotificationGetsNoReply() async {
        #expect(await call(FakeHost(), "notifications/initialized", id: nil) == nil)
    }

    @Test func listsPanesWithTheirStatus() async {
        let out = text(await call(FakeHost(), "tools/call", ["name": "list_panes"]))
        #expect(out == "chiperus\tChiperus\tready\tReady\nstu-1\tIndex the notes\tworking\tReading notes")
    }

    @Test func opensANewCookOnlyWithACommand() async {
        let host = FakeHost()
        let refused = await call(host, "tools/call", ["name": "open_pane", "arguments": ["id": "stu-9"]])
        #expect((refused?["result"] as? [String: Any])?["isError"] as? Bool == true)
        let opened = text(await call(host, "tools/call", ["name": "open_pane", "arguments": ["id": "stu-9", "title": "Lock the amp", "command": "omp", "cwd": "/s9"]]))
        #expect(opened == "Opened stu-9: Lock the amp")
        #expect(host.list.last?.cwd == "/s9")
    }

    @Test func sendsTextThenEnterOnlyWhenAsked() async {
        let host = FakeHost()
        _ = await call(host, "tools/call", ["name": "send_text", "arguments": ["id": "stu-1", "text": "hi", "enter": true]])
        _ = await call(host, "tools/call", ["name": "send_keys", "arguments": ["id": "stu-1", "keys": ["C-c"]]])
        #expect(host.sent == ["stu-1:hi:true", "stu-1:C-c"])
    }

    @Test func refusesAToolCallMissingItsPane() async {
        let reply = await call(FakeHost(), "tools/call", ["name": "read_screen", "arguments": [:]])
        #expect(text(reply) == "read_screen needs id")
    }

    @Test func returnsTheScreenshotAsAnImage() async {
        let content = ((await call(FakeHost(), "tools/call", ["name": "screenshot", "arguments": ["id": "stu-1"]]))?["result"] as? [String: Any])?["content"] as? [[String: Any]]
        #expect(content?.first?["type"] as? String == "image")
        #expect(content?.first?["data"] as? String == Data([0x89, 0x50]).base64EncodedString())
    }
}

/// A kitchen with its display in dashboard/: what each step answers, and every dash run and owner-key POST made.
final class FakeDisplay: @unchecked Sendable {
    var running = true, old = false, key: Result<String, PaneError> = .success("seed"), refuse: String?, start = Board.Ran(status: 0, out: Data(), err: "")
    var config = Board.Ran(status: 0, out: Data(#"{"verb":"config","exit":0,"ok":true,"data":{"port":3391,"ownerKey":{"account":"pp"}}}"#.utf8), err: "")
    private(set) var ran: [[String]] = [], posted: [String] = []
    private let lock = NSLock()

    var world: Board.World {
        Board.World(
            exists: { $0 == "/k/dashboard/bin/dash" },
            dash: { dash, args in
                self.lock.withLock { self.ran.append([dash] + args) }
                guard args == ["start"] else { return self.config }
                if self.start.status == 0 { self.running = true }
                return self.start
            },
            status: { url in self.running ? (self.old && url.path == "/embed/board" ? 404 : 200) : nil },
            key: { $0 == "pp" ? self.key : .failure(PaneError("another account")) },
            code: { display, seed in
                self.lock.withLock { self.posted.append("\(display.absoluteString) \(seed)") }
                return self.refuse.map { .failure(PaneError($0)) } ?? .success("c0de")
            })
    }
}

@Suite struct BoardTests {
    @Test func opensTheDisplaysOwnBoardHoldingTheOwnerKey() {
        let d = FakeDisplay()
        #expect(Board.open(root: "/k", d.world) == .page(URL(string: "http://127.0.0.1:3391/embed/board#code=c0de")!, keyed: true))
        #expect(d.ran == [["/k/dashboard/bin/dash", "config", "--json"]])
        #expect(d.posted == ["http://127.0.0.1:3391/ seed"])
    }

    @Test func opensTheBoardOfADisplaySyncedBeforeTheKeyWasSealed() {
        let d = FakeDisplay()
        d.config = Board.Ran(status: 0, out: Data(#"{"verb":"config","exit":0,"ok":true,"data":{"port":3391,"keychain":{"service":"jstack dash owner","account":"pp"}}}"#.utf8), err: "")
        #expect(Board.open(root: "/k", d.world) == .page(URL(string: "http://127.0.0.1:3391/embed/board#code=c0de")!, keyed: true))
    }

    @Test func startsTheDisplayOnlyWhenNothingAnswersAndNeverBuildsIt() {
        let d = FakeDisplay()
        d.running = false
        #expect(Board.open(root: "/k", d.world) == .page(URL(string: "http://127.0.0.1:3391/embed/board#code=c0de")!, keyed: true))
        #expect(d.ran.map { Array($0.dropFirst()) } == [["config", "--json"], ["start"]])

        let unbuilt = FakeDisplay()
        unbuilt.running = false
        unbuilt.start = Board.Ran(status: 2, out: Data(), err: "no build in /k/dashboard/.next\n  fix: dashboard/bin/dash install\n")
        #expect(Board.open(root: "/k", unbuilt.world) == .notice("The kitchen display is not running, and Play Pen could not start it.", "no build in /k/dashboard/.next\n  fix: dashboard/bin/dash install"))
        #expect(unbuilt.ran.map { Array($0.dropFirst()) } == [["config", "--json"], ["start"]])
        #expect(unbuilt.posted.isEmpty)
    }

    @Test func showsTheBoardReadOnlySayingWhyWhenTheOwnerKeyIsNotUnlocked() {
        let d = FakeDisplay()
        d.key = .failure(PaneError("owner-key: your key for pp was not unlocked: Canceled by user."))
        #expect(Board.open(root: "/k", d.world) == .page(URL(string: "http://127.0.0.1:3391/embed/board")!, keyed: false,
            note: "Read only: your owner key was not unlocked (owner-key: your key for pp was not unlocked: Canceled by user.). Open the Board again to be asked again."))
        #expect(d.posted.isEmpty)
    }

    @Test func saysWhenTheKitchenHasNoDisplayOrDashRefuses() {
        let d = FakeDisplay()
        guard case .notice(let what, _) = Board.open(root: "/elsewhere", d.world) else { Issue.record("opened a Board with no display"); return }
        #expect(what == "This kitchen has no kitchen display.")
        #expect(d.ran.isEmpty)

        d.config = Board.Ran(status: 2, out: Data(#"{"verb":"config","exit":2,"ok":false,"data":null,"errors":[{"code":"no-config","message":"no /k/dashboard/dash.config.ts","fix":"dashboard/bin/dash init"}]}"#.utf8), err: "")
        #expect(Board.open(root: "/k", d.world) == .notice("Play Pen could not read the kitchen display's config.", "no /k/dashboard/dash.config.ts\nFix: dashboard/bin/dash init"))
    }

    @Test func saysAnOldDisplayHasNoBoardOfItsOwnInsteadOfShowingItsNotFoundPage() {
        let d = FakeDisplay()
        d.old = true
        #expect(Board.open(root: "/k", d.world) == .notice("The kitchen display is older than Play Pen's Board.", "It cannot show the Board on its own yet. Update it (jstack sync, in a kitchen), rebuild it with dashboard/bin/dash install, then restart it with dashboard/bin/dash stop and dashboard/bin/dash start."))
        #expect(d.posted.isEmpty)
    }

    @Test func showsTheBoardReadOnlyNamingDashOpenWhenTheDisplayRefusesTheKey() {
        let d = FakeDisplay()
        d.refuse = "not the owner key"
        #expect(Board.open(root: "/k", d.world) == .page(URL(string: "http://127.0.0.1:3391/embed/board")!, keyed: false,
            note: "Read only: the kitchen display did not take your owner key (not the owner key). Run dashboard/bin/dash open once, which writes this clone's owner.pub from your key, then open the Board again."))
    }

    @Test func asksAgainAfterARefusedOrUntradedKeyWithoutReloadingThePage() {
        let board = URL(string: "http://127.0.0.1:3391/embed/board")!, offer = URL(string: "http://127.0.0.1:3391/embed/board#code=c0de")!
        var s = BoardState()
        // Each step: whether a show opens, then what the opening's result leaves in the web view.
        func step(_ result: Board.Opened) -> (Bool, BoardState.Load) { (s.show(), s.opened(result)) }
        let first = s.show(), twice = s.show()
        #expect(first && !twice, "one opening at a time, so macOS asks once")
        let loaded = s.opened(.page(board, keyed: false))
        #expect(loaded == .page(board))
        // Refused: shown again, it asks again, and a second refusal leaves the read-only page where it was.
        let refused = step(.page(board, keyed: false))
        #expect(refused == (true, .keep))
        // Given: the loaded page gets the code by its fragment, and until it says it traded it, a show asks again.
        let given = step(.page(offer, keyed: true)), untraded = step(.page(offer, keyed: true))
        #expect(given == (true, .offer(offer)) && untraded == (true, .offer(offer)))
        s.held(true)
        let held = s.show()
        #expect(!held)
    }

    @Test func aNoticeIsReplacedByTheBoardWhenTryAgainWorks() {
        let board = URL(string: "http://127.0.0.1:3391/embed/board")!
        var s = BoardState()
        _ = s.show()
        let notice = s.opened(.notice("No build", "dash install"))
        #expect(notice == .notice("No build", "dash install"))
        #expect(Board.route(Board.retry, display: nil, mainFrame: true) == .retry)
        let again = s.show(), page = s.opened(.page(board, keyed: false))
        #expect(again && page == .page(board))
    }

    @Test func keepsTheDisplaysPagesInTheBoardAndOpensOtherLinksInTheBrowser() {
        let display = URL(string: "http://127.0.0.1:3391/")!
        #expect(Board.route(URL(string: "http://127.0.0.1:3391/embed/board#board/PS-5")!, display: display, mainFrame: true) == .stay)
        #expect(Board.route(URL(string: "about:blank")!, display: nil, mainFrame: true) == .stay)
        #expect(Board.route(URL(string: "https://github.com/x/y/pull/1")!, display: display, mainFrame: true) == .browser)
        #expect(Board.route(URL(string: "http://127.0.0.1:3333/")!, display: display, mainFrame: true) == .browser)
        // The Menu document's own frame navigates inside the Board.
        #expect(Board.route(URL(string: "about:srcdoc")!, display: display, mainFrame: false) == .stay)
    }

    @Test func stepsThroughTheSidebarsRowsWithTheBoardAfterChat() {
        let panes = [Pane(id: "chiperus", kind: .chat, title: "Chat", cwd: "", command: ""), Pane(id: "ud-1", kind: .cook, title: "One", cwd: "", command: "")]
        #expect(Sessions.rows(panes, board: ":board") == ["chiperus", ":board", "ud-1"])
    }

    @Test func keyboardNavigationFollowsCookMenuGroups() {
        let rehearsal = CookMenu(id: "MRH001", title: "Rehearsal")
        let bell = CookMenu(id: "MUD002", title: "Bell")
        func cook(_ id: String, menu: CookMenu?) -> Pane {
            var pane = Pane(id: id, kind: .cook, title: "Cook \(id)", cwd: "", command: "omp")
            if let menu { pane.work = CookWork(card: id, slice: "slice", menu: menu) }
            return pane
        }
        let chat = Pane(id: "chiperus", kind: .chat, title: "Chat", cwd: "", command: "")
        let panes = [chat, cook("local", menu: nil), cook("UD-25", menu: rehearsal),
                     cook("UD-28", menu: bell), cook("UD-26", menu: rehearsal)]
        #expect(CookGroup.group(panes).map { $0.menu?.title } == ["Rehearsal", "Bell", nil])
        #expect(Sessions.rows(panes, board: ":board") == ["chiperus", ":board", "UD-25", "UD-26", "UD-28", "local"])
    }
}

@Suite struct ChipolataSettingsTests {
    @Test func theStopRoundTripsAndKeepsTheFilesOtherKeys() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("play-pen-settings-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: home) }
        let settings = ChipolataSettings(home: home)
        #expect(try settings.stop() == 25)
        try FileManager.default.createDirectory(at: settings.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(#"{"cookSpendStopUsd": 5, "theme": {"dark": true}}"#.utf8).write(to: settings.url)
        #expect(try settings.stop() == 5)
        try settings.setStop(12.5)
        #expect(try settings.stop() == 12.5)
        let all = try JSONSerialization.jsonObject(with: Data(contentsOf: settings.url)) as? [String: Any]
        #expect((all?["theme"] as? [String: Bool]) == ["dark": true])
        #expect(throws: PaneError.self) { try settings.setStop(0) }
        #expect(try settings.stop() == 12.5)
    }
}

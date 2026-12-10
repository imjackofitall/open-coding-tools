import Foundation
import PlayPenCore

/// Runs Play Pen's tmux server. Each call is one short-lived tmux client; the server keeps the sessions.
enum Tmux {
    static let binary = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"].first { FileManager.default.isExecutableFile(atPath: $0) } ?? "tmux"

    static let configPath: String = {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Play Pen")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("tmux.conf")
        if (try? String(contentsOf: file, encoding: .utf8)) != Sessions.config { try? Sessions.config.write(to: file, atomically: true, encoding: .utf8) }
        return file.path
    }()

    static var base: [String] { ["-L", Sessions.socket, "-f", configPath] }

    /// The PATH the user's login shell sets, which a Finder-opened app does not have. tmux gives a new pane the PATH of
    /// the client that made it, so every client Play Pen runs, and the server itself, carry this one.
    static let loginPath: String = {
        let fallback = ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh")
        p.arguments = ["-lc", "printf %s \"$PATH\""]
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return fallback }
        let path = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        p.waitUntilExit()
        return p.terminationStatus == 0 && !path.isEmpty ? path : fallback
    }()

    @discardableResult
    static func run(_ args: [String]) throws -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: binary)
        p.arguments = base + args
        p.environment = ProcessInfo.processInfo.environment.merging(["PATH": loginPath]) { $1 }
        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        try p.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        let errData = err.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else {
            throw PaneError(String(decoding: errData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return String(decoding: data, as: UTF8.self)
    }

    /// Starts the server as its own launchd job when none is running, and waits up to a second for it. Every call that
    /// could start a server goes through here first, so tmux never starts one inside Play Pen.
    static func ensureServer() {
        if (try? run(["list-sessions"])) != nil { _ = configured; return }
        let launchctl = { (args: [String]) in
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            p.arguments = args
            p.standardError = FileHandle.nullDevice
            try? p.run()
            p.waitUntilExit()
        }
        let tmpdir = ProcessInfo.processInfo.environment["TMUX_TMPDIR"], job = Sessions.job(tmpdir: tmpdir)
        // In LaunchAgents, so macOS's background task management owns the job: a job an app loads from anywhere else
        // is unloaded when that app quits.
        let agents = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents")
        try? FileManager.default.createDirectory(at: agents, withIntermediateDirectories: true)
        let plist = agents.appendingPathComponent("\(job).plist")
        try? Sessions.agent(job: job, tmux: binary, config: configPath, path: loginPath, tmpdir: tmpdir).write(to: plist, atomically: true, encoding: .utf8)
        let domain = "gui/\(getuid())"
        // A job of the same label, loaded earlier or submitted by an older Play Pen, goes first, or bootstrap refuses.
        launchctl(["bootout", "\(domain)/\(job)"])
        launchctl(["remove", job])
        launchctl(["bootstrap", domain, plist.path])
        for _ in 0..<50 where (try? run(["list-sessions"])) == nil { usleep(20_000) }
        _ = configured
    }

    /// Play Pen's options, loaded into the server once per launch: a server that started before them, or whose
    /// options were changed, still gets them.
    private static let configured: Void = { _ = try? run(["source-file", configPath]) }()

    /// The panes on the server now. Exited cooks a later cook in their station replaced are closed first.
    static func panes() -> [Pane] {
        ensureServer()
        let panes = (try? run(Sessions.list())).map(Sessions.parse)?.map(Cooks.read) ?? []
        let gone = Set(Sessions.superseded(panes).filter { (try? clear($0)) != nil })
        return gone.isEmpty ? panes : panes.filter { !gone.contains($0.id) }
    }

    static func clear(_ id: String) throws {
        // The condition and the exact target are in one server command. Never clear a live pane
        // or let tmux pick its current session when another session has disappeared.
        guard !id.isEmpty, Sessions.name(id) == id else { throw PaneError("Not a cook session name.") }
        let message = try run(["if-shell", "-F", "-t", "=\(id):", "#{pane_dead}",
                               "kill-session -t =\(id)", "display-message -p 'The cook is still running.'"])
        if !message.isEmpty { throw PaneError(message.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    static func stopUnmanaged(_ id: String) throws {
        let state = try run(["display-message", "-p", "-t", "=\(id):", "#{pane_dead}\t#{pane_pid}"])
        let fields = state.trimmingCharacters(in: .newlines).split(separator: "\t")
        if fields.first == "1" { return }
        guard fields.count == 2, let pid = pid_t(fields[1]), pid > 1, getpgid(pid) == pid, getsid(pid) == pid else {
            throw PaneError("Could not identify this cook’s process group.")
        }
        guard kill(-pid, SIGTERM) == 0 else { throw PaneError(String(cString: strerror(errno))) }
    }

    static func waitForCookExit(_ ended: @escaping @Sendable () -> Void) throws -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: binary)
        p.arguments = base + ["wait-for", Sessions.exitEvent]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { if $0.terminationStatus == 0 { ended() } }
        try p.run()
        return p
    }

    /// The shell line a Ghostty surface runs to show a pane.
    static func attachLine(_ id: String) -> String { Sessions.shell([binary] + base + Sessions.attach(id)) }
}

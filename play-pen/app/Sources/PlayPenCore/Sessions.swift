import Foundation

/// Play Pen's own tmux server. Every pane is one session on it, holding the pane's record in session options, so the
/// app can quit and reopen without losing an agent. These functions only build arguments and parse output; the app
/// runs them.
public enum Sessions {
    public static let socket = "play-pen"
    public static let exitEvent = "play-pen-cook-exit"
    static let fields = ["session_name", "@kind", "@title", "@cwd", "@command", "@model", "@effort", "session_created", "pane_dead", "pane_title"]

    /// The tmux config Play Pen's server starts with: no status bar, keys straight through, passthrough on so
    /// Chipolata can draw Chip with Kitty graphics in Ghostty, and the agent's own title passed up as the pane status.
    /// A pane that exits stays, so its last words stay readable. The server outlives its last session, because launchd
    /// runs it and would otherwise restart it.
    public static let config = """
        set -g status off
        set -g escape-time 0
        set -g allow-passthrough on
        set -g mouse on
        set -g history-limit 50000
        set -g default-terminal tmux-256color
        set -ga terminal-features xterm-ghostty:RGB
        set -g remain-on-exit on
        set -g remain-on-exit-format ''
        set -g exit-empty off
        set -g set-titles on
        set -g set-titles-string "#{?#{==:#{pane_title},#{host}},,#{pane_title}}"
        set-hook -g pane-died 'wait-for -S \(exitEvent)'
        """

    /// launchd's label for the server's job. It names the socket's folder too, so a test copy of Play Pen on its own
    /// TMUX_TMPDIR never replaces the real server's job.
    public static func job(tmpdir: String?) -> String { "app.playpen.tmux" + (tmpdir.map { "." + name($0) } ?? "") }

    /// The launchd agent that runs the server as its own job, loaded with `launchctl bootstrap`. A server Play Pen
    /// started itself would belong to Play Pen's process group in macOS's eyes, and macOS ends that whole group when it
    /// quits Play Pen to apply a privacy permission, taking every agent with it. It is an agent, never a job sent with
    /// `launchctl submit`: when an app quits, the Dock unloads every job the app submitted, which stopped the server
    /// and every pane each time Play Pen quit. launchd starts jobs with a clean environment, so the user's PATH goes
    /// in by env, or no pane finds omp or bun, and so does a socket folder other than tmux's default.
    public static func agent(job: String, tmux: String, config: String, path: String, tmpdir: String? = nil) -> String {
        let xml = { (s: String) in s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;") }
        let args = [tmux, "-D", "-L", socket, "-f", config].map { "<string>\(xml($0))</string>" }.joined()
        let vars = [("PATH", path)] + (tmpdir.map { [("TMUX_TMPDIR", $0)] } ?? [])
        let env = "<key>EnvironmentVariables</key><dict>" + vars.map { "<key>\($0.0)</key><string>\(xml($0.1))</string>" }.joined() + "</dict>"
        return """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0"><dict><key>Label</key><string>\(xml(job))</string><key>ProgramArguments</key><array>\(args)</array>\(env)<key>RunAtLoad</key><true/><key>KeepAlive</key><false/><key>ProcessType</key><string>Interactive</string></dict></plist>

            """
    }

    public static func list() -> [String] {
        ["list-sessions", "-F", fields.map { "#{\($0)}" }.joined(separator: "\t")]
    }

    /// Panes from `list()`'s output: the kitchen's Chat first, then cooks in the order they opened.
    public static func parse(_ output: String) -> [Pane] {
        let rows = output.split(separator: "\n").compactMap { line -> (Pane, Int)? in
            let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard f.count == fields.count, let kind = Pane.Kind(rawValue: f[1]) else { return nil }
            var status = Status(title: f[9]) ?? .ready
            let exited = f[8] == "1"
            if exited && (kind == .chat || status.kind == .ready || status.kind == .working || status.kind == .needsYou) {
                status = Status(kind: .stopped, step: "Stopped")
            }
            var pane = Pane(id: f[0], kind: kind, title: f[2], cwd: f[3], command: f[4], model: f[5], effort: f[6], status: status)
            pane.exited = exited
            return (pane, Int(f[7]) ?? 0)
        }
        func key(_ row: (Pane, Int)) -> (Int, Int, String) { (row.0.kind == .chat ? 0 : 1, row.1, row.0.id) }
        return rows.sorted { key($0) < key($1) }.map(\.0)
    }

    /// Exited cook panes a later cook in the same station has replaced, in `parse`'s order.
    public static func superseded(_ panes: [Pane]) -> [String] {
        let cooks = panes.filter { $0.kind == .cook }
        return cooks.enumerated().compactMap { i, p in
            p.cookAction == .close && cooks[(i + 1)...].contains { $0.cwd == p.cwd } ? p.id : nil
        }
    }

    /// The kitchen Play Pen shows: the folder it was given, else the folder its running Chat was started in, so opening
    /// the app from the Dock or Finder, which gives no folder, still shows the kitchen.
    public static func kitchen(_ given: String?, _ panes: [Pane], _ here: String) -> String {
        given ?? panes.first { $0.kind == .chat }?.cwd ?? here
    }

    /// Starts a detached session for the pane, recording the pane in its options in the same call. The pane's
    /// environment holds Play Pen's MCP address, so an agent in it, such as Chiperus, can open panes (R-PPUI-8).
    public static func create(_ pane: Pane, mcp: String) -> [String] {
        var args = ["new-session", "-d", "-s", pane.id, "-c", pane.cwd, "-e", "PLAY_PEN_MCP=\(mcp)", pane.command]
        for (key, value) in [("@kind", pane.kind.rawValue), ("@title", pane.title), ("@cwd", pane.cwd), ("@command", pane.command), ("@model", pane.model), ("@effort", pane.effort)] {
            args += [";", "set-option", "-t", pane.id, key, value]
        }
        return args
    }

    /// What a Ghostty surface runs to show a pane: a client attached to its session.
    public static func attach(_ id: String) -> [String] { ["attach-session", "-t", id] }

    public static func capture(_ id: String) -> [String] { ["capture-pane", "-p", "-t", id] }
    public static func sendText(_ id: String, _ text: String) -> [String] { ["send-keys", "-t", id, "-l", text] }
    public static func sendKeys(_ id: String, _ keys: [String]) -> [String] { ["send-keys", "-t", id] + keys }

    /// A session name tmux accepts: letters, digits and dashes.
    public static func name(_ text: String) -> String {
        let lower = text.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : "-" }
        return String(lower).split(separator: "-").joined(separator: "-")
    }

    /// Quotes one argument for the shell line a Ghostty surface runs.
    public static func shell(_ args: [String]) -> String {
        args.map { arg in
            arg.allSatisfy({ $0.isLetter || $0.isNumber || "-_./=:@".contains($0) }) ? arg : "'" + arg.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }.joined(separator: " ")
    }
}

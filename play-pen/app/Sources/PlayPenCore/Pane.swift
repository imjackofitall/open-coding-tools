import Foundation

public struct CookMenu: Codable, Equatable, Sendable {
    public let id: String
    public let title: String

    public init(id: String, title: String) { self.id = id; self.title = title }
}

public struct CookWork: Equatable, Sendable {
    public let card: String
    public let slice: String
    public var menu: CookMenu?

    public init(card: String, slice: String, menu: CookMenu? = nil) {
        self.card = card; self.slice = slice; self.menu = menu
    }

    public var label: String { slice == card ? card : "\(card) · \(slice)" }
}

public struct CookGroup {
    public let menu: CookMenu?
    public private(set) var cooks: [Pane]

    /// Groups keep the order of their first cook; cooks on no menu go last.
    public static func group(_ panes: [Pane]) -> [CookGroup] {
        var groups: [CookGroup] = [], index: [String: Int] = [:], ungrouped: [Pane] = []
        for pane in panes where pane.kind == .cook {
            guard let menu = pane.work?.menu else { ungrouped.append(pane); continue }
            if let i = index[menu.id] {
                groups[i].cooks.append(pane)
            } else {
                index[menu.id] = groups.count
                groups.append(CookGroup(menu: menu, cooks: [pane]))
            }
        }
        if !ungrouped.isEmpty { groups.append(CookGroup(menu: nil, cooks: ungrouped)) }
        return groups
    }
}

/// One pane: a kitchen's Chat (Chiperus) or a cook's Chat. Its process lives in a session on Play Pen's tmux server,
/// named by `id`, so the session is the record: the pane list is read back from tmux, never kept twice.
public struct Pane: Equatable, Sendable {
    public enum Kind: String, Sendable { case chat, cook }
    public enum CookAction: Equatable, Sendable { case stop, stopping, close }

    public var id: String
    public var kind: Kind
    public var title: String
    public var cwd: String
    public var command: String
    public var model: String
    public var effort: String
    public var status: Status
    public internal(set) var exited = false
    public var work: CookWork?
    public var stopping = false

    public var cookAction: CookAction? {
        guard kind == .cook else { return nil }
        return stopping ? .stopping : exited ? .close : .stop
    }

    public var visibleStatus: Status {
        stopping ? Status(kind: .working, step: "Stopping…") : status
    }

    public var managedRoot: String? {
        guard kind == .cook else { return nil }
        let args = Self.words(command)
        guard args.count == 4, args[1] == "__launch-cook", args[3] == id,
              args[2].hasPrefix("/"), URL(fileURLWithPath: args[0]).lastPathComponent == "jstack" else { return nil }
        return args[2]
    }

    public init(id: String, kind: Kind, title: String, cwd: String, command: String, model: String = "", effort: String = "", status: Status = .ready) {
        self.id = id; self.kind = kind; self.title = title; self.cwd = cwd; self.command = command
        self.model = model; self.effort = effort; self.status = status
    }

    /// The model's short name as the badge shows it: "6.2 Sol", "Sonnet 5.5".
    public var modelName: String {
        let name = model.split(separator: "/").last.map(String.init) ?? model
        if name.hasPrefix("gpt-") { return name.dropFirst(4).split(separator: "-").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ") }
        if name.hasPrefix("claude-") {
            let parts = name.dropFirst(7).split(separator: "-")
            guard let family = parts.first else { return name }
            return family.prefix(1).uppercased() + family.dropFirst() + " " + parts.dropFirst().joined(separator: ".")
        }
        return name
    }

    public var provider: String { model.hasPrefix("anthropic/") ? "claude" : "codex" }

    /// The agent the pane runs, from its command's program: "chipolata", "omp", or the program's own name, so a
    /// pane shows its own agent's face and never Chip's unless it is Chipolata. jstack's cook launcher,
    /// `jstack __launch-cook`, always runs `chipolata --managed-cook`, so its panes are Chipolata's.
    public var agent: String {
        let words = Pane.words(command)
        let program = URL(fileURLWithPath: words.first ?? "").lastPathComponent
        return program == "jstack" && words.dropFirst().first == "__launch-cook" ? "chipolata" : program
    }

    /// A shell line's words, honouring single quotes as jstack's shellQuote writes them, so a path such as
    /// "Application Support" stays one word.
    static func words(_ line: String) -> [String] {
        var words: [String] = [], word = "", quoted = false, started = false
        for c in line {
            if c == "'" { quoted.toggle(); started = true }
            else if c == " " && !quoted { if started { words.append(word) }; word = ""; started = false }
            else { word.append(c); started = true }
        }
        if started { words.append(word) }
        return words
    }
}

/// What a pane is doing, as a glyph and the step in plain words. The agent sets it as its terminal title (OSC 2), so
/// the sidebar and the pane's own strip say the same thing.
public struct Status: Equatable, Sendable {
    public enum Kind: String, Sendable { case ready, working, needsYou = "needs-you", done, stopped, parked }
    public var kind: Kind
    public var step: String

    public init(kind: Kind, step: String) { self.kind = kind; self.step = step }
    public static let ready = Status(kind: .ready, step: "Ready")

    /// Reads a title such as "⠹ Editing examples/edited.txt". Only a title that starts with a status glyph is a status:
    /// any other title, such as the folder Ghostty names a pane after, says nothing about the agent. omp leads its
    /// title with its mark, "π ", and puts an icon from a private-use font before the step; both are dropped.
    public init?(title: String) {
        var text = title.trimmingCharacters(in: .whitespaces)
        let omp = text.hasPrefix("π ")
        if omp { text = String(text.dropFirst(2)) }
        // An empty title is an agent saying it has no status: Ready.
        guard let first = text.unicodeScalars.first else { self = .ready; return }
        let privateUse = { (s: Unicode.Scalar) in (0xE000...0xF8FF).contains(s.value) || s.value >= 0xF0000 }
        let rest = String(String.UnicodeScalarView(text.unicodeScalars.dropFirst().drop { $0 == " " || privateUse($0) }))
            .trimmingCharacters(in: .whitespaces)
        switch first.value {
        case 0x2800...0x28FF: self.init(kind: .working, step: rest)
        case 0x2713: self.init(kind: .done, step: rest)
        case 0x3F: self.init(kind: .needsYou, step: rest)
        case 0x2717: self.init(kind: .stopped, step: rest)
        case 0x2016: self.init(kind: .parked, step: rest)
        // omp at rest titles its pane "π NAME": Ready. Any other title is not the agent's status.
        default: if omp { self = .ready } else { return nil }
        }
    }
}

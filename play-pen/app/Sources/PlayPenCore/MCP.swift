import Foundation

/// What MCP can do to Play Pen's panes. The app implements it; tests use a fake.
public protocol PaneHost: Sendable {
    func panes() async -> [Pane]
    /// Shows the pane, starting its session first when `new` describes one that doesn't exist yet.
    func open(_ id: String, new: Pane?, show: Bool) async throws -> Pane
    func screen(_ id: String) async throws -> String
    func screenshot(_ id: String, window: Bool) async throws -> Data
    func send(_ id: String, text: String, enter: Bool) async throws
    func keys(_ id: String, _ keys: [String]) async throws
}

public struct PaneError: Error, CustomStringConvertible {
    public let description: String
    public init(_ description: String) { self.description = description }
}

/// MCP over JSON-RPC 2.0: one request in, one response out (nil for a notification).
public enum MCP {
    public static let version = "2025-06-18"

    nonisolated(unsafe) static let tools: [[String: Any]] = [
        tool("list_panes", "Each open pane: its kitchen, Chiperus or the cook's slice, and its state.", [:]),
        tool("open_pane", "Opens a kitchen's Chat, its Board or a cook's Chat. Give command and cwd to start a cook's pane that isn't open yet.",
             ["id": str("The pane: chiperus, :board for the kitchen's Board, :board/UD-12 for one card on it, or a cook's slice such as stu-13-s1."), "title": str("A new cook's slice title."),
              "command": str("A new cook's command."), "cwd": str("A new cook's station."), "model": str("A new cook's model, such as openai-codex/gpt-6.2-sol."),
              "effort": str("A new cook's effort, such as medium."), "show": ["type": "boolean", "description": "Show the pane; false opens it without moving away from the pane on screen. Default true."]], required: ["id"]),
        tool("read_screen", "The pane's screen as text, cell by cell.", ["id": str("The pane.")], required: ["id"]),
        tool("screenshot", "The pane exactly as Ghostty draws it, Chip included, or the Board as WebKit draws it; with window, the whole Play Pen window. Needs no screen recording permission.", ["id": str("The pane, or :board."), "window": ["type": "boolean", "description": "The whole window, title bar and sidebar included."]], required: ["id"]),
        tool("send_text", "Types into the pane, and sends it if asked.",
             ["id": str("The pane."), "text": str("What to type."), "enter": ["type": "boolean", "description": "Press Enter after typing."]], required: ["id", "text"]),
        tool("send_keys", "Sends keys such as Enter or Ctrl+C.",
             ["id": str("The pane."), "keys": ["type": "array", "items": ["type": "string"], "description": "tmux key names, such as Enter, Escape, C-c."]], required: ["id", "keys"]),
    ]

    public static func handle(_ body: Data, host: PaneHost) async -> Data? {
        guard let req = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let method = req["method"] as? String else {
            return reply(nil, error: (-32700, "Parse error"))
        }
        let id = req["id"]
        guard id != nil else { return nil }
        let params = req["params"] as? [String: Any] ?? [:]
        switch method {
        case "initialize":
            return reply(id, result: ["protocolVersion": params["protocolVersion"] as? String ?? version, "capabilities": ["tools": [:]],
                                      "serverInfo": ["name": "play-pen", "version": "0.1.0"]])
        case "ping": return reply(id, result: [:])
        case "tools/list": return reply(id, result: ["tools": tools])
        case "tools/call":
            let name = params["name"] as? String ?? ""
            let args = params["arguments"] as? [String: Any] ?? [:]
            do { return reply(id, result: try await call(name, args, host)) }
            catch { return reply(id, result: ["content": [["type": "text", "text": "\(error)"]], "isError": true]) }
        default: return reply(id, error: (-32601, "Method not found: \(method)"))
        }
    }

    static func call(_ name: String, _ a: [String: Any], _ host: PaneHost) async throws -> [String: Any] {
        func need(_ key: String) throws -> String {
            guard let v = a[key] as? String, !v.isEmpty else { throw PaneError("\(name) needs \(key)") }
            return v
        }
        switch name {
        case "list_panes":
            return text(await host.panes().map { p in
                "\(p.id)\t\(p.kind == .chat ? "Chiperus" : p.title)\t\(p.status.kind.rawValue)\t\(p.status.step)"
            }.joined(separator: "\n"))
        case "open_pane":
            let id = try need("id")
            let new = (a["command"] as? String).map { command in
                Pane(id: id, kind: .cook, title: a["title"] as? String ?? id, cwd: a["cwd"] as? String ?? FileManager.default.currentDirectoryPath,
                     command: command, model: a["model"] as? String ?? "", effort: a["effort"] as? String ?? "")
            }
            let pane = try await host.open(id, new: new, show: a["show"] as? Bool ?? true)
            return text("Opened \(pane.id): \(pane.kind == .chat ? "Chiperus" : pane.title)")
        case "read_screen": return text(try await host.screen(try need("id")))
        case "screenshot":
            let png = try await host.screenshot(try need("id"), window: a["window"] as? Bool ?? false)
            return ["content": [["type": "image", "data": png.base64EncodedString(), "mimeType": "image/png"]]]
        case "send_text":
            try await host.send(try need("id"), text: try need("text"), enter: a["enter"] as? Bool ?? false)
            return text("Sent")
        case "send_keys":
            guard let keys = a["keys"] as? [String], !keys.isEmpty else { throw PaneError("send_keys needs keys") }
            try await host.keys(try need("id"), keys)
            return text("Sent")
        default: throw PaneError("No tool named \(name)")
        }
    }

    static func text(_ s: String) -> [String: Any] { ["content": [["type": "text", "text": s]]] }
    static func str(_ description: String) -> [String: Any] { ["type": "string", "description": description] }
    static func tool(_ name: String, _ description: String, _ props: [String: Any], required: [String] = []) -> [String: Any] {
        ["name": name, "description": description, "inputSchema": ["type": "object", "properties": props, "required": required]]
    }

    static func reply(_ id: Any?, result: [String: Any]? = nil, error: (Int, String)? = nil) -> Data {
        var out: [String: Any] = ["jsonrpc": "2.0", "id": id ?? NSNull()]
        if let error { out["error"] = ["code": error.0, "message": error.1] } else { out["result"] = result ?? [:] }
        return (try? JSONSerialization.data(withJSONObject: out)) ?? Data()
    }
}

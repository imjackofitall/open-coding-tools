import Foundation
import PlayPenCore

/// Play Pen is a local reader of the launcher record. Only jstack writes it or parks a managed cook.
enum Cooks {
    private static let jstack = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/jstack/bin/jstack")

    private struct Launch: Decodable {
        struct Review: Decodable { let slice: String }
        let allocation, station, card, slice, state: String
        let park: [String: String]?
        let review: Review?
    }

    static func read(_ pane: Pane) -> Pane {
        guard let root = pane.managedRoot else { return pane }
        var pane = pane
        pane.stopping = pane.exited
        guard UUID(uuidString: pane.id) != nil,
              let data = try? Data(contentsOf: URL(fileURLWithPath: root)
                .appendingPathComponent(".git/jstack/launches/\(pane.id).json")),
              let launch = try? JSONDecoder().decode(Launch.self, from: data),
              launch.allocation == pane.id, launch.station == pane.cwd else { return pane }
        let slice = launch.review?.slice ?? launch.slice
        let cardPrefix = launch.card + "."
        pane.work = CookWork(card: launch.card,
                             slice: slice.hasPrefix(cardPrefix) ? String(slice.dropFirst(cardPrefix.count)) : slice)
        if pane.exited {
            pane.stopping = launch.state != "stopped" && launch.state != "undone"
        } else {
            pane.stopping = launch.state == "stopping" || launch.park != nil
        }
        return pane
    }

    static func menus(root: String) throws -> [String: CookMenu] {
        try JSONDecoder().decode([String: CookMenu].self, from: run(["__play-pen-menus", root]))
    }

    static func stop(_ pane: Pane) throws {
        if let root = pane.managedRoot { _ = try run(["__play-pen-stop", root, pane.id]) }
        else { try Tmux.stopUnmanaged(pane.id) }
    }

    private static func run(_ args: [String]) throws -> Data {
        let p = Process(), out = Pipe()
        p.executableURL = jstack
        p.arguments = args
        p.standardOutput = out
        p.standardError = out
        try p.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else {
            throw PaneError(String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return data
    }
}

import AppKit
import PlayPenCore

// Play Pen for one kitchen: the folder given, or the current one. It is a window app, so variables describing a
// terminal it was started from don't apply to it or to the tmux server and agents it starts.
for key in ProcessInfo.processInfo.environment.keys where ["TMUX", "TMUX_PANE", "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "COLORTERM", "NO_COLOR"].contains(key) || key.hasPrefix("NODETERM_") {
    unsetenv(key)
}
/// With PLAY_PEN_TRACE set, prints each launch step's time since the process started, for measuring start-up.
let traced = ProcessInfo.processInfo.environment["PLAY_PEN_TRACE"] != nil
let started: Double = {
    var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.size
    var mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    sysctl(&mib, 4, &info, &size, nil, 0)
    let t = info.kp_proc.p_un.__p_starttime
    return Double(t.tv_sec) + Double(t.tv_usec) / 1e6
}()
func trace(_ step: String) {
    guard traced else { return }
    FileHandle.standardError.write(Data(String(format: "%7.1f ms  %@\n", (Date().timeIntervalSince1970 - started) * 1000, step).utf8))
}

/// Work that needs no window, started before AppKit so it overlaps AppKit's own start-up.
let early = DispatchGroup()
nonisolated(unsafe) var prefetched: [Pane] = []
DispatchQueue.global(qos: .userInteractive).async(group: early) { Style.registerFonts() }
DispatchQueue.global(qos: .userInteractive).async(group: early) { prefetched = Tmux.panes() }
MainActor.assumeIsolated {
    let given = CommandLine.arguments.dropFirst().first
    // The kitchen Play Pen last opened, for a launch from Finder or the Dock, which gives no folder and starts in /.
    let remembered = URL(fileURLWithPath: Tmux.configPath).deletingLastPathComponent().appendingPathComponent("kitchen")
    let last = (try? String(contentsOf: remembered, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    let root = Sessions.kitchen(given, given == nil ? Tmux.panes() : [], last.flatMap { $0.isEmpty ? nil : $0 } ?? FileManager.default.currentDirectoryPath)
    try? root.write(to: remembered, atomically: true, encoding: .utf8)
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = PlayPen(root: URL(fileURLWithPath: root).standardizedFileURL.path)
    app.delegate = delegate
    app.mainMenu = menu(delegate)
    app.activate(ignoringOtherApps: true)
    app.run()
}

/// The app menu, with the keys that move between panes: ⌘↑ and ⌘↓, or ⌘1 to ⌘9.
@MainActor
func menu(_ pen: PlayPen) -> NSMenu {
    let bar = NSMenu()
    let appItem = NSMenuItem(), appMenu = NSMenu()
    appMenu.addItem(withTitle: "Quit Play Pen", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    bar.addItem(appItem)

    let editItem = NSMenuItem(), edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Copy", action: Selector(("copy:")), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: Selector(("paste:")), keyEquivalent: "v")
    editItem.submenu = edit
    bar.addItem(editItem)

    let goItem = NSMenuItem(), go = NSMenu(title: "Go")
    let prev = go.addItem(withTitle: "Previous pane", action: #selector(Navigator.previous), keyEquivalent: String(UnicodeScalar(NSUpArrowFunctionKey)!))
    let next = go.addItem(withTitle: "Next pane", action: #selector(Navigator.next), keyEquivalent: String(UnicodeScalar(NSDownArrowFunctionKey)!))
    Navigator.shared.pen = pen
    for item in [prev, next] { item.target = Navigator.shared }
    for n in 1...9 {
        let item = go.addItem(withTitle: "Pane \(n)", action: #selector(Navigator.number(_:)), keyEquivalent: "\(n)")
        item.tag = n - 1
        item.target = Navigator.shared
    }
    goItem.submenu = go
    bar.addItem(goItem)
    return bar
}

@MainActor
final class Navigator: NSObject {
    static let shared = Navigator()
    weak var pen: PlayPen?
    @objc func previous() { pen?.move(-1) }
    @objc func next() { pen?.move(1) }
    @objc func number(_ item: NSMenuItem) { if let rows = pen?.rows, item.tag < rows.count { pen?.select(rows[item.tag]) } }
}

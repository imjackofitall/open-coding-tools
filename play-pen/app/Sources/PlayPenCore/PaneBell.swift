public struct PaneBell {
    public let waiting: [Pane]

    public init(_ panes: [Pane]) {
        waiting = panes.filter { $0.status.kind == .needsYou }
    }

    public var count: Int? { waiting.isEmpty ? nil : waiting.count }
}

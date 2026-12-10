import AppKit
import PlayPenCore

/// A status as a glyph, 12 points as the prototype draws it: a spinner while working (a lilac ring with an ink arc,
/// turned by Core Animation so it costs the CPU nothing), a filled mark otherwise.
final class GlyphView: NSView {
    var kind: Status.Kind = .ready { didSet { if kind != oldValue { update() } } }
    private let ring = CAShapeLayer(), arc = CAShapeLayer(), mark = CATextLayer()

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        [ring, arc, mark].forEach { layer?.addSublayer($0) }
        mark.alignmentMode = .center
        mark.contentsScale = 2
        update()
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        ring.frame = bounds
        arc.frame = bounds
        ring.path = CGPath(ellipseIn: bounds.insetBy(dx: 1, dy: 1), transform: nil)
        // CSS's border-top on a circle: the quarter centred on the top.
        let c = CGPoint(x: bounds.midX, y: bounds.midY), r = bounds.width / 2 - 1
        let top = CGMutablePath()
        top.addArc(center: c, radius: r, startAngle: .pi / 4, endAngle: 3 * .pi / 4, clockwise: false)
        arc.path = top
        mark.frame = bounds.offsetBy(dx: 0, dy: -0.5)
    }

    private func update() {
        arc.removeAllAnimations()
        ring.lineWidth = 2
        arc.lineWidth = 2
        arc.fillColor = nil
        arc.strokeColor = nil
        mark.string = ""
        let fills: [Status.Kind: (NSColor, String, CGFloat)] = [.done: (Style.mint, "✓", 8.8), .needsYou: (Style.amber, "?", 8.8), .stopped: (Style.rose, "✕", 8.8), .parked: (Style.inkFaint, "॥", 7.2)]
        if kind == .working {
            ring.fillColor = nil
            ring.strokeColor = Style.lilac.withAlphaComponent(0.7).cgColor
            arc.strokeColor = Style.ink.cgColor
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0
            spin.toValue = -2 * Double.pi
            spin.duration = 0.9
            spin.repeatCount = .infinity
            arc.add(spin, forKey: "spin")
        } else if let (fill, text, size) = fills[kind] {
            ring.fillColor = fill.cgColor
            ring.strokeColor = nil
            mark.string = text
            mark.foregroundColor = NSColor.white.cgColor
            mark.font = Style.body(size, "Bold")
            mark.fontSize = size
        } else {
            ring.fillColor = nil
            ring.strokeColor = nil
        }
    }
}

/// The model badge, as the prototype draws it at four fifths: the provider's mascot, the model, the effort on lilac.
final class BadgeView: NSView {
    private static let scale: CGFloat = 0.8, edge: CGFloat = 1.5 * scale, pad: CGFloat = 8 * scale, height: CGFloat = 18.22
    var pane: Pane? { didSet { needsDisplay = true; invalidateIntrinsicContentSize() } }
    /// The mascot's size as the prototype's SVGs give it, at four fifths.
    private var mascot: NSSize { pane?.provider == "claude" ? NSSize(width: 19 * Self.scale, height: 14 * Self.scale) : NSSize(width: 13 * Self.scale, height: 16 * Self.scale) }
    private var parts: (NSImage?, NSAttributedString, NSAttributedString)? {
        guard let pane, !pane.model.isEmpty else { return nil }
        let size = 12.8 * Self.scale
        let model = Style.text(pane.modelName, Style.body(size, "SemiBold"), Style.ink, lineHeight: 19.2 * Self.scale)
        let effort = Style.text(pane.effort.prefix(1).uppercased() + pane.effort.dropFirst(), Style.body(size), Style.ink, lineHeight: 19.2 * Self.scale)
        return (Style.image(pane.provider), model, effort)
    }
    /// The three segments' widths; the effort's is nothing when the pane has no effort, as jstack's cooks have none.
    private var widths: (CGFloat, CGFloat, CGFloat) {
        guard let (_, m, e) = parts else { return (0, 0, 0) }
        return (mascot.width + 2 * 6.4 * Self.scale, ceil(m.size().width) + 2 * Self.pad, e.length == 0 ? 0 : ceil(e.size().width) + 2 * Self.pad)
    }
    override var intrinsicContentSize: NSSize {
        guard parts != nil else { return .zero }
        let (a, b, c) = widths
        return NSSize(width: a + b + c + (c == 0 ? 3 : 4) * Self.edge, height: Self.height)
    }
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        guard let (img, model, effort) = parts else { return }
        let (a, b, _) = widths, e = Self.edge
        let outer = NSRect(origin: .zero, size: intrinsicContentSize)
        let box = NSBezierPath(roundedRect: outer.insetBy(dx: e / 2, dy: e / 2), xRadius: 7 * Self.scale, yRadius: 7 * Self.scale)
        let x1 = e + a, x2 = x1 + e + b
        Style.paper.setFill(); box.fill()
        NSGraphicsContext.saveGraphicsState()
        box.addClip()
        if effort.length > 0 { Style.lilac.setFill(); NSRect(x: x2, y: 0, width: outer.width - x2, height: outer.height).fill() }
        Style.ink.setFill()
        for x in effort.length > 0 ? [x1, x2] : [x1] { NSRect(x: x, y: 0, width: e, height: outer.height).fill() }
        NSGraphicsContext.restoreGraphicsState()
        Style.ink.setStroke(); box.lineWidth = e; box.stroke()
        let m = mascot
        img?.draw(in: NSRect(x: e + (a - m.width) / 2, y: (outer.height - m.height) / 2, width: m.width, height: m.height), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        let textY = (outer.height - 19.2 * Self.scale) / 2
        model.draw(at: NSPoint(x: x1 + e + Self.pad, y: textY))
        effort.draw(at: NSPoint(x: x2 + e + Self.pad, y: textY))
    }
}

/// A row that can be selected: lilac with an ink edge, as the prototype marks the screen you're on.
final class RowView: NSView {
    let id: String
    var selected = false { didSet { if selected != oldValue { needsDisplay = true } } }
    var onClick: (String) -> Void = { _ in }
    init(id: String) { self.id = id; super.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        guard selected else { return }
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 7.2, yRadius: 7.2)
        Style.lilac.setFill(); path.fill()
        Style.ink.setStroke(); path.lineWidth = 1; path.stroke()
    }
    override func mouseDown(with event: NSEvent) { onClick(id) }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
}

/// The sidebar: the brand, the kitchen, its Chat, its Board and its cooks. Rows are laid out once per change in the
/// pane list; selecting only moves the highlight, and status changes touch only that row's glyph and words.
final class Sidebar: NSView {
    /// The Board row's id: a colon, which no tmux session name holds, so it is never a pane's.
    static let board = ":board"
    var onSelect: (String) -> Void = { _ in }
    private var rows: [String: RowView] = [:]
    private var statusViews: [String: (GlyphView, NSTextField)] = [:]
    private var shown: [Pane] = []
    private var kitchen = ""
    private let dot = NSView()
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        Style.paper.setFill(); bounds.fill()
        Style.inkFaint.setFill(); NSRect(x: bounds.maxX - 1, y: 0, width: 1, height: bounds.height).fill()
    }

    private func label(_ text: String, _ font: NSFont, _ color: NSColor = Style.ink, lineHeight: CGFloat, underline: Bool = false, kern: CGFloat = 0) -> NSTextField {
        let f = NSTextField(labelWithAttributedString: Style.text(text, font, color, lineHeight: lineHeight, underline: underline, kern: kern))
        f.lineBreakMode = .byWordWrapping
        f.maximumNumberOfLines = 0
        return f
    }

    /// A face: the role's mascot, or the agent's own badge. A program with no badge gets an empty ring, never Chip.
    private func avatar(_ name: String?) -> NSView {
        guard let name, let image = Style.image(name) else {
            let ring = NSView()
            ring.wantsLayer = true
            ring.layer?.borderColor = Style.inkFaint.cgColor
            ring.layer?.borderWidth = 1
            ring.layer?.cornerRadius = 12
            return ring
        }
        let v = NSImageView(image: image)
        v.imageScaling = .scaleProportionallyUpOrDown
        return v
    }

    /// Rebuilds the rows when the panes, their order or their titles change; otherwise only statuses update.
    func show(kitchen: String, panes: [Pane], selected: String?) {
        let structure = panes.map { [$0.id, $0.title, $0.model, $0.effort] }
        if kitchen != self.kitchen || structure != shown.map({ [$0.id, $0.title, $0.model, $0.effort] }) {
            self.kitchen = kitchen
            rebuild(panes)
        }
        shown = panes
        for p in panes { setStatus(p) }
        select(selected)
    }

    func select(_ id: String?) { for (key, row) in rows { row.selected = key == id } }

    func setStatus(_ pane: Pane) {
        // The kitchen's dot is green while its Chiperus runs.
        if pane.kind == .chat {
            let running = pane.status.kind != .stopped
            dot.layer?.backgroundColor = (running ? Style.run : Style.inkFaint).cgColor
            dot.layer?.borderColor = (running ? Style.runEdge : Style.inkSoft).cgColor
            dot.toolTip = running ? "Running" : "Stopped"
        }
        guard let (glyph, text) = statusViews[pane.id] else { return }
        glyph.kind = pane.status.kind
        // The step follows the glyph; with no glyph it starts where the glyph would.
        text.frame.origin.x = glyph.frame.minX + (pane.status.kind == .ready ? 0 : 12 + 5.6)
        if text.stringValue != pane.status.step { text.attributedStringValue = Style.text(pane.status.step, Style.body(12), Style.inkSoft, lineHeight: 16.8) }
    }

    /// Lays the sidebar out at the prototype's measured sizes (`.scratch/play-pen-spike/measure-sidebar.ts`), in points.
    private func rebuild(_ panes: [Pane]) {
        subviews.forEach { $0.removeFromSuperview() }
        rows = [:]
        statusViews = [:]
        let line: CGFloat = 20.16, rowPad: CGFloat = 6.08, edge: CGFloat = 233.41
        // The native title bar is 2 points shorter than the prototype's, so everything sits 2 points lower to match.
        let top: CGFloat = 2

        let logo = avatar("logo")
        logo.frame = NSRect(x: 20.78, y: top + 17.59, width: 30.39, height: 30.39)
        let brand = label("Play Pen", Style.display(19.2), lineHeight: 24)
        brand.sizeToFit()
        brand.frame.origin = NSPoint(x: logo.frame.maxX + 8, y: logo.frame.midY - brand.frame.height / 2)
        [logo, brand].forEach(addSubview)

        let group = label("KITCHENS", Style.mono(11.2, bold: true), Style.inkSoft, lineHeight: 14, kern: 0.896)
        group.sizeToFit()
        group.frame.origin = NSPoint(x: 20.78, y: top + 74.38)
        addSubview(group)

        let name = label("⌄  " + kitchen, Style.body(14.4, "Bold"), lineHeight: line)
        name.sizeToFit()
        name.frame.origin = NSPoint(x: 20.78, y: top + 98.45)
        dot.frame = NSRect(x: 215.83, y: top + 103.33, width: 10.39, height: 10.39)
        dot.wantsLayer = true
        dot.layer?.borderWidth = 1.5
        dot.layer?.cornerRadius = 10.39 / 2
        [name, dot].forEach(addSubview)

        var y: CGFloat = top + 124.69
        let nestTop = y
        for chat in panes where chat.kind == .chat {
            let row = RowView(id: chat.id)
            row.frame = NSRect(x: 31.38, y: y, width: edge - 31.38, height: 38.16)
            let face = avatar("chiperus")
            face.frame = NSRect(x: 8.18, y: 7.08, width: 24, height: 24)
            let text = label("Chat", Style.body(14.4), lineHeight: line, underline: true)
            text.sizeToFit()
            text.frame.origin = NSPoint(x: 44.98, y: 9)
            [face, text].forEach(row.addSubview)
            add(row)
            y += 38.16
        }
        // The Board, with its own face, laid out as the Chat row.
        let board = RowView(id: Self.board)
        board.frame = NSRect(x: 31.38, y: y, width: edge - 31.38, height: 38.16)
        let boardFace = avatar("board")
        boardFace.frame = NSRect(x: 8.18, y: 7.08, width: 24, height: 24)
        let boardText = label("Board", Style.body(14.4), lineHeight: line, underline: true)
        boardText.sizeToFit()
        boardText.frame.origin = NSPoint(x: 44.98, y: 9)
        [boardFace, boardText].forEach(board.addSubview)
        add(board)
        y += 38.16
        let cooksLabel = label("Cooks", Style.body(14.4), lineHeight: line)
        cooksLabel.sizeToFit()
        cooksLabel.frame.origin = NSPoint(x: 38.58, y: y + rowPad)
        addSubview(cooksLabel)
        y += line + 2 * rowPad

        let cookTop = y, cookX: CGFloat = 49.16, textX: CGFloat = 32.78, textWidth: CGFloat = 144.28
        for cook in panes where cook.kind == .cook {
            let row = RowView(id: cook.id)
            let title = label(cook.title, Style.body(14.4), lineHeight: line, underline: true)
            let titleHeight = title.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: textWidth, height: 1000)).height ?? line
            title.frame = NSRect(x: textX, y: rowPad, width: textWidth, height: titleHeight)
            let badge = BadgeView()
            badge.pane = cook
            let badgeSize = badge.intrinsicContentSize
            badge.frame = NSRect(x: textX, y: title.frame.maxY + 2.29, width: badgeSize.width, height: badgeSize.height)
            let statusY = (badgeSize.height > 0 ? badge.frame.maxY : title.frame.maxY) + 2.28
            let glyph = GlyphView(frame: NSRect(x: textX, y: statusY + 2.39, width: 12, height: 12))
            let step = label(cook.status.step, Style.body(12), Style.inkSoft, lineHeight: 16.8)
            step.maximumNumberOfLines = 1
            step.lineBreakMode = .byTruncatingTail
            step.frame = NSRect(x: textX + 17.6, y: statusY, width: textWidth - 17.6, height: 16.8)
            let height = step.frame.maxY + rowPad
            row.frame = NSRect(x: cookX, y: y, width: edge - cookX, height: height)
            // The face sits on the title's first line.
            let face = avatar(["chipolata", "omp"].contains(cook.agent) ? cook.agent : nil)
            face.frame = NSRect(x: 7.18, y: rowPad + (line - 24) / 2, width: 24, height: 24)
            [face, title, badge, glyph, step].forEach(row.addSubview)
            statusViews[cook.id] = (glyph, step)
            add(row)
            y += height
        }
        rule(x: 23.19, from: nestTop, to: y)
        if y > cookTop { rule(x: 40.97, from: cookTop, to: y) }
        setFrameSize(NSSize(width: Style.sidebar, height: max(y + 13.6, superview?.bounds.height ?? 0)))
    }

    private func add(_ row: RowView) {
        row.onClick = { [weak self] id in self?.onSelect(id) }
        rows[row.id] = row
        addSubview(row)
    }

    private func rule(x: CGFloat, from: CGFloat, to: CGFloat) {
        let line = NSView(frame: NSRect(x: x, y: from, width: 1, height: to - from))
        line.wantsLayer = true
        line.layer?.backgroundColor = Style.inkFaint.cgColor
        addSubview(line, positioned: .below, relativeTo: nil)
    }
}

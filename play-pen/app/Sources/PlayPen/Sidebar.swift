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
    private var scale: CGFloat { compact ? 0.69 : 0.8 }
    private var edge: CGFloat { 1.5 * scale }
    private var pad: CGFloat { 8 * scale }
    var compact = false
    var pane: Pane? { didSet { needsDisplay = true; invalidateIntrinsicContentSize() } }
    /// The mascot's size as the prototype's SVGs give it, at four fifths.
    private var mascot: NSSize { pane?.provider == "claude" ? NSSize(width: 19 * scale, height: 14 * scale) : NSSize(width: 13 * scale, height: 16 * scale) }
    private var parts: (NSImage?, NSAttributedString, NSAttributedString)? {
        guard let pane, !pane.model.isEmpty else { return nil }
        let size = 12.8 * scale, line = 19.2 * scale
        let model = Style.text(pane.modelName, Style.body(size, "SemiBold"), Style.ink, lineHeight: line)
        let effort = Style.text(pane.effort.prefix(1).uppercased() + pane.effort.dropFirst(), Style.body(size), Style.ink, lineHeight: line)
        return (Style.image(pane.provider), model, effort)
    }
    /// The three segments' widths; the effort's is nothing when the pane has no effort, as jstack's cooks have none.
    private var widths: (CGFloat, CGFloat, CGFloat) {
        guard let (_, m, e) = parts else { return (0, 0, 0) }
        return (mascot.width + 12.8 * scale, ceil(m.size().width) + 2 * pad, e.length == 0 ? 0 : ceil(e.size().width) + 2 * pad)
    }
    override var intrinsicContentSize: NSSize {
        guard parts != nil else { return .zero }
        let (a, b, c) = widths
        return NSSize(width: a + b + c + (c == 0 ? 3 : 4) * edge, height: 22.775 * scale)
    }
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        guard let (img, model, effort) = parts else { return }
        let (a, b, _) = widths, e = edge
        let outer = NSRect(origin: .zero, size: intrinsicContentSize)
        let box = NSBezierPath(roundedRect: outer.insetBy(dx: e / 2, dy: e / 2), xRadius: 7 * scale, yRadius: 7 * scale)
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
        let textY = (outer.height - 19.2 * scale) / 2
        model.draw(at: NSPoint(x: x1 + e + pad, y: textY))
        effort.draw(at: NSPoint(x: x2 + e + pad, y: textY))
    }
}

/// A row that can be selected: lilac with an ink edge, as the prototype marks the screen you're on.
final class RowView: NSView {
    let id: String
    var selected = false { didSet { if selected != oldValue { needsDisplay = true } } }
    var card = false
    var onClick: (String) -> Void = { _ in }
    init(id: String) { self.id = id; super.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        guard card || selected else { return }
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 7.2, yRadius: 7.2)
        (selected ? Style.lilac : Style.paper).setFill(); path.fill()
        (selected ? Style.lilacDeep : Style.inkFaint).setStroke(); path.lineWidth = 1; path.stroke()
    }
    override func mouseDown(with event: NSEvent) { onClick(id) }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
}

private final class CookControl: NSButton {
    private static let square = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in
        Style.rose.setFill()
        NSRect(x: 3, y: 3, width: 10, height: 10).fill()
        return true
    }
    private static let cross = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in
        Style.ink.setStroke()
        let path = NSBezierPath()
        path.move(to: NSPoint(x: 4, y: 4)); path.line(to: NSPoint(x: 12, y: 12))
        path.move(to: NSPoint(x: 4, y: 12)); path.line(to: NSPoint(x: 12, y: 4))
        path.lineWidth = 1.5; path.lineCapStyle = .round; path.stroke()
        return true
    }

    var mode: Pane.CookAction = .stop { didSet { if mode != oldValue { update() } } }

    override init(frame: NSRect) {
        super.init(frame: frame)
        isBordered = false
        imagePosition = .imageOnly
        update()
    }
    required init?(coder: NSCoder) { fatalError() }

    private func update() {
        image = mode == .close ? Self.cross : Self.square
        isEnabled = mode != .stopping
        let name = mode == .close ? "Close stopped cook" : "Stop cook"
        toolTip = name
        setAccessibilityLabel(name)
    }
}

/// The sidebar: the brand, the kitchen, its Chat, its Board and its cooks. Rows are laid out once per change in the
/// pane list; selecting only moves the highlight, and status changes touch only that row's glyph and words.
final class Sidebar: NSView {
    /// The Board row's id: a colon, which no tmux session name holds, so it is never a pane's.
    static let board = ":board"
    var onSelect: (String) -> Void = { _ in }
    var onCookAction: (String, Pane.CookAction) -> Void = { _, _ in }
    private var rows: [String: RowView] = [:]
    private var statusViews: [String: (GlyphView, NSTextField, CookControl)] = [:]
    private var shown: [Pane] = []
    private var kitchen = ""
    private let dot = NSView()
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        Style.paper.setFill(); bounds.fill()
        Style.inkFaint.setFill(); NSRect(x: bounds.maxX - 1, y: 0, width: 1, height: bounds.height).fill()
    }

    private func label(_ text: String, _ font: NSFont, _ color: NSColor? = nil, lineHeight: CGFloat, underline: Bool = false, kern: CGFloat = 0) -> NSTextField {
        let f = NSTextField(labelWithAttributedString: Style.text(text, font, color ?? Style.ink, lineHeight: lineHeight, underline: underline, kern: kern))
        f.lineBreakMode = .byWordWrapping
        f.maximumNumberOfLines = 0
        return f
    }

    private func cardLabel(_ text: String, _ font: NSFont, colour: NSColor, lines: Int = 1) -> NSTextField {
        let field = lines == 1 ? NSTextField(labelWithString: text) : NSTextField(wrappingLabelWithString: text)
        field.font = font
        field.textColor = colour
        field.cell?.usesSingleLineMode = lines == 1
        field.maximumNumberOfLines = lines
        field.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
        field.cell?.truncatesLastVisibleLine = lines > 1
        field.toolTip = text
        return field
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
        let changed = panes.count != shown.count || zip(panes, shown).contains { a, b in
            a.id != b.id || a.title != b.title || a.model != b.model || a.effort != b.effort || a.work != b.work
        }
        if kitchen != self.kitchen || changed {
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
        guard let (glyph, text, control) = statusViews[pane.id], let mode = pane.cookAction else { return }
        control.mode = mode
        let status = pane.visibleStatus
        glyph.kind = status.kind
        let end = text.frame.maxX
        let x = glyph.frame.minX + (status.kind == .ready ? 0 : 15)
        if text.frame.minX != x { text.frame = NSRect(x: x, y: text.frame.minY, width: end - x, height: text.frame.height) }
        if text.stringValue != status.step {
            text.stringValue = status.step
            text.toolTip = status.step
        }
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

        let cookX: CGFloat = 38.58, cardWidth = edge - cookX
        for group in CookGroup.group(panes) {
            let name = group.menu?.title ?? "No menu"
            let heading = cardLabel(name.uppercased(), Style.mono(10, bold: true), colour: Style.inkSoft)
            heading.frame = NSRect(x: cookX, y: y, width: cardWidth, height: 15)
            heading.toolTip = name
            addSubview(heading)
            y += 18
            for cook in group.cooks {
                let row = cookCard(cook, width: cardWidth)
                row.frame.origin = NSPoint(x: cookX, y: y)
                add(row)
                y += row.frame.height + 6
            }
            y += 4
        }
        rule(x: 23.19, from: nestTop, to: y)
        setFrameSize(NSSize(width: Style.sidebar, height: max(y + 13.6, superview?.bounds.height ?? 0)))
    }

    private func cookCard(_ cook: Pane, width: CGFloat) -> RowView {
        let row = RowView(id: cook.id), pad: CGFloat = 8, textX: CGFloat = 31
        row.card = true
        let control = CookControl(frame: NSRect(x: width - 29, y: 3, width: 26, height: 26))
        control.target = self
        control.action = #selector(cookControlClicked(_:))
        let face = avatar(["chipolata", "omp"].contains(cook.agent) ? cook.agent : nil)
        face.frame = NSRect(x: pad, y: pad, width: 18, height: 18)
        let title = cardLabel(cook.title, Style.body(13, "Bold"), colour: Style.ink, lines: 2)
        let titleWidth = control.frame.minX - textX
        let titleHeight = min(32, ceil(title.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: titleWidth, height: 1000)).height ?? 16))
        title.frame = NSRect(x: textX, y: pad, width: titleWidth, height: titleHeight)
        [face, title, control].forEach(row.addSubview)

        var y = max(face.frame.maxY, title.frame.maxY) + 4
        if let details = cook.work?.label {
            let meta = cardLabel(details, Style.body(11), colour: Style.inkSoft)
            meta.frame = NSRect(x: textX, y: y - 1, width: width - textX - pad, height: 14)
            row.addSubview(meta)
            y += 16
        }
        let badge = BadgeView()
        badge.compact = true
        badge.pane = cook
        let size = badge.intrinsicContentSize
        badge.frame = NSRect(x: width - pad - size.width, y: y, width: size.width, height: size.height)
        let glyph = GlyphView(frame: NSRect(x: pad, y: y + 2, width: 12, height: 12))
        let step = cardLabel(cook.visibleStatus.step, Style.body(11.5), colour: Style.inkSoft)
        step.frame = NSRect(x: pad + 15, y: y, width: max(0, badge.frame.minX - pad - 19), height: 15)
        [glyph, step, badge].forEach(row.addSubview)
        statusViews[cook.id] = (glyph, step, control)
        row.setFrameSize(NSSize(width: width, height: y + max(18, size.height) + pad))
        return row
    }

    @objc private func cookControlClicked(_ sender: CookControl) {
        if let row = sender.superview as? RowView { onCookAction(row.id, sender.mode) }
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

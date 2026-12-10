import AppKit
import PlayPenCore

/// The Settings window, laid out as a macOS settings pane: one grouped row and a footnote under it. The stop lives in
/// Chipolata's own settings file, which Chipolata reads as each cook starts. Saving changes only that key.
@MainActor
final class SettingsWindow: NSObject {
    static let footnote = "A cook stops when its usage, priced at OpenAI API rates, reaches this amount. With a ChatGPT sign-in it's an estimate, not a charge."

    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 128), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let settings = ChipolataSettings(home: FileManager.default.homeDirectoryForCurrentUser)
    let field = NSTextField()
    let note = NSTextField(wrappingLabelWithString: SettingsWindow.footnote)
    /// Amounts as the field shows and reads them, whatever the Mac's region: a full stop, no grouping.
    let number: NumberFormatter = {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.numberStyle = .decimal
        f.usesGroupingSeparator = false
        f.maximumFractionDigits = 2
        return f
    }()

    override init() {
        super.init()
        window.title = "Settings"
        window.titlebarAppearsTransparent = true
        window.appearance = NSAppearance(named: .aqua)
        window.backgroundColor = Style.paper
        window.isReleasedWhenClosed = false
        let content = Flipped(frame: NSRect(origin: .zero, size: window.contentLayoutRect.size))
        window.contentView = content

        let group = NSBox(frame: NSRect(x: 20, y: 16, width: 440, height: 44))
        group.boxType = .custom
        group.titlePosition = .noTitle
        group.contentViewMargins = .zero
        group.fillColor = .white
        group.borderColor = NSColor.black.withAlphaComponent(0.08)
        group.borderWidth = 1
        group.cornerRadius = 10

        let label = NSTextField(labelWithString: "Cook spending stop")
        label.font = .systemFont(ofSize: 13)
        label.sizeToFit()
        label.frame.origin = NSPoint(x: 14, y: (44 - label.frame.height) / 2)

        field.font = .systemFont(ofSize: 13)
        field.alignment = .right
        field.bezelStyle = .roundedBezel
        field.frame = NSRect(x: 440 - 14 - 80, y: 11, width: 80, height: 22)
        field.placeholderString = "25"
        field.target = self
        field.action = #selector(save)
        field.cell?.sendsActionOnEndEditing = true

        let unit = NSTextField(labelWithString: "US$")
        unit.font = .systemFont(ofSize: 13)
        unit.textColor = .secondaryLabelColor
        unit.sizeToFit()
        unit.frame.origin = NSPoint(x: field.frame.minX - 6 - unit.frame.width, y: (44 - unit.frame.height) / 2)
        [label, unit, field].forEach(group.addSubview)

        note.font = .systemFont(ofSize: 11)
        note.frame = NSRect(x: 34, y: 68, width: 412, height: 30)
        [group, note].forEach(content.addSubview)
    }

    func show() {
        do {
            field.stringValue = number.string(from: try settings.stop() as NSNumber) ?? ""
            say(nil)
        } catch {
            field.stringValue = ""
            say("\(error)")
        }
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    @objc private func save() {
        let usd = number.number(from: field.stringValue.trimmingCharacters(in: .whitespaces))?.doubleValue ?? .nan
        if usd == (try? settings.stop()) { return say(nil) }
        do {
            try settings.setStop(usd)
            field.stringValue = number.string(from: usd as NSNumber) ?? field.stringValue
            say(nil)
        } catch {
            say("\(error)")
        }
    }

    /// The footnote, or what went wrong in its place, in red.
    private func say(_ problem: String?) {
        note.stringValue = problem ?? Self.footnote
        note.textColor = problem == nil ? .secondaryLabelColor : .systemRed
    }
}

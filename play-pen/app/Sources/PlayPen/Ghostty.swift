import AppKit
import GhosttyKit

/// The one libghostty app. Ghostty wakes it from any thread; it ticks on the main thread.
@MainActor
final class Terminal {
    static var shared: Terminal!
    let app: ghostty_app_t
    /// The pane a surface's title changed for, so the sidebar can show its status.
    var onTitle: (TerminalView, String) -> Void = { _, _ in }
    var onClose: (TerminalView) -> Void = { _ in }

    init() {
        // Ghostty's terminfo and shell integration come from the installed Ghostty.app.
        let resources = "/Applications/Ghostty.app/Contents/Resources/ghostty"
        if getenv("GHOSTTY_RESOURCES_DIR") == nil, FileManager.default.fileExists(atPath: resources) { setenv("GHOSTTY_RESOURCES_DIR", resources, 1) }
        ghostty_init(UInt(CommandLine.argc), CommandLine.unsafeArgv)
        let config = ghostty_config_new()
        ghostty_config_load_default_files(config)
        // The chef's own Ghostty config, then the pane look the display spec locks: canvas colour, no padding.
        let look = Tmux.configPath.replacingOccurrences(of: "tmux.conf", with: "ghostty.conf")
        try? "background = #0a0e14\nforeground = #c4cfd3\nwindow-padding-x = 0\nwindow-padding-y = 0\nwindow-padding-balance = false\nconfirm-close-surface = false\nmacos-option-as-alt = true\n".write(toFile: look, atomically: true, encoding: .utf8)
        ghostty_config_load_file(config, look)
        ghostty_config_finalize(config)
        var runtime = ghostty_runtime_config_s(
            userdata: nil,
            supports_selection_clipboard: false,
            wakeup_cb: { _ in DispatchQueue.main.async { MainActor.assumeIsolated { ghostty_app_tick(Terminal.shared.app) } } },
            action_cb: { _, target, action in Terminal.action(target, action) },
            read_clipboard_cb: { userdata, _, state, _, _, _ in Terminal.paste(userdata, state) },
            confirm_read_clipboard_cb: { _, _, _, _ in },
            write_clipboard_cb: { _, _, content, len, _ in Terminal.copy(content, len) },
            close_surface_cb: { userdata, _ in
                guard let userdata else { return }
                let view = Unmanaged<TerminalView>.fromOpaque(userdata).takeUnretainedValue()
                DispatchQueue.main.async { MainActor.assumeIsolated { Terminal.shared.onClose(view) } }
            }
        )
        app = ghostty_app_new(&runtime, config)!
    }

    nonisolated static func view(_ target: ghostty_target_s) -> TerminalView? {
        guard target.tag == GHOSTTY_TARGET_SURFACE, let surface = target.target.surface, let ud = ghostty_surface_userdata(surface) else { return nil }
        return Unmanaged<TerminalView>.fromOpaque(ud).takeUnretainedValue()
    }

    nonisolated static func action(_ target: ghostty_target_s, _ action: ghostty_action_s) -> Bool {
        guard action.tag == GHOSTTY_ACTION_SET_TITLE, let view = view(target), let c = action.action.set_title.title else { return false }
        let title = String(cString: c)
        DispatchQueue.main.async { MainActor.assumeIsolated { Terminal.shared.onTitle(view, title) } }
        return true
    }

    nonisolated static func copy(_ content: UnsafePointer<ghostty_clipboard_content_s>?, _ len: Int) {
        guard let content else { return }
        for i in 0..<len {
            guard let mime = content[i].mime, String(cString: mime) == "text/plain", let data = content[i].data else { continue }
            let text = String(cString: data)
            DispatchQueue.main.async {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
            return
        }
    }

    nonisolated static func paste(_ userdata: UnsafeMutableRawPointer?, _ state: UnsafeMutableRawPointer?) -> ghostty_clipboard_read_result_e {
        guard let userdata, let text = NSPasteboard.general.string(forType: .string) else { return GHOSTTY_CLIPBOARD_READ_UNAVAILABLE }
        let view = Unmanaged<TerminalView>.fromOpaque(userdata).takeUnretainedValue()
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard let surface = view.surface else { return }
                "text/plain".withCString { mime in
                    text.withCString { data in
                        var content = ghostty_clipboard_content_s(mime: mime, data: data, len: strlen(data))
                        withUnsafePointer(to: &content) { ptr in
                            var done = ghostty_clipboard_complete_s(contents: ptr, contents_len: 1, available: nil, available_len: 0, confirmed: true, remember: false)
                            ghostty_surface_complete_clipboard_request(surface, &done, state)
                        }
                    }
                }
            }
        }
        return GHOSTTY_CLIPBOARD_READ_STARTED
    }
}

/// One Ghostty surface: the view Ghostty draws a pane into with Metal, at the display's own rate.
@MainActor
final class TerminalView: NSView {
    let pane: String
    private(set) var surface: ghostty_surface_t?

    init(pane: String, command: String, cwd: String) {
        self.pane = pane
        super.init(frame: .zero)
        wantsLayer = true
        var config = ghostty_surface_config_new()
        config.platform_tag = GHOSTTY_PLATFORM_MACOS
        config.platform = ghostty_platform_u(macos: ghostty_platform_macos_s(nsview: Unmanaged.passUnretained(self).toOpaque()))
        config.userdata = Unmanaged.passUnretained(self).toOpaque()
        config.scale_factor = Double(NSScreen.main?.backingScaleFactor ?? 2)
        config.context = GHOSTTY_SURFACE_CONTEXT_WINDOW
        surface = command.withCString { cmd in
            cwd.withCString { dir in
                config.command = cmd
                config.working_directory = dir
                return ghostty_surface_new(Terminal.shared.app, &config)
            }
        }
    }

    required init?(coder: NSCoder) { fatalError() }

    func free() {
        if let surface { ghostty_surface_free(surface) }
        surface = nil
    }

    /// Hidden panes stop drawing; the shown one draws at full rate.
    var shown: Bool = true {
        didSet { if let surface { ghostty_surface_set_occlusion(surface, shown) } }
    }

    override var acceptsFirstResponder: Bool { true }
    override func becomeFirstResponder() -> Bool { if let surface { ghostty_surface_set_focus(surface, true) }; return true }
    override func resignFirstResponder() -> Bool { if let surface { ghostty_surface_set_focus(surface, false) }; return true }

    override func setFrameSize(_ size: NSSize) {
        super.setFrameSize(size)
        guard let surface else { return }
        let px = convertToBacking(size)
        ghostty_surface_set_size(surface, UInt32(px.width), UInt32(px.height))
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        guard let surface, let window else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        layer?.contentsScale = window.backingScaleFactor
        CATransaction.commit()
        ghostty_surface_set_content_scale(surface, window.backingScaleFactor, window.backingScaleFactor)
        setFrameSize(frame.size)
    }

    // MARK: Keys

    override func keyDown(with event: NSEvent) { key(event, event.isARepeat ? GHOSTTY_ACTION_REPEAT : GHOSTTY_ACTION_PRESS) }
    override func keyUp(with event: NSEvent) { key(event, GHOSTTY_ACTION_RELEASE) }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // Command keys reach the terminal only when it is focused and Ghostty binds them (copy, paste, clear).
        guard window?.firstResponder === self, let surface, event.modifierFlags.contains(.command) else { return false }
        let ev = keyEvent(event, GHOSTTY_ACTION_PRESS)
        var flags = ghostty_binding_flags_e(0)
        guard ghostty_surface_key_is_binding(surface, ev, &flags) else { return false }
        return ghostty_surface_key(surface, ev)
    }

    private func keyEvent(_ event: NSEvent, _ action: ghostty_input_action_e) -> ghostty_input_key_s {
        var ev = ghostty_input_key_s()
        ev.action = action
        ev.keycode = UInt32(event.keyCode)
        ev.mods = Self.mods(event.modifierFlags)
        ev.consumed_mods = Self.mods(event.modifierFlags.subtracting([.control, .command]))
        if let scalar = event.characters(byApplyingModifiers: [])?.unicodeScalars.first { ev.unshifted_codepoint = scalar.value }
        return ev
    }

    private func key(_ event: NSEvent, _ action: ghostty_input_action_e) {
        guard let surface else { return }
        var ev = keyEvent(event, action)
        guard action != GHOSTTY_ACTION_RELEASE, let text = Self.text(event) else { _ = ghostty_surface_key(surface, ev); return }
        text.withCString { ptr in
            ev.text = ptr
            _ = ghostty_surface_key(surface, ev)
        }
    }

    /// The text a key types, as Ghostty wants it: control characters as their unmodified letter, no function-key glyphs.
    static func text(_ event: NSEvent) -> String? {
        guard let chars = event.characters, let scalar = chars.unicodeScalars.first else { return nil }
        if chars.unicodeScalars.count == 1 {
            if scalar.value < 0x20 { return event.characters(byApplyingModifiers: event.modifierFlags.subtracting(.control)) }
            if (0xF700...0xF8FF).contains(scalar.value) { return nil }
        }
        return chars
    }

    static func mods(_ flags: NSEvent.ModifierFlags) -> ghostty_input_mods_e {
        var m = GHOSTTY_MODS_NONE.rawValue
        if flags.contains(.shift) { m |= GHOSTTY_MODS_SHIFT.rawValue }
        if flags.contains(.control) { m |= GHOSTTY_MODS_CTRL.rawValue }
        if flags.contains(.option) { m |= GHOSTTY_MODS_ALT.rawValue }
        if flags.contains(.command) { m |= GHOSTTY_MODS_SUPER.rawValue }
        if flags.contains(.capsLock) { m |= GHOSTTY_MODS_CAPS.rawValue }
        return ghostty_input_mods_e(m)
    }

    // MARK: Mouse

    override func updateTrackingAreas() {
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    private func move(_ event: NSEvent) {
        guard let surface else { return }
        let p = convert(event.locationInWindow, from: nil)
        ghostty_surface_mouse_pos(surface, p.x, frame.height - p.y, Self.mods(event.modifierFlags))
    }

    private func button(_ event: NSEvent, _ state: ghostty_input_mouse_state_e, _ button: ghostty_input_mouse_button_e) {
        guard let surface else { return }
        move(event)
        _ = ghostty_surface_mouse_button(surface, state, button, Self.mods(event.modifierFlags))
    }

    override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self); button(event, GHOSTTY_MOUSE_PRESS, GHOSTTY_MOUSE_LEFT) }
    override func mouseUp(with event: NSEvent) { button(event, GHOSTTY_MOUSE_RELEASE, GHOSTTY_MOUSE_LEFT) }
    override func rightMouseDown(with event: NSEvent) { button(event, GHOSTTY_MOUSE_PRESS, GHOSTTY_MOUSE_RIGHT) }
    override func rightMouseUp(with event: NSEvent) { button(event, GHOSTTY_MOUSE_RELEASE, GHOSTTY_MOUSE_RIGHT) }
    override func mouseMoved(with event: NSEvent) { move(event) }
    override func mouseDragged(with event: NSEvent) { move(event) }

    override func scrollWheel(with event: NSEvent) {
        guard let surface else { return }
        let precise = event.hasPreciseScrollingDeltas
        let scale = precise ? 2.0 : 1.0
        ghostty_surface_mouse_scroll(surface, event.scrollingDeltaX * scale, event.scrollingDeltaY * scale, ghostty_input_scroll_mods_t(precise ? 1 : 0))
    }
}

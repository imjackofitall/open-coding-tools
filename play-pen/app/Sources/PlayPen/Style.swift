import AppKit
import CoreText

/// Sketchbook, as the Play Pen prototype draws it: one place for colours, fonts and mascots.
@MainActor
enum Style {
    static func hex(_ v: UInt32) -> NSColor {
        NSColor(srgbRed: CGFloat(v >> 16 & 0xFF) / 255, green: CGFloat(v >> 8 & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }
    static let paper = hex(0xFBF9F1), paperShade = hex(0xF1EDDF), ink = hex(0x26313D), inkSoft = hex(0x616D7A)
    static let inkFaint = hex(0xA6B0BA), lilac = hex(0xCBBEE8), lilacDeep = hex(0x5B4B99), mint = hex(0x3F8F5C)
    static let amber = hex(0xC98A12), rose = hex(0xD9534F), lemon = hex(0xF0E49B), run = hex(0x5FB57E), runEdge = hex(0x32664A)
    static let terminal = hex(0x0A0E14)

    static let paneBar: CGFloat = 38, sidebar: CGFloat = 248

    nonisolated static func registerFonts() {
        for name in ["karla", "bricolage-grotesque", "jetbrains-mono"] {
            if let url = Bundle.module.url(forResource: name, withExtension: "woff2", subdirectory: "Resources") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
    }

    static func body(_ size: CGFloat, _ weight: String = "") -> NSFont {
        NSFont(name: weight.isEmpty ? "Karla-Regular" : "Karla-Regular_\(weight)", size: size) ?? .systemFont(ofSize: size, weight: weight == "Bold" ? .bold : .regular)
    }
    static func display(_ size: CGFloat) -> NSFont {
        NSFont(name: "BricolageGrotesque96ptExtraBold-Regular_ExtraBold", size: size) ?? .systemFont(ofSize: size, weight: .heavy)
    }
    static func mono(_ size: CGFloat, bold: Bool = false) -> NSFont {
        NSFont(name: bold ? "JetBrainsMonoRoman-Bold" : "JetBrainsMono-Regular", size: size) ?? .monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular)
    }

    /// Text at the prototype's line height. Measured against the prototype at 2x, AppKit's fixed line already sits the
    /// glyphs where CSS's split leading does, so no baseline offset.
    static func text(_ string: String, _ font: NSFont, _ color: NSColor, lineHeight: CGFloat, underline: Bool = false, kern: CGFloat = 0) -> NSAttributedString {
        let p = NSMutableParagraphStyle()
        p.minimumLineHeight = lineHeight
        p.maximumLineHeight = lineHeight
        return NSAttributedString(string: string, attributes: [
            .font: font, .foregroundColor: color, .paragraphStyle: p, .kern: kern,
            .underlineStyle: underline ? NSUnderlineStyle.single.rawValue : 0,
        ])
    }

    private static var images: [String: NSImage] = [:]
    static func image(_ name: String) -> NSImage? {
        if let hit = images[name] { return hit }
        guard let url = Bundle.module.url(forResource: name, withExtension: "png", subdirectory: "Resources"), let img = NSImage(contentsOf: url) else { return nil }
        images[name] = img
        return img
    }
}

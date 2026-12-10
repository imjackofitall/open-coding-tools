// Writes the fonts and pictures Play Pen draws, as PNGs at three times their size on screen, from the specs' own SVG art.
// Decoding a PNG costs nothing at launch; drawing the SVGs' ink filters cost over 100 ms of the first frame.
// The role mascots use the page's art classes, given here as the light palette.
// Run: swift play-pen/app/assets.swift
import AppKit

let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let repo = app.deletingLastPathComponent().deletingLastPathComponent()
let out = app.appendingPathComponent("Sources/PlayPen/Resources")
let css = "<style>.ln{fill:none;stroke:#26313D;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.on-ln{fill:none;stroke:#26313D;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}.f-cook{fill:#E8D9BC}.f-coord{fill:#CBBEE8}.f-chef{fill:#A6D3EF}.f-shade{fill:#F1EDDF}</style>"

// name, source, height on screen in points
let pictures: [(String, String, CGFloat)] = [
    ("logo", "jstack/mascot/svg/avatar.svg", 30),
    ("chipolata", "specifications/chipolata/chipolata.svg", 24),
    ("chiperus", "specifications/chiperus/chiperus.svg", 24),
    ("chipwarden", "specifications/chipwarden/chipwarden.svg", 24),
    ("omp", "play-pen/app/assets/omp-badge.svg", 24),
    ("board", "specifications/play-pen/board.svg", 24),
    ("codex", "specifications/play-pen/prototypes/mascot-codex.svg", 12),
    ("claude", "specifications/play-pen/prototypes/mascot-claude.svg", 12),
]

// The design system's fonts, copied so the app bundle carries them.
for font in ["karla", "bricolage-grotesque", "jetbrains-mono"] {
    let to = out.appendingPathComponent("\(font).woff2")
    try? FileManager.default.removeItem(at: to)
    try FileManager.default.copyItem(at: repo.appendingPathComponent("packages/design/fonts/\(font).woff2"), to: to)
}

for (name, source, height) in pictures {
    var svg = try String(contentsOf: repo.appendingPathComponent(source), encoding: .utf8)
    if svg.contains("class=\"ln") {
        svg = svg.replacingOccurrences(of: #"<svg[^>]*>"#, with: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 128 128\" width=\"128\" height=\"128\">\(css)", options: .regularExpression)
    }
    guard let image = NSImage(data: Data(svg.utf8)) else { fatalError("\(source) does not load") }
    let w = Int((height * 3 * image.size.width / image.size.height).rounded()), h = Int(height * 3)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
    NSGraphicsContext.restoreGraphicsState()
    try rep.representation(using: .png, properties: [:])!.write(to: out.appendingPathComponent("\(name).png"))
    print("\(name).png \(w)×\(h)")
}

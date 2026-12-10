// swift-tools-version: 6.0
// Play Pen: the chef's macOS app. Each pane is a live Ghostty surface (libghostty) over a session on Play Pen's own
// tmux server, so agents keep running when the app quits. GhosttyKit.xcframework is built from Ghostty's source by
// build.sh; it is not checked in. Where it is missing, as in a cook's station or a check's clean copy, the package is
// PlayPenCore and its tests alone, so card checks run there.
import Foundation
import PackageDescription

let ghostty = FileManager.default.fileExists(atPath: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .appendingPathComponent("GhosttyKit.xcframework/Info.plist").path)

let app: [Target] = [
    .binaryTarget(name: "GhosttyKit", path: "GhosttyKit.xcframework"),
    .executableTarget(
        name: "PlayPen",
        dependencies: ["PlayPenCore", "GhosttyKit"],
        resources: [.copy("Resources")],
        // libghostty calls back on its own threads with raw pointers; Swift 5 mode lets those hops stay plain.
        swiftSettings: [.swiftLanguageMode(.v5)],
        linkerSettings: [
            .linkedLibrary("c++"),
            .linkedFramework("Carbon"),
            .linkedFramework("CoreText"),
            .linkedFramework("IOSurface"),
            .linkedFramework("Metal"),
            .linkedFramework("QuartzCore"),
            .linkedFramework("CoreImage"),
            .linkedFramework("UniformTypeIdentifiers"),
        ]
    ),
]

let package = Package(
    name: "PlayPen",
    platforms: [.macOS("26.0")],
    targets: (ghostty ? app : []) + [
        .target(name: "PlayPenCore"),
        .testTarget(name: "PlayPenCoreTests", dependencies: ["PlayPenCore"]),
    ]
)

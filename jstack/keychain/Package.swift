// swift-tools-version: 6.0
// owner-key: the helper that keeps the chef's key sealed to the Secure Enclave (R-JSTK-51). install-account.sh builds
// the release helper from OwnerKeyCore and owner-key with swiftc; this package adds the fixture and the tests.
// Run: cd jstack/keychain && swift test
import PackageDescription

let package = Package(
    name: "OwnerKey",
    platforms: [.macOS("14.0")],
    targets: [
        .target(name: "OwnerKeyCore"),
        .executableTarget(name: "owner-key", dependencies: ["OwnerKeyCore"]),
        // The helper with stand-ins for the Secure Enclave and the old Keychain item, so tests need no touch.
        .executableTarget(name: "owner-key-fixture", dependencies: ["OwnerKeyCore"]),
        .testTarget(name: "OwnerKeyTests", dependencies: ["OwnerKeyCore", "owner-key-fixture"]),
    ]
)

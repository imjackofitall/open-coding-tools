// owner-key with no touch, at two seams. The core's seal and unseal, in process, with a software key standing in for
// the Secure Enclave: it catches what the sealing does, and misses the command line. The fixture helper
// (owner-key-fixture), run as a real program with the same stand-in and a file for the old Keychain item, killed with
// SIGKILL at each named point of migrate (C-CODE-6): it catches what each command does and says, and misses the real
// Secure Enclave and Keychain, which are tested by hand.
import CryptoKit
import Foundation
import LocalAuthentication
import OwnerKeyCore
import Testing

/// A software key in place of the Secure Enclave's.
final class Keys: Enclave, @unchecked Sendable {
    func make() throws -> (handle: Data, publicKey: P256.KeyAgreement.PublicKey) {
        let key = P256.KeyAgreement.PrivateKey()
        return (key.rawRepresentation, key.publicKey)
    }
    func agree(_ handle: Data, with peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret {
        try P256.KeyAgreement.PrivateKey(rawRepresentation: handle).sharedSecretFromKeyAgreement(with: peer)
    }
}

let seed = String(repeating: "ab", count: 32)
/// The Ed25519 public half of `seed`, worked out by Node's crypto, not this code.
let seedPublic = "248acbdbaf9e050196de704bea2d68770e519150d103b587dae2d9cad53dd930"
let points = ["migrate-read", "migrate-sealed", "migrate-checked", "migrate-deleted"]

/// The fixture helper, built beside this test bundle.
let fixture = Bundle(for: Keys.self).bundleURL.deletingLastPathComponent().appendingPathComponent("owner-key-fixture")

struct Ran { let status: Int32; let killed: Bool; let out: String; let err: String }

func helper(_ dir: URL, _ args: String..., crashAt: String? = nil) throws -> Ran {
    let p = Process()
    p.executableURL = fixture
    p.arguments = args
    p.environment = ["OWNER_KEY_FIXTURE": dir.path, "PATH": "/usr/bin:/bin"].merging(crashAt.map { ["OWNER_KEY_CRASH_AT": $0] } ?? [:]) { $1 }
    let out = Pipe(), err = Pipe()
    (p.standardOutput, p.standardError) = (out, err)
    try p.run()
    let o = out.fileHandleForReading.readDataToEndOfFile(), e = err.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return Ran(status: p.terminationStatus, killed: p.terminationReason == .uncaughtSignal, out: String(decoding: o, as: UTF8.self), err: String(decoding: e, as: UTF8.self))
}

func scratch() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("owner-key-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

func asked(_ dir: URL) -> [String] {
    (try? String(contentsOf: dir.appendingPathComponent("asked"), encoding: .utf8))?.split(separator: "\n").map(String.init) ?? []
}

func oldItem(_ dir: URL, _ text: String = seed) throws { try Data(text.utf8).write(to: dir.appendingPathComponent("old-plate")) }
func hasOldItem(_ dir: URL) -> Bool { FileManager.default.fileExists(atPath: dir.appendingPathComponent("old-plate").path) }
func refuse(_ dir: URL) { FileManager.default.createFile(atPath: dir.appendingPathComponent("refuse").path, contents: nil) }
func sealedFile(_ dir: URL, _ account: String = "plate") -> String { dir.appendingPathComponent("store/\(account).json").path }

func hex(_ text: String) -> [UInt8] {
    stride(from: 0, to: text.count, by: 2).map { UInt8(text.dropFirst($0).prefix(2), radix: 16)! }
}

// MARK: Sealing

@Test func anUnsealGivesBackTheSealedSeed() throws {
    let sealed = try seal(Data(seed.utf8), for: "plate", with: Keys(), checked: true)
    #expect(try unseal(sealed, for: "plate", with: Keys(), reason: "why") == Data(seed.utf8))
}

@Test func theSealedRecordHoldsNoSeed() throws {
    let sealed = try JSONEncoder().encode(try seal(Data(seed.utf8), for: "plate", with: Keys(), checked: true))
    #expect(sealed.range(of: Data(seed.utf8)) == nil && sealed.range(of: Data(hex(seed))) == nil)
}

@Test func aTamperedBoxDoesNotOpen() throws {
    var sealed = try seal(Data(seed.utf8), for: "plate", with: Keys(), checked: true)
    sealed.box[sealed.box.count - 1] ^= 1
    #expect(throws: (any Error).self) { try unseal(sealed, for: "plate", with: Keys(), reason: "why") }
}

@Test func anotherEnclaveKeyCannotOpenIt() throws {
    var sealed = try seal(Data(seed.utf8), for: "plate", with: Keys(), checked: true)
    sealed.handle = try Keys().make().handle
    #expect(throws: (any Error).self) { try unseal(sealed, for: "plate", with: Keys(), reason: "why") }
}

@Test func aKeySealedForOneAccountDoesNotOpenForAnother() throws {
    let sealed = try seal(Data(seed.utf8), for: "plate", with: Keys(), checked: true)
    #expect(throws: (any Error).self) { try unseal(sealed, for: "other", with: Keys(), reason: "why") }
}

@Test func theOwnerIsTheSeedsEd25519PublicKey() throws {
    #expect(try ownerPublic(Data(seed.utf8)) == seedPublic)
}

// MARK: read and make

@Test func readGivesTheKeyMakeMade() throws {
    let dir = try scratch()
    let made = try helper(dir, "make", "--account", "plate")
    let read = try helper(dir, "read", "--account", "plate")
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: hex(read.out.trimmingCharacters(in: .newlines)))
    #expect(key.publicKey.rawRepresentation.map { String(format: "%02x", $0) }.joined() + "\n" == made.out)
}

@Test func theUnlockPromptNamesTheAccountAndTheProgramAsking() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    _ = try helper(dir, "read", "--account", "plate")
    let me = URL(fileURLWithPath: ProcessInfo.processInfo.arguments[0]).resolvingSymlinksInPath().path
    #expect(asked(dir) == ["fingerprint: unlock your jstack key for plate, asked by \(me)"])
}

@Test func everyReadAsksAgain() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    _ = try helper(dir, "read", "--account", "plate")
    _ = try helper(dir, "read", "--account", "plate")
    #expect(asked(dir).count == 2)
}

@Test func theStoreFolderIsTheOwnersAlone() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    #expect(try FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent("store").path)[.posixPermissions] as? Int == 0o700)
}

@Test func aSealedFileIsTheOwnersAlone() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    #expect(try FileManager.default.attributesOfItem(atPath: sealedFile(dir))[.posixPermissions] as? Int == 0o600)
}

@Test func aRefusedUnlockGivesNothing() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    refuse(dir)
    let read = try helper(dir, "read", "--account", "plate")
    #expect(read.status == 1 && read.out.isEmpty)
}

@Test func aRefusedUnlockSaysTheChefCancelled() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    refuse(dir)
    #expect(try helper(dir, "read", "--account", "plate").err == "owner-key: your key for plate was not unlocked: Canceled by user.\n")
}

@Test func aSealedFileCopiedToAnotherAccountGivesNothing() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    try FileManager.default.copyItem(atPath: sealedFile(dir), toPath: sealedFile(dir, "other"))
    let read = try helper(dir, "read", "--account", "other")
    #expect(read.status == 1 && read.out.isEmpty)
}

@Test func readOfAnUnmovedKeyNamesMigrate() throws {
    let dir = try scratch()
    try oldItem(dir)
    #expect(try helper(dir, "read", "--account", "plate").err.contains("owner-key migrate --account plate"))
}

@Test func makeRefusesAnAccountWithAnOldItemNamingMigrate() throws {
    let dir = try scratch()
    try oldItem(dir)
    let make = try helper(dir, "make", "--account", "plate")
    #expect(make.status == 3 && make.err.contains("owner-key migrate --account plate"))
}

@Test func makeRefusesAnAccountWithASealedKeyNamingRemove() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    let again = try helper(dir, "make", "--account", "plate")
    #expect(again.status == 3 && again.err.contains("owner-key remove --account plate"))
}

@Test func anUnreadableSealedFileIsNeverReplaced() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    let before = try helper(dir, "read", "--account", "plate").out
    chmod(sealedFile(dir), 0)
    _ = try helper(dir, "make", "--account", "plate")
    chmod(sealedFile(dir), 0o600)
    #expect(try helper(dir, "read", "--account", "plate").out == before)
}

@Test func readOfAnUnreadableSealedFileSaysSo() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    chmod(sealedFile(dir), 0)
    #expect(try helper(dir, "read", "--account", "plate").err.hasPrefix("owner-key: cannot read \(sealedFile(dir))"))
}

@Test(arguments: ["pl\nate", "../plate", ""]) func aBadAccountNameIsRefused(name: String) throws {
    #expect(try helper(try scratch(), "read", "--account", name).status == 2)
}

// MARK: has and remove

@Test func hasFindsNoKeyForANewAccount() throws {
    #expect(try helper(try scratch(), "has", "--account", "plate").status == 1)
}

@Test func hasNamesAnOldKeychainItem() throws {
    let dir = try scratch()
    try oldItem(dir)
    #expect(try helper(dir, "has", "--account", "plate").out == "old Keychain item\n")
}

@Test func hasNamesASealedKey() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    #expect(try helper(dir, "has", "--account", "plate").out == "sealed\n")
}

@Test func removeDeletesTheSealedKey() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    _ = try helper(dir, "remove", "--account", "plate")
    #expect(try helper(dir, "has", "--account", "plate").status == 1)
}

@Test func removeOfNoKeySaysSo() throws {
    #expect(try helper(try scratch(), "remove", "--account", "plate").err == "owner-key: there is no sealed key for plate\n")
}

// MARK: migrate

@Test func migrateMovesTheOldKey() throws {
    let dir = try scratch()
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(try helper(dir, "read", "--account", "plate").out == seed + "\n")
}

@Test func migrateDeletesTheOldItem() throws {
    let dir = try scratch()
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(!hasOldItem(dir))
}

@Test(arguments: points) func aKillDuringMigrateLeavesTheKeyInARecord(point: String) throws {
    let dir = try scratch()
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate", crashAt: point)
    #expect(try hasOldItem(dir) || helper(dir, "read", "--account", "plate").out == seed + "\n")
}

@Test(arguments: points) func migrateAgainAfterAKillMovesTheKey(point: String) throws {
    let dir = try scratch()
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate", crashAt: point)
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(try !hasOldItem(dir) && helper(dir, "read", "--account", "plate").out == seed + "\n")
}

@Test func aRefusedCheckKeepsTheOldItem() throws {
    let dir = try scratch()
    try oldItem(dir)
    refuse(dir)
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(hasOldItem(dir))
}

@Test func migrateAgainAfterARefusedCheckMovesTheKey() throws {
    let dir = try scratch()
    try oldItem(dir)
    refuse(dir)
    _ = try helper(dir, "migrate", "--account", "plate")
    try FileManager.default.removeItem(at: dir.appendingPathComponent("refuse"))
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(try helper(dir, "read", "--account", "plate").out == seed + "\n")
}

@Test func migrateKeepsAnOldItemHoldingAnotherKey() throws {
    let dir = try scratch()
    _ = try helper(dir, "make", "--account", "plate")
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(hasOldItem(dir))
}

@Test func anOrphanedSealedCopyIsNotKeptUnlessItOpens() throws {
    let dir = try scratch()
    try oldItem(dir)
    _ = try helper(dir, "migrate", "--account", "plate", crashAt: "migrate-sealed")
    try FileManager.default.removeItem(at: dir.appendingPathComponent("old-plate"))
    refuse(dir)
    #expect(try helper(dir, "migrate", "--account", "plate").status == 1)
}

@Test func anOldItemThatIsNotAKeyIsLeftAsItIs() throws {
    let dir = try scratch()
    try oldItem(dir, "not a key")
    _ = try helper(dir, "migrate", "--account", "plate")
    #expect(try helper(dir, "has", "--account", "plate").out == "old Keychain item\n")
}

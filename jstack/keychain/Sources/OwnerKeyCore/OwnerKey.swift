// The chef's key, sealed to a Secure Enclave key that works only with his presence (R-JSTK-51 in
// specifications/jstack/api-contract.md). The seed is kept only encrypted, in the account's jstack folder: an ephemeral
// P-256 agreement with the Secure Enclave key's public half, HKDF-SHA256 over the account and both public keys, then
// AES-GCM. Opening it needs the Secure Enclave to do the agreement, and the Secure Enclave asks for his fingerprint, or
// his login password, whichever program asks. Whether a program bringing its own context may reuse a Touch ID unlock
// from the last few minutes is still open: probe-reuse.swift, beside this package, checks it on the chef's Mac. No
// Keychain trust list is involved, so rebuilding or re-signing a program asks nothing.
//   owner-key read --account ACCOUNT     ask the chef, then print the seed (hex) and a newline
//   owner-key make --account ACCOUNT     make a new key and seal it; print its public half (hex). Exit 3, changing
//                                        nothing, when the account has a key, sealed or in the old Keychain item
//   owner-key has --account ACCOUNT      say where the account's key is, sealed or old; exit 1 with none. Asks nobody
//   owner-key migrate --account ACCOUNT  move the key from its old Keychain item: macOS asks for the login password
//                                        to read the item, then the chef's fingerprint to check the sealed copy, and
//                                        only then deletes the item. A rerun finishes an interrupted move, and refuses
//                                        an old item holding another key than the sealed one
//   owner-key remove --account ACCOUNT   delete the sealed key, asking nobody: the file is the account's own, and any
//                                        program the account runs could delete it as well
// The prompt's text is the helper's own, naming the account and the program that asked; no caller can word it.
// Exit 2 for a bad command, and 1, saying why on stderr, when the key is missing or not given.
import CryptoKit
import Darwin
import Foundation

/// The Secure Enclave, or the fixture's stand-in.
public protocol Enclave {
    /// A new key that works only with the chef's presence: its opaque handle and its public half.
    func make() throws -> (handle: Data, publicKey: P256.KeyAgreement.PublicKey)
    /// The agreement between the key `handle` and `peer`, once the chef approves, with `reason` in the prompt.
    func agree(_ handle: Data, with peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret
}

/// The chef's key as `dash key` kept it before R-JSTK-51: a Keychain item, which migrate reads once and deletes.
public protocol OldItem {
    /// Whether the item is there, from its name alone, which asks nobody.
    func exists(_ account: String) throws -> Bool
    /// The item's secret; macOS asks for the login password.
    func read(_ account: String) throws -> Data
    func delete(_ account: String) throws
}

/// A refusal, with what to say and the exit code.
public struct Failure: LocalizedError, CustomStringConvertible {
    public let description: String
    public let code: Int32
    public var errorDescription: String? { description }
    public init(_ description: String, code: Int32 = 1) { (self.description, self.code) = (description, code) }
}

/// One account's sealed key, as its file holds it. `owner`: the key's Ed25519 public half (hex), so migrate can tell
/// whether an old item holds the same key without opening the sealed one. `checked`: the sealed copy is known to open,
/// as `make` sealed it or migrate unsealed and matched it, so migrate may delete the old item.
public struct Sealed: Codable, Equatable {
    public var version = 1
    public var owner: String
    public var handle: Data
    public var recipient: Data
    public var ephemeral: Data
    public var box: Data
    public var checked: Bool
}

private func derive(_ secret: SharedSecret, _ account: String, _ ephemeral: Data, _ recipient: Data) -> SymmetricKey {
    let info = Data("jstack owner key 1\0\(account)\0".utf8) + ephemeral + recipient
    return secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: info, outputByteCount: 32)
}

/// The Ed25519 public half (hex) of a seed (64 hex digits).
public func ownerPublic(_ seed: Data) throws -> String {
    let bytes = stride(from: 0, to: seed.count, by: 2).compactMap { UInt8(String(decoding: seed[seed.startIndex + $0 ..< seed.startIndex + $0 + 2], as: UTF8.self), radix: 16) }
    return try Curve25519.Signing.PrivateKey(rawRepresentation: bytes).publicKey.rawRepresentation.map { String(format: "%02x", $0) }.joined()
}

/// Seals `seed` for `account` to a new Secure Enclave key. Sealing asks nobody: only opening needs the Secure
/// Enclave's half.
public func seal(_ seed: Data, for account: String, with keys: Enclave, checked: Bool) throws -> Sealed {
    let (handle, recipient) = try keys.make()
    let ephemeral = P256.KeyAgreement.PrivateKey()
    let shared = try ephemeral.sharedSecretFromKeyAgreement(with: recipient)
    let key = derive(shared, account, ephemeral.publicKey.x963Representation, recipient.x963Representation)
    guard let box = try AES.GCM.seal(seed, using: key).combined else { throw Failure("cannot seal the key") }
    return Sealed(owner: try ownerPublic(seed), handle: handle, recipient: recipient.x963Representation,
                  ephemeral: ephemeral.publicKey.x963Representation, box: box, checked: checked)
}

/// Opens `sealed` for `account`, which the Secure Enclave does only once the chef approves.
public func unseal(_ sealed: Sealed, for account: String, with keys: Enclave, reason: String) throws -> Data {
    let peer = try P256.KeyAgreement.PublicKey(x963Representation: sealed.ephemeral)
    let shared = try keys.agree(sealed.handle, with: peer, reason: reason)
    return try AES.GCM.open(AES.GCM.SealedBox(combined: sealed.box), using: derive(shared, account, sealed.ephemeral, sealed.recipient))
}

/// The sealed keys, one file per account in `dir`: the folder the owner's alone (700), each file too (600).
public struct Store {
    public let dir: URL
    public init(dir: URL) { self.dir = dir }

    private func file(_ account: String) -> String { dir.appendingPathComponent(account + ".json").path }

    /// The account's sealed key; nil only when it has no file. A file that can't be read is an error, never no key.
    public func load(_ account: String) throws -> Sealed? {
        let data: Data
        do { data = try Data(contentsOf: URL(fileURLWithPath: file(account))) } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        } catch {
            throw Failure("cannot read \(file(account)): \(error.localizedDescription); nothing changed")
        }
        guard let sealed = try? JSONDecoder().decode(Sealed.self, from: data) else { throw Failure("\(file(account)) is not a sealed jstack key; nothing changed") }
        return sealed
    }

    /// Writes the account's file whole or not at all: a temporary file, flushed to the disk, then renamed over it.
    public func save(_ sealed: Sealed, _ account: String) throws {
        let temporary = try write(sealed, account)
        guard rename(temporary, file(account)) == 0 else { unlink(temporary); throw Failure("cannot write \(file(account))") }
        try syncFolder()
    }

    /// As save, but only when the account has no file; false, changing nothing, when it has one.
    public func create(_ sealed: Sealed, _ account: String) throws -> Bool {
        let temporary = try write(sealed, account)
        defer { unlink(temporary) }
        if link(temporary, file(account)) != 0 {
            if errno == EEXIST { return false }
            throw Failure("cannot write \(file(account))")
        }
        try syncFolder()
        return true
    }

    /// Deletes the account's sealed key; false when it has none.
    public func remove(_ account: String) throws -> Bool {
        if unlink(file(account)) == 0 { return true }
        if errno == ENOENT { return false }
        throw Failure("cannot delete \(file(account))")
    }

    private func write(_ sealed: Sealed, _ account: String) throws -> String {
        try FileManager.default.createDirectory(atPath: dir.path, withIntermediateDirectories: true)
        guard chmod(dir.path, 0o700) == 0 else { throw Failure("cannot make \(dir.path) yours alone") }
        let data = try JSONEncoder().encode(sealed)
        let temporary = dir.appendingPathComponent(".\(account).\(getpid())").path
        let fd = open(temporary, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw Failure("cannot write \(temporary)") }
        let wrote = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, data.count) }
        // F_FULLFSYNC, so the file reaches the disk and not only its cache: migrate deletes the old item on its word.
        let synced = wrote == data.count && fcntl(fd, F_FULLFSYNC) == 0
        guard close(fd) == 0, synced else { unlink(temporary); throw Failure("cannot write \(temporary)") }
        return temporary
    }

    private func syncFolder() throws {
        let fd = open(dir.path, O_RDONLY)
        guard fd >= 0 else { throw Failure("cannot open \(dir.path)") }
        defer { close(fd) }
        guard fcntl(fd, F_FULLFSYNC) == 0 else { throw Failure("cannot flush \(dir.path)") }
    }
}

/// The program that ran this one, by its path, for the prompt.
public func parentProgram() -> String {
    var path = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
    let length = proc_pidpath(getppid(), &path, UInt32(path.count))
    let name = length > 0 ? String(decoding: path.prefix(Int(length)), as: UTF8.self) : "process \(getppid())"
    return String(name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
}

/// A crash test kills the helper at a named point, as a power cut would (C-CODE-6): OWNER_KEY_CRASH_AT names it.
private func crashPoint(_ name: String) {
    guard ProcessInfo.processInfo.environment["OWNER_KEY_CRASH_AT"] == name else { return }
    kill(getpid(), SIGKILL)
    while true { pause() }
}

/// What the helper runs with: the real Secure Enclave and login Keychain, or the fixture's stand-ins.
public struct Kit {
    public let keys: Enclave
    public let old: OldItem
    public let store: Store
    public let program: String
    public init(keys: Enclave, old: OldItem, store: Store, program: String) {
        (self.keys, self.old, self.store, self.program) = (keys, old, store, program)
    }
}

private let usage = "usage: owner-key read|make|has|migrate|remove --account ACCOUNT"
private enum Verb: String { case read, make, has, migrate, remove }
private func validAccount(_ name: String) -> Bool { name.wholeMatch(of: #/[A-Za-z0-9][A-Za-z0-9_. -]{0,127}/#) != nil }

private func isSeed(_ data: Data) -> Bool { data.count == 64 && data.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) } }

/// Runs one command; prints to `out` and `err`, and returns the exit code.
public func run(_ args: [String], _ kit: @autoclosure () throws -> Kit, out: (String) -> Void, err: (String) -> Void) -> Int32 {
    do {
        try command(args, kit, out)
        return 0
    } catch let failure as Failure {
        err("owner-key: \(failure.description)")
        return failure.code
    } catch {
        err("owner-key: \(error.localizedDescription)")
        return 1
    }
}

private func command(_ args: [String], _ makeKit: () throws -> Kit, _ out: (String) -> Void) throws {
    guard args.count == 3, args[1] == "--account", validAccount(args[2]), let verb = Verb(rawValue: args[0]) else {
        throw Failure(usage, code: 2)
    }
    let kit = try makeKit()
    let (account, old) = (args[2], kit.old)
    let reason = "unlock your jstack key for \(account), asked by \(kit.program)"
    switch verb {
    case .read:
        guard let sealed = try kit.store.load(account) else {
            if try old.exists(account) { throw Failure("the key for \(account) is still in its old Keychain item; move it with owner-key migrate --account \(account)") }
            throw Failure("there is no key for \(account); make one with dash key")
        }
        out(String(decoding: try opened(sealed, kit, reason, account), as: UTF8.self))
    case .make:
        let exists = "there is already a key for \(account); if it no longer opens on this Mac, delete it with owner-key remove --account \(account)"
        if try kit.store.load(account) != nil { throw Failure(exists, code: 3) }
        if try old.exists(account) { throw Failure("there is already a key for \(account), in its old Keychain item; move it with owner-key migrate --account \(account)", code: 3) }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, 32, &bytes) == errSecSuccess else { throw Failure("no random bytes for a new key") }
        let sealed = try seal(Data(bytes.map { String(format: "%02x", $0) }.joined().utf8), for: account, with: kit.keys, checked: true)
        guard try kit.store.create(sealed, account) else { throw Failure(exists, code: 3) }
        out(sealed.owner)
    case .has:
        if try kit.store.load(account) != nil { return out("sealed") }
        if try old.exists(account) { return out("old Keychain item") }
        throw Failure("there is no key for \(account)")
    case .remove:
        guard try kit.store.remove(account) else { throw Failure("there is no sealed key for \(account)") }
        out("owner-key: deleted the sealed key for \(account)")
    case .migrate:
        try migrate(account, kit, reason, out)
    }
}

private func opened(_ sealed: Sealed, _ kit: Kit, _ reason: String, _ account: String) throws -> Data {
    let seed: Data
    do { seed = try unseal(sealed, for: account, with: kit.keys, reason: reason) } catch {
        throw Failure("your key for \(account) was not unlocked: \(error.localizedDescription)")
    }
    guard isSeed(seed) else { throw Failure("the sealed key for \(account) is not a jstack owner key") }
    return seed
}

/// Moves the key from its old Keychain item. The old item goes only once a sealed copy of that same key is known to
/// open, so a kill at any point leaves the key in a record, and a rerun finishes from what it finds.
private func migrate(_ account: String, _ kit: Kit, _ reason: String, _ out: (String) -> Void) throws {
    let found = try kit.store.load(account)
    guard try kit.old.exists(account) else {
        guard var sealed = found else { throw Failure("there is no key for \(account), sealed or in the old Keychain item") }
        if sealed.checked { return out("owner-key: the key for \(account) is already sealed and checked; nothing to do") }
        // The old item went by another hand, leaving an unchecked sealed copy as the only one. Keep it if it opens.
        _ = try opened(sealed, kit, reason, account)
        sealed.checked = true
        try kit.store.save(sealed, account)
        return out("owner-key: the old Keychain item for \(account) is gone; the sealed copy unlocks, so it is kept")
    }
    let seed = try kit.old.read(account)
    guard isSeed(seed) else { throw Failure("the old Keychain item for \(account) is not a jstack owner key; nothing changed") }
    crashPoint("migrate-read")
    if let found, found.checked {
        guard try ownerPublic(seed) == found.owner else {
            throw Failure("the old Keychain item for \(account) holds another key than the sealed one; nothing changed. If the old one is the key you sign with, delete the sealed one with owner-key remove --account \(account), then migrate again")
        }
        return try deleteOld(account, kit.old, out)
    }
    // A fresh seal: the old item still holds the key, so an unchecked copy from a killed run is replaced.
    var sealed = try seal(seed, for: account, with: kit.keys, checked: false)
    try kit.store.save(sealed, account)
    out("owner-key: sealed the key for \(account) to a new Secure Enclave key")
    crashPoint("migrate-sealed")
    guard try opened(sealed, kit, reason, account) == seed else { throw Failure("the sealed key for \(account) opened differently; the old Keychain item is kept") }
    sealed.checked = true
    try kit.store.save(sealed, account)
    out("owner-key: unlocked it with your fingerprint, and it matches the old item byte for byte")
    crashPoint("migrate-checked")
    try deleteOld(account, kit.old, out)
}

private func deleteOld(_ account: String, _ old: OldItem, _ out: (String) -> Void) throws {
    do { try old.delete(account) } catch {
        throw Failure("the key for \(account) is sealed and checked, but its old Keychain item was not deleted: \(error.localizedDescription). Run migrate again, or delete \"jstack dash owner\" in Keychain Access")
    }
    crashPoint("migrate-deleted")
    out("owner-key: deleted the old Keychain item for \(account); the key is now only sealed")
}

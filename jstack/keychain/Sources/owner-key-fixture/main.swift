// owner-key with stand-ins, for tests that need no touch. Everything lives in OWNER_KEY_FIXTURE: store/ holds the
// sealed keys; the stand-in Secure Enclave's handle is a software key, and while a file named refuse is there it
// refuses as the real one does when the chef cancels, with LocalAuthentication's error; old-<account> is the old
// Keychain item. Each prompt and each password read is appended to asked.
import CryptoKit
import Foundation
import LocalAuthentication
import OwnerKeyCore

let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["OWNER_KEY_FIXTURE"]!)
func ask(_ line: String) {
    let file = dir.appendingPathComponent("asked")
    if !FileManager.default.fileExists(atPath: file.path) { FileManager.default.createFile(atPath: file.path, contents: nil) }
    let handle = try! FileHandle(forWritingTo: file)
    handle.seekToEndOfFile()
    handle.write(Data("\(line)\n".utf8))
    handle.closeFile()
}

struct SoftwareKeys: Enclave {
    func make() throws -> (handle: Data, publicKey: P256.KeyAgreement.PublicKey) {
        let key = P256.KeyAgreement.PrivateKey()
        return (key.rawRepresentation, key.publicKey)
    }

    func agree(_ handle: Data, with peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret {
        ask("fingerprint: \(reason)")
        if FileManager.default.fileExists(atPath: dir.appendingPathComponent("refuse").path) {
            throw LAError(.userCancel, userInfo: [NSLocalizedDescriptionKey: "Canceled by user."])
        }
        return try P256.KeyAgreement.PrivateKey(rawRepresentation: handle).sharedSecretFromKeyAgreement(with: peer)
    }
}

struct FileItem: OldItem {
    private func file(_ account: String) -> String { dir.appendingPathComponent("old-\(account)").path }
    func exists(_ account: String) throws -> Bool { FileManager.default.fileExists(atPath: file(account)) }
    func read(_ account: String) throws -> Data {
        ask("password: \(account)")
        guard let data = FileManager.default.contents(atPath: file(account)) else { throw Failure("no old item") }
        return data
    }
    func delete(_ account: String) throws { try FileManager.default.removeItem(atPath: file(account)) }
}

let kit = Kit(keys: SoftwareKeys(), old: FileItem(), store: Store(dir: dir.appendingPathComponent("store")), program: parentProgram())
exit(run(Array(CommandLine.arguments.dropFirst()), kit, out: { print($0) }, err: { FileHandle.standardError.write(Data("\($0)\n".utf8)) }))

// owner-key with the real Secure Enclave and Keychain; OwnerKeyCore says what each command does. install-account.sh
// compiles this file and OwnerKeyCore as one module, so the import is only for the package build.
#if SWIFT_PACKAGE
import OwnerKeyCore
#endif
import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Keys the Secure Enclave makes, usable only while the Mac is unlocked, on this Mac, and with the chef's presence each
/// time: his fingerprint, or his login password when Touch ID can't be used.
struct SecureEnclaveKeys: Enclave {
    func make() throws -> (handle: Data, publicKey: P256.KeyAgreement.PublicKey) {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error) else {
            throw error!.takeRetainedValue() as Error
        }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
        return (key.dataRepresentation, key.publicKey)
    }

    func agree(_ handle: Data, with peer: P256.KeyAgreement.PublicKey, reason: String) throws -> SharedSecret {
        // A fresh context each time, so no earlier approval is reused.
        let context = LAContext()
        context.localizedReason = reason
        return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle, authenticationContext: context).sharedSecretFromKeyAgreement(with: peer)
    }
}

/// The old item, "jstack dash owner" for the account, in the login Keychain.
struct KeychainItem: OldItem {
    private func query(_ account: String, _ extra: [String: Any]) -> CFDictionary {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "jstack dash owner", kSecAttrAccount as String: account]
        return q.merging(extra) { $1 } as CFDictionary
    }

    private func said(_ status: OSStatus) -> String { SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)" }

    func exists(_ account: String) throws -> Bool {
        var ref: CFTypeRef?
        let status = SecItemCopyMatching(query(account, [kSecReturnRef as String: true, kSecMatchLimit as String: kSecMatchLimitOne]), &ref)
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess else { throw Failure("cannot look up the old Keychain item for \(account): \(said(status))") }
        return true
    }

    func read(_ account: String) throws -> Data {
        var data: CFTypeRef?
        let status = SecItemCopyMatching(query(account, [kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]), &data)
        guard status == errSecSuccess, let data = data as? Data else { throw Failure("the old Keychain item for \(account) was not read: \(said(status)); nothing changed") }
        return data
    }

    func delete(_ account: String) throws {
        let status = SecItemDelete(query(account, [:]))
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(said(status)) }
    }
}

/// The account's jstack folder, from its user record, never $HOME.
func loginKit() throws -> Kit {
    guard let directory = getpwuid(getuid())?.pointee.pw_dir else {
        throw Failure("could not read the login account's home directory")
    }
    let home = URL(fileURLWithPath: String(cString: directory))
    return Kit(
        keys: SecureEnclaveKeys(), old: KeychainItem(),
        store: Store(dir: home.appendingPathComponent("Library/Application Support/jstack/owner-key")),
        program: parentProgram())
}
exit(run(Array(CommandLine.arguments.dropFirst()), try loginKit(), out: { print($0) }, err: { FileHandle.standardError.write(Data("\($0)\n".utf8)) }))

// Does a Touch ID unlock let another program open the chef's key without asking, for a few minutes after? Run it once,
// within a minute of unlocking the Mac with Touch ID, from the open-coding-tools checkout:
//   swiftc -o /tmp/probe-reuse jstack/keychain/probe-reuse.swift && /tmp/probe-reuse
// It makes a throwaway Secure Enclave key with the owner key's own flags, then opens it the way a stranger would: its
// own context, allowed to reuse a Touch ID unlock from the last five minutes, and forbidden to ask. It never asks
// anything and never touches the chef's key. The throwaway key is never stored: CryptoKit keeps it only as a handle in
// this program's memory, so it is gone when the program ends. Kept out of the helper's build (it is not in Sources/).
import CryptoKit
import Foundation
import LocalAuthentication
import Security

var error: Unmanaged<CFError>?
guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error) else {
    print("Could not set up the test: \(error!.takeRetainedValue())")
    exit(2)
}
let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
let stranger = LAContext()
stranger.touchIDAuthenticationAllowableReuseDuration = 300
stranger.interactionNotAllowed = true
do {
    _ = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: key.dataRepresentation, authenticationContext: stranger)
        .sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PrivateKey().publicKey)
    print("OPENED WITHOUT ASKING. A program reusing your last Touch ID unlock got through: the five-minute window is real here.")
} catch {
    print("Refused without asking. Reusing your last Touch ID unlock did not open it (\(error.localizedDescription)).")
    print("If you unlocked this Mac with Touch ID less than a minute ago, the window is closed here.")
}

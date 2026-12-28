import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum ApproverKeyFailure: Error {
    case secureEnclaveUnavailable
    case accessControl(String)
    case keyCreation(String)
}

func createSecureEnclaveKey() throws -> (blob: Data, publicKeyDER: Data) {
    guard SecureEnclave.isAvailable else {
        throw ApproverKeyFailure.secureEnclaveUnavailable
    }
    var accessError: Unmanaged<CFError>?
    guard let accessControl = SecAccessControlCreateWithFlags(
        nil,
        kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        [.privateKeyUsage, .biometryCurrentSet],
        &accessError
    ) else {
        let message = accessError?.takeRetainedValue().localizedDescription ?? "unknown error"
        throw ApproverKeyFailure.accessControl(message)
    }
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: accessControl)
        return (key.dataRepresentation, key.publicKey.derRepresentation)
    } catch {
        throw ApproverKeyFailure.keyCreation(error.localizedDescription)
    }
}

final class SecureEnclaveSigner: RequestSigner {
    private let key: SecureEnclave.P256.Signing.PrivateKey

    init(blob: Data, context: LAContext?) throws {
        self.key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
    }

    var publicKeyDER: Data {
        key.publicKey.derRepresentation
    }

    func sign(_ data: Data) throws -> Data {
        try key.signature(for: data).derRepresentation
    }
}

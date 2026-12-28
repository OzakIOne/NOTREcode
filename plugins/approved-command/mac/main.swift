import CryptoKit
import Foundation
import LocalAuthentication

private var heldLock: LockFile?

private func writeStdoutLine(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

private func writeStderrLine(_ text: String) {
    FileHandle.standardError.write(Data((text + "\n").utf8))
}

private func failCLI(_ message: String) -> Never {
    writeStderrLine("approve-command: " + message)
    exit(1)
}

private func usageExit() -> Never {
    writeStderrLine(
        """
        usage:
          approve-command create-key
          approve-command add-machine <name> <helper Ed25519 public key base64>
          approve-command forget-machine <name>
          approve-command remove
          approve-command approve
        """
    )
    exit(2)
}

private func respondApproveRefuse(_ message: String) -> Never {
    writeStdoutLine("{\"op\":\"refuse\"}")
    writeStderrLine("Refused: " + message)
    exit(1)
}

private func runCreateKey() -> Never {
    let directory = defaultSupportDirectory()
    if case .failure(let refusal) = ensureSupportDirectory(directory) {
        failCLI(refusal.message)
    }
    let keyURL = directory.appendingPathComponent("key.blob")
    switch secureFileExists(keyURL) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(true):
        failCLI("A key already exists at \(keyURL.path). Nothing was changed. Run 'approve-command remove', then run 'approve-command create-key' again.")
    case .success(false):
        break
    }
    var blob = Data()
    var publicKey = Data()
    do {
        let created = try createSecureEnclaveKey()
        blob = created.blob
        publicKey = created.publicKeyDER
    } catch let failure as ApproverKeyFailure {
        switch failure {
        case .secureEnclaveUnavailable:
            failCLI("The Secure Enclave is not available on this Mac. No key was created.")
        case .accessControl(let message):
            failCLI("Could not build the key access control: \(message). No key was created.")
        case .keyCreation(let message):
            failCLI("Could not create the Secure Enclave key: \(message). No key was created.")
        }
    } catch {
        failCLI("Could not create the Secure Enclave key: \(error.localizedDescription). No key was created.")
    }
    if case .failure(let refusal) = writeSecureFile(keyURL, data: blob, exclusive: true) {
        failCLI(refusal.message)
    }
    writeStdoutLine("public-key: \(publicKey.base64EncodedString())")
    writeStdoutLine("code: \(keyCode(forPublicKey: publicKey))")
    exit(0)
}

private func runAddMachine(name: String, publicKeyBase64: String) -> Never {
    guard isValidMachineName(name) else {
        failCLI("The machine name must match ^[a-z0-9][a-z0-9-]{0,62}$. Nothing was changed.")
    }
    guard let helperKey = decodeBase64Strict(publicKeyBase64), helperKey.count == 32 else {
        failCLI("The helper public key must be base64 of exactly 32 bytes (an Ed25519 public key). Nothing was changed.")
    }
    let directory = defaultSupportDirectory()
    if case .failure(let refusal) = ensureSupportDirectory(directory) {
        failCLI(refusal.message)
    }
    let lock: LockFile
    switch LockFile.acquire(directory: directory) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(let acquired):
        lock = acquired
    }
    let machinesURL = directory.appendingPathComponent("machines.json")
    var machines = Machines()
    switch secureFileExists(machinesURL) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(false):
        break
    case .success(true):
        switch readSecureFile(machinesURL, maxBytes: maxMachinesFileBytes) {
        case .failure(let refusal):
            failCLI(refusal.message)
        case .success(let data):
            switch Machines.decode(data) {
            case .failure(let refusal):
                failCLI(refusal.message)
            case .success(let decoded):
                machines = decoded
            }
        }
    }
    switch machines.adding(name: name, helperKey: helperKey) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(let updated):
        if case .failure(let refusal) = writeSecureFile(machinesURL, data: updated.encoded(), exclusive: false) {
            failCLI(refusal.message)
        }
    }
    lock.release()
    writeStdoutLine("code: \(keyCode(forPublicKey: helperKey))")
    exit(0)
}

private func runForgetMachine(name: String) -> Never {
    guard isValidMachineName(name) else {
        failCLI("The machine name must match ^[a-z0-9][a-z0-9-]{0,62}$. Nothing was changed.")
    }
    let directory = defaultSupportDirectory()
    if case .failure(let refusal) = ensureSupportDirectory(directory) {
        failCLI(refusal.message)
    }
    let lock: LockFile
    switch LockFile.acquire(directory: directory) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(let acquired):
        lock = acquired
    }
    let machinesURL = directory.appendingPathComponent("machines.json")
    var machines = Machines()
    switch secureFileExists(machinesURL) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(false):
        break
    case .success(true):
        switch readSecureFile(machinesURL, maxBytes: maxMachinesFileBytes) {
        case .failure(let refusal):
            failCLI(refusal.message)
        case .success(let data):
            switch Machines.decode(data) {
            case .failure(let refusal):
                failCLI(refusal.message)
            case .success(let decoded):
                machines = decoded
            }
        }
    }
    switch machines.removing(name: name) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(.notPinned):
        lock.release()
        writeStdoutLine("no machine named '\(name)' is pinned. Nothing was changed.")
        exit(0)
    case .success(.removed(let updated)):
        if case .failure(let refusal) = writeSecureFile(machinesURL, data: updated.encoded(), exclusive: false) {
            failCLI(refusal.message)
        }
        lock.release()
        writeStdoutLine("forgot \(name)")
        exit(0)
    }
}

private func runRemove() -> Never {
    let directory = defaultSupportDirectory()
    var info = stat()
    if lstat(directory.path, &info) != 0 {
        if errno == ENOENT {
            writeStdoutLine("nothing to remove")
            exit(0)
        }
        failCLI("Could not inspect \(directory.path): \(String(cString: strerror(errno))).")
    }
    if case .failure(let refusal) = validateExistingDirectory(directory) {
        failCLI(refusal.message)
    }
    let lock: LockFile
    switch LockFile.acquire(directory: directory) {
    case .failure(let refusal):
        failCLI(refusal.message)
    case .success(let acquired):
        lock = acquired
    }
    let names = ["key.blob", "machines.json", "lock"]
    var present: [(String, String)] = []
    for name in names {
        let path = directory.appendingPathComponent(name).path
        var entry = stat()
        if lstat(path, &entry) != 0 {
            if errno == ENOENT {
                continue
            }
            failCLI("Could not inspect \(path): \(String(cString: strerror(errno))).")
        }
        if (entry.st_mode & S_IFMT) == S_IFDIR {
            failCLI("\(path) is a folder; refusing to remove it. Only the key, machines file and lock are removed.")
        }
        present.append((name, path))
    }
    var removed: [String] = []
    for (name, path) in present {
        if unlink(path) != 0 {
            failCLI("Could not remove \(path): \(String(cString: strerror(errno))).")
        }
        removed.append(name)
    }
    lock.release()
    if rmdir(directory.path) == 0 {
        writeStdoutLine("removed folder \(directory.path)")
    } else if errno == ENOTEMPTY || errno == EEXIST {
        writeStdoutLine("left folder in place because it contains other files")
    } else {
        failCLI("Could not remove folder \(directory.path): \(String(cString: strerror(errno))).")
    }
    if removed.isEmpty {
        writeStdoutLine("nothing to remove")
    } else {
        for name in removed {
            writeStdoutLine("removed \(name)")
        }
    }
    exit(0)
}

private func laErrorCode(from error: Error?) -> LAError.Code? {
    guard let nsError = error as NSError? else {
        return nil
    }
    if nsError.domain == LAErrorDomain {
        return LAError.Code(rawValue: nsError.code)
    }
    return nil
}

private func authenticationFailureMessage(error: Error?) -> String {
    if let code = laErrorCode(from: error) {
        switch code {
        case .userCancel, .systemCancel, .appCancel, .userFallback:
            return "Touch ID was cancelled. Nothing was signed. Ask again for a new approval request."
        case .biometryNotEnrolled:
            return "No fingerprints are enrolled for Touch ID. Nothing was signed. If the set of fingerprints changed, the key no longer works: run 'approve-command remove', then run 'approve-command create-key'."
        case .biometryLockout:
            return "Touch ID is locked after too many attempts. Nothing was signed. Unlock Touch ID with your login password, then ask again."
        case .biometryNotAvailable:
            return "Touch ID is not available right now. Nothing was signed. Unlock the Mac and check that Touch ID is set up, then ask again."
        case .authenticationFailed:
            return "Touch ID did not match. Nothing was signed. If the set of fingerprints on this Mac changed, the key no longer works: run 'approve-command remove', then run 'approve-command create-key'."
        case .passcodeNotSet:
            return "No login password is set, so Touch ID cannot be used. Nothing was signed."
        default:
            break
        }
    }
    let description = error?.localizedDescription ?? "unknown error"
    return "Touch ID could not approve the request (\(description)). Nothing was signed. If the set of fingerprints on this Mac changed, the key no longer works: run 'approve-command remove', then run 'approve-command create-key'."
}

private struct SignatureCheckFailure: Error {}

private func signingFailureMessage(error: Error) -> String {
    if let code = laErrorCode(from: error) {
        switch code {
        case .userCancel, .systemCancel, .appCancel, .userFallback:
            return "Touch ID was cancelled. Nothing was signed. Ask again for a new approval request."
        case .biometryNotEnrolled:
            return "No fingerprints are enrolled for Touch ID. Nothing was signed. If the set of fingerprints changed, the key no longer works: run 'approve-command remove', then run 'approve-command create-key'."
        case .biometryLockout:
            return "Touch ID is locked after too many attempts. Nothing was signed. Unlock Touch ID with your login password, then ask again."
        case .biometryNotAvailable:
            return "Touch ID is not available right now (for example, the screen may be locked). Nothing was signed. Unlock the Mac and ask again."
        case .authenticationFailed:
            return "Touch ID did not match. Nothing was signed. If the set of fingerprints on this Mac changed, the key no longer works: run 'approve-command remove', then run 'approve-command create-key'."
        default:
            break
        }
    }
    if error is SignatureCheckFailure {
        return "The signature did not verify with the public key. Nothing was written. Run 'approve-command remove', then run 'approve-command create-key', and ask again."
    }
    let description = error.localizedDescription
    return "The key could not sign (\(description)). Nothing was signed. After the set of fingerprints on this Mac changes, the key stops working: run 'approve-command remove', then run 'approve-command create-key', and ask again."
}

private func runApprove() -> Never {
    let directory = defaultSupportDirectory()
    if case .failure(let refusal) = validateExistingDirectory(directory) {
        respondApproveRefuse(refusal.message)
    }
    switch LockFile.acquire(directory: directory) {
    case .failure(let refusal):
        respondApproveRefuse(refusal.message)
    case .success(let acquired):
        heldLock = acquired
    }

    let machines: Machines
    switch readSecureFile(directory.appendingPathComponent("machines.json"), maxBytes: maxMachinesFileBytes) {
    case .failure(let refusal):
        respondApproveRefuse(refusal.message)
    case .success(let data):
        switch Machines.decode(data) {
        case .failure(let refusal):
            respondApproveRefuse(refusal.message)
        case .success(let decoded):
            machines = decoded
        }
    }

    let keyBlob: Data
    switch readSecureFile(directory.appendingPathComponent("key.blob"), maxBytes: maxKeyBlobBytes) {
    case .failure(let refusal):
        respondApproveRefuse(refusal.message)
    case .success(let data):
        keyBlob = data
    }

    guard SecureEnclave.isAvailable else {
        respondApproveRefuse("The Secure Enclave is not available on this Mac. Nothing was signed. This Mac cannot approve commands with Touch ID.")
    }

    var reader = PendingLineReader()
    var outcome: LineReadOutcome?
    while outcome == nil {
        let chunk: Data?
        do {
            chunk = try FileHandle.standardInput.read(upToCount: 4096)
        } catch {
            respondApproveRefuse("Could not read the approval request: \(error.localizedDescription). Nothing was signed. Ask for a new request.")
        }
        if let chunk = chunk, !chunk.isEmpty {
            outcome = reader.feed(chunk)
        } else {
            outcome = reader.finish()
        }
    }
    guard let finalOutcome = outcome else {
        respondApproveRefuse("Could not read the approval request. Nothing was signed. Ask for a new request.")
    }
    let lineData: Data
    switch finalOutcome {
    case .complete(let data):
        lineData = data
    case .tooLong:
        respondApproveRefuse("The approval request line is longer than 64 KiB. Nothing was signed. Ask for a new request.")
    }

    let verified: VerifiedRequest
    switch verifyPendingLine(lineData, pins: machines) {
    case .failure(let refusal):
        respondApproveRefuse(refusal.message)
    case .success(let value):
        verified = value
    }

    var controller: ApprovalPanelController?
    var activeContext: LAContext?

    func refuse(_ message: String) -> Never {
        activeContext?.invalidate()
        activeContext = nil
        controller?.closePanel()
        respondApproveRefuse(message)
    }

    let panelController = ApprovalPanelController(content: verified.panelContent)
    controller = panelController
    panelController.onRefuse = { message in
        refuse(message)
    }
    panelController.onApprove = {
        let context = LAContext()
        context.localizedReason = verified.prompt
        activeContext = context
        var canError: NSError?
        if !context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &canError) {
            refuse(authenticationFailureMessage(error: canError))
        }
        let rawBytes = verified.rawRequestBytes
        let blob = keyBlob
        DispatchQueue.global(qos: .userInitiated).async {
            let result: Result<Data, Error>
            do {
                let signer = try SecureEnclaveSigner(blob: blob, context: context)
                let signature = try signer.sign(rawBytes)
                guard verifyApproverSignature(signatureDER: signature, bytes: rawBytes, publicKeyDER: signer.publicKeyDER) else {
                    throw SignatureCheckFailure()
                }
                result = .success(signature)
            } catch {
                result = .failure(error)
            }
            DispatchQueue.main.async {
                switch result {
                case .success(let signature):
                    if isExpired(deadline: panelController.deadline, now: ProcessInfo.processInfo.systemUptime) {
                        refuse("The request timed out after 120 seconds. Nothing ran. Ask again for a new approval request.")
                    }
                    panelController.closePanel()
                    activeContext = nil
                    writeStdoutLine("{\"op\":\"approve\",\"signature\":\"\(signature.base64EncodedString())\"}")
                    exit(0)
                case .failure(let error):
                    refuse(signingFailureMessage(error: error))
                }
            }
        }
    }
    panelController.show()
    exit(0)
}

private func runCLI() -> Never {
    let arguments = CommandLine.arguments
    guard arguments.count >= 2 else {
        usageExit()
    }
    switch arguments[1] {
    case "create-key":
        guard arguments.count == 2 else {
            usageExit()
        }
        runCreateKey()
    case "add-machine":
        guard arguments.count == 4 else {
            usageExit()
        }
        runAddMachine(name: arguments[2], publicKeyBase64: arguments[3])
    case "forget-machine":
        guard arguments.count == 3 else {
            usageExit()
        }
        runForgetMachine(name: arguments[2])
    case "remove":
        guard arguments.count == 2 else {
            usageExit()
        }
        runRemove()
    case "approve":
        guard arguments.count == 2 else {
            usageExit()
        }
        runApprove()
    default:
        failCLI("unknown mode '\(arguments[1])'")
    }
}

runCLI()

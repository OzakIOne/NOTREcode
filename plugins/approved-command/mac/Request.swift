import CryptoKit
import Foundation

let maxPendingLineBytes = 65_536
let helperSignaturePrefix = "notrecode-approved-command helper 1\n"
let requestMagic = "notrecode-approved-command 1"

struct Refusal: Error, Equatable {
    let message: String
}

protocol RequestSigner {
    var publicKeyDER: Data { get }
    func sign(_ data: Data) throws -> Data
}

func verifyApproverSignature(signatureDER: Data, bytes: Data, publicKeyDER: Data) -> Bool {
    guard
        let publicKey = try? P256.Signing.PublicKey(derRepresentation: publicKeyDER),
        let signature = try? P256.Signing.ECDSASignature(derRepresentation: signatureDER)
    else {
        return false
    }
    return publicKey.isValidSignature(signature, for: bytes)
}

struct SignedRequest: Equatable {
    let machine: String
    let machineKey: String
    let arguments: [String]
    let askedByUID: String
    let number: String
}

struct VerifiedRequest: Equatable {
    let machine: String
    let arguments: [String]
    let rawRequestBytes: Data
    let reason: String
    let escapedReason: String
    let prompt: String

    var panelContent: PanelContent {
        PanelContent(machine: machine, arguments: arguments, escapedReason: escapedReason)
    }
}

enum LineReadOutcome: Equatable {
    case complete(Data)
    case tooLong
}

struct PendingLineReader {
    private let limit: Int
    private var buffer = Data()
    private var finished = false

    init(limit: Int = maxPendingLineBytes) {
        self.limit = limit
    }

    mutating func feed(_ chunk: Data) -> LineReadOutcome? {
        guard !finished else {
            return nil
        }
        if let newline = chunk.firstIndex(of: 0x0A) {
            let piece = chunk[chunk.startIndex..<newline]
            finished = true
            if buffer.count + piece.count > limit {
                return .tooLong
            }
            buffer.append(piece)
            return .complete(buffer)
        }
        if buffer.count + chunk.count > limit {
            finished = true
            return .tooLong
        }
        buffer.append(chunk)
        return nil
    }

    mutating func finish() -> LineReadOutcome {
        finished = true
        return .complete(buffer)
    }
}

private func isValidUID(_ value: String) -> Bool {
    let scalars = Array(value.unicodeScalars)
    guard !scalars.isEmpty, scalars.count <= 10 else {
        return false
    }
    if scalars.count > 1 && scalars[0].value == 0x30 {
        return false
    }
    var number: UInt64 = 0
    for scalar in scalars {
        let code = scalar.value
        guard code >= 0x30 && code <= 0x39 else {
            return false
        }
        number = number * 10 + UInt64(code - 0x30)
        if number > 0xFFFF_FFFF {
            return false
        }
    }
    return true
}

func parseRequestBytes(_ bytes: Data) -> Result<SignedRequest, Refusal> {
    do {
        return .success(try parseRequest(bytes))
    } catch let refusal as Refusal {
        return .failure(refusal)
    } catch {
        return .failure(Refusal(message: "The request could not be read. Nothing was signed. Ask for a new request."))
    }
}

private func parseRequest(_ bytes: Data) throws -> SignedRequest {
    guard !bytes.isEmpty else {
        throw Refusal(message: "The request is empty. Nothing was signed. Ask for a new request.")
    }
    guard bytes.last == 0x0A else {
        throw Refusal(message: "The request does not end with a newline. Nothing was signed. Ask for a new request.")
    }
    var lines: [String] = []
    var lineBytes: [UInt8] = []
    for byte in bytes {
        if byte == 0x0A {
            guard !lineBytes.isEmpty else {
                throw Refusal(message: "The request contains an empty line. Nothing was signed. Ask for a new request.")
            }
            lines.append(String(decoding: lineBytes, as: UTF8.self))
            lineBytes.removeAll(keepingCapacity: true)
        } else if byte < 0x20 || byte > 0x7E {
            throw Refusal(message: "The request contains a byte outside printable ASCII. Nothing was signed. Ask for a new request.")
        } else {
            lineBytes.append(byte)
        }
    }
    guard lineBytes.isEmpty else {
        throw Refusal(message: "The request contains an incomplete line. Nothing was signed. Ask for a new request.")
    }

    var cursor = 0
    func take(_ label: String) throws -> String {
        guard cursor < lines.count else {
            throw Refusal(message: "The request is missing the \(label) line. Nothing was signed. Ask for a new request.")
        }
        let line = lines[cursor]
        cursor += 1
        return line
    }

    let magic = try take("version")
    if magic != requestMagic {
        if magic.hasPrefix("notrecode-approved-command ") {
            throw Refusal(message: "The request uses an unsupported version. Nothing was signed. Ask for a new request.")
        }
        throw Refusal(message: "The request has an unexpected first line. Nothing was signed. Ask for a new request.")
    }

    let machineLine = try take("machine")
    guard machineLine.hasPrefix("machine: ") else {
        throw Refusal(message: "The request is missing the machine line in its expected place. Nothing was signed. Ask for a new request.")
    }
    let machine = String(machineLine.dropFirst("machine: ".count))
    guard isValidMachineName(machine) else {
        throw Refusal(message: "The request has an invalid machine name. Nothing was signed. Ask for a new request.")
    }

    let machineKeyLine = try take("machine-key")
    guard machineKeyLine.hasPrefix("machine-key: ") else {
        throw Refusal(message: "The request is missing the machine-key line in its expected place. Nothing was signed. Ask for a new request.")
    }
    let machineKey = String(machineKeyLine.dropFirst("machine-key: ".count))
    guard isLowercaseHex(machineKey, count: 64) else {
        throw Refusal(message: "The request has an invalid machine-key value. Nothing was signed. Ask for a new request.")
    }

    let runAsLine = try take("run-as")
    guard runAsLine.hasPrefix("run-as: ") else {
        throw Refusal(message: "The request is missing the run-as line in its expected place. Nothing was signed. Ask for a new request.")
    }
    guard String(runAsLine.dropFirst("run-as: ".count)) == "root" else {
        throw Refusal(message: "The request must run as root. Nothing was signed. Ask for a new request.")
    }

    let folderLine = try take("folder")
    guard folderLine.hasPrefix("folder: ") else {
        throw Refusal(message: "The request is missing the folder line in its expected place. Nothing was signed. Ask for a new request.")
    }
    guard String(folderLine.dropFirst("folder: ".count)) == "/" else {
        throw Refusal(message: "The request must use the root folder. Nothing was signed. Ask for a new request.")
    }

    var arguments: [String] = []
    while cursor < lines.count && lines[cursor].hasPrefix("argument: ") {
        let argument = String(lines[cursor].dropFirst("argument: ".count))
        guard !argument.isEmpty else {
            throw Refusal(message: "The request has an empty argument. Nothing was signed. Ask for a new request.")
        }
        arguments.append(argument)
        cursor += 1
    }
    guard !arguments.isEmpty else {
        throw Refusal(message: "The request has no argument line. Nothing was signed. Ask for a new request.")
    }

    let uidLine = try take("asked-by-uid")
    guard uidLine.hasPrefix("asked-by-uid: ") else {
        throw Refusal(message: "The request is missing the asked-by-uid line in its expected place. Nothing was signed. Ask for a new request.")
    }
    let uid = String(uidLine.dropFirst("asked-by-uid: ".count))
    guard isValidUID(uid) else {
        throw Refusal(message: "The request has an invalid asked-by-uid value. Nothing was signed. Ask for a new request.")
    }

    let numberLine = try take("number")
    guard numberLine.hasPrefix("number: ") else {
        throw Refusal(message: "The request is missing the number line in its expected place. Nothing was signed. Ask for a new request.")
    }
    let number = String(numberLine.dropFirst("number: ".count))
    guard isLowercaseHex(number, count: 64) else {
        throw Refusal(message: "The request has an invalid number value. Nothing was signed. Ask for a new request.")
    }

    let secondsLine = try take("seconds")
    guard secondsLine.hasPrefix("seconds: ") else {
        throw Refusal(message: "The request is missing the seconds line in its expected place. Nothing was signed. Ask for a new request.")
    }
    guard String(secondsLine.dropFirst("seconds: ".count)) == "120" else {
        throw Refusal(message: "The request must allow exactly 120 seconds. Nothing was signed. Ask for a new request.")
    }

    guard cursor == lines.count else {
        throw Refusal(message: "The request has an extra line after seconds. Nothing was signed. Ask for a new request.")
    }

    return SignedRequest(
        machine: machine,
        machineKey: machineKey,
        arguments: arguments,
        askedByUID: uid,
        number: number
    )
}

func verifyPendingLine(_ line: Data, pins: Machines) -> Result<VerifiedRequest, Refusal> {
    do {
        return .success(try verifyPending(line, pins: pins))
    } catch let refusal as Refusal {
        return .failure(refusal)
    } catch {
        return .failure(Refusal(message: "The request could not be checked. Nothing was signed. Ask for a new request."))
    }
}

private func verifyPending(_ line: Data, pins: Machines) throws -> VerifiedRequest {
    guard !line.isEmpty else {
        throw Refusal(message: "The approval request is empty. Nothing was signed. Ask for a new request.")
    }
    guard line.count <= maxPendingLineBytes else {
        throw Refusal(message: "The approval request line is longer than 64 KiB. Nothing was signed. Ask for a new request.")
    }

    let object: Any
    do {
        object = try JSONSerialization.jsonObject(with: line, options: [])
    } catch {
        throw Refusal(message: "The approval request is not a valid JSON line. Nothing was signed. Ask for a new request.")
    }
    guard let root = object as? [String: Any] else {
        throw Refusal(message: "The approval request is not a JSON object. Nothing was signed. Ask for a new request.")
    }
    let allowed: Set<String> = ["op", "request", "helperSignature", "reason"]
    guard Set(root.keys) == allowed else {
        throw Refusal(message: "The approval request has missing or unknown fields. Nothing was signed. Ask for a new request.")
    }
    guard let op = root["op"] as? String, op == "pending" else {
        throw Refusal(message: "The approval request has an unexpected op. Nothing was signed. Ask for a new request.")
    }
    guard let requestBase64 = root["request"] as? String else {
        throw Refusal(message: "The approval request has an invalid request field. Nothing was signed. Ask for a new request.")
    }
    guard let signatureBase64 = root["helperSignature"] as? String else {
        throw Refusal(message: "The approval request has an invalid helperSignature field. Nothing was signed. Ask for a new request.")
    }
    guard let reason = root["reason"] as? String else {
        throw Refusal(message: "The approval request has an invalid reason field. Nothing was signed. Ask for a new request.")
    }
    guard let requestBytes = decodeBase64Strict(requestBase64) else {
        throw Refusal(message: "The approval request has invalid base64 in its request field. Nothing was signed. Ask for a new request.")
    }
    guard let helperSignature = decodeBase64Strict(signatureBase64), helperSignature.count == 64 else {
        throw Refusal(message: "The approval request has an invalid helperSignature value. Nothing was signed. Ask for a new request.")
    }
    guard reason.unicodeScalars.count <= maxReasonCharacters else {
        throw Refusal(message: "The reason is longer than 300 characters. Nothing was signed. Ask for a new request.")
    }

    let request: SignedRequest
    switch parseRequestBytes(requestBytes) {
    case .success(let parsed):
        request = parsed
    case .failure(let refusal):
        throw refusal
    }

    guard let helperPublicKey = pins.helperKey(for: request.machine) else {
        throw Refusal(message: "Machine '\(request.machine)' is not pinned on this Mac. Nothing was signed. Next step: add its helper key with 'approve-command add-machine <name> <public key>'.")
    }
    let expectedMachineKey = sha256Hex(helperPublicKey)
    guard request.machineKey == expectedMachineKey else {
        throw Refusal(message: "The request's machine-key does not match the pinned key for '\(request.machine)'. Nothing was signed. Next step: check the helper key and pin it again.")
    }
    guard let helperKey = try? Curve25519.Signing.PublicKey(rawRepresentation: helperPublicKey) else {
        throw Refusal(message: "The pinned helper key for '\(request.machine)' is not valid. Nothing was signed. Next step: add it again with 'approve-command add-machine'.")
    }
    var signedMessage = Data(helperSignaturePrefix.utf8)
    signedMessage.append(requestBytes)
    guard helperKey.isValidSignature(helperSignature, for: signedMessage) else {
        throw Refusal(message: "The helper's signature does not match the request. Nothing was signed. Ask for a new request.")
    }

    let prompt = promptText(machine: request.machine, arguments: request.arguments)
    let promptLength = prompt.unicodeScalars.count
    guard promptLength <= maxPromptCharacters else {
        throw Refusal(message: "The command text is \(promptLength) characters, over the 400-character limit. Nothing was signed. Ask for a shorter command.")
    }

    return VerifiedRequest(
        machine: request.machine,
        arguments: request.arguments,
        rawRequestBytes: requestBytes,
        reason: reason,
        escapedReason: escapeReason(reason),
        prompt: prompt
    )
}

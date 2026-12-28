import CryptoKit
import Foundation

final class SoftwareP256Signer: RequestSigner {
    private let key = P256.Signing.PrivateKey()
    private(set) var signedInputs: [Data] = []

    var publicKeyDER: Data {
        key.publicKey.derRepresentation
    }

    func sign(_ data: Data) throws -> Data {
        signedInputs.append(data)
        return try key.signature(for: data).derRepresentation
    }
}

struct Harness {
    let helperKey: Curve25519.Signing.PrivateKey
    let helperPublicKey: Data
    let pins: Machines
    let machine: String

    init(machine: String = "m1-test") {
        self.helperKey = Curve25519.Signing.PrivateKey()
        self.helperPublicKey = helperKey.publicKey.rawRepresentation
        self.pins = Machines(keys: [machine: helperPublicKey])
        self.machine = machine
    }

    func lines(
        machine: String? = nil,
        machineKey: String? = nil,
        arguments: [String] = ["/usr/bin/systemctl", "--no-ask-password", "--no-pager", "restart", "--", "nginx.service"],
        uid: String = "501",
        number: String = String(repeating: "ab", count: 32),
        seconds: String = "120",
        magic: String = "notrecode-approved-command 1"
    ) -> [String] {
        var out = [
            magic,
            "machine: \(machine ?? self.machine)",
            "machine-key: \(machineKey ?? sha256Hex(helperPublicKey))",
            "run-as: root",
            "folder: /",
        ]
        for argument in arguments {
            out.append("argument: \(argument)")
        }
        out.append("asked-by-uid: \(uid)")
        out.append("number: \(number)")
        out.append("seconds: \(seconds)")
        return out
    }

    func requestBytes(_ lines: [String]) -> Data {
        Data((lines.joined(separator: "\n") + "\n").utf8)
    }

    func helperSignature(for requestBytes: Data, key: Curve25519.Signing.PrivateKey? = nil) throws -> Data {
        let signingKey = key ?? helperKey
        var message = Data("notrecode-approved-command helper 1\n".utf8)
        message.append(requestBytes)
        return try signingKey.signature(for: message)
    }

    func pendingLine(requestBytes: Data, signature: Data, reason: String = "Restart the web server to pick up the new certificate.") -> Data {
        let object: [String: Any] = [
            "op": "pending",
            "request": requestBytes.base64EncodedString(),
            "helperSignature": signature.base64EncodedString(),
            "reason": reason,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: []) else {
            fatalError("could not encode test JSON")
        }
        return data
    }

    func validPending(reason: String = "Restart the web server to pick up the new certificate.") throws -> (requestBytes: Data, signature: Data, line: Data) {
        let request = requestBytes(lines())
        let signature = try helperSignature(for: request)
        return (request, signature, pendingLine(requestBytes: request, signature: signature, reason: reason))
    }
}

@main
struct TestMain {
    static func main() {
        var passed = 0
        var failed = 0

        func record(_ name: String, _ condition: Bool, _ detail: String = "") {
            if condition {
                passed += 1
                print("ok \(name)")
            } else {
                failed += 1
                print("FAIL \(name) \(detail)")
            }
        }

        func expectRefused(_ name: String, _ result: Result<VerifiedRequest, Refusal>) {
            switch result {
            case .success(let value):
                record(name, false, "accepted: \(value.prompt)")
            case .failure(let refusal):
                record(name, !refusal.message.isEmpty, "empty message")
            }
        }

        @discardableResult
        func expectAccepted(_ name: String, _ result: Result<VerifiedRequest, Refusal>) -> VerifiedRequest? {
            switch result {
            case .success(let value):
                record(name, true)
                return value
            case .failure(let refusal):
                record(name, false, "refused: \(refusal.message)")
                return nil
            }
        }

        func pendingResult(_ harness: Harness, _ lines: [String], reason: String = "test reason", signKey: Curve25519.Signing.PrivateKey? = nil) -> Result<VerifiedRequest, Refusal> {
            let request = harness.requestBytes(lines)
            guard let signature = try? harness.helperSignature(for: request, key: signKey) else {
                return .failure(Refusal(message: "test signing failed"))
            }
            return verifyPendingLine(harness.pendingLine(requestBytes: request, signature: signature, reason: reason), pins: harness.pins)
        }

        let harness = Harness()

        // Baseline
        let baseline = try! harness.validPending()
        expectAccepted("baseline valid request", verifyPendingLine(baseline.line, pins: harness.pins))

        // Every fixed line missing
        let baseLines = harness.lines()
        let argumentCount = 6
        let uidIndex = 5 + argumentCount
        let numberIndex = uidIndex + 1
        let secondsIndex = numberIndex + 1
        let fixedIndices = [0, 1, 2, 3, 4, uidIndex, numberIndex, secondsIndex]
        for index in fixedIndices {
            var mutated = baseLines
            mutated.remove(at: index)
            expectRefused("missing line \(baseLines[index].prefix(while: { $0 != ":" }))", pendingResult(harness, mutated))
        }
        var noArguments = harness.lines(arguments: [])
        expectRefused("missing all argument lines", pendingResult(harness, noArguments))
        noArguments = baseLines
        expectRefused("missing argument line replaced by none", pendingResult(harness, noArguments.filter { !$0.hasPrefix("argument: ") }))

        // Every fixed line doubled
        for index in fixedIndices {
            var mutated = baseLines
            mutated.insert(baseLines[index], at: index + 1)
            expectRefused("doubled line \(baseLines[index].prefix(while: { $0 != ":" }))", pendingResult(harness, mutated))
        }

        // Swapped adjacent lines
        for index in 0..<(baseLines.count - 1) {
            if baseLines[index].hasPrefix("argument: ") && baseLines[index + 1].hasPrefix("argument: ") {
                continue
            }
            var mutated = baseLines
            mutated.swapAt(index, index + 1)
            expectRefused("swapped lines \(index) and \(index + 1)", pendingResult(harness, mutated))
        }

        // Added lines
        var added = baseLines
        added.append("extra: line")
        expectRefused("added extra line at end", pendingResult(harness, added))
        added = baseLines
        added.insert("unexpected: line", at: 1)
        expectRefused("added extra line after magic", pendingResult(harness, added))
        added = baseLines
        added.insert("machine: second", at: 2)
        expectRefused("added repeated machine line", pendingResult(harness, added))

        // Characters outside printable ASCII and newlines in values
        var mutatedLines = harness.lines(arguments: ["one two", "nginx\n.service"])
        expectRefused("newline in argument value", pendingResult(harness, mutatedLines))
        mutatedLines = harness.lines(machine: "m1\ntest")
        expectRefused("newline in machine value", pendingResult(harness, mutatedLines))
        mutatedLines = harness.lines(arguments: ["nginx.servicé"])
        expectRefused("non-ASCII byte in argument value", pendingResult(harness, mutatedLines))
        mutatedLines = harness.lines(arguments: ["nginx\tservice"])
        expectRefused("tab control byte in argument value", pendingResult(harness, mutatedLines))
        mutatedLines = harness.lines(arguments: ["nginx\u{7F}service"])
        expectRefused("DEL byte in argument value", pendingResult(harness, mutatedLines))

        // Versions and fixed values
        expectRefused("wrong version", pendingResult(harness, harness.lines(magic: "notrecode-approved-command 2")))
        expectRefused("unexpected first line", pendingResult(harness, harness.lines(magic: "notrecode-approved-command")))
        expectRefused("run-as not root", pendingResult(harness, harness.lines(uid: "501").map { $0 == "run-as: root" ? "run-as: admin" : $0 }))
        expectRefused("folder not root", pendingResult(harness, harness.lines().map { $0 == "folder: /" ? "folder: /tmp" : $0 }))
        expectRefused("seconds not 120", pendingResult(harness, harness.lines(seconds: "121")))
        expectRefused("invalid machine name", pendingResult(harness, harness.lines(machine: "M1-Test")))
        expectRefused("invalid machine-key not hex", pendingResult(harness, harness.lines(machineKey: String(repeating: "z", count: 64))))
        expectRefused("invalid machine-key uppercase", pendingResult(harness, harness.lines(machineKey: sha256Hex(harness.helperPublicKey).uppercased())))
        expectRefused("invalid number length", pendingResult(harness, harness.lines(number: String(repeating: "a", count: 63))))
        expectRefused("invalid number uppercase", pendingResult(harness, harness.lines(number: String(repeating: "A", count: 64))))
        expectRefused("invalid uid leading zero", pendingResult(harness, harness.lines(uid: "0501")))
        expectRefused("invalid uid letters", pendingResult(harness, harness.lines(uid: "50a")))
        expectRefused("empty argument value", pendingResult(harness, harness.lines(arguments: [""])))

        // Machine pins and helper signature
        let otherHelperKey = Curve25519.Signing.PrivateKey()
        let otherHelperPublicKey = otherHelperKey.publicKey.rawRepresentation
        expectRefused("unpinned machine", pendingResult(harness, harness.lines(machine: "other-host")))
        let otherPin = Machines(keys: [
            "alpha": harness.helperPublicKey,
            "beta": otherHelperPublicKey,
        ])
        let requestForBetaWithAlphaKey = harness.requestBytes(harness.lines(machine: "beta", machineKey: sha256Hex(harness.helperPublicKey)))
        let signatureForBeta = try! harness.helperSignature(for: requestForBetaWithAlphaKey)
        expectRefused(
            "wrong machine pin key",
            verifyPendingLine(harness.pendingLine(requestBytes: requestForBetaWithAlphaKey, signature: signatureForBeta), pins: otherPin)
        )
        expectRefused("wrong machine-key", pendingResult(harness, harness.lines(machineKey: sha256Hex(otherHelperPublicKey))))
        expectRefused("wrong helper signature", pendingResult(harness, harness.lines(), signKey: otherHelperKey))

        var flippedRequest = Array(baseline.requestBytes)
        if let nIndex = baseline.requestBytes.firstIndex(of: UInt8(ascii: "n")) {
            let offset = baseline.requestBytes.distance(from: baseline.requestBytes.startIndex, to: nIndex)
            flippedRequest[offset] = UInt8(ascii: "n") ^ 0x01
        }
        let flippedBytes = Data(flippedRequest)
        expectRefused(
            "one bit changed in request",
            verifyPendingLine(harness.pendingLine(requestBytes: flippedBytes, signature: baseline.signature), pins: harness.pins)
        )
        var flippedSignature = baseline.signature
        flippedSignature[0] ^= 0x01
        expectRefused(
            "one bit changed in helper signature",
            verifyPendingLine(harness.pendingLine(requestBytes: baseline.requestBytes, signature: flippedSignature), pins: harness.pins)
        )

        // JSON deck
        let baselineObject: [String: Any] = [
            "op": "pending",
            "request": baseline.requestBytes.base64EncodedString(),
            "helperSignature": baseline.signature.base64EncodedString(),
            "reason": "test reason",
        ]
        var unknownField = baselineObject
        unknownField["extra"] = "field"
        expectRefused("unknown JSON field", verifyPendingLine(try! JSONSerialization.data(withJSONObject: unknownField), pins: harness.pins))
        var missingField = baselineObject
        missingField.removeValue(forKey: "reason")
        expectRefused("missing JSON field", verifyPendingLine(try! JSONSerialization.data(withJSONObject: missingField), pins: harness.pins))
        var wrongOp = baselineObject
        wrongOp["op"] = "approve"
        expectRefused("wrong JSON op", verifyPendingLine(try! JSONSerialization.data(withJSONObject: wrongOp), pins: harness.pins))
        var badBase64 = baselineObject
        badBase64["request"] = baseline.requestBytes.base64EncodedString() + "!"
        expectRefused("invalid base64 request", verifyPendingLine(try! JSONSerialization.data(withJSONObject: badBase64), pins: harness.pins))
        var shortSignature = baselineObject
        shortSignature["helperSignature"] = Data([0x01, 0x02]).base64EncodedString()
        expectRefused("short helper signature", verifyPendingLine(try! JSONSerialization.data(withJSONObject: shortSignature), pins: harness.pins))
        expectRefused("non-object JSON line", verifyPendingLine(Data("[]".utf8), pins: harness.pins))
        expectRefused("empty JSON line", verifyPendingLine(Data(), pins: harness.pins))

        // Line size limit
        let hugeReason = String(repeating: "x", count: 70_000)
        let hugeRequest = harness.requestBytes(baseLines)
        let hugeSignature = try! harness.helperSignature(for: hugeRequest)
        let hugeLine = harness.pendingLine(requestBytes: hugeRequest, signature: hugeSignature, reason: hugeReason)
        expectRefused("line over 64 KiB", verifyPendingLine(hugeLine, pins: harness.pins))
        var reader = PendingLineReader()
        record("reader accepts exactly 64 KiB line", reader.feed(Data(repeating: 0x61, count: 65_536)) == nil && reader.feed(Data([0x0A])) == LineReadOutcome.complete(Data(repeating: 0x61, count: 65_536)))
        var overReader = PendingLineReader()
        record("reader refuses line over 64 KiB", overReader.feed(Data(repeating: 0x61, count: 65_537)) == LineReadOutcome.tooLong)
        var newlineOverReader = PendingLineReader()
        record("reader refuses 64 KiB plus one before newline", newlineOverReader.feed(Data(repeating: 0x61, count: 65_537) + Data([0x0A])) == LineReadOutcome.tooLong)
        var splitReader = PendingLineReader()
        record("reader completes on newline", splitReader.feed(Data("abc".utf8)) == nil && splitReader.feed(Data("def\nrest".utf8)) == LineReadOutcome.complete(Data("abcdef".utf8)))
        var eofReader = PendingLineReader()
        _ = eofReader.feed(Data("abc".utf8))
        record("reader accepts EOF line", eofReader.finish() == LineReadOutcome.complete(Data("abc".utf8)))

        // Prompt length
        let prefixLength = promptText(machine: harness.machine, arguments: []).count
        let argumentAt400 = String(repeating: "a", count: 400 - prefixLength)
        let result400 = pendingResult(harness, harness.lines(arguments: [argumentAt400]))
        if let verified = expectAccepted("prompt of 400 characters passes", result400) {
            record("400 character prompt has exact length", verified.prompt.count == 400, "\(verified.prompt.count)")
        }
        let argumentAt401 = String(repeating: "a", count: 401 - prefixLength)
        expectRefused("prompt of 401 characters is refused", pendingResult(harness, harness.lines(arguments: [argumentAt401])))

        // Quoting
        record("quote plain punctuation", quoteArgument("@._:/=+,-") == "@._:/=+,-")
        record("quote percent", quoteArgument("100%") == "'100%'")
        record("quote space", quoteArgument("hello world") == "'hello world'")
        record("quote single quote", quoteArgument("it's") == "'it'\\''s'")
        record("quote empty", quoteArgument("") == "''")
        record("quote non-ASCII", quoteArgument("café") == "'café'")
        record(
            "prompt joins arguments",
            promptText(machine: "m1", arguments: ["/usr/bin/systemctl", "restart", "my unit.service", "it's"]) == "run on m1 as root: /usr/bin/systemctl restart 'my unit.service' 'it'\\''s'"
        )
        var quotedPromptOK = false
        switch pendingResult(harness, harness.lines(arguments: ["/usr/bin/systemctl", "restart", "my unit.service"])) {
        case .success(let verified):
            quotedPromptOK = verified.prompt == "run on m1-test as root: /usr/bin/systemctl restart 'my unit.service'"
        case .failure:
            quotedPromptOK = false
        }
        record("quoted arguments in request prompt", quotedPromptOK)

        // Reason escaping
        record(
            "reason escaping control RTL emoji DEL",
            escapeReason("a\tb\nc\u{202E}d\u{1F600}e\u{7F}f") == "a\\u{9}b\\u{A}c\\u{202E}d\\u{1F600}e\\u{7F}f"
        )
        let reasonWithOddities = "Restart\tnow \u{202E}txet \u{1F600} done"
        let oddResult = pendingResult(harness, baseLines, reason: reasonWithOddities)
        if let verified = expectAccepted("reason with control RTL emoji accepted", oddResult) {
            record("reason with control RTL emoji escaped", verified.escapedReason == escapeReason(reasonWithOddities))
        }
        expectRefused("reason of 301 characters refused", pendingResult(harness, baseLines, reason: String(repeating: "a", count: 301)))
        expectAccepted("reason of 300 characters accepted", pendingResult(harness, baseLines, reason: String(repeating: "a", count: 300)))
        expectAccepted("reason of 300 emoji scalars accepted", pendingResult(harness, baseLines, reason: String(repeating: "\u{1F600}", count: 300)))
        expectRefused("reason of 301 emoji scalars refused", pendingResult(harness, baseLines, reason: String(repeating: "\u{1F600}", count: 301)))

        // Expiry
        record("countdown starts at 120", countdownSeconds(deadline: 1120, now: 1000) == 120)
        record("countdown counts down", countdownSeconds(deadline: 1120, now: 1050) == 70)
        record("countdown rounds up partial seconds", countdownSeconds(deadline: 1120, now: 1049.9) == 71)
        record("countdown stops at zero", countdownSeconds(deadline: 1120, now: 1120) == 0 && countdownSeconds(deadline: 1120, now: 1200) == 0)
        record("expired at deadline", isExpired(deadline: 1120, now: 1120) && !isExpired(deadline: 1120, now: 1119.999))
        record("countdown text", countdownText(remainingSeconds: 120) == "120 s left" && countdownText(remainingSeconds: 0) == "0 s left")

        // Signed bytes identical to received bytes
        let signer = SoftwareP256Signer()
        let unusualArguments = ["/usr/bin/systemctl", "--no-ask-password", "restart", "two  spaces", "it's"]
        let unusualLines = harness.lines(arguments: unusualArguments)
        let unusualBytes = harness.requestBytes(unusualLines)
        let unusualSignature = try! harness.helperSignature(for: unusualBytes)
        if let verified = expectAccepted("unusual arguments accepted", verifyPendingLine(harness.pendingLine(requestBytes: unusualBytes, signature: unusualSignature), pins: harness.pins)) {
            record("raw request bytes equal received bytes", verified.rawRequestBytes == unusualBytes)
            guard let signature = try? signer.sign(verified.rawRequestBytes) else {
                record("software signer signs received bytes", false)
                return
            }
            record("signer received exact bytes", signer.signedInputs == [unusualBytes])
            record("software signature verifies", verifyApproverSignature(signatureDER: signature, bytes: unusualBytes, publicKeyDER: signer.publicKeyDER))
            record("software signature fails on different bytes", !verifyApproverSignature(signatureDER: signature, bytes: unusualBytes + Data([0x0A]), publicKeyDER: signer.publicKeyDER))
        }

        // Codes and machines file
        record("sha256 hex of empty data", sha256Hex(Data()) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        let emptyCode = keyCode(forPublicKey: Data())
        let groups = emptyCode.split(separator: " ")
        record("code groups of four", groups.count == 16 && groups.allSatisfy { $0.count == 4 } && emptyCode.replacingOccurrences(of: " ", with: "") == sha256Hex(Data()))
        let machines = Machines()
        switch machines.adding(name: "alpha", helperKey: harness.helperPublicKey) {
        case .success(let added):
            record("adding machine works", added.helperKey(for: "alpha") == harness.helperPublicKey)
            switch added.adding(name: "alpha", helperKey: otherHelperPublicKey) {
            case .success:
                record("replacing existing machine refused", false, "accepted")
            case .failure(let refusal):
                record("replacing existing machine refused", refusal.message.contains("forget-machine alpha"), refusal.message)
            }
            switch added.removing(name: "alpha") {
            case .success(.removed(let remaining)):
                record("removing a pinned machine forgets it", remaining.helperKey(for: "alpha") == nil)
            default:
                record("removing a pinned machine forgets it", false, "did not remove")
            }
            switch added.removing(name: "missing") {
            case .success(.notPinned):
                record("removing an unknown machine says not pinned", true)
            default:
                record("removing an unknown machine says not pinned", false, "unexpected result")
            }
            switch added.removing(name: "Bad Name") {
            case .failure(let refusal):
                record("removing an invalid machine name refused", refusal.message.contains("machine name"), refusal.message)
            default:
                record("removing an invalid machine name refused", false, "accepted")
            }
            let twoMachines = Machines(keys: ["alpha": harness.helperPublicKey, "beta": otherHelperPublicKey])
            switch twoMachines.removing(name: "alpha") {
            case .success(.removed(let remaining)):
                record("removing one machine keeps the others", remaining.helperKey(for: "alpha") == nil && remaining.helperKey(for: "beta") == otherHelperPublicKey)
            default:
                record("removing one machine keeps the others", false, "did not remove")
            }
            switch Machines.decode(added.encoded()) {
            case .success(let decoded):
                record("machines file round trips", decoded == added)
            case .failure(let refusal):
                record("machines file round trips", false, refusal.message)
            }
        case .failure(let refusal):
            record("adding machine works", false, refusal.message)
        }
        switch machines.adding(name: "Bad Name", helperKey: harness.helperPublicKey) {
        case .success:
            record("invalid machine name refused", false, "accepted")
        case .failure:
            record("invalid machine name refused", true)
        }
        switch machines.adding(name: "alpha", helperKey: Data([1, 2, 3])) {
        case .success:
            record("short helper key refused", false, "accepted")
        case .failure:
            record("short helper key refused", true)
        }
        switch Machines.decode(Data("{\"machines\":{\"alpha\":\"AAAA\"}}".utf8)) {
        case .success:
            record("machines file bad key refused", false, "accepted")
        case .failure:
            record("machines file bad key refused", true)
        }
        switch Machines.decode(Data("{\"machines\":{},\"extra\":1}".utf8)) {
        case .success:
            record("machines file extra root key refused", false, "accepted")
        case .failure:
            record("machines file extra root key refused", true)
        }

        // Writing the machines file: a write that cannot finish leaves the old file whole
        let scratchFolder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("approve-command-write-\(getpid())")
        try? FileManager.default.removeItem(at: scratchFolder)
        try? FileManager.default.createDirectory(at: scratchFolder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let machinesFile = scratchFolder.appendingPathComponent("machines.json")
        let oldBytes = Data("{\"machines\":{}}\n".utf8)
        switch writeSecureFile(machinesFile, data: oldBytes, exclusive: true) {
        case .success:
            record("a new settings file is written", FileManager.default.contents(atPath: machinesFile.path) == oldBytes)
        case .failure(let refusal):
            record("a new settings file is written", false, refusal.message)
        }

        var savedLimit = rlimit(rlim_cur: 0, rlim_max: 0)
        if getrlimit(RLIMIT_FSIZE, &savedLimit) == 0 {
            var smallLimit = savedLimit
            smallLimit.rlim_cur = 8
            let previousHandler = signal(SIGXFSZ, SIG_IGN)
            if setrlimit(RLIMIT_FSIZE, &smallLimit) == 0 {
                let failedWrite = writeSecureFile(machinesFile, data: Data(repeating: 0x41, count: 4096), exclusive: false)
                _ = setrlimit(RLIMIT_FSIZE, &savedLimit)
                signal(SIGXFSZ, previousHandler)
                switch failedWrite {
                case .success:
                    record("a write that cannot finish is refused", false, "accepted")
                case .failure(let refusal):
                    record("a write that cannot finish is refused", !refusal.message.isEmpty, "empty message")
                }
                let keptBytes = FileManager.default.contents(atPath: machinesFile.path)
                record(
                    "a failed write leaves the old content whole",
                    keptBytes == oldBytes,
                    "now: \(keptBytes.map { String(decoding: $0, as: UTF8.self) } ?? "missing")"
                )
                let leftBehind = (try? FileManager.default.contentsOfDirectory(atPath: scratchFolder.path)) ?? []
                record("a failed write leaves no other file", leftBehind == ["machines.json"], "folder: \(leftBehind)")
            } else {
                record("a write that cannot finish is refused", false, "setrlimit failed")
            }
        } else {
            record("a write that cannot finish is refused", false, "getrlimit failed")
        }

        let newBytes = Data("{\"machines\":{\"alpha\":\"AAAA\"}}\n".utf8)
        switch writeSecureFile(machinesFile, data: newBytes, exclusive: false) {
        case .success:
            record("a good write replaces the content", FileManager.default.contents(atPath: machinesFile.path) == newBytes)
            var modeInfo = stat()
            record("a good write keeps the file private", stat(machinesFile.path, &modeInfo) == 0 && (modeInfo.st_mode & 0o777) == 0o600)
            let afterGoodWrite = (try? FileManager.default.contentsOfDirectory(atPath: scratchFolder.path)) ?? []
            record("a good write leaves one file", afterGoodWrite == ["machines.json"], "folder: \(afterGoodWrite)")
        case .failure(let refusal):
            record("a good write replaces the content", false, refusal.message)
        }

        let linkTarget = scratchFolder.appendingPathComponent("elsewhere.json")
        let link = scratchFolder.appendingPathComponent("link.json")
        _ = FileManager.default.createFile(atPath: linkTarget.path, contents: oldBytes)
        try? FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: linkTarget.path)
        switch writeSecureFile(link, data: newBytes, exclusive: false) {
        case .success:
            record("a symbolic link is still refused", false, "accepted")
        case .failure(let refusal):
            record("a symbolic link is still refused", refusal.message.contains("symbolic link"), refusal.message)
        }
        record("a refused link leaves its target whole", FileManager.default.contents(atPath: linkTarget.path) == oldBytes)
        try? FileManager.default.removeItem(at: scratchFolder)

        print("passed: \(passed) failed: \(failed)")
        if failed > 0 {
            exit(1)
        }
        exit(0)
    }
}

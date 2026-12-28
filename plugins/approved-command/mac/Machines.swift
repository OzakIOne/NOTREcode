import CryptoKit
import Foundation

let maxMachineNameLength = 63

func isValidMachineName(_ name: String) -> Bool {
    let scalars = Array(name.unicodeScalars)
    guard !scalars.isEmpty, scalars.count <= maxMachineNameLength else {
        return false
    }
    for (index, scalar) in scalars.enumerated() {
        let value = scalar.value
        let lower = value >= 0x61 && value <= 0x7A
        let digit = value >= 0x30 && value <= 0x39
        if index == 0 {
            if !lower && !digit {
                return false
            }
        } else if !lower && !digit && value != 0x2D {
            return false
        }
    }
    return true
}

func isLowercaseHex(_ value: String, count: Int) -> Bool {
    let scalars = Array(value.unicodeScalars)
    guard scalars.count == count else {
        return false
    }
    for scalar in scalars {
        let code = scalar.value
        let digit = code >= 0x30 && code <= 0x39
        let lower = code >= 0x61 && code <= 0x66
        if !digit && !lower {
            return false
        }
    }
    return true
}

func decodeBase64Strict(_ value: String) -> Data? {
    guard let data = Data(base64Encoded: value, options: []), data.base64EncodedString() == value else {
        return nil
    }
    return data
}

func sha256Hex(_ data: Data) -> String {
    let digest = SHA256.hash(data: data)
    var out = ""
    out.reserveCapacity(64)
    for byte in digest {
        out += String(format: "%02x", byte)
    }
    return out
}

func codeFromHex(_ hex: String) -> String {
    var groups: [String] = []
    var current = ""
    for character in hex {
        current.append(character)
        if current.count == 4 {
            groups.append(current)
            current = ""
        }
    }
    if !current.isEmpty {
        groups.append(current)
    }
    return groups.joined(separator: " ")
}

func keyCode(forPublicKey bytes: Data) -> String {
    codeFromHex(sha256Hex(bytes))
}

enum MachineRemoval: Equatable {
    case removed(Machines)
    case notPinned
}

struct Machines: Equatable {
    private(set) var keys: [String: Data]

    init(keys: [String: Data] = [:]) {
        self.keys = keys
    }

    func helperKey(for name: String) -> Data? {
        keys[name]
    }

    func adding(name: String, helperKey: Data) -> Result<Machines, Refusal> {
        guard isValidMachineName(name) else {
            return .failure(Refusal(message: "The machine name must match ^[a-z0-9][a-z0-9-]{0,62}$. Nothing was changed."))
        }
        guard helperKey.count == 32 else {
            return .failure(Refusal(message: "The helper public key must be 32 bytes. Nothing was changed."))
        }
        if keys[name] != nil {
            return .failure(Refusal(message: "Machine '\(name)' is already pinned. Nothing was changed. Run 'approve-command forget-machine \(name)' first, or pick another name."))
        }
        var next = keys
        next[name] = helperKey
        return .success(Machines(keys: next))
    }

    func removing(name: String) -> Result<MachineRemoval, Refusal> {
        guard isValidMachineName(name) else {
            return .failure(Refusal(message: "The machine name must match ^[a-z0-9][a-z0-9-]{0,62}$. Nothing was changed."))
        }
        guard keys[name] != nil else {
            return .success(.notPinned)
        }
        var next = keys
        next.removeValue(forKey: name)
        return .success(.removed(Machines(keys: next)))
    }

    static func decode(_ data: Data) -> Result<Machines, Refusal> {
        let object: Any
        do {
            object = try JSONSerialization.jsonObject(with: data, options: [])
        } catch {
            return .failure(Refusal(message: "machines.json is not valid JSON. Run 'approve-command remove' and add the machines again."))
        }
        guard let root = object as? [String: Any], root.count == 1, let raw = root["machines"] as? [String: Any] else {
            return .failure(Refusal(message: "machines.json has an unexpected shape. Run 'approve-command remove' and add the machines again."))
        }
        var keys: [String: Data] = [:]
        for (name, value) in raw {
            guard isValidMachineName(name) else {
                return .failure(Refusal(message: "machines.json contains an invalid machine name. Run 'approve-command remove' and add the machines again."))
            }
            guard let encoded = value as? String, let keyData = decodeBase64Strict(encoded), keyData.count == 32 else {
                return .failure(Refusal(message: "machines.json contains an invalid helper key. Run 'approve-command remove' and add the machines again."))
            }
            keys[name] = keyData
        }
        return .success(Machines(keys: keys))
    }

    func encoded() -> Data {
        var lines: [String] = []
        for name in keys.keys.sorted() {
            guard let key = keys[name] else {
                continue
            }
            lines.append("    \"\(name)\": \"\(key.base64EncodedString())\"")
        }
        let body: String
        if lines.isEmpty {
            body = "{\n  \"machines\": {}\n}\n"
        } else {
            body = "{\n  \"machines\": {\n" + lines.joined(separator: ",\n") + "\n  }\n}\n"
        }
        return Data(body.utf8)
    }
}

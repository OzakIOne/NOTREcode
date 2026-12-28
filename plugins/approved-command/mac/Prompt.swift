import Foundation

let approvedSeconds = 120
let maxPromptCharacters = 400
let maxReasonCharacters = 300

struct PanelContent: Equatable {
    let machine: String
    let arguments: [String]
    let escapedReason: String
}

private func isPlainArgumentByte(_ value: UInt32) -> Bool {
    if (0x41...0x5A).contains(value) || (0x61...0x7A).contains(value) || (0x30...0x39).contains(value) {
        return true
    }
    switch value {
    case 0x40, 0x2E, 0x5F, 0x3A, 0x2F, 0x3D, 0x2B, 0x2C, 0x2D:
        return true
    default:
        return false
    }
}

func quoteArgument(_ argument: String) -> String {
    var plain = !argument.isEmpty
    for scalar in argument.unicodeScalars {
        if scalar.value > 0x7E || !isPlainArgumentByte(scalar.value) {
            plain = false
            break
        }
    }
    if plain {
        return argument
    }
    return "'" + argument.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

func promptText(machine: String, arguments: [String]) -> String {
    "run on \(machine) as root: " + arguments.map(quoteArgument).joined(separator: " ")
}

func escapeReason(_ reason: String) -> String {
    var out = ""
    out.reserveCapacity(reason.unicodeScalars.count)
    for scalar in reason.unicodeScalars {
        let value = scalar.value
        if value >= 0x20 && value <= 0x7E {
            out.unicodeScalars.append(scalar)
        } else {
            out += "\\u{" + String(value, radix: 16, uppercase: true) + "}"
        }
    }
    return out
}

func isExpired(deadline: Double, now: Double) -> Bool {
    now >= deadline
}

func countdownSeconds(deadline: Double, now: Double) -> Int {
    let left = deadline - now
    if left <= 0 {
        return 0
    }
    let seconds = Int(ceil(left))
    return min(approvedSeconds, max(0, seconds))
}

func countdownText(remainingSeconds: Int) -> String {
    "\(max(0, min(approvedSeconds, remainingSeconds))) s left"
}

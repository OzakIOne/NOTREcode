import AppKit
import Foundation

@main
struct RenderPanel {
    static func fail(_ message: String) -> Never {
        FileHandle.standardError.write(Data(("render-panel: " + message + "\n").utf8))
        exit(1)
    }

    static func longArgument(length: Int, seed: String) -> String {
        let allowed = Array("abcdefghijklmnopqrstuvwxyz0123456789/-._")
        var value = seed
        var index = 0
        while value.count < length {
            value.append(allowed[index % allowed.count])
            index += 1
        }
        return String(value.prefix(length))
    }

    static func render(_ content: PanelContent, remainingSeconds: Int, dark: Bool, to url: URL) {
        let view = ApprovalPanelView(content: content, remainingSeconds: remainingSeconds)
        let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)!
        view.appearance = appearance
        view.layoutSubtreeIfNeeded()
        let width = view.frame.width
        let height = view.frame.height
        let scale: CGFloat = 2
        let pixelsWide = Int(ceil(width * scale))
        let pixelsHigh = Int(ceil(height * scale))
        guard let representation = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pixelsWide,
            pixelsHigh: pixelsHigh,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bitmapFormat: [],
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            fail("could not create bitmap")
        }
        representation.size = NSSize(width: width, height: height)
        appearance.performAsCurrentDrawingAppearance {
            view.cacheDisplay(in: view.bounds, to: representation)
        }
        guard let png = representation.representation(using: .png, properties: [:]) else {
            fail("could not encode PNG")
        }
        do {
            try png.write(to: url)
        } catch {
            fail("could not write \(url.path): \(error.localizedDescription)")
        }
        print("\(url.lastPathComponent) \(Int(width))x\(Int(height))pt")
    }

    static func main() {
        let arguments = CommandLine.arguments
        guard arguments.count == 2 else {
            fail("usage: render-panel <output directory>")
        }
        let output = URL(fileURLWithPath: arguments[1], isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        } catch {
            fail("could not create output directory: \(error.localizedDescription)")
        }
        _ = NSApplication.shared
        NSApplication.shared.setActivationPolicy(.prohibited)

        let normalArguments = [
            "/usr/bin/systemctl",
            "--no-ask-password",
            "--no-pager",
            "restart",
            "--",
            "nginx.service",
        ]
        let normalReason = "Restart the web server so it picks up the renewed certificate."

        let longMachine = "build-box-01-production-eu-west-1-releases-canary-2f8c4a9b1d6e0"
        let baseArguments = ["/usr/bin/systemctl", "--no-ask-password", "--no-pager", "restart", "--"]
        let prefixLength = promptText(machine: longMachine, arguments: []).count
        let joinedLength = 400 - prefixLength
        let baseJoinedLength = baseArguments.joined(separator: " ").count
        let longArgumentLength = joinedLength - baseJoinedLength - 1
        let longArguments = baseArguments + [longArgument(length: longArgumentLength, seed: "/etc/systemd/system/")]
        let longPrompt = promptText(machine: longMachine, arguments: longArguments)
        guard longPrompt.count == 400 else {
            fail("longest case prompt is \(longPrompt.count), not 400")
        }
        let reasonWords = [
            "Restart", "the", "web", "server", "and", "reload", "the", "reverse", "proxy", "after",
            "the", "renewed", "certificate", "was", "installed", "then", "verify", "that", "the", "health",
            "endpoint", "answers", "and", "the", "workers", "reconnect", "cleanly", "without", "dropping", "requests",
            "while", "keeping", "existing", "sessions", "intact", "and", "reporting", "any", "failed", "reload", "promptly",
        ]
        var longReason = ""
        for word in reasonWords {
            let next = longReason.isEmpty ? word : longReason + " " + word
            if next.count > 300 {
                break
            }
            longReason = next
        }

        let oddReasonRaw = "Restart nginx\tnow \u{202E}txet \u{1F600} done"
        let oddReason = escapeReason(oddReasonRaw)

        let cases: [(String, PanelContent, Int)] = [
            ("normal", PanelContent(machine: "m1-perso", arguments: normalArguments, escapedReason: escapeReason(normalReason)), 120),
            ("longest", PanelContent(machine: longMachine, arguments: longArguments, escapedReason: escapeReason(longReason)), 120),
            ("escaped-reason", PanelContent(machine: "m1-perso", arguments: normalArguments, escapedReason: oddReason), 120),
        ]

        for (name, content, remaining) in cases {
            render(content, remainingSeconds: remaining, dark: false, to: output.appendingPathComponent("\(name)-light.png"))
            render(content, remainingSeconds: remaining, dark: true, to: output.appendingPathComponent("\(name)-dark.png"))
        }
    }
}

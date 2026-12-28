import AppKit
import Foundation

enum PanelPalette {
    private static func dynamic(light: NSColor, dark: NSColor) -> NSColor {
        NSColor(name: nil) { appearance in
            let match = appearance.bestMatch(from: [.aqua, .darkAqua])
            return match == .darkAqua ? dark : light
        }
    }

    static let background = dynamic(
        light: NSColor(srgbRed: 0.957, green: 0.957, blue: 0.965, alpha: 1),
        dark: NSColor(srgbRed: 0.106, green: 0.106, blue: 0.114, alpha: 1)
    )
    static let ink = dynamic(
        light: NSColor(srgbRed: 0.094, green: 0.094, blue: 0.106, alpha: 1),
        dark: NSColor(srgbRed: 0.949, green: 0.949, blue: 0.957, alpha: 1)
    )
    static let muted = dynamic(
        light: NSColor(srgbRed: 0.415, green: 0.415, blue: 0.451, alpha: 1),
        dark: NSColor(srgbRed: 0.612, green: 0.612, blue: 0.651, alpha: 1)
    )
    static let line = dynamic(
        light: NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.13),
        dark: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.13)
    )
    static let secondaryFill = dynamic(
        light: NSColor(srgbRed: 0.898, green: 0.898, blue: 0.914, alpha: 1),
        dark: NSColor(srgbRed: 0.173, green: 0.173, blue: 0.184, alpha: 1)
    )
    static let secondaryBorder = dynamic(
        light: NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.18),
        dark: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.18)
    )
}

private let buttonFont = NSFont.systemFont(ofSize: 13, weight: .medium)

private func textWidth(_ text: String, font: NSFont) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: font]).width)
}

private func measuredHeight(_ text: String, font: NSFont, width: CGFloat) -> CGFloat {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byWordWrapping
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: paragraph]
    let bounding = (text as NSString).boundingRect(
        with: NSSize(width: max(1, width - 4), height: .greatestFiniteMagnitude),
        options: [.usesLineFragmentOrigin, .usesFontLeading],
        attributes: attributes
    )
    return ceil(bounding.height) + 1
}

private func makeLabel(_ text: String, font: NSFont, color: NSColor, wrapping: Bool) -> NSTextField {
    let field = wrapping ? NSTextField(wrappingLabelWithString: text) : NSTextField(labelWithString: text)
    field.font = font
    field.textColor = color
    field.isEditable = false
    field.isSelectable = false
    field.isBordered = false
    field.drawsBackground = false
    field.cell?.wraps = wrapping
    field.cell?.isScrollable = false
    field.cell?.truncatesLastVisibleLine = false
    field.cell?.usesSingleLineMode = !wrapping
    field.lineBreakMode = wrapping ? .byWordWrapping : .byClipping
    field.maximumNumberOfLines = wrapping ? 0 : 1
    return field
}

final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}

final class HairlineView: NSView {
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        PanelPalette.line.setFill()
        bounds.fill()
    }
}

final class FlatButton: NSButton {
    enum Style {
        case primary
        case secondary
    }

    var style: Style

    init(title: String, style: Style) {
        self.style = style
        super.init(frame: .zero)
        self.title = title
        self.isBordered = false
        self.setButtonType(.momentaryPushIn)
        self.focusRingType = .none
        self.font = buttonFont
        self.setAccessibilityLabel(title)
    }

    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func highlight(_ flag: Bool) {
        super.highlight(flag)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 4, yRadius: 4)
        let pressed = cell?.isHighlighted ?? false
        let enabled = isEnabled
        switch style {
        case .primary:
            let fill = enabled ? PanelPalette.ink : PanelPalette.muted
            fill.withAlphaComponent(pressed ? 0.75 : 1.0).setFill()
            path.fill()
            drawTitle(color: PanelPalette.background.withAlphaComponent(enabled ? 1.0 : 0.85))
        case .secondary:
            PanelPalette.secondaryFill.withAlphaComponent(pressed ? 0.65 : 1.0).setFill()
            path.fill()
            PanelPalette.secondaryBorder.withAlphaComponent(enabled ? 1.0 : 0.4).setStroke()
            path.lineWidth = 1
            path.stroke()
            drawTitle(color: enabled ? PanelPalette.ink : PanelPalette.muted)
        }
    }

    private func drawTitle(color: NSColor) {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        let attributes: [NSAttributedString.Key: Any] = [
            .font: buttonFont,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
        ]
        let string = NSAttributedString(string: title, attributes: attributes)
        let height = ceil(string.boundingRect(
            with: NSSize(width: bounds.width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        ).height)
        let drawRect = NSRect(x: 0, y: (bounds.height - height) / 2.0, width: bounds.width, height: height)
        string.draw(with: drawRect, options: [.usesLineFragmentOrigin, .usesFontLeading])
    }
}

final class ApprovalPanelView: NSView {
    static let width: CGFloat = 460
    private static let inset: CGFloat = 18

    let content: PanelContent
    var onApprove: (() -> Void)?
    var onRefuse: (() -> Void)?

    private let countdownLabel: NSTextField
    private let approveButton: FlatButton
    private let refuseButton: FlatButton
    private(set) var preferredHeight: CGFloat = 0

    override var isFlipped: Bool { true }

    init(content: PanelContent, remainingSeconds: Int) {
        self.content = content
        self.countdownLabel = NSTextField(labelWithString: countdownText(remainingSeconds: remainingSeconds))
        self.approveButton = FlatButton(title: "Approve with Touch ID", style: .primary)
        self.refuseButton = FlatButton(title: "Refuse", style: .secondary)
        super.init(frame: NSRect(x: 0, y: 0, width: ApprovalPanelView.width, height: 100))
        build()
    }

    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func draw(_ dirtyRect: NSRect) {
        PanelPalette.background.setFill()
        bounds.fill()
    }

    override func cancelOperation(_ sender: Any?) {
        refusePressed()
    }

    func setRemaining(_ seconds: Int) {
        let text = countdownText(remainingSeconds: seconds)
        if countdownLabel.stringValue != text {
            countdownLabel.stringValue = text
            countdownLabel.setAccessibilityValue(text)
        }
    }

    func setApproveEnabled(_ enabled: Bool) {
        approveButton.isEnabled = enabled
        approveButton.needsDisplay = true
    }

    @objc private func approvePressed() {
        guard approveButton.isEnabled else { return }
        onApprove?()
    }

    @objc private func refusePressed() {
        onRefuse?()
    }

    private func addSeparator(y: CGFloat, width: CGFloat) {
        let line = HairlineView(frame: NSRect(x: ApprovalPanelView.inset, y: y, width: width, height: 1))
        addSubview(line)
    }

    private func makeScroll(width: CGFloat, visibleHeight: CGFloat, contentHeight: CGFloat, needsScroll: Bool) -> (NSScrollView, FlippedView) {
        let scroll = NSScrollView(frame: .zero)
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.hasHorizontalScroller = false
        scroll.hasVerticalScroller = needsScroll
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        scroll.verticalScrollElasticity = .none
        scroll.contentView.drawsBackground = false
        let document = FlippedView(frame: NSRect(x: 0, y: 0, width: width, height: contentHeight))
        scroll.documentView = document
        return (scroll, document)
    }

    private func build() {
        let width = ApprovalPanelView.width
        let inset = ApprovalPanelView.inset
        let innerWidth = width - 2 * inset
        var y: CGFloat = 14

        let titleFont = NSFont.systemFont(ofSize: 13, weight: .semibold)
        let titleText = "Run one command as administrator"
        let countdownWidth: CGFloat = 84
        let titleField = makeLabel(titleText, font: titleFont, color: PanelPalette.ink, wrapping: false)
        titleField.setAccessibilityLabel(titleText)
        let titleHeight = max(measuredHeight(titleText, font: titleFont, width: innerWidth - countdownWidth - 8), 17)
        titleField.frame = NSRect(x: inset, y: y, width: innerWidth - countdownWidth - 8, height: titleHeight)
        addSubview(titleField)

        countdownLabel.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .medium)
        countdownLabel.textColor = PanelPalette.muted
        countdownLabel.alignment = .right
        countdownLabel.lineBreakMode = .byClipping
        countdownLabel.cell?.usesSingleLineMode = true
        countdownLabel.setAccessibilityLabel("Time left")
        countdownLabel.setAccessibilityValue(countdownLabel.stringValue)
        countdownLabel.frame = NSRect(x: inset + innerWidth - countdownWidth, y: y, width: countdownWidth, height: titleHeight)
        addSubview(countdownLabel)
        y += titleHeight + 4

        let machineFont = NSFont.systemFont(ofSize: 24, weight: .semibold)
        let machineHeight = measuredHeight(content.machine, font: machineFont, width: innerWidth)
        let machineField = makeLabel(content.machine, font: machineFont, color: PanelPalette.ink, wrapping: true)
        machineField.setAccessibilityLabel("Machine: \(content.machine)")
        machineField.frame = NSRect(x: inset, y: y, width: innerWidth, height: machineHeight)
        addSubview(machineField)
        y += machineHeight + 12

        addSeparator(y: y, width: innerWidth)
        y += 1 + 12

        let argumentFont = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        let numberFont = NSFont.monospacedSystemFont(ofSize: 12, weight: .medium)
        let digits = String(content.arguments.count).count
        let numberColumn = max(24, textWidth(String(repeating: "9", count: digits), font: numberFont) + 10)
        let argumentWidth = innerWidth - numberColumn
        let lineHeight = ceil(argumentFont.ascender - argumentFont.descender + argumentFont.leading)
        let rowSpacing: CGFloat = 5
        var rowY: CGFloat = 0
        var rows: [(NSTextField, NSTextField, NSRect, NSRect)] = []
        for (index, argument) in content.arguments.enumerated() {
            let display = quoteArgument(argument)
            let height = max(lineHeight, measuredHeight(display, font: argumentFont, width: argumentWidth))
            let numberField = makeLabel("\(index + 1)", font: numberFont, color: PanelPalette.muted, wrapping: false)
            numberField.alignment = .right
            numberField.setAccessibilityElement(false)
            let argumentField = makeLabel(display, font: argumentFont, color: PanelPalette.ink, wrapping: true)
            argumentField.setAccessibilityLabel("Argument \(index + 1): \(display)")
            rows.append((
                numberField,
                argumentField,
                NSRect(x: 0, y: rowY, width: numberColumn - 8, height: lineHeight),
                NSRect(x: numberColumn, y: rowY, width: argumentWidth, height: height)
            ))
            rowY += height + rowSpacing
        }
        let totalArgumentsHeight = max(lineHeight, rowY - rowSpacing)
        let maxArgumentsHeight: CGFloat = 240
        let visibleArgumentsHeight = min(totalArgumentsHeight, maxArgumentsHeight)
        let (argumentsScroll, argumentsDocument) = makeScroll(
            width: innerWidth,
            visibleHeight: visibleArgumentsHeight,
            contentHeight: totalArgumentsHeight,
            needsScroll: totalArgumentsHeight > maxArgumentsHeight
        )
        for (numberField, argumentField, numberFrame, argumentFrame) in rows {
            numberField.frame = numberFrame
            argumentField.frame = argumentFrame
            argumentsDocument.addSubview(numberField)
            argumentsDocument.addSubview(argumentField)
        }
        argumentsScroll.frame = NSRect(x: inset, y: y, width: innerWidth, height: visibleArgumentsHeight)
        addSubview(argumentsScroll)
        y += visibleArgumentsHeight + 12

        addSeparator(y: y, width: innerWidth)
        y += 1 + 12

        let headingFont = NSFont.systemFont(ofSize: 12, weight: .semibold)
        let caveatFont = NSFont.systemFont(ofSize: 11, weight: .regular)
        let headingText = "The agent's reason:"
        let caveatText = "written by the agent, not verified"
        let headingWidth = textWidth(headingText, font: headingFont) + 2
        let caveatX = headingWidth + 6
        let caveatWidth = max(1, innerWidth - caveatX)
        let headingHeight = ceil(headingFont.ascender - headingFont.descender + headingFont.leading)
        let caveatHeight = measuredHeight(caveatText, font: caveatFont, width: caveatWidth)
        let headingRowHeight = max(headingHeight, caveatHeight)
        let headingField = makeLabel(headingText, font: headingFont, color: PanelPalette.ink, wrapping: false)
        headingField.frame = NSRect(x: inset, y: y, width: headingWidth, height: headingHeight)
        addSubview(headingField)
        let caveatField = makeLabel(caveatText, font: caveatFont, color: PanelPalette.muted, wrapping: true)
        caveatField.frame = NSRect(x: inset + caveatX, y: y, width: caveatWidth, height: caveatHeight)
        addSubview(caveatField)
        y += headingRowHeight + 5

        let reasonFont = NSFont.systemFont(ofSize: 13, weight: .regular)
        let reasonIsEmpty = content.escapedReason.isEmpty
        let reasonText = reasonIsEmpty ? "No reason given." : content.escapedReason
        let reasonHeight = measuredHeight(reasonText, font: reasonFont, width: innerWidth)
        let maxReasonHeight: CGFloat = 140
        let visibleReasonHeight = min(reasonHeight, maxReasonHeight)
        let reasonField = makeLabel(
            reasonText,
            font: reasonFont,
            color: reasonIsEmpty ? PanelPalette.muted : PanelPalette.ink,
            wrapping: true
        )
        reasonField.setAccessibilityLabel("The agent's reason, written by the agent, not verified: \(reasonText)")
        if reasonHeight > maxReasonHeight {
            let (reasonScroll, reasonDocument) = makeScroll(
                width: innerWidth,
                visibleHeight: visibleReasonHeight,
                contentHeight: reasonHeight,
                needsScroll: true
            )
            reasonField.frame = NSRect(x: 0, y: 0, width: innerWidth, height: reasonHeight)
            reasonDocument.addSubview(reasonField)
            reasonScroll.frame = NSRect(x: inset, y: y, width: innerWidth, height: visibleReasonHeight)
            addSubview(reasonScroll)
        } else {
            reasonField.frame = NSRect(x: inset, y: y, width: innerWidth, height: reasonHeight)
            addSubview(reasonField)
        }
        y += visibleReasonHeight + 12

        addSeparator(y: y, width: innerWidth)
        y += 1 + 10

        let noteFont = NSFont.systemFont(ofSize: 12, weight: .regular)
        let noteText = "The output goes back to the agent."
        let noteHeight = measuredHeight(noteText, font: noteFont, width: innerWidth)
        let noteField = makeLabel(noteText, font: noteFont, color: PanelPalette.muted, wrapping: true)
        noteField.frame = NSRect(x: inset, y: y, width: innerWidth, height: noteHeight)
        addSubview(noteField)
        y += noteHeight + 10

        let buttonHeight: CGFloat = 30
        let approveWidth = max(120, textWidth(approveButton.title, font: buttonFont) + 32)
        let refuseWidth = max(72, textWidth(refuseButton.title, font: buttonFont) + 32)
        let approveX = width - inset - approveWidth
        let refuseX = approveX - 8 - refuseWidth
        approveButton.frame = NSRect(x: approveX, y: y, width: approveWidth, height: buttonHeight)
        refuseButton.frame = NSRect(x: refuseX, y: y, width: refuseWidth, height: buttonHeight)
        approveButton.target = self
        approveButton.action = #selector(approvePressed)
        approveButton.keyEquivalent = ""
        approveButton.keyEquivalentModifierMask = []
        refuseButton.target = self
        refuseButton.action = #selector(refusePressed)
        refuseButton.keyEquivalent = "\u{1b}"
        refuseButton.keyEquivalentModifierMask = []
        addSubview(refuseButton)
        addSubview(approveButton)
        y += buttonHeight + 14

        preferredHeight = y
        frame = NSRect(x: 0, y: 0, width: width, height: y)
    }
}

final class PanelWindow: NSPanel {
    var onCancel: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onCancel?()
    }
}

final class ApprovalPanelController: NSObject, NSWindowDelegate {
    let view: ApprovalPanelView
    let deadline: Double

    var onApprove: (() -> Void)?
    var onRefuse: ((String) -> Void)?

    private var panel: PanelWindow?
    private var timer: Timer?
    private var screenLockObserver: NSObjectProtocol?
    private var finished = false
    private var approveStarted = false

    init(content: PanelContent) {
        let now = ProcessInfo.processInfo.systemUptime
        self.deadline = now + Double(approvedSeconds)
        self.view = ApprovalPanelView(content: content, remainingSeconds: approvedSeconds)
        super.init()
        self.view.onApprove = { [weak self] in self?.approvePressed() }
        self.view.onRefuse = { [weak self] in self?.refusePressed() }
    }

    deinit {
        timer?.invalidate()
        if let observer = screenLockObserver {
            DistributedNotificationCenter.default().removeObserver(observer)
        }
    }

    func show() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)

        let style: NSWindow.StyleMask = [.titled, .closable, .nonactivatingPanel, .fullSizeContentView]
        let panel = PanelWindow(
            contentRect: NSRect(x: 0, y: 0, width: view.frame.width, height: view.frame.height),
            styleMask: style,
            backing: .buffered,
            defer: false
        )
        panel.title = "Run one command as administrator"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.becomesKeyOnlyIfNeeded = false
        panel.isMovableByWindowBackground = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = true
        panel.backgroundColor = PanelPalette.background
        panel.tabbingMode = .disallowed
        panel.isRestorable = false
        panel.delegate = self
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            panel.standardWindowButton(button)?.isHidden = true
        }
        view.autoresizingMask = [.width, .height]
        panel.contentView = view
        panel.setFrame(NSRect(x: 0, y: 0, width: view.frame.width, height: view.frame.height), display: false)
        panel.onCancel = { [weak self] in self?.refusePressed() }
        self.panel = panel
        place(panel)

        panel.makeKeyAndOrderFront(nil)
        panel.orderFrontRegardless()

        screenLockObserver = DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("com.apple.screenIsLocked"),
            object: nil,
            queue: OperationQueue.main
        ) { [weak self] _ in
            self?.screenLocked()
        }

        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.tick()
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        app.run()
    }

    func closePanel() {
        finished = true
        stopTimer()
        if let observer = screenLockObserver {
            DistributedNotificationCenter.default().removeObserver(observer)
            screenLockObserver = nil
        }
        if let panel = panel {
            panel.delegate = nil
            panel.orderOut(nil)
            panel.close()
            self.panel = nil
        }
    }

    private func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func tick() {
        guard !finished else {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        if isExpired(deadline: deadline, now: now) {
            finishRefuse("The request timed out after 120 seconds. Nothing ran. Ask again for a new approval request.")
            return
        }
        view.setRemaining(countdownSeconds(deadline: deadline, now: now))
    }

    private func approvePressed() {
        guard !finished, !approveStarted else {
            return
        }
        approveStarted = true
        view.setApproveEnabled(false)
        onApprove?()
    }

    private func refusePressed() {
        finishRefuse("The request was refused on this Mac. Nothing was signed. Ask again for a new approval request.")
    }

    private func screenLocked() {
        finishRefuse("The screen locked while the request was open. Nothing was signed. Unlock the Mac and ask again.")
    }

    private func finishRefuse(_ message: String) {
        guard !finished else {
            return
        }
        finished = true
        stopTimer()
        onRefuse?(message)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        refusePressed()
        return false
    }

    private func place(_ panel: NSPanel) {
        guard let screen = NSScreen.main else {
            panel.center()
            return
        }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        let midX = visible.origin.x + visible.size.width / 2.0
        let midY = visible.origin.y + visible.size.height / 2.0
        let sheetHalfWidth: CGFloat = 170
        let gap: CGFloat = 22
        var x = midX - sheetHalfWidth - gap - size.width
        if x < visible.origin.x + 8 {
            x = visible.origin.x + 8
        }
        let y = max(visible.origin.y + 8, midY - size.height / 2.0)
        panel.setFrameOrigin(NSPoint(x: x, y: y))
    }
}

// typer — native text input and the clipboard-paste keystroke.
//
// A key event can carry an arbitrary unicode string instead of a keycode, so
// the transcript goes in directly: no copy, no paste, nothing of the user's
// clipboard disturbed. Needs Accessibility, the same grant the app already
// holds, and is loaded into the main process for the same reason the fn tap is.

import Cocoa

/// UTF-16 units per event. Long strings get truncated by the system, so the
/// text goes out in short runs.
private let chunkSize = 20

/// Between runs, so a receiving app that processes events lazily keeps up.
private let chunkPauseMicroseconds: UInt32 = 500

/// Between Command+V modifier/key transitions so WindowServer and target apps
/// (especially Chromium/Electron) never coalesce or reorder Command up/down
/// around the V keystroke.
private let pasteStepPauseMicroseconds: UInt32 = 8_000

@_cdecl("type_text")
public func type_text(_ utf8: UnsafePointer<CChar>?) {
    guard let utf8 else { return }
    let units = Array(String(cString: utf8).utf16)
    guard !units.isEmpty else { return }

    let source = CGEventSource(stateID: .hidSystemState)

    for start in stride(from: 0, to: units.count, by: chunkSize) {
        let chunk = Array(units[start ..< min(start + chunkSize, units.count)])
        post(chunk, source)
        if start + chunkSize < units.count { usleep(chunkPauseMicroseconds) }
    }
}

/// Paste using the app's Accessibility grant, like direct typing.
@_cdecl("paste_text")
public func paste_text() -> Int32 {
    guard let events = pasteEvents() else { return 0 }
    for (index, event) in events.enumerated() {
        event.post(tap: .cgSessionEventTap)
        if index + 1 < events.count { usleep(pasteStepPauseMicroseconds) }
    }
    return 1
}

/// Include modifier transitions and the device-specific left Command bit so
/// AppKit and Chromium both recognise the shortcut. Session events bypass the
/// app's own HID-level shortcut hook.
func pasteEvents() -> [CGEvent]? {
    guard let source = CGEventSource(stateID: .combinedSessionState) else { return nil }
    let commandKey: CGKeyCode = 55
    let vKey: CGKeyCode = 9
    // NX_DEVICELCMDKEYMASK, alongside the device-independent Command flag.
    let commandFlags = CGEventFlags(rawValue: CGEventFlags.maskCommand.rawValue | 0x000008)
    guard let commandDown = CGEvent(keyboardEventSource: source, virtualKey: commandKey, keyDown: true),
          let vDown = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: true),
          let vUp = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: false),
          let commandUp = CGEvent(keyboardEventSource: source, virtualKey: commandKey, keyDown: false)
    else { return nil }

    commandDown.type = .flagsChanged
    commandDown.flags = commandFlags
    vDown.flags = commandFlags
    vUp.flags = commandFlags
    commandUp.type = .flagsChanged
    commandUp.flags = []
    return [commandDown, vDown, vUp, commandUp]
}

private func post(_ units: [UniChar], _ source: CGEventSource?) {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
    else { return }

    // Cleared, or a modifier the user is still holding — fn from the shortcut
    // they just pressed, say — would alter what lands in the app.
    down.flags = []
    up.flags = []

    var chars = units
    down.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: &chars)
    up.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: &chars)
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
}

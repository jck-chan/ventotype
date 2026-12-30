// typer — native text input and the clipboard-paste keystroke.
//
// A key event can carry an arbitrary unicode string instead of a keycode, so
// the transcript goes in directly: no copy, no paste, nothing of the user's
// clipboard disturbed. Needs Accessibility, the same grant the app already
// holds, and is loaded into the main process for the same reason the fn tap is.

import Cocoa
import Carbon.HIToolbox

/// UTF-16 units per event. Long strings get truncated by the system, so the
/// text goes out in short runs.
private let chunkSize = 20

/// Between runs, so a receiving app that processes events lazily keeps up.
private let chunkPauseMicroseconds: UInt32 = 500

/// Per-step pauses (microseconds) between Command+V transitions:
///   1. Command down → V down (25 ms): lets WindowServer and the target app
///      register Command before the V keystroke arrives.
///   2. V down → V up (25 ms): realistic key hold duration.
///   3. V up → Command up (35 ms): keeps Command held for 60 ms after V down
///      (>3 frames at 60 Hz) so busy Chromium/Electron/AppKit apps never see
///      Command released before finishing V down handling.
let pasteStepPausesMicroseconds: [UInt32] = [25_000, 25_000, 35_000]

/// Modifiers that would turn Command+V into another shortcut (or cancel it)
/// if still held when pasting — e.g. from a shortcut just pressed to stop
/// recording. Caps Lock (`maskAlphaShift`) is intentionally excluded.
let interferingPasteModifiers: CGEventFlags = [
    .maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn
]

private let modifierClearPollMicroseconds: UInt32 = 10_000
private let modifierClearMaxPolls = 35 // up to 350 ms

/// Suppression window for local hardware keyboard events while our synthetic
/// Command+V sequence is in flight, short enough not to eat subsequent typing.
private let pasteLocalEventSuppressionInterval: CFTimeInterval = 0.05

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

/// Resolve the virtual keycode for `'v'` in the current ASCII-capable keyboard
/// layout (9 / `kVK_ANSI_V` on QWERTY). Must be called on the main thread when
/// querying TIS; falls back to `kVK_ANSI_V` off the main thread or on error.
@_cdecl("paste_v_keycode")
public func paste_v_keycode() -> UInt16 {
    let fallback = UInt16(kVK_ANSI_V)
    guard Thread.isMainThread,
          let inputSource = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
          let rawLayout = TISGetInputSourceProperty(inputSource, kTISPropertyUnicodeKeyLayoutData)
    else { return fallback }

    let layoutData = unsafeBitCast(rawLayout, to: CFData.self)
    guard let bytes = CFDataGetBytePtr(layoutData) else { return fallback }
    let layoutPtr = bytes.withMemoryRebound(to: UCKeyboardLayout.self, capacity: 1) { $0 }
    let keyboardType = UInt32(LMGetKbdType())
    let target = UniChar(UnicodeScalar("v").value)

    for keyCode in UInt16(0) ..< UInt16(128) {
        var deadKeyState: UInt32 = 0
        var chars = [UniChar](repeating: 0, count: 4)
        var length = 0
        let status = UCKeyTranslate(
            layoutPtr,
            keyCode,
            UInt16(kUCKeyActionDown),
            0,
            keyboardType,
            OptionBits(kUCKeyTranslateNoDeadKeysBit),
            &deadKeyState,
            chars.count,
            &length,
            &chars
        )
        if status == noErr, length == 1, chars[0] == target {
            return keyCode
        }
    }
    return fallback
}

/// Paste using the app's Accessibility grant, like direct typing. Safe to call
/// off the main thread (e.g. via koffi `.async`) once `keyCode` has been
/// resolved on the main thread with `paste_v_keycode()`.
@_cdecl("paste_text_key")
public func paste_text_key(_ keyCode: UInt16) -> Int32 {
    waitForModifiersToClear()
    guard let events = pasteEvents(virtualKey: CGKeyCode(keyCode)) else { return 0 }
    for (index, event) in events.enumerated() {
        event.timestamp = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
        event.post(tap: .cgSessionEventTap)
        if index < pasteStepPausesMicroseconds.count {
            usleep(pasteStepPausesMicroseconds[index])
        }
    }
    return 1
}

/// Convenience entry point that resolves the current `'v'` keycode and pastes.
@_cdecl("paste_text")
public func paste_text() -> Int32 {
    return paste_text_key(paste_v_keycode())
}

/// Wait briefly for any physically or synthetically held modifiers to release
/// so Command+V cannot be altered into Command+Shift/Option/Control/Fn+V.
private func waitForModifiersToClear() {
    for _ in 0 ..< modifierClearMaxPolls {
        let active = CGEventSource.flagsState(.combinedSessionState)
        if active.intersection(interferingPasteModifiers).isEmpty { return }
        usleep(modifierClearPollMicroseconds)
    }
}

/// Include modifier transitions and the device-specific left Command bit so
/// AppKit and Chromium both recognise the shortcut. Session events bypass the
/// app's own HID-level shortcut hook.
func pasteEvents(virtualKey vKey: CGKeyCode = CGKeyCode(kVK_ANSI_V)) -> [CGEvent]? {
    guard let source = CGEventSource(stateID: .combinedSessionState) else { return nil }
    // Keep stray physical keystrokes from interleaving mid-shortcut while
    // leaving mouse and system events untouched.
    source.setLocalEventsFilterDuringSuppressionState(
        [.permitLocalMouseEvents, .permitSystemDefinedEvents],
        state: .eventSuppressionStateSuppressionInterval
    )
    source.localEventsSuppressionInterval = pasteLocalEventSuppressionInterval

    let commandKey = CGKeyCode(kVK_Command)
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

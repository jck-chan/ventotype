import Cocoa

/// Inspect real Core Graphics events without posting keys or changing the
/// clipboard. Use only the macOS SDK so Xcode's test frameworks are not needed.
@main
enum NativeTyperTests {
    static func main() {
        do {
            guard let events = pasteEvents() else {
                throw failure("Could not create paste events")
            }
            try expect(events.count == 4 &&
                       events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [55, 9, 9, 55] &&
                       events.map { $0.type } == [.flagsChanged, .keyDown, .keyUp, .flagsChanged],
                       "Complete Command+V press and release sequence")

            let commandFlags = CGEventFlags.maskCommand.rawValue | 0x000008
            try expect(events.map { $0.flags.rawValue } == [commandFlags, commandFlags, commandFlags, 0],
                       "Device-specific Command flag is set, then released")

            try expect(events.allSatisfy {
                $0.getIntegerValueField(.eventSourceStateID) ==
                    Int64(CGEventSourceStateID.combinedSessionState.rawValue)
            }, "Paste uses login-session event state")

            try expect(pasteStepPausesMicroseconds.count == events.count - 1 &&
                       pasteStepPausesMicroseconds[0] >= 20_000 &&
                       pasteStepPausesMicroseconds[1] + pasteStepPausesMicroseconds[2] >= 50_000,
                       "Paste step pauses hold Command across multiple frames after V down")

            try expect(interferingPasteModifiers.contains(.maskShift) &&
                       interferingPasteModifiers.contains(.maskControl) &&
                       interferingPasteModifiers.contains(.maskAlternate) &&
                       interferingPasteModifiers.contains(.maskCommand) &&
                       interferingPasteModifiers.contains(.maskSecondaryFn) &&
                       !interferingPasteModifiers.contains(.maskAlphaShift),
                       "Interfering modifier set covers shortcut modifiers without blocking on Caps Lock")

            let resolvedV = paste_v_keycode()
            try expect(resolvedV < 128, "Resolved layout keycode for 'v' is a valid virtual keycode")

            guard let customEvents = pasteEvents(virtualKey: 47) else {
                throw failure("Could not create paste events for custom layout keycode")
            }
            try expect(customEvents.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [55, 47, 47, 55],
                       "Custom keyboard layout keycode is applied to V down and V up")
        } catch {
            fputs("Native paste regression failed: \(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }

    private static func expect(_ condition: Bool, _ message: String) throws {
        guard condition else { throw failure(message) }
        print("✔ \(message)")
    }

    private static func failure(_ message: String) -> NSError {
        NSError(domain: "VentoTypePasteTests", code: 1,
                userInfo: [NSLocalizedDescriptionKey: message])
    }
}

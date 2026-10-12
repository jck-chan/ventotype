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

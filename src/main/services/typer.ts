import { app, clipboard } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import koffi from 'koffi';
import { Settings } from '@shared/types';
import { applyTextReplacementPhase } from '@shared/text-replacements';

const execFileAsync = promisify(execFile);

/**
 * Enters the final transcript at the cursor using the selected mode, then
 * optionally copies it. Linux retains its clipboard-paste fallback.
 */
export class Typer {
  constructor(private readonly getSettings: () => Settings) {}

  async type(text: string, options: { applyReplacements?: boolean } = {}): Promise<void> {
    if (!text) return;
    const { typingMode, copyToClipboard, textReplacementSets } = this.getSettings();
    if (options.applyReplacements !== false) {
      text = applyTextReplacementPhase(text, textReplacementSets, false);
      text = applyTextReplacementPhase(text, textReplacementSets, true);
    }
    if (!text) return;

    if (typingMode === 'paste') {
      await pasteViaClipboard(text);
    } else {
      switch (process.platform) {
        case 'darwin':
          macInput().typeText(text);
          break;
        case 'win32':
          typeWindows(text);
          break;
        default:
          await pasteViaClipboard(text);
      }
    }
    if (copyToClipboard) clipboard.writeText(text);
  }
}

// ── macOS ────────────────────────────────────────────────────────────────────
// CGEventKeyboardSetUnicodeString, wrapped by native/typer.swift. Loaded in
// this process because posting events needs the app's own Accessibility grant.

interface MacPasteKeyFn {
  (keyCode: number): number;
  async?: (keyCode: number, callback: (err: Error | null, result: number) => void) => void;
}

interface MacInput {
  typeText: (text: string) => void;
  pasteVKeyCode: () => number;
  pasteTextKey: MacPasteKeyFn;
}

let macInputApi: MacInput | null = null;

function macInput(): MacInput {
  if (!macInputApi) {
    const path = app.isPackaged
      ? join(process.resourcesPath, 'typer.dylib')
      : join(app.getAppPath(), 'resources/typer.dylib');
    const library = koffi.load(path);
    macInputApi = {
      typeText: library.func('void type_text(const char *text)') as MacInput['typeText'],
      pasteVKeyCode: library.func('uint16 paste_v_keycode()') as MacInput['pasteVKeyCode'],
      pasteTextKey: library.func('int paste_text_key(uint16 keycode)') as MacPasteKeyFn
    };
  }
  return macInputApi;
}

async function pasteMac(): Promise<boolean> {
  const input = macInput();
  // Resolve the current layout's 'v' keycode on the main thread (TIS requires
  // it), then post the timed CGEvent sequence off the main thread via koffi's
  // async worker so Electron's Cocoa runloop stays responsive during the paste.
  const keyCode = input.pasteVKeyCode();
  if (typeof input.pasteTextKey.async === 'function') {
    const ok = await new Promise<number>((resolve, reject) => {
      input.pasteTextKey.async!(keyCode, (err, result) => {
        if (err) reject(err);
        else resolve(result);
      });
    });
    return Boolean(ok);
  }
  return Boolean(input.pasteTextKey(keyCode));
}

// ── Windows ──────────────────────────────────────────────────────────────────
// SendInput with KEYEVENTF_UNICODE: wScan carries the UTF-16 unit and wVk stays
// zero, so the character arrives whatever the keyboard layout is. Surrogate
// pairs work because both units go in the same call, in order.

const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const INPUT_KEYBOARD = 1;

type SendInput = (count: number, inputs: unknown[], size: number) => number;
type WindowsKey = { wVk: number; wScan: number; dwFlags: number };

let sendInput: SendInput | null = null;
let inputSize = 0;

function sendWindowsKeys(keys: WindowsKey[]): void {
  if (!sendInput) {
    const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
      wVk: 'uint16',
      wScan: 'uint16',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr'
    });
    // INPUT is a union whose largest member is the mouse one, so the tail
    // padding is what makes cbSize come out right.
    const INPUT = koffi.struct('INPUT', {
      type: 'uint32',
      ki: KEYBDINPUT,
      padding: koffi.array('uint8', 8)
    });
    inputSize = koffi.sizeof(INPUT);
    sendInput = koffi
      .load('user32.dll')
      .func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)') as unknown as SendInput;
  }

  const inputs = keys.map((key) => ({
    type: INPUT_KEYBOARD,
    ki: { ...key, time: 0, dwExtraInfo: 0 },
    padding: []
  }));
  if (sendInput!(inputs.length, inputs, inputSize) !== inputs.length) {
    throw new Error('Windows could not send all text input events.');
  }
}

function typeWindows(text: string): void {
  const keys: WindowsKey[] = [];
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    for (const flags of [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP]) {
      keys.push({ wVk: 0, wScan: unit, dwFlags: flags });
    }
  }

  sendWindowsKeys(keys);
}

function pasteWindows(): void {
  const VK_CONTROL = 0x11;
  const VK_V = 0x56;
  sendWindowsKeys([
    { wVk: VK_CONTROL, wScan: 0, dwFlags: 0 },
    { wVk: VK_V, wScan: 0, dwFlags: 0 },
    { wVk: VK_V, wScan: 0, dwFlags: KEYEVENTF_KEYUP },
    { wVk: VK_CONTROL, wScan: 0, dwFlags: KEYEVENTF_KEYUP }
  ]);
}

// ── Clipboard paste ──────────────────────────────────────────────────────────

// How long to wait for the OS to reflect our clipboard write before pasting.
const CLIPBOARD_WRITE_TIMEOUT_MS = 500;
// Give the OS pasteboard daemon a moment to propagate the write cross-process
// before firing Command+V / Control+V.
const CLIPBOARD_SETTLE_MS = 50;
// Let the focused app consume the paste before any optional clipboard copy.
const PASTE_SETTLE_MS = 150;

async function pasteViaClipboard(text: string): Promise<void> {
  clipboard.writeText(text);
  // Wait until the OS actually reflects our write before pasting, so the paste
  // can never fire against stale clipboard contents.
  await waitForClipboardText(text, CLIPBOARD_WRITE_TIMEOUT_MS);
  await delay(CLIPBOARD_SETTLE_MS);
  // Re-verify right before firing the shortcut in case a clipboard utility or
  // pasteboard race altered the contents during the settle window.
  if (clipboard.readText() !== text) {
    clipboard.writeText(text);
    await waitForClipboardText(text, CLIPBOARD_WRITE_TIMEOUT_MS);
    await delay(CLIPBOARD_SETTLE_MS);
  }

  try {
    switch (process.platform) {
      case 'darwin':
        if (!(await pasteMac())) {
          throw new Error('macOS could not create the paste input events.');
        }
        break;
      case 'win32':
        pasteWindows();
        break;
      default:
        await execFileAsync('xdotool', ['key', '--clearmodifiers', 'ctrl+v']);
    }
    await delay(PASTE_SETTLE_MS);
  } catch (err) {
    throw new Error(
      `Clipboard paste failed on ${process.platform}: ${(err as Error).message}`
    );
  }
}

/** Wait for the clipboard write, failing rather than pasting stale text. */
async function waitForClipboardText(text: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (clipboard.readText() !== text) {
    if (Date.now() - start >= timeoutMs) {
      throw new Error('Clipboard did not update before pasting.');
    }
    await delay(10);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

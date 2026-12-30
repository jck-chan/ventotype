# VentoType

Electron + TypeScript dictation app (macOS-first). Lives in the menu bar — no dock icon. Uses a global shortcut to start/stop recording, sends audio to a Whisper-compatible API, then types the result into the focused app.

## Stack

- **Electron** with `electron-vite` (builds to `out/`)
- **TypeScript** throughout — `src/main`, `src/preload`, `src/renderer`, `src/shared`
- **No UI framework** — vanilla TS/CSS for both overlay and settings windows

## Architecture

```
src/main/
  index.ts                  — app entry, wires everything together
  ipc.ts                    — IPC handler registration
  windows/
    overlay-window.ts       — floating cursor-following dictation icon (52×52, transparent)
    settings-window.ts      — settings panel
  services/
    dictation-controller.ts — state machine: idle → recording → transcribing → typing → idle
    shortcuts.ts            — global shortcut registration/unregistration
    transcriber.ts          — sends the audio to the active profile's endpoint
    typer.ts                — types transcribed text into focused app
    settings-store.ts       — persists settings (electron-store)
    menu-bar-tray.ts        — tray icon + context menu (Settings / Quit)
  user-data/
    migrations/             — versioned, sequential on-disk schema migrations.
                              001 is a permanent no-op: USER_DATA_VERSION was set
                              to 1, and manifests started being written at that
                              version, before any real migration existed — so
                              every migration lands at version ≥ 2, never 1.
    runner.ts               — brings userData up to USER_DATA_VERSION on launch
    infer-version.ts        — version of on-disk data with no manifest yet

src/preload/                — contextBridge exposures for overlay and settings
src/renderer/
  overlay/                  — animated mic icon shown while recording
  settings/                 — settings UI, incl. the Playground tab (playground.ts)
  shared/                   — browser-only helpers shared by overlay + settings
                              (recording.ts: microphone capture and format encoding)
src/shared/
  types.ts                  — Settings, DictationState, DEFAULT_SETTINGS
  ipc-channels.ts           — typed IPC channel names
```



## Modes, Models & Providers

Dictation uses a three-level structure persisted in `data/modes.json`, `data/models.json`, and `data/providers.json` (Migration 006 splits legacy `profiles.json` into `models.json` + `modes.json`, and Migration 007 extracts `(baseURL, apiKey)` pairs into `providers.json` with `providerId` references):

- **Providers** (`providers.json`) store reusable `baseURL` + `apiKey` credentials shared across models (edited in the separate **Providers** island on the right side of the Models tab).
- **Models** (`models.json`) are stored in two top-level arrays:
  - **`transcriptionModels`** — references a `providerId` and sends audio to an endpoint (`openai-transcribe`, `openai-chat`, `vercel-transcribe`, or `vercel-chat`) with Model ID, optional language, prompt, and ordered regex replacements.
  - **`cleanupModels`** — references a `providerId` and sends the transcribed text to a chat or tool-calling endpoint (`openai-chat`, `openai-tool`, `vercel-chat`, or `vercel-tool`) with Model ID, optional reasoning effort (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, or omitted when default), prompt (defaults to `DEFAULT_CLEANUP_PROMPT` for chat endpoints or `DEFAULT_CLEANUP_TOOL_PROMPT` for tool-calling endpoints), and ordered regex replacements (pre-populated with `^[\s\S]*?<type>` → `""` and `</type>[\s\S]*$` → `""`). Tool-calling endpoints (`openai-tool`, `vercel-tool`) provide a `type_text` tool (`{ text: string }`) and extract the cleaned result directly from its tool call arguments.
- **Modes** (`modes.json`) pair a required **Transcription model** with an optional **AI text cleanup model**, and determine what active dictation and Playground run.

Each model's `type` decides how the request is sent; the base URL chooses the provider.

| Type | Endpoint | Request | Notes |
| --- | --- | --- | --- |
| `openai-transcribe` | `/audio/transcriptions` | multipart form-data | OpenAI, OpenRouter, OASR, and other compatible servers |
| `openai-chat` | `/chat/completions` | JSON, base64 `input_audio` content part | Multimodal chat models / text cleanup |
| `openai-tool` | `/chat/completions` | JSON with `type_text` tool & forced `tool_choice` | AI text cleanup via OpenAI tool calling |
| `vercel-transcribe` | `/v4/ai/transcription-model` | Vercel AI SDK | Whisper and other Vercel transcription models |
| `vercel-chat` | `/v4/ai/language-model` | Vercel AI SDK | Chat-completion-style connection; dictation sends audio with its user message |
| `vercel-tool` | `/v4/ai/language-model` | Vercel AI SDK `generateText` with `type_text` tool | AI text cleanup via Vercel AI SDK tool calling |

The Vercel types use `https://ai-gateway.vercel.sh/v4/ai` as their base URL and a Vercel AI Gateway key. Vercel's OpenAI-compatible `/v1` surface does not support the audio requests used here. The app uses `ai` and `@ai-sdk/gateway` for these profiles; the existing OpenAI-compatible types keep their current transport. Model refresh reads the public `/v1/models` catalog without sending the profile key and filters Vercel's `type` field to transcription or language models. Select a language model that accepts audio for dictation through the chat-completions-style connection.

OpenRouter supports [OpenAI-compatible multipart transcription requests](https://openrouter.ai/docs/guides/overview/multimodal/stt), so it uses the shared `openai-transcribe` type. Migration 003 changes saved `openrouter-transcribe` profiles to that type while preserving each profile's URL, key, model, and other fields. Changing a connection type does not change the base URL or model fields; the user selects suggestions from their dropdowns.

Model refresh uses OpenRouter's `GET /models?output_modalities=transcription` for its base URL. OpenAI's `GET /models` has no capability filter, so the app keeps the documented file-transcription model family from that response. Other compatible servers keep their full model lists because their model IDs and capability metadata vary.

Connection profiles use UUIDs as their IDs. Migration 004 replaces legacy IDs in
`profiles.json` and updates `activeProfileId` to keep the selected profile.

`openai-chat` exists for models that transcribe well but ship no transcription route —
Gemini being the motivating case. The request is two messages: a system message holding the
transcription rules, then a user turn whose content parts are a short instruction and the
base64 audio. The transcript comes back as `choices[0].message.content`. The rules are the
profile's **Prompt** field (`DEFAULT_TRANSCRIPTION_PROMPT` when empty), and since chat has
no `language` parameter, the profile's language is appended to them instead.

The user turn is the profile's **Execution message** field (`DEFAULT_CHAT_EXECUTION_MESSAGE`, "Please
output the result.", when empty). It exists because a system prompt reads as background
rules to most models — plenty won't carry out a task stated only there — so the cue to
produce the transcript now has to arrive in the human turn. See `transcriptionPrompt()` and
`chatExecutionMessage()` in `transcriber.ts`. The field is hidden for the transcription type,
which have no chat turn to put it in.

Chat models tend to frame their answer ("Sure, here's the transcript:", a code fence), so the built-in chat transcription prompt asks for `<t>...</t>` tags (unwrapped via `^[\s\S]*?<t>` → `""` and `</t>[\s\S]*$` → `""`) and the built-in text cleanup prompt asks for `<type> </type>` tags (unwrapped via `^[\s\S]*?<type>` → `""` and `</type>[\s\S]*$` → `""`). Each model's regex replacements run right after it responds — before passing text from transcription to cleanup, and before app-wide text replacements in `Typer`. Both dictation and Playground see the post-regex output, while Playground's Raw JSON still shows the untouched reply (and both `{ transcription, cleanup }` payloads when cleanup is enabled).

The Prompt field carries a copy button on its label row (`copyPrompt` in `profiles.ts`),
which copies `effectivePrompt()` — the typed text, or the built-in prompt a chat profile
would fall back to. It's disabled on the transcription type while the field is empty,
since those send nothing at all then.

The Prompt field only appears on chat completion endpoints (`openai-chat` and `vercel-chat`, plus all cleanup models). All model types provide an optional **Custom arguments** JSON object editor (`customArgs`) with endpoint-specific placeholders: its top-level keys are spread directly into the JSON request body (`openai-chat`) or AI SDK options (`vercel-transcribe`, `vercel-chat`), or appended as multipart `FormData` fields (`openai-transcribe`, with array values sent as repeated fields).

Settings → Behaviour offers MP3 (the default), WebM, or WAV for every profile type.
MP3 and WAV capture raw microphone PCM with AudioWorklet, then resample to 16 kHz
mono and encode directly. WebM uses MediaRecorder on the microphone stream. No
format is made from another compressed format. MP3 targets 64 kbps; WebM recordings
in dictation and Playground target 32 kbps. Actual encoded rates may vary. The
`RecordOptions` passed with `dictation:start` carries the selected format.

## Playground tab

A Settings tab for testing a profile's request/response directly, without going through
the global-shortcut dictation flow. Source: `src/renderer/settings/playground.ts`.

- **Audio source** — record in-app (MediaRecorder, same mic-capture path as the overlay)
  or drop/browse an existing audio file.
- **Profile picker** — a plain `<select>` over the saved profile list (not the in-progress
  edits on the Profiles tab — press Command+S on macOS or Control+S elsewhere first to test unsaved changes).
- **Send** — `Transcriber.transcribe()` (`src/main/services/transcriber.ts`) runs
  the request against the chosen profile and returns `TranscribeResult` with
  `text`, `ok`, `status`, and `raw`. Playground keeps non-2xx replies for inspection;
  background dictation requests strict errors and uses the returned `text`.
- **Raw JSON** — the response body, pretty-printed in a dialog, with a Copy button.
- IPC: `playground:transcribe` (`IPC.Playground.Transcribe`), handled in `src/main/ipc.ts`
  by looking up the chosen profile from `SettingsStore` and delegating to the transcriber.

## Key behaviours

### Text replacements

The Text replacements tab lists named rule sets in `data/text-replacements/` under
Electron's userData folder. Each JSON file contains a UUID `id` and a
`replacements` array. A fresh install starts with no rule sets. The + New
button adds `untitled.json`, `untitled 1.json`, and so on, each with an identity
`Hello world!` → `Hello world!` rule.
Migration 005 moves nonempty existing rules from `settings.json` into an
untitled file and removes the old property. Files dropped into the folder without a UUID get one
when discovered. The tab shows filenames, supports creating sets,
dragging them into order, and toggling each set. The folder button opens the
files for direct JSON editing. Import and export dialogs are no longer used.

`data/text-replacements-metadata.json` stores the UUID order and each set's enabled state. Newly discovered files go at the end, enabled.
Each individual replacement rule may set an optional `afterCleanup` boolean (default `false`): rules with `afterCleanup: false` (or omitted) run in order right after transcription (before AI text cleanup); rules with `afterCleanup: true` run in order after AI text cleanup (before typing/copying). The output of one set is
input to the next. The app loads rule sets at startup, then rescans only when
the Text replacements tab opens and every 1.5 seconds while it stays open.
Newly loaded changes show a brief toast. Dictation and Playground use the
cached rules. Missing-file UUIDs are pruned from
metadata during the scan. Malformed rule set files are left untouched, skipped,
and shown as errors in Settings so one bad file cannot stop the app from loading.
Metadata for a malformed file with a known UUID is retained for when that file
is repaired.

Individual rules contain `original` and `replacement` text, with optional
`isRegex: true` for a JavaScript regular expression; their UUIDs are not needed.
Older rules with Spokenly fields are accepted. Regex rules replace every match
with the `g` flag and support replacement tokens such as `$1`. Invalid patterns
are reported as rule set errors. All sets run after transcription.

Plain matching ignores case, treats comma-separated source text as variants, and
prefers longer phrases. Latin text respects word boundaries; Han characters
can be replaced inside continuous Chinese text. Adjacent plain rules run together
in one pass, so their output is not processed by another plain rule in that
group. Regex rules run in list order between those groups. Order and enabled states
write through immediately; new set names are chosen from the files on disk.

Each connection profile also has its own ordered regex replacement list in
`profiles.json`. A rule has a JavaScript regular expression pattern and replacement
text; an empty replacement removes matches, and capture groups such as `$1` work.
All matches are replaced with the `g` flag, after the app-wide plain replacements
and before typing or copying. Profile rules are validated on save. Duplicating a
profile copies its rules; switching profiles changes only the active profile ID.

- **Single instance** — second launch focuses the settings window
- **Dock hidden** — `app.dock?.hide()` on macOS; app lives entirely in tray
- **Recording overlay window** — `alwaysOnTop: 'floating'`, `visibleOnAllWorkspaces: true` so the mic indicator follows the cursor across macOS Spaces; `setIgnoreMouseEvents(true)` so it never steals focus
- **State machine** — `DictationController` emits `stateChanged`, `requestRecord`, `requestStopRecord`, `requestCancelRecord`
- **fn shortcuts** — `globalShortcut` can't express them: macOS hot-keys are Carbon `RegisterEventHotKey`, which has no fn modifier. `native/fn-hook.swift` (built to `resources/fn-hook.dylib` by `scripts/build-fn-hook.mjs`, shipped via `extraResources`) watches fn through a `CGEventTap` and queues each accelerator it sees. `FnHook` loads it with koffi and drains that queue on a 25 ms timer — **in this process, not a spawned helper**: a tap needs Accessibility, macOS grants that per program, and a child process is a different program to TCC, so a helper binary is denied even though the app itself is trusted. The tap runs on its own thread inside the library, and events are polled rather than pushed because calling into Node from a foreign thread isn't safe; `ShortcutManager` routes bindings matching `isFnShortcut()` there instead of to Electron, and they also reach the Settings window over `IPC.Shortcuts.FnPressed` — the only way a shortcut field can capture a key the renderer never receives. The bound accelerators are passed to the helper as argv (`ShortcutManager.fnAccelerators()`), and changing them respawns it. The tap is an active one at the HID level (`kCGHIDEventTap`, head-insert, `kCGEventTapOptionDefault`, keyDown/keyUp/flagsChanged, plus `NX_SYSDEFINED` so media keys count). fn itself is tracked by the `maskSecondaryFn` flag, not by keycode. A solo fn tap emits four events: the flag going on and off (keycode 63), then a key press of **keycode 179**, the Globe key — which is the one "Press 🌐 to:" acts on, and which never appears when fn was held with something else. So a bound `Fn` swallows keycode 179 and nothing else: the flag keeps flowing, fn stays a working modifier for fn+arrows and the rest, and the input source stops switching. A bound `Fn+key` swallows that key instead, so its character isn't typed. Anything pressed while fn is held cancels the plain-Fn tap, media keys included: on a keyboard set to standard function keys fn+F11 is volume-down, and it arrives as a system-defined event rather than a `keyDown`, so the tap has to watch for those too or the fn release reads as a solo tap
- **No extra permission** — the tap is an active one (it swallows bound keys), and active taps run on Accessibility, which the app already holds in order to type. A *listen-only* tap would instead need Input Monitoring, and would be created happily while denied and then never fire; an active one simply fails at `tapCreate`, so the helper needs no permission probing of its own
- **Typing modes** — Settings → Behaviour stores `typingMode` in `settings.json`: `paste` (Clipboard paste, first in the selector) or `typing` (Typing, the default for new and existing settings). Direct typing posts Unicode key events. macOS uses `CGEventKeyboardSetUnicodeString` via `native/typer.swift`, loaded with koffi, in runs of 20 UTF-16 units because the system truncates longer ones; flags are cleared so held shortcut modifiers cannot alter the text. Windows uses `SendInput` with `KEYEVENTF_UNICODE` through koffi. Clipboard paste writes the final transcript, waits for the clipboard to reflect the write, and posts Command+V on macOS through the same native library or Control+V on Windows through `SendInput`. The macOS shortcut uses the combined login-session source and session event tap, resolves the current ASCII-capable keyboard layout's V keycode on the main thread, and posts Command down, V down/up, and Command up off the main thread via koffi async with monotonic timestamps, local keyboard event suppression, a modifier-release wait, and multi-frame step spacing (plus the device-specific left Command flag required for shortcut recognition in apps such as ChatGPT). Failed native event creation reports an error. `npm test` also inspects these native Core Graphics events on macOS without posting keystrokes. Linux retains its `xdotool` clipboard-paste fallback in either mode. Paste replaces the clipboard contents and waits briefly for the receiving app to consume them. After either mode completes, `copyToClipboard` (off by default) performs one unconditional optional copy, even if paste already wrote the text. Text replacements run before both entry and copying. Direct typing with copying off leaves the clipboard untouched.
- **Cancel** — `cancelShortcut` discards the recording without transcribing, and while the state is `transcribing` it aborts the request in flight (an `AbortController` per call in `handleAudio`, its signal passed down to `fetch`). An aborted request is not a failure: the catch returns quietly, so nothing lands in `lastError`. Typing isn't cancellable — the paste is already going into the focused app. **Esc also cancels, without being bound** — but only while a take is in flight. It can't be an ordinary binding: a registered accelerator is swallowed before any app sees it, so a permanent Esc would cost every dialog, vim buffer and fullscreen video its dismiss key in exchange for a shortcut that does nothing outside `recording`/`transcribing`. Instead `index.ts` calls `ShortcutManager.setDictationActive()` off `stateChanged`, and `syncEscape()` registers Esc on the way into those two states and releases it on the way out. It's tracked separately from `registered` so `apply()` — which tears every binding down and rebuilds it — can't drop it mid-take, and it's held off while Settings is capturing, since the shortcut field needs Esc to back out. The same reason is why Esc can't be typed into a shortcut field, so `bind()` ignores a saved `Escape` binding as redundant
- **Quit guard** — overlay has `closable: false`; must call `overlayWindow.destroy()` before `app.quit()`
- **Unsaved profile guard** — the settings renderer sends the profile's dirty state to `SettingsWindow`. Closing the window or quitting while edits remain shows a native Keep Editing / Discard Changes warning; cancelling quit leaves the recording overlay intact. Switching profiles shows the same choice when the current form has unsaved edits; choosing Discard Changes restores the saved form before switching. App settings and text replacement sets write through as they change. The current model or provider is marked `(Unsaved)` until saved with Command+S or Control+S.
- **Profile picker** — a custom listbox, not a `<select>`, so each row can carry a drag handle plus its own duplicate/rename/delete buttons (`rowAction()` in `profiles.ts`), which act on the row you point at rather than the active profile. Duplicating copies the connection fields, gives the new profile a UUID and the next available numbered name (`Original name (1)`), then selects it. Adding, duplicating, renaming, deleting, and dragging profiles persist immediately. The active form's connection fields and regex rules remain in the window until Command+S or Control+S; changing the selected profile first prompts to discard unsaved edits. `SettingsStore.updateProfileStructure()` merges list changes with saved profile fields before the atomic `profiles.json` write. The active row is marked by its accent tint alone, so row hover uses a neutral background



## Dev

```bash
npm run dev       # electron-vite dev server
npm run dist:mac  # macos build
npm run dist:win  # windows build
npm run preview   # run built app
```



## Resources

- `resources/icon.png` — dock/app icon
- `resources/icon-tray.png` — menu bar tray icon (~22×22 on macOS)

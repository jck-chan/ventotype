/** How a transcription or text-cleanup request is encoded for a given provider. */
export type TranscribeEndpointType = 'openai-transcribe' | 'openai-chat' | 'vercel-transcribe' | 'vercel-chat';
export type TextEndpointType = 'openai-chat' | 'openai-tool' | 'vercel-chat' | 'vercel-tool';
export type EndpointType = TranscribeEndpointType | TextEndpointType;

export type ModelKind = 'transcribe' | 'text';

/** Optional reasoning effort level for AI text cleanup models (`''` omits the parameter). */
export type ReasoningEffort = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ModelRegexReplacement {
  pattern: string;
  replacement: string;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/** A reusable API connection (base URL + API key) shared across models. */
export interface ProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
}

/** A saved audio transcription model configuration. */
export interface TranscriptionModel {
  id: string;
  name: string;
  type: TranscribeEndpointType;
  providerId: string;
  model: string;
  language: string;
  /** Chat types only: instruction sent with the audio in the user message (empty falls back to `DEFAULT_TRANSCRIPTION_PROMPT`). */
  prompt?: string;
  /** Optional JSON object merged into the request body / SDK options (or multipart FormData fields). */
  customArgs?: JsonObject;
  /** Applied in order to this model's output right after it returns. */
  regexReplacements?: ModelRegexReplacement[];
}

/** A saved AI text cleanup model configuration. */
export interface CleanupModel {
  id: string;
  name: string;
  type: TextEndpointType;
  providerId: string;
  model: string;
  /** Optional reasoning effort sent to the model; empty omits the parameter. */
  reasoningEffort?: ReasoningEffort;
  /** Instruction sent with the transcribed text in the user message (empty falls back to `DEFAULT_CLEANUP_PROMPT`). */
  prompt?: string;
  /** Optional JSON object merged into the request body / SDK options. */
  customArgs?: JsonObject;
  /** Applied in order to this model's output right after it returns. */
  regexReplacements?: ModelRegexReplacement[];
}

/** A selectable dictation mode pairing a transcription model with an optional AI text cleanup model. */
export interface ModeConfig {
  id: string;
  name: string;
  transcriptionModelId: string;
  cleanupModelId?: string | null;
}

export interface AppSettings {
  toggleShortcut: string;
  cancelShortcut: string;
  audioFormat: 'mp3' | 'wav' | 'webm';
  useBuiltInMicOnly: boolean;
  warmUpOnRecord: boolean;
  /** Clipboard paste or direct synthetic key events. */
  typingMode: 'paste' | 'typing';
  /** Copy the final transcript after text entry, regardless of typing mode. */
  copyToClipboard: boolean;
  /** Auto-delete dictation history after N hours, 0 to disable saving, or null to keep forever. */
  historyRetentionHours: number | null;
}

export interface TextReplacement {
  original: string;
  replacement: string;
  isRegex?: boolean;
  /** When true, runs after AI text cleanup; when false/omitted, runs after transcription (before cleanup). */
  afterCleanup?: boolean;
}

export interface TextReplacementSet {
  id: string;
  filename: string;
  enabled: boolean;
  replacements: TextReplacement[];
}

export interface TextReplacementSetError {
  filename: string;
  message: string;
}

export interface ProvidersData {
  providers: ProviderConfig[];
}

export interface ModelsData {
  transcriptionModels: TranscriptionModel[];
  cleanupModels: CleanupModel[];
}

export interface ModesData {
  modes: ModeConfig[];
  activeModeId: string;
}

/** In-memory / IPC view combining app settings, providers, models, and modes. */
export interface Settings extends AppSettings, ProvidersData, ModelsData, ModesData {
  textReplacementSets: TextReplacementSet[];
  textReplacementSetErrors: TextReplacementSetError[];
  /** Guards Settings saves against overwriting rule files edited outside the app. */
  textReplacementSetsRevision: string;
}

/** Default regex replacements that strip everything before `<t>` and from `</t>` onward. */
export const DEFAULT_TAG_REGEX_REPLACEMENTS: ModelRegexReplacement[] = [
  { pattern: '^[\\s\\S]*?<t>', replacement: '' },
  { pattern: '</t>[\\s\\S]*$', replacement: '' }
];

/** Default regex replacements for text cleanup models that strip everything before `<type>` and from `</type>` onward. */
export const DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS: ModelRegexReplacement[] = [
  { pattern: '^[\\s\\S]*?<type>', replacement: '' },
  { pattern: '</type>[\\s\\S]*$', replacement: '' }
];

export const DEFAULT_PROVIDER: ProviderConfig = {
  id: globalThis.crypto.randomUUID(),
  name: 'Default provider',
  baseURL: '',
  apiKey: ''
};

export const DEFAULT_TRANSCRIBE_MODEL: TranscriptionModel = {
  id: globalThis.crypto.randomUUID(),
  name: 'Whisper',
  type: 'openai-transcribe',
  providerId: DEFAULT_PROVIDER.id,
  model: 'whisper-1',
  language: '',
  regexReplacements: []
};

export const DEFAULT_CLEANUP_MODEL: CleanupModel = {
  id: globalThis.crypto.randomUUID(),
  name: 'Text cleanup',
  type: 'openai-chat',
  providerId: DEFAULT_PROVIDER.id,
  model: '',
  reasoningEffort: '',
  prompt: '',
  regexReplacements: DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS.map((rule) => ({ ...rule }))
};

export const DEFAULT_MODE: ModeConfig = {
  id: globalThis.crypto.randomUUID(),
  name: 'main',
  transcriptionModelId: DEFAULT_TRANSCRIBE_MODEL.id,
  cleanupModelId: null
};

const BASE_SETTINGS: Settings = {
  providers: [{ ...DEFAULT_PROVIDER }],
  transcriptionModels: [{ ...DEFAULT_TRANSCRIBE_MODEL, regexReplacements: [] }],
  cleanupModels: [],
  modes: [{ ...DEFAULT_MODE }],
  activeModeId: DEFAULT_MODE.id,
  toggleShortcut: 'Control+H',
  cancelShortcut: 'Control+Shift+H',
  audioFormat: 'mp3',
  useBuiltInMicOnly: true,
  warmUpOnRecord: false,
  typingMode: 'typing',
  copyToClipboard: false,
  historyRetentionHours: 8,
  textReplacementSets: [],
  textReplacementSetErrors: [],
  textReplacementSetsRevision: '',
};

// Keyed by `process.platform` values. Pure data — no `process` access here so this
// module stays safe to import from the renderer (no Node globals in the isolated world).
const PLATFORM_OVERRIDES: Record<string, Partial<Settings>> = {
  // fn+F5 is the macOS dictation convention. No cancel binding: Esc already
  // cancels a take in flight, so spending a second shortcut on it buys nothing.
  darwin: { toggleShortcut: 'F5', cancelShortcut: '' },
  win32: { toggleShortcut: 'F9', cancelShortcut: 'Shift+F9' },
  linux: { toggleShortcut: 'F9', cancelShortcut: 'Shift+F9' },
};

/** Builds platform-appropriate defaults. Call from the main process with `process.platform`. */
export function defaultSettingsFor(platform: string): Settings {
  return { ...BASE_SETTINGS, ...(PLATFORM_OVERRIDES[platform] ?? {}) };
}

/** Platform-agnostic defaults — safe to import in the renderer. */
export const DEFAULT_SETTINGS: Settings = { ...BASE_SETTINGS };

/** Model ID fallbacks for models that leave the Model ID field empty. */
export const DEFAULT_MODELS: Record<EndpointType, string> = {
  'openai-transcribe':     'whisper-1',
  // No default model — any multimodal / chat model will do, so leave the pick to the user.
  'openai-chat':           '',
  'openai-tool':           '',
  'vercel-transcribe':     'openai/whisper-1',
  'vercel-chat':           '',
  'vercel-tool':           ''
};

/** Used by chat-based transcription models that leave the prompt field empty. */
export const DEFAULT_TRANSCRIPTION_PROMPT =
`## Task
Please accurately transcribe the audio and output the transcript wrapped in <t>...</t> tags (can be empty).
For unsure part(s), wrap them with < and > tag.
Please perform the task according to the following settings.

## Settings
languages: Any
punctuations: true
clean-up: true
correct-grammar: true
user context: Hong Kong, CS, PolyU, Diving, Piano
user dictionary: `;

/** Used by text cleanup models that leave the prompt field empty. */
export const DEFAULT_CLEANUP_PROMPT =
`Clean up the text and remove hesitations.
Optionally reformat (line breaks, listing, context-specific format). But avoid m-dash.

Language varieties:
* (None)

Must preserve the original language mixing & meaning carefully.
Wrap the result in a pair of <type> </type> tags.`;

/** Used by tool-calling text cleanup models that leave the prompt field empty. */
export const DEFAULT_CLEANUP_TOOL_PROMPT =
`Clean up the text and remove hesitations.
Optionally reformat (line breaks, listing, context-specific format). But avoid m-dash.

Language varieties:
* (None)

Must preserve the original language mixing & meaning carefully.
Call the type_text tool with the final cleaned text.`;

export interface RecordOptions {
  audioFormat: AppSettings['audioFormat'];
  useBuiltInMicOnly: boolean;
}

/** Returns the active mode, or null if no active mode exists. */
export function activeMode(s: Settings): ModeConfig | null {
  return s.modes.find((m) => m.id === s.activeModeId) ?? null;
}

/** Resolves a mode's transcription model, or null if unassigned/deleted. */
export function resolveTranscriptionModel(s: Settings, mode: ModeConfig | null): TranscriptionModel | null {
  if (!mode?.transcriptionModelId) return null;
  return s.transcriptionModels.find((m) => m.id === mode.transcriptionModelId) ?? null;
}

/** Resolves a mode's optional AI text cleanup model, or null if none is configured. */
export function resolveCleanupModel(s: Settings, mode: ModeConfig | null): CleanupModel | null {
  if (!mode?.cleanupModelId) return null;
  return s.cleanupModels.find((m) => m.id === mode.cleanupModelId) ?? null;
}

/** Resolves a model's provider, or null if unassigned/deleted. */
export function resolveProvider(
  s: Settings,
  model: { providerId: string } | null
): ProviderConfig | null {
  if (!model?.providerId) return null;
  return s.providers.find((p) => p.id === model.providerId) ?? null;
}

export type DictationState = 'idle' | 'recording' | 'transcribing' | 'typing' | 'error';

export interface OverlayStatePayload {
  state: DictationState;
  message?: string;
}

/**
 * The most recent dictation failure. Kept in memory only — the overlay shows
 * errors for a couple of seconds, so Settings holds onto the last one to give
 * the user something to read after the fact. Cleared on app restart.
 */
export interface DictationError {
  message: string;
  /** Epoch ms, so the renderer can show how long ago it happened. */
  at: number;
}

/**
 * Full transcription or cleanup result shared by dictation and Playground.
 * Playground keeps non-2xx responses for inspection; dictation requests strict errors.
 */
export interface TranscribeResult {
  text: string;
  raw: unknown;
  ok: boolean;
  status: number;
  statusText: string;
  endpoint: string;
  elapsedMs: number;
}

/** Playground response when running a Mode (transcription + optional AI text cleanup). */
export interface PlaygroundRunResult extends TranscribeResult {
  cleanup?: TranscribeResult;
}

export type HistoryStatus = 'completed' | 'failed';
export type HistorySource = 'dictation' | 'playground';

export interface HistoryAudio {
  /** Internal filename in `data/history/audio/` (e.g. `<uuid>.mp3`). */
  storedFileName: string;
  /** Sanitized original basename for imported/dragged files. */
  originalFileName?: string;
  mimeType: string;
  durationMs?: number;
  sizeBytes: number;
}

export interface HistoryChunkStage {
  startedAt: number;
  endedAt: number;
  text: string;
  rawResponse: unknown;
}

export interface HistoryChunk {
  id: string;
  startMs: number;
  endMs: number;
  transcription: HistoryChunkStage | null;
  cleanup: HistoryChunkStage | null;
}

/** Lightweight row stored in `data/history/index.json` for fast History tab rendering and TTL sweeps. */
export interface HistorySummary {
  id: string;
  createdAt: number;
  /** Epoch ms when auto-deletion runs, or null to never expire. */
  expiresAt: number | null;
  status: HistoryStatus;
  source: HistorySource;
  modeName: string;
  previewText: string;
  durationMs?: number;
  hasAudio: boolean;
  pinned?: boolean;
}

/** Full history record stored in `data/history/entries/<uuid>.json`. */
export interface HistoryEntry {
  id: string;
  createdAt: number;
  expiresAt: number | null;
  status: HistoryStatus;
  source: HistorySource;
  pinned?: boolean;
  modeId?: string;
  modeName: string;
  transcriptionModelId?: string;
  transcriptionModelName: string;
  cleanupModelId?: string;
  cleanupModelName?: string;
  audio: HistoryAudio | null;
  chunks: HistoryChunk[];
  finalText: string;
  error?: string;
}

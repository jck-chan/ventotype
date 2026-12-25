import {
  activeMode,
  CleanupModel,
  DEFAULT_CLEANUP_PROMPT,
  DEFAULT_CLEANUP_TOOL_PROMPT,
  DEFAULT_MODELS,
  DEFAULT_TRANSCRIPTION_PROMPT,
  EndpointType,
  JsonObject,
  JsonValue,
  ProviderConfig,
  resolveProvider,
  resolveTranscriptionModel,
  Settings,
  TranscribeResult,
  TranscriptionModel
} from '@shared/types';
import { applyModelReplacements } from '@shared/model-replacements';
import { log } from './logger';
import { createGateway } from '@ai-sdk/gateway';
import { generateText, jsonSchema, tool, transcribe as transcribeAudio } from 'ai';

export interface TranscribeInput {
  audio: ArrayBuffer;
  mimeType: string;
}

/** Log tag and user-facing name per endpoint type — chat calls aren't Whisper calls. */
const API_LABEL: Record<EndpointType, { tag: string; name: string }> = {
  'openai-transcribe': { tag: 'whisper', name: 'Whisper API' },
  'openai-chat':       { tag: 'chat', name: 'Chat API' },
  'openai-tool':       { tag: 'tool', name: 'OpenAI tool calling' },
  'vercel-transcribe': { tag: 'vercel-stt', name: 'Vercel transcription' },
  'vercel-chat':       { tag: 'vercel-chat', name: 'Vercel chat completions' },
  'vercel-tool':       { tag: 'vercel-tool', name: 'Vercel tool calling' }
};

export const TYPE_TEXT_TOOL_NAME = 'type_text';

const TYPE_TEXT_TOOL_DESCRIPTION = 'Output the final cleaned text to type for the user.';

const TYPE_TEXT_TOOL_PARAMETERS = {
  type: 'object' as const,
  properties: {
    text: {
      type: 'string' as const,
      description: 'The final cleaned text to type.'
    }
  },
  required: ['text'],
  additionalProperties: false
};

function isChatType(type: EndpointType): boolean {
  return type === 'openai-chat' || type === 'vercel-chat';
}

function isToolType(type: EndpointType): boolean {
  return type === 'openai-tool' || type === 'vercel-tool';
}

export class Transcriber {
  constructor(private readonly getSettings: () => Settings) {}

  /** Fire-and-forget ping that triggers lazy model loading on the server. */
  warmUp(): void {
    const s = this.getSettings();
    const model = resolveTranscriptionModel(s, activeMode(s));
    if (!model) return;
    const provider = resolveProvider(s, model);
    if (!s.warmUpOnRecord || !provider?.baseURL) return;
    const { tag } = API_LABEL[model.type];
    this.post(model, provider, createSilentWav(), 'audio/wav')
      .then(({ response, elapsed }) => {
        log.info(`[${tag}] ← ${response.status} ${response.statusText}  (${elapsed}ms)  0 chars`);
      })
      .catch((err: unknown) => {
        log.warn(`[${tag}] warm-up network error`, err);
      });
  }

  /** The same result powers dictation and Playground; dictation requests strict errors. */
  async transcribe(
    input: TranscribeInput,
    model: TranscriptionModel,
    options: { signal?: AbortSignal; throwOnError?: boolean } = {}
  ): Promise<TranscribeResult> {
    const provider = resolveProvider(this.getSettings(), model);
    if (!provider?.baseURL) throw new Error('Missing provider or base URL for this transcription model.');

    const { tag, name } = API_LABEL[model.type];
    const { response, elapsed, endpoint } = await this.post(model, provider, input.audio, input.mimeType, options.signal);
    const bodyText = await safeText(response);

    let raw: unknown = bodyText;
    let parseError: unknown;
    try {
      raw = bodyText ? JSON.parse(bodyText) : null;
    } catch (error) {
      parseError = error;
      // Not JSON — surface the raw text as-is.
    }

    if (response.ok && parseError && options.throwOnError) throw parseError;
    const rawText = response.ok
      ? isChatType(model.type)
        ? chatText(raw as TranscriptionPayload)
        : ((raw as TranscriptionPayload)?.text ?? '').trim()
      : '';
    const text = response.ok
      ? applyModelReplacements(rawText, model.regexReplacements).trim()
      : '';

    if (response.ok) {
      log.info(`[${tag}] ← ${response.status} OK  (${elapsed}ms)  ${text.length} chars\n`);
    } else if (isChatType(model.type) && isEmptyCompletionError(response.status, bodyText)) {
      log.info(`[${tag}] ← ${response.status} (model returned nothing)  (${elapsed}ms)  0 chars`);
    } else {
      log.error(`[${tag}] ← ${response.status} ${response.statusText}  (${elapsed}ms)  body: ${bodyText}`);
      if (options.throwOnError) throw new Error(`${name} ${response.status}: ${bodyText || response.statusText}`);
    }

    return {
      text,
      raw,
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      endpoint,
      elapsedMs: elapsed
    };
  }

  /** Sends transcribed text to an AI text-cleanup model and applies its regex replacements. */
  async cleanText(
    inputText: string,
    model: CleanupModel,
    options: { signal?: AbortSignal; throwOnError?: boolean } = {}
  ): Promise<TranscribeResult> {
    const provider = resolveProvider(this.getSettings(), model);
    if (!provider?.baseURL) throw new Error('Missing provider or base URL for this text cleanup model.');

    const { name } = API_LABEL[model.type];
    const { response, elapsed, endpoint } = await this.postCleanup(model, provider, inputText, options.signal);
    const bodyText = await safeText(response);

    let raw: unknown = bodyText;
    let parseError: unknown;
    try {
      raw = bodyText ? JSON.parse(bodyText) : null;
    } catch (error) {
      parseError = error;
    }

    if (response.ok && parseError && options.throwOnError) throw parseError;
    const rawText = response.ok
      ? isToolType(model.type)
        ? toolCallText(raw as TranscriptionPayload)
        : chatText(raw as TranscriptionPayload)
      : '';
    const text = response.ok
      ? applyModelReplacements(rawText, model.regexReplacements).trim()
      : '';

    if (response.ok) {
      log.info(`[cleanup] ← ${response.status} OK  (${elapsed}ms)  ${text.length} chars\n`);
    } else if (isEmptyCompletionError(response.status, bodyText)) {
      log.info(`[cleanup] ← ${response.status} (model returned nothing)  (${elapsed}ms)  0 chars`);
    } else {
      log.error(`[cleanup] ← ${response.status} ${response.statusText}  (${elapsed}ms)  body: ${bodyText}`);
      if (options.throwOnError) throw new Error(`Cleanup ${name} ${response.status}: ${bodyText || response.statusText}`);
    }

    return {
      text,
      raw,
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      endpoint,
      elapsedMs: elapsed
    };
  }

  /** Shared HTTP plumbing used by both warm-up and transcription. Logs the request. */
  private async post(
    modelConfig: TranscriptionModel,
    provider: ProviderConfig,
    audioData: Uint8Array | ArrayBuffer,
    mimeType: string,
    signal?: AbortSignal
  ): Promise<{ response: Response; elapsed: number; endpoint: string }> {
    if (modelConfig.type === 'vercel-transcribe' || modelConfig.type === 'vercel-chat') {
      return this.postVercel(modelConfig, provider, audioData, mimeType, signal);
    }
    const base     = provider.baseURL.replace(/\/$/, '');
    const model    = modelConfig.model || DEFAULT_MODELS[modelConfig.type];
    const language = modelConfig.language || undefined;
    const ext      = mimeToExtension(mimeType);
    const sizeKB   = (audioData.byteLength / 1024).toFixed(1);
    const chat     = modelConfig.type === 'openai-chat';
    const endpoint = chat ? `${base}/chat/completions` : `${base}/audio/transcriptions`;

    log.info(
      `[${API_LABEL[modelConfig.type].tag}] → ${endpoint}` +
      `  model: ${model}  |  lang: ${language || 'auto'}  |  fmt: ${ext}  |  size: ${sizeKB} KB` +
      `  |  mode: ${chat ? 'chat' : 'multipart'}`
    );

    const headers: Record<string, string> = {};
    if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`;

    let body: BodyInit;
    if (chat) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({
        ...(modelConfig.customArgs ?? {}),
        model,
        messages: [
          { role: 'system', content: TRANSCRIPTION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: transcriptionPrompt(modelConfig) },
              { type: 'input_audio', input_audio: { data: toBase64(audioData), format: ext } }
            ]
          }
        ]
      });
    } else {
      const form = new FormData();
      form.append('file', new Blob([audioData as BlobPart], { type: mimeType }), `audio.${ext}`);
      form.append('model', model);
      if (language) form.append('language', language);
      form.append('response_format', 'json');
      appendFormCustomArgs(form, modelConfig.customArgs);
      body = form;
    }

    const t0       = Date.now();
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal
    });

    return { response, elapsed: Date.now() - t0, endpoint };
  }

  /** HTTP / Vercel AI SDK plumbing for AI text cleanup models. */
  private async postCleanup(
    modelConfig: CleanupModel,
    provider: ProviderConfig,
    inputText: string,
    signal?: AbortSignal
  ): Promise<{ response: Response; elapsed: number; endpoint: string }> {
    const base = provider.baseURL.replace(/\/$/, '');
    const model = modelConfig.model || DEFAULT_MODELS[modelConfig.type];
    const userMessage = cleanupUserMessage(modelConfig, inputText);
    const reasoningEffort = modelConfig.reasoningEffort || undefined;

    const useTool = isToolType(modelConfig.type);

    if (modelConfig.type === 'vercel-chat' || modelConfig.type === 'vercel-tool') {
      const gateway = createGateway({ apiKey: provider.apiKey, baseURL: base });
      const endpoint = `${base}/language-model`;
      const t0 = Date.now();
      log.info(
        `[cleanup] → ${endpoint}  model: ${model}` +
        `${reasoningEffort ? `  |  reasoning: ${reasoningEffort}` : ''}` +
        `${useTool ? `  |  tool: ${TYPE_TEXT_TOOL_NAME}` : ''}  |  input: ${inputText.length} chars`
      );
      try {
        const result = await generateText({
          ...(useTool ? { toolChoice: { type: 'tool', toolName: TYPE_TEXT_TOOL_NAME } } : {}),
          ...(modelConfig.customArgs ?? {}),
          model: gateway(model),
          instructions: CLEANUP_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userMessage }],
          ...(useTool
            ? {
                tools: {
                  [TYPE_TEXT_TOOL_NAME]: tool({
                    description: TYPE_TEXT_TOOL_DESCRIPTION,
                    inputSchema: jsonSchema<{ text: string }>(TYPE_TEXT_TOOL_PARAMETERS)
                  })
                }
              }
            : {}),
          ...(reasoningEffort ? { reasoning: reasoningEffort } : {}),
          abortSignal: signal
        } as Parameters<typeof generateText>[0]);
        const toolCalls = useTool
          ? (result.toolCalls ?? []).map((tc) => ({
              id: tc.toolCallId,
              type: 'function' as const,
              function: {
                name: tc.toolName,
                arguments: JSON.stringify(tc.input ?? {})
              }
            }))
          : undefined;
        return {
          response: Response.json({
            choices: [{ message: { content: result.text || (useTool ? null : ''), ...(toolCalls ? { tool_calls: toolCalls } : {}) } }],
            gatewayResponse: result.response.body
          }),
          elapsed: Date.now() - t0,
          endpoint
        };
      } catch (error) {
        if (signal?.aborted) throw error;
        const failure = error as { statusCode?: number; message?: string };
        const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode <= 599 ? failure.statusCode : 502;
        return {
          response: Response.json({ error: { message: failure.message ?? String(error) } }, { status }),
          elapsed: Date.now() - t0,
          endpoint
        };
      }
    }

    const endpoint = `${base}/chat/completions`;
    log.info(
      `[cleanup] → ${endpoint}  model: ${model}` +
      `${reasoningEffort ? `  |  reasoning: ${reasoningEffort}` : ''}` +
      `${useTool ? `  |  tool: ${TYPE_TEXT_TOOL_NAME}` : ''}  |  input: ${inputText.length} chars`
    );

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`;

    const t0 = Date.now();
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(useTool ? { tool_choice: { type: 'function', function: { name: TYPE_TEXT_TOOL_NAME } } } : {}),
        ...(modelConfig.customArgs ?? {}),
        model,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        messages: [
          { role: 'system', content: CLEANUP_SYSTEM_PROMPT },
          { role: 'user', content: userMessage }
        ],
        ...(useTool
          ? {
              tools: [
                {
                  type: 'function',
                  function: {
                    name: TYPE_TEXT_TOOL_NAME,
                    description: TYPE_TEXT_TOOL_DESCRIPTION,
                    parameters: TYPE_TEXT_TOOL_PARAMETERS
                  }
                }
              ]
            }
          : {})
      }),
      signal
    });

    return { response, elapsed: Date.now() - t0, endpoint };
  }

  /** Vercel audio uses the AI SDK transport, not its OpenAI-compatible /v1 routes. */
  private async postVercel(
    modelConfig: TranscriptionModel,
    provider: ProviderConfig,
    audioData: Uint8Array | ArrayBuffer,
    mimeType: string,
    signal?: AbortSignal
  ): Promise<{ response: Response; elapsed: number; endpoint: string }> {
    const base = provider.baseURL.replace(/\/$/, '');
    const gateway = createGateway({ apiKey: provider.apiKey, baseURL: base });
    const chat = modelConfig.type === 'vercel-chat';
    const model = modelConfig.model || DEFAULT_MODELS[modelConfig.type];
    const endpoint = `${base}/${chat ? 'language-model' : 'transcription-model'}`;
    const audio = audioData instanceof Uint8Array ? audioData : new Uint8Array(audioData);
    const t0 = Date.now();
    log.info(`[${API_LABEL[modelConfig.type].tag}] → ${endpoint}  model: ${model}  |  fmt: ${mimeType}  |  size: ${(audio.byteLength / 1024).toFixed(1)} KB`);

    try {
      if (chat) {
        const result = await generateText({
          ...(modelConfig.customArgs ?? {}),
          model: gateway(model),
          instructions: TRANSCRIPTION_SYSTEM_PROMPT,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: transcriptionPrompt(modelConfig) },
              { type: 'file', data: audio, mediaType: mimeType }
            ]
          }],
          abortSignal: signal
        } as Parameters<typeof generateText>[0]);
        return {
          response: Response.json({ choices: [{ message: { content: result.text } }], gatewayResponse: result.response.body }),
          elapsed: Date.now() - t0,
          endpoint
        };
      }

      const extra = buildVercelTranscribeOptions(model, modelConfig.language, modelConfig.customArgs);
      const result = await transcribeAudio({
        ...extra,
        model: gateway.transcriptionModel(model),
        audio,
        abortSignal: signal
      } as Parameters<typeof transcribeAudio>[0]);
      return {
        response: Response.json({ text: result.text, language: result.language, durationInSeconds: result.durationInSeconds }),
        elapsed: Date.now() - t0,
        endpoint
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      const failure = error as { statusCode?: number; message?: string };
      const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode <= 599 ? failure.statusCode : 502;
      return {
        response: Response.json({ error: { message: failure.message ?? String(error) } }, { status }),
        elapsed: Date.now() - t0,
        endpoint
      };
    }
  }
}

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Appends a JSON object of custom arguments to a multipart FormData payload (arrays as repeated fields). */
export function appendFormCustomArgs(form: FormData, customArgs?: JsonObject): void {
  for (const [rawKey, value] of Object.entries(customArgs ?? {})) {
    const key = rawKey.trim();
    if (!key || key === 'file') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        form.append(key, typeof item === 'string' ? item : JSON.stringify(item));
      }
    } else {
      form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }
}

/** Builds top-level extra options for Vercel AI SDK `transcribe()`, preserving `openai.language` when set. */
export function buildVercelTranscribeOptions(
  model: string,
  language?: string,
  customArgs?: JsonObject
): JsonObject {
  const options: JsonObject = customArgs ? { ...customArgs } : {};
  const trimmedLanguage = language?.trim();
  const providerPrefix = model.includes('/') ? model.split('/')[0] : '';
  if (providerPrefix === 'openai' && trimmedLanguage) {
    const existingPO = isJsonObject(options.providerOptions) ? options.providerOptions : {};
    const existingOpenAI = isJsonObject(existingPO.openai) ? existingPO.openai : {};
    options.providerOptions = {
      ...existingPO,
      openai: { language: trimmedLanguage, ...existingOpenAI }
    };
  }
  return options;
}

/** Response shapes of both routes — `text` for transcriptions, `choices` for chat and tool calls. */
interface ToolCallPayload {
  function?: {
    name?: string;
    arguments?: string | Record<string, unknown>;
  };
}

interface TranscriptionPayload {
  text?: string;
  choices?: {
    message?: {
      content?: string | ({ text?: string } | string)[] | null;
      tool_calls?: ToolCallPayload[];
    };
  }[];
}

/**
 * Some chat-completions proxies (llmapi.ai included) surface a model that
 * produced literally no output as a 500 instead of a 200 with empty content.
 * For a transcription prompt, "nothing" means no speech was in the audio —
 * not a failed request — so this maps that specific shape to an empty result.
 */
function isEmptyCompletionError(status: number, body: string): boolean {
  if (status < 500) return false;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } };
    return (
      parsed.error?.code === 'upstream_error' &&
      /no content or tool calls/i.test(parsed.error?.message ?? '')
    );
  } catch {
    return false;
  }
}

/** Pulls the `type_text` tool call argument out of a tool-calling response, falling back to chat content if no tool was called. */
function toolCallText(payload: TranscriptionPayload): string {
  const calls = payload.choices?.[0]?.message?.tool_calls;
  if (Array.isArray(calls)) {
    const matched: string[] = [];
    for (const call of calls) {
      if (call?.function?.name !== TYPE_TEXT_TOOL_NAME) continue;
      const rawArgs = call.function.arguments;
      if (typeof rawArgs === 'string') {
        try {
          const parsed = JSON.parse(rawArgs) as { text?: unknown };
          if (typeof parsed?.text === 'string') matched.push(parsed.text);
        } catch {
          // Ignore malformed tool arguments.
        }
      } else if (rawArgs && typeof rawArgs === 'object' && typeof rawArgs.text === 'string') {
        matched.push(rawArgs.text);
      }
    }
    if (matched.length > 0) return matched.join('\n').trim();
  }
  return chatText(payload);
}

/** Pulls the assistant's reply out of a Chat Completions response. */
function chatText(payload: TranscriptionPayload): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
      .join('')
      .trim();
  }
  return '';
}

/**
 * The chat route has no `language` parameter, so the model's language becomes
 * part of the instruction instead.
 */
function transcriptionPrompt(model: TranscriptionModel): string {
  const prompt = model.prompt?.trim() || DEFAULT_TRANSCRIPTION_PROMPT;
  const language = (model.language ?? '').trim();
  return language
    ? `${prompt}\n\nThe speech is in ${language}; transcribe it in that language.`
    : prompt;
}

const TRANSCRIPTION_SYSTEM_PROMPT = 'You are an audio transcription agent.';
const CLEANUP_SYSTEM_PROMPT = 'You are a transcription cleanup agent.';

/** User message for AI text cleanup models: combines the instruction with the transcribed text. */
function cleanupUserMessage(model: CleanupModel, inputText: string): string {
  const defaultPrompt = isToolType(model.type) ? DEFAULT_CLEANUP_TOOL_PROMPT : DEFAULT_CLEANUP_PROMPT;
  const instruction = model.prompt?.trim() || defaultPrompt;
  return `${instruction}\n\n<text>\n${inputText}\n</text>`;
}

function toBase64(data: Uint8Array | ArrayBuffer): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return Buffer.from(bytes).toString('base64');
}

function mimeToExtension(mime: string): string {
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  return 'webm';
}

/** Generates the smallest valid WAV (1 silent sample) for warm-up pings. */
function createSilentWav(): Uint8Array {
  const sampleRate = 16000;
  const numSamples = 1;            // 1 sample — minimum valid WAV
  const dataSize = numSamples * 2; // 16-bit PCM mono
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  // RIFF header
  buf.set([0x52,0x49,0x46,0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataSize, true);
  buf.set([0x57,0x41,0x56,0x45], 8); // "WAVE"
  // fmt chunk
  buf.set([0x66,0x6D,0x74,0x20], 12); // "fmt "
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);              // PCM
  view.setUint16(22, 1, true);              // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);              // block align
  view.setUint16(34, 16, true);             // bits/sample
  // data chunk
  buf.set([0x64,0x61,0x74,0x61], 36); // "data"
  view.setUint32(40, dataSize, true);
  // remaining bytes are zero (silence)
  return buf;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

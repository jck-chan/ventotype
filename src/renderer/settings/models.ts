import {
  CleanupModel,
  DEFAULT_CLEANUP_MODEL,
  DEFAULT_CLEANUP_PROMPT,
  DEFAULT_CLEANUP_TOOL_PROMPT,
  DEFAULT_PROVIDER,
  DEFAULT_TRANSCRIBE_MODEL,
  DEFAULT_TRANSCRIPTION_PROMPT,
  EndpointType,
  JsonObject,
  ModelKind,
  ModelRegexReplacement,
  ProviderConfig,
  ReasoningEffort,
  Settings,
  TextEndpointType,
  TranscribeEndpointType,
  TranscriptionModel
} from '@shared/types';
import { MAX_MODEL_REPLACEMENTS, validateModelReplacements } from '@shared/model-replacements';
import { promptRename } from './rename-dialog';

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

// ── Sub-tabs & views ─────────────────────────────────────────────────────────
const subtabTranscribe = $<HTMLButtonElement>('subtab-transcribe');
const subtabText = $<HTMLButtonElement>('subtab-text');
const subtabProviders = $<HTMLButtonElement>('subtab-providers');
const modelsView = $('modelsView');
const providersView = $('providersView');

// ── Model form elements ──────────────────────────────────────────────────────
const modelFields = {
  endpointType: $<HTMLSelectElement>('endpointType'),
  providerId: $<HTMLSelectElement>('modelProvider'),
  model: $<HTMLInputElement>('model'),
  language: $<HTMLInputElement>('language'),
  reasoningEffort: $<HTMLSelectElement>('reasoningEffort'),
  prompt: $<HTMLTextAreaElement>('prompt'),
  customArgs: $<HTMLTextAreaElement>('customArgs')
};

const emptyModelsState = $('emptyModelsState');
const emptyModelsCopy = $('emptyModelsCopy');
const addFirstModelBtn = $<HTMLButtonElement>('addFirstModel');
const modelFormPanel = $('modelFormPanel');
const languageField = $('languageField');
const reasoningEffortField = $('reasoningEffortField');
const promptField = $('promptField');
const promptHint = $('promptHint');
const customArgsError = $('customArgsError');
const formatCustomArgsBtn = $<HTMLButtonElement>('formatCustomArgs');
const copyPromptBtn = $<HTMLButtonElement>('copyPrompt');
const copyIcon = $('copy-icon');
const copyDoneIcon = $('copy-done');
const modelPicker = $('modelPicker');
const modelTrigger = $<HTMLButtonElement>('modelTrigger');
const modelTriggerLabel = $('modelTriggerLabel');
const modelDropdownList = $<HTMLUListElement>('modelDropdown');
const addModelBtn = $<HTMLButtonElement>('addModel');
const refreshModelsBtn = $<HTMLButtonElement>('refreshModels');
const modelIdDropdown = $<HTMLUListElement>('model-dropdown');
const refreshIcon = $('refresh-icon');
const modelReplacementList = $<HTMLDivElement>('modelReplacementList');
const addModelReplacementBtn = $<HTMLButtonElement>('addModelReplacement');

// ── Provider form elements ───────────────────────────────────────────────────
const providerFields = {
  baseURL: $<HTMLInputElement>('baseURL'),
  apiKey: $<HTMLInputElement>('apiKey')
};

const providerPicker = $('providerPicker');
const providerTrigger = $<HTMLButtonElement>('providerTrigger');
const providerTriggerLabel = $('providerTriggerLabel');
const providerDropdownList = $<HTMLUListElement>('providerDropdown');
const addProviderBtn = $<HTMLButtonElement>('addProvider');
const emptyProvidersState = $('emptyProvidersState');
const addFirstProviderBtn = $<HTMLButtonElement>('addFirstProvider');
const providerFormPanel = $('providerFormPanel');
const baseURLDropdown = $<HTMLUListElement>('base-url-dropdown');
const revealBtn = $<HTMLButtonElement>('revealKey');
const eyeShow = $('eye-show');
const eyeHide = $('eye-hide');

const BASE_URL_PRESETS: readonly string[] = [
  'https://api.openai.com/v1',
  'https://openrouter.ai/api/v1',
  'https://ai-gateway.vercel.sh/v4/ai'
];

const ENDPOINT_OPTIONS: Record<ModelKind, readonly { value: EndpointType; label: string }[]> = {
  transcribe: [
    { value: 'openai-transcribe', label: 'OpenAI Transcription (OpenAI/ORouter/OASR)' },
    { value: 'openai-chat', label: 'OpenAI Chat Completions' },
    { value: 'vercel-transcribe', label: 'Vercel AI Transcription' },
    { value: 'vercel-chat', label: 'Vercel AI Chat Completions' }
  ],
  text: [
    { value: 'openai-chat', label: 'OpenAI Chat Completions' },
    { value: 'openai-tool', label: 'OpenAI Tool Calling' },
    { value: 'vercel-chat', label: 'Vercel AI Chat Completions' },
    { value: 'vercel-tool', label: 'Vercel AI Tool Calling' }
  ]
};

type AnyModel = TranscriptionModel | CleanupModel;
type ActiveSubtab = ModelKind | 'providers';

let providers: ProviderConfig[] = [];
let transcriptionModels: TranscriptionModel[] = [];
let cleanupModels: CleanupModel[] = [];
let activeSubtab: ActiveSubtab = 'transcribe';
let selectedModelIdByKind: Record<ModelKind, string> = { transcribe: '', text: '' };
let selectedProviderId = '';
let allModelIds: string[] = [];
let activeIdx = -1;
let activeURLIdx = -1;
let saveQueue: Promise<void> = Promise.resolve();
let copyResetTimer: number | undefined;
let dirtyVersion = 0;
let formModified = false;
let savedFormSnapshot = '';

function readFormSnapshot(): string {
  if (activeSubtab === 'providers') {
    if (!getSelectedProvider()) return '';
    return JSON.stringify({
      baseURL: providerFields.baseURL.value.trim(),
      apiKey: providerFields.apiKey.value.trim()
    });
  }
  if (!getSelectedModel()) return '';
  if (activeModelKind() === 'transcribe') {
    return JSON.stringify({
      type: modelFields.endpointType.value,
      providerId: modelFields.providerId.value,
      model: modelFields.model.value.trim(),
      language: modelFields.language.value.trim(),
      prompt: modelFields.prompt.value.trim(),
      customArgs: modelFields.customArgs.value.trim(),
      regexReplacements: readModelReplacementRows()
    });
  }
  return JSON.stringify({
    type: modelFields.endpointType.value,
    providerId: modelFields.providerId.value,
    model: modelFields.model.value.trim(),
    reasoningEffort: modelFields.reasoningEffort.value,
    prompt: modelFields.prompt.value.trim(),
    customArgs: modelFields.customArgs.value.trim(),
    regexReplacements: readModelReplacementRows()
  });
}

export function captureSavedSnapshot(): void {
  savedFormSnapshot = readFormSnapshot();
}

export function setModelModified(modified: boolean): void {
  formModified = modified;
  renderModelList();
  renderProviderList();
}

const genId = (): string => crypto.randomUUID();

function activeModelKind(): ModelKind {
  return activeSubtab === 'text' ? 'text' : 'transcribe';
}

function listForKind(kind: ModelKind): AnyModel[] {
  return kind === 'transcribe' ? transcriptionModels : cleanupModels;
}

function setListForKind(kind: ModelKind, next: AnyModel[]): void {
  if (kind === 'transcribe') transcriptionModels = next as TranscriptionModel[];
  else cleanupModels = next as CleanupModel[];
}

function getSelectedModel(): AnyModel | undefined {
  const kind = activeModelKind();
  const list = listForKind(kind);
  if (list.length === 0) return undefined;
  const preferredId = selectedModelIdByKind[kind];
  return list.find((m) => m.id === preferredId) ?? list[0];
}

function getSelectedProvider(): ProviderConfig | undefined {
  return providers.find((p) => p.id === selectedProviderId) ?? providers[0];
}

function isChatEndpoint(type: string): boolean {
  return type === 'openai-chat' || type === 'vercel-chat';
}

function isToolEndpoint(type: string): boolean {
  return type === 'openai-tool' || type === 'vercel-tool';
}

function renderSubtabs(): void {
  const isTranscribe = activeSubtab === 'transcribe';
  const isText = activeSubtab === 'text';
  const isProviders = activeSubtab === 'providers';

  subtabTranscribe.classList.toggle('active', isTranscribe);
  subtabTranscribe.setAttribute('aria-selected', String(isTranscribe));
  subtabTranscribe.tabIndex = isTranscribe ? 0 : -1;

  subtabText.classList.toggle('active', isText);
  subtabText.setAttribute('aria-selected', String(isText));
  subtabText.tabIndex = isText ? 0 : -1;

  subtabProviders.classList.toggle('active', isProviders);
  subtabProviders.setAttribute('aria-selected', String(isProviders));
  subtabProviders.tabIndex = isProviders ? 0 : -1;

  modelsView.hidden = isProviders;
  providersView.hidden = !isProviders;

  addModelBtn.title = isTranscribe ? 'New transcription model' : 'New cleanup model';
}

// ── Model form ───────────────────────────────────────────────────────────────

function syncEndpointOptions(kind: ModelKind, currentType: EndpointType): void {
  const options = ENDPOINT_OPTIONS[kind];
  modelFields.endpointType.innerHTML = '';
  for (const opt of options) {
    const el = document.createElement('option');
    el.value = opt.value;
    el.textContent = opt.label;
    modelFields.endpointType.appendChild(el);
  }
  const valid = options.some((o) => o.value === currentType);
  modelFields.endpointType.value = valid ? currentType : options[0].value;
}

function renderProviderSelect(selectedId: string): void {
  modelFields.providerId.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'None';
  modelFields.providerId.appendChild(noneOpt);
  for (const p of providers) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    modelFields.providerId.appendChild(opt);
  }
  modelFields.providerId.value = providers.some((p) => p.id === selectedId) ? selectedId : '';
}

function syncFormToSelectedModel(): void {
  const m = getSelectedModel();
  if (!m) return;
  const kind = activeModelKind();
  if (kind === 'transcribe') {
    const t = m as TranscriptionModel;
    t.type = modelFields.endpointType.value as TranscribeEndpointType;
    t.providerId = modelFields.providerId.value;
    t.model = modelFields.model.value.trim();
    t.language = modelFields.language.value.trim();
    t.prompt = modelFields.prompt.value.trim();
    t.customArgs = readCustomArgsJson();
    t.regexReplacements = readModelReplacementRows();
  } else {
    const c = m as CleanupModel;
    c.type = modelFields.endpointType.value as TextEndpointType;
    c.providerId = modelFields.providerId.value;
    c.model = modelFields.model.value.trim();
    c.reasoningEffort = modelFields.reasoningEffort.value as ReasoningEffort;
    c.prompt = modelFields.prompt.value.trim();
    c.customArgs = readCustomArgsJson();
    c.regexReplacements = readModelReplacementRows();
  }
}

function loadSelectedModelToForm(): void {
  const m = getSelectedModel();
  const hasModel = Boolean(m);
  const kind = activeModelKind();
  emptyModelsState.hidden = hasModel;
  modelFormPanel.hidden = !hasModel;
  modelTrigger.disabled = !hasModel;
  if (!m) {
    emptyModelsCopy.textContent = kind === 'text'
      ? 'No cleanup models yet. Create one to run AI text cleanup after transcription.'
      : 'No transcription models yet. Create one to transcribe audio.';
    addFirstModelBtn.textContent = kind === 'text' ? '+ New cleanup model' : '+ New transcription model';
    savedFormSnapshot = '';
    hideModelIdDropdown();
    return;
  }

  selectedModelIdByKind[kind] = m.id;
  syncEndpointOptions(kind, m.type);
  renderProviderSelect(m.providerId);
  modelFields.model.value = m.model;
  modelFields.prompt.value = m.prompt ?? '';
  modelFields.customArgs.value =
    m.customArgs && Object.keys(m.customArgs).length > 0
      ? JSON.stringify(m.customArgs, null, 4)
      : '';
  checkCustomArgsJson();
  if (kind === 'transcribe') {
    const t = m as TranscriptionModel;
    modelFields.language.value = t.language ?? '';
    modelFields.reasoningEffort.value = '';
  } else {
    const c = m as CleanupModel;
    modelFields.language.value = '';
    modelFields.reasoningEffort.value = c.reasoningEffort ?? '';
  }
  modelReplacementList.replaceChildren();
  for (const rule of m.regexReplacements ?? []) addModelReplacementRow(rule);
  syncAddModelReplacementButton();
  syncGuidance();
  allModelIds = [];
  hideModelIdDropdown();
  savedFormSnapshot = readFormSnapshot();
}

const JSON_INDENT = '    ';

const CUSTOM_ARGS_PLACEHOLDER: Record<EndpointType, string> = {
  'vercel-transcribe': '{\n    "providerOptions": {\n        "fishAudio": { "keyterms": ["Claude", "Codex"] }\n    }\n}',
  'vercel-chat': '{\n    "temperature": 0,\n    "providerOptions": {}\n}',
  'vercel-tool': '{\n    "temperature": 0,\n    "providerOptions": {}\n}',
  'openai-chat': '{\n    "temperature": 0,\n    "provider": { "order": ["groq"] }\n}',
  'openai-tool': '{\n    "temperature": 0,\n    "provider": { "order": ["groq"] }\n}',
  'openai-transcribe': '{\n    "keyterms": ["Claude", "Codex"],\n    "temperature": 0\n}'
};

function parseCustomArgsText(raw: string): { ok: true; value: JsonObject | undefined } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, message: `Invalid JSON: ${(err as Error).message}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'Custom arguments must be a JSON object (e.g. { "temperature": 0 }).' };
  }
  const obj = parsed as JsonObject;
  return { ok: true, value: Object.keys(obj).length > 0 ? obj : undefined };
}

function readCustomArgsJson(): JsonObject | undefined {
  const result = parseCustomArgsText(modelFields.customArgs.value);
  return result.ok ? result.value : undefined;
}

function checkCustomArgsJson(): boolean {
  const raw = modelFields.customArgs.value;
  const result = parseCustomArgsText(raw);
  const message = result.ok ? '' : result.message;
  modelFields.customArgs.setAttribute('aria-invalid', String(!result.ok));
  customArgsError.textContent = message;
  formatCustomArgsBtn.disabled = raw.trim().length === 0;
  return result.ok;
}

function formatCustomArgsJson(): void {
  const raw = modelFields.customArgs.value.trim();
  if (!raw) return;
  const result = parseCustomArgsText(raw);
  if (!result.ok) {
    checkCustomArgsJson();
    modelFields.customArgs.focus();
    return;
  }
  const formatted = JSON.stringify(result.value ?? {}, null, 4);
  if (modelFields.customArgs.value !== formatted) {
    modelFields.customArgs.value = formatted;
    markDirtyExternal();
  }
  checkCustomArgsJson();
}

function handleJsonTextareaTab(e: KeyboardEvent): void {
  if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  const el = modelFields.customArgs;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const value = el.value;

  if (!e.shiftKey) {
    if (start === end || !value.slice(start, end).includes('\n')) {
      el.value = value.slice(0, start) + JSON_INDENT + value.slice(end);
      el.selectionStart = el.selectionEnd = start + JSON_INDENT.length;
    } else {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const block = value.slice(lineStart, end);
      const indented = block.replace(/^/gm, JSON_INDENT);
      el.value = value.slice(0, lineStart) + indented + value.slice(end);
      el.selectionStart = start + JSON_INDENT.length;
      el.selectionEnd = end + (indented.length - block.length);
    }
  } else {
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const block = value.slice(lineStart, end);
    const lines = block.split('\n');
    let firstRemoved = 0;
    let totalRemoved = 0;
    const outdented = lines
      .map((line, i) => {
        const match = line.match(/^(?: {1,4}|\t)/);
        const removed = match ? match[0].length : 0;
        if (i === 0) firstRemoved = removed;
        totalRemoved += removed;
        return line.slice(removed);
      })
      .join('\n');
    if (totalRemoved === 0) return;
    el.value = value.slice(0, lineStart) + outdented + value.slice(end);
    el.selectionStart = Math.max(lineStart, start - firstRemoved);
    el.selectionEnd = Math.max(el.selectionStart, end - totalRemoved);
  }

  checkCustomArgsJson();
  markDirtyExternal();
}

function readModelReplacementRows(): ModelRegexReplacement[] {
  return [...modelReplacementList.querySelectorAll<HTMLElement>('.profile-replacement-row')]
    .map((row) => ({
      pattern: row.querySelector<HTMLInputElement>('.profile-replacement-pattern')!.value,
      replacement: row.querySelector<HTMLInputElement>('.profile-replacement-value')!.value
    }));
}

function checkModelReplacementPattern(input: HTMLInputElement, error: HTMLElement): boolean {
  const pattern = input.value;
  let message = '';
  if (!pattern) message = 'Enter a pattern.';
  else {
    try { new RegExp(pattern, 'g'); }
    catch (err) { message = (err as Error).message; }
  }
  input.setAttribute('aria-invalid', String(Boolean(message)));
  error.textContent = message;
  return !message;
}

function addModelReplacementRow(rule: ModelRegexReplacement): void {
  const row = document.createElement('div');
  row.className = 'profile-replacement-row';

  const pattern = document.createElement('input');
  pattern.type = 'text';
  pattern.className = 'profile-replacement-pattern';
  pattern.placeholder = 'Pattern, e.g. ^[\\s\\S]*?<t>';
  pattern.setAttribute('aria-label', 'Regular expression pattern');
  pattern.spellcheck = false;
  pattern.maxLength = 500;
  pattern.value = rule.pattern;

  const replacement = document.createElement('input');
  replacement.type = 'text';
  replacement.className = 'profile-replacement-value';
  replacement.placeholder = 'empty removes';
  replacement.setAttribute('aria-label', 'Replacement text');
  replacement.spellcheck = false;
  replacement.maxLength = 10_000;
  replacement.value = rule.replacement;

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn-secondary icon-btn replacement-remove';
  remove.textContent = '×';
  remove.title = 'Remove rule';
  remove.setAttribute('aria-label', 'Remove rule');

  const error = document.createElement('span');
  error.className = 'profile-replacement-error';
  error.setAttribute('role', 'status');
  pattern.addEventListener('input', () => {
    checkModelReplacementPattern(pattern, error);
    markDirtyExternal();
  });
  replacement.addEventListener('input', markDirtyExternal);
  remove.addEventListener('click', () => {
    row.remove();
    syncAddModelReplacementButton();
    markDirtyExternal();
  });
  row.append(pattern, replacement, remove, error);
  modelReplacementList.append(row);
  syncAddModelReplacementButton();
}

function syncAddModelReplacementButton(): void {
  addModelReplacementBtn.disabled = modelReplacementList.childElementCount >= MAX_MODEL_REPLACEMENTS;
}

function syncGuidance(): void {
  const isText = activeModelKind() === 'text';
  const isChat = isChatEndpoint(modelFields.endpointType.value);

  languageField.hidden = isText;
  reasoningEffortField.hidden = !isText;
  promptField.hidden = !isText && !isChat;
  modelFields.customArgs.placeholder =
    CUSTOM_ARGS_PLACEHOLDER[modelFields.endpointType.value as EndpointType] ??
    CUSTOM_ARGS_PLACEHOLDER['openai-chat'];
  modelFields.model.placeholder = isText
    ? 'gpt-4o-mini'
    : modelFields.endpointType.value === 'openai-transcribe'
      ? 'whisper-1'
      : modelFields.endpointType.value === 'vercel-transcribe'
        ? 'openai/whisper-1'
        : 'gemini-2.5-flash';

  if (isText) {
    const isTool = isToolEndpoint(modelFields.endpointType.value);
    modelFields.prompt.placeholder = isTool ? DEFAULT_CLEANUP_TOOL_PROMPT : DEFAULT_CLEANUP_PROMPT;
    promptHint.textContent = isTool
      ? 'Sent with the transcribed text in the user message. Leave empty to use the built-in prompt (calls type_text tool).'
      : 'Sent with the transcribed text in the user message. Leave empty to use the built-in prompt (<type>...</type>).';
  } else if (isChat) {
    modelFields.prompt.placeholder = DEFAULT_TRANSCRIPTION_PROMPT;
    promptHint.textContent =
      'Sent with the audio in the user message. Leave empty to use the built-in prompt (<t>...</t>).';
  }
  syncCopyButton();
}

function effectivePrompt(): string {
  const typed = modelFields.prompt.value.trim();
  if (typed) return typed;
  if (activeModelKind() === 'text') {
    return isToolEndpoint(modelFields.endpointType.value)
      ? DEFAULT_CLEANUP_TOOL_PROMPT
      : DEFAULT_CLEANUP_PROMPT;
  }
  return isChatEndpoint(modelFields.endpointType.value) ? DEFAULT_TRANSCRIPTION_PROMPT : '';
}

function syncCopyButton(): void {
  copyPromptBtn.disabled = effectivePrompt() === '';
}

// ── Provider form ────────────────────────────────────────────────────────────

function syncFormToSelectedProvider(): void {
  const p = getSelectedProvider();
  if (!p) return;
  p.baseURL = providerFields.baseURL.value.trim();
  p.apiKey = providerFields.apiKey.value.trim();
}

function loadSelectedProviderToForm(): void {
  const p = getSelectedProvider();
  const hasProvider = Boolean(p);
  emptyProvidersState.hidden = hasProvider;
  providerFormPanel.hidden = !hasProvider;
  providerTrigger.disabled = !hasProvider;
  if (!p) {
    savedFormSnapshot = '';
    hideURLDropdown();
    return;
  }
  selectedProviderId = p.id;
  providerFields.baseURL.value = p.baseURL;
  providerFields.apiKey.value = p.apiKey;
  hideURLDropdown();
  savedFormSnapshot = readFormSnapshot();
}

// ── Shared icons ─────────────────────────────────────────────────────────────

const GRIP_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const PENCIL_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const DUPLICATE_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const TRASH_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M3 6h18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<path d="M8 6V4h8v2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M6 6l1 14h10l1-14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M10 11v5M14 11v5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

// ── Model picker ─────────────────────────────────────────────────────────────

function renderModelList(): void {
  modelDropdownList.innerHTML = '';
  const kind = activeModelKind();
  const visible = listForKind(kind);
  const selected = getSelectedModel();
  const showModified = activeSubtab !== 'providers' && formModified;

  for (const m of visible) {
    const isSelected = m.id === selected?.id;
    const li = document.createElement('li');
    li.className = isSelected ? 'profile-option active' : 'profile-option';
    li.dataset.id = m.id;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(isSelected));

    const grip = document.createElement('span');
    grip.className = 'profile-grip';
    grip.title = 'Drag to reorder';
    grip.innerHTML = GRIP_SVG;

    const name = document.createElement('span');
    name.className = 'profile-option-name';
    name.textContent = m.name;
    if (isSelected && showModified) {
      const modified = document.createElement('span');
      modified.className = 'profile-modified';
      modified.textContent = ' (Unsaved)';
      name.append(modified);
    }

    li.append(grip, name, modelRowAction(m, 'duplicate'), modelRowAction(m, 'rename'), modelRowAction(m, 'delete'));
    modelDropdownList.appendChild(li);
  }

  modelTriggerLabel.replaceChildren();
  if (selected) {
    modelTriggerLabel.append(document.createTextNode(selected.name));
    if (showModified) {
      const modified = document.createElement('span');
      modified.className = 'profile-modified';
      modified.textContent = ' (Unsaved)';
      modelTriggerLabel.append(modified);
    }
  } else {
    const empty = document.createElement('span');
    empty.className = 'profile-modified';
    empty.textContent = kind === 'text' ? 'No cleanup models' : 'No transcription models';
    modelTriggerLabel.append(empty);
  }
}

function modelRowAction(m: AnyModel, action: 'duplicate' | 'rename' | 'delete'): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = action === 'delete' ? 'profile-action danger' : 'profile-action';
  btn.title = action === 'duplicate' ? 'Duplicate' : action === 'rename' ? 'Rename' : 'Delete';
  btn.setAttribute('aria-label', `${btn.title} ${m.name}`);
  btn.innerHTML = action === 'duplicate' ? DUPLICATE_SVG : action === 'rename' ? PENCIL_SVG : TRASH_SVG;
  btn.addEventListener('click', () => {
    if (action === 'duplicate') duplicateModel(m.id);
    else if (action === 'rename') renameModel(m.id);
    else deleteModel(m.id);
  });
  return btn;
}

function openModelDropdown(): void {
  if (listForKind(activeModelKind()).length === 0) return;
  modelDropdownList.classList.add('open');
  modelTrigger.setAttribute('aria-expanded', 'true');
}

function closeModelDropdown(): void {
  modelDropdownList.classList.remove('open');
  modelTrigger.setAttribute('aria-expanded', 'false');
}

function isModelDropdownOpen(): boolean {
  return modelDropdownList.classList.contains('open');
}

async function renameModel(id: string): Promise<void> {
  const kind = activeModelKind();
  const list = listForKind(kind);
  const m = list.find((x) => x.id === id);
  if (!m) return;
  closeModelDropdown();
  const nextName = await promptRename('Rename model', m.name);
  if (!nextName) return;
  m.name = nextName;
  renderModelList();
  persistModelStructure(kind);
}

async function duplicateModel(id: string): Promise<void> {
  if (!await prepareChangeSelected()) return;
  syncFormToSelectedModel();
  const kind = activeModelKind();
  const list = listForKind(kind);
  const index = list.findIndex((m) => m.id === id);
  if (index < 0) return;

  const original = list[index];
  let number = 1;
  while (list.some((m) => m.name === `${original.name} (${number})`)) number += 1;
  const copy: AnyModel = {
    ...original,
    id: genId(),
    name: `${original.name} (${number})`,
    regexReplacements: (original.regexReplacements ?? []).map((rule) => ({ ...rule }))
  };
  list.splice(index + 1, 0, copy);
  selectedModelIdByKind[kind] = copy.id;
  closeModelDropdown();
  renderModelList();
  loadSelectedModelToForm();
  persistModelStructure(kind, true);
}

async function deleteModel(id: string): Promise<void> {
  const kind = activeModelKind();
  const list = listForKind(kind);
  const m = list.find((x) => x.id === id);
  if (!m) return;
  if (!confirm(`Delete "${m.name}"? This cannot be undone.`)) return;
  const selected = getSelectedModel();
  if (id === selected?.id && !await prepareChangeSelected()) return;

  syncFormToSelectedModel();
  const nextList = list.filter((x) => x.id !== id);
  setListForKind(kind, nextList);
  const droppedActive = id === selected?.id;
  if (droppedActive) selectedModelIdByKind[kind] = nextList[0]?.id ?? '';
  closeModelDropdown();
  renderModelList();
  if (droppedActive) loadSelectedModelToForm();
  persistModelStructure(kind, droppedActive);
}

// ── Provider picker ──────────────────────────────────────────────────────────

function renderProviderList(): void {
  providerDropdownList.innerHTML = '';
  const selected = getSelectedProvider();
  const showModified = activeSubtab === 'providers' && formModified;

  for (const p of providers) {
    const isSelected = p.id === selected?.id;
    const li = document.createElement('li');
    li.className = isSelected ? 'profile-option active' : 'profile-option';
    li.dataset.id = p.id;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(isSelected));

    const grip = document.createElement('span');
    grip.className = 'profile-grip';
    grip.title = 'Drag to reorder';
    grip.innerHTML = GRIP_SVG;

    const name = document.createElement('span');
    name.className = 'profile-option-name';
    name.textContent = p.name;
    if (isSelected && showModified) {
      const modified = document.createElement('span');
      modified.className = 'profile-modified';
      modified.textContent = ' (Unsaved)';
      name.append(modified);
    }

    li.append(grip, name, providerRowAction(p, 'duplicate'), providerRowAction(p, 'rename'), providerRowAction(p, 'delete'));
    providerDropdownList.appendChild(li);
  }

  providerTriggerLabel.replaceChildren();
  if (selected) {
    providerTriggerLabel.append(document.createTextNode(selected.name));
    if (showModified) {
      const modified = document.createElement('span');
      modified.className = 'profile-modified';
      modified.textContent = ' (Unsaved)';
      providerTriggerLabel.append(modified);
    }
  } else {
    const empty = document.createElement('span');
    empty.className = 'profile-modified';
    empty.textContent = 'No providers';
    providerTriggerLabel.append(empty);
  }
}

function providerRowAction(p: ProviderConfig, action: 'duplicate' | 'rename' | 'delete'): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = action === 'delete' ? 'profile-action danger' : 'profile-action';
  btn.title = action === 'duplicate' ? 'Duplicate' : action === 'rename' ? 'Rename' : 'Delete';
  btn.setAttribute('aria-label', `${btn.title} ${p.name}`);
  btn.innerHTML = action === 'duplicate' ? DUPLICATE_SVG : action === 'rename' ? PENCIL_SVG : TRASH_SVG;
  btn.addEventListener('click', () => {
    if (action === 'duplicate') duplicateProvider(p.id);
    else if (action === 'rename') renameProvider(p.id);
    else deleteProvider(p.id);
  });
  return btn;
}

function openProviderDropdown(): void {
  if (providers.length === 0) return;
  providerDropdownList.classList.add('open');
  providerTrigger.setAttribute('aria-expanded', 'true');
}

function closeProviderDropdown(): void {
  providerDropdownList.classList.remove('open');
  providerTrigger.setAttribute('aria-expanded', 'false');
}

function isProviderDropdownOpen(): boolean {
  return providerDropdownList.classList.contains('open');
}

async function renameProvider(id: string): Promise<void> {
  const p = providers.find((x) => x.id === id);
  if (!p) return;
  closeProviderDropdown();
  const nextName = await promptRename('Rename provider', p.name);
  if (!nextName) return;
  p.name = nextName;
  renderProviderList();
  persistProviderStructure();
}

async function duplicateProvider(id: string): Promise<void> {
  if (!await prepareChangeSelected()) return;
  syncFormToSelectedProvider();
  const index = providers.findIndex((p) => p.id === id);
  if (index < 0) return;

  const original = providers[index];
  let number = 1;
  while (providers.some((p) => p.name === `${original.name} (${number})`)) number += 1;
  const copy: ProviderConfig = {
    ...original,
    id: genId(),
    name: `${original.name} (${number})`
  };
  providers.splice(index + 1, 0, copy);
  selectedProviderId = copy.id;
  closeProviderDropdown();
  renderProviderList();
  loadSelectedProviderToForm();
  persistProviderStructure(true);
}

async function deleteProvider(id: string): Promise<void> {
  const p = providers.find((x) => x.id === id);
  if (!p) return;
  if (!confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
  const selected = getSelectedProvider();
  if (id === selected?.id && !await prepareChangeSelected()) return;

  syncFormToSelectedProvider();
  providers = providers.filter((x) => x.id !== id);
  const droppedActive = id === selected?.id;
  if (droppedActive) selectedProviderId = providers[0]?.id ?? '';
  closeProviderDropdown();
  renderProviderList();
  if (droppedActive) loadSelectedProviderToForm();
  persistProviderStructure(droppedActive);
}

// ── Generic listbox reorder helper ───────────────────────────────────────────

function initListReorder(listEl: HTMLUListElement, onCommit: () => void): void {
  let dragging: HTMLLIElement | null = null;

  listEl.addEventListener('pointerdown', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLLIElement>('.profile-option');
    if (row && (e.target as HTMLElement).closest('.profile-grip')) row.draggable = true;
  });

  listEl.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLLIElement>('.profile-option');
    if (!row) return;
    dragging = row;
    row.classList.add('dragging');
    e.dataTransfer?.setData('text/plain', row.dataset.id ?? '');
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });

  listEl.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

    const rows = listEl.querySelectorAll<HTMLLIElement>('.profile-option:not(.dragging)');
    let after: HTMLLIElement | null = null;
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (e.clientY < box.top + box.height / 2) {
        after = row;
        break;
      }
    }
    if (after === dragging) return;
    if (after) listEl.insertBefore(dragging, after);
    else listEl.appendChild(dragging);
  });

  listEl.addEventListener('drop', (e) => e.preventDefault());

  listEl.addEventListener('pointerup', () => {
    if (dragging) return;
    for (const row of listEl.querySelectorAll<HTMLLIElement>('.profile-option')) {
      row.draggable = false;
    }
  });

  listEl.addEventListener('dragend', () => {
    dragging?.classList.remove('dragging');
    dragging = null;
    for (const row of listEl.querySelectorAll<HTMLLIElement>('.profile-option')) {
      row.draggable = false;
    }
    onCommit();
  });
}

function commitModelOrderFromDom(): void {
  const kind = activeModelKind();
  const visible = listForKind(kind);
  const reordered: AnyModel[] = [];
  for (const row of modelDropdownList.querySelectorAll<HTMLLIElement>('.profile-option')) {
    const model = visible.find((m) => m.id === row.dataset.id);
    if (model) reordered.push(model);
  }
  if (reordered.length !== visible.length) {
    renderModelList();
    return;
  }
  if (reordered.every((m, i) => m.id === visible[i].id)) return;
  setListForKind(kind, reordered);
  persistModelStructure(kind);
}

function commitProviderOrderFromDom(): void {
  const reordered: ProviderConfig[] = [];
  for (const row of providerDropdownList.querySelectorAll<HTMLLIElement>('.profile-option')) {
    const p = providers.find((item) => item.id === row.dataset.id);
    if (p) reordered.push(p);
  }
  if (reordered.length !== providers.length) {
    renderProviderList();
    return;
  }
  if (reordered.every((p, i) => p.id === providers[i].id)) return;
  providers = reordered;
  persistProviderStructure();
}

// ── Persistence hooks ────────────────────────────────────────────────────────

let persistModelStructure: (kind: ModelKind, clearCurrent?: boolean) => void = () => {};
let persistProviderStructure: (clearCurrent?: boolean) => void = () => {};
let prepareChangeSelected: () => Promise<boolean> = async () => true;
let markDirtyExternal: () => void = () => {};

// ── Base URL autocomplete (Providers) ────────────────────────────────────────

function hideURLDropdown(): void {
  baseURLDropdown.classList.remove('open');
  providerFields.baseURL.setAttribute('aria-expanded', 'false');
  providerFields.baseURL.removeAttribute('aria-activedescendant');
  activeURLIdx = -1;
}

function selectURL(url: string): void {
  if (providerFields.baseURL.value !== url) {
    providerFields.baseURL.value = url;
    markDirtyExternal();
  }
  hideURLDropdown();
}

function renderURLDropdown(): void {
  const filter = providerFields.baseURL.value.trim().toLowerCase();
  const matches = BASE_URL_PRESETS.filter((url) => url.toLowerCase().includes(filter));

  baseURLDropdown.innerHTML = '';
  activeURLIdx = -1;
  providerFields.baseURL.removeAttribute('aria-activedescendant');

  if (matches.length === 0) {
    hideURLDropdown();
    return;
  }

  matches.forEach((url, index) => {
    const li = document.createElement('li');
    li.id = `base-url-option-${index}`;
    li.className = 'base-url-option';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    li.textContent = url;
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
      selectURL(url);
    });
    baseURLDropdown.appendChild(li);
  });

  baseURLDropdown.classList.add('open');
  providerFields.baseURL.setAttribute('aria-expanded', 'true');
}

function moveActiveURL(delta: number): void {
  const items = baseURLDropdown.querySelectorAll<HTMLLIElement>('.base-url-option');
  if (!items.length) return;
  activeURLIdx = Math.max(0, Math.min(activeURLIdx + delta, items.length - 1));
  items.forEach((item, index) => {
    const active = index === activeURLIdx;
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', String(active));
  });
  providerFields.baseURL.setAttribute('aria-activedescendant', items[activeURLIdx].id);
  items[activeURLIdx].scrollIntoView({ block: 'nearest' });
}

// ── Model ID autocomplete ────────────────────────────────────────────────────

function renderModelIdDropdown(filter: string): void {
  const f = filter.toLowerCase();
  const matches = allModelIds.filter((m) => m.toLowerCase().includes(f));

  modelIdDropdown.innerHTML = '';
  activeIdx = -1;

  if (matches.length === 0) {
    hideModelIdDropdown();
    return;
  }

  for (const id of matches) {
    const li = document.createElement('li');
    li.className = 'model-option';
    li.textContent = id;
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
      selectModelId(id);
    });
    modelIdDropdown.appendChild(li);
  }

  modelIdDropdown.classList.add('open');
}

function selectModelId(id: string): void {
  if (modelFields.model.value !== id) {
    modelFields.model.value = id;
    markDirtyExternal();
  }
  hideModelIdDropdown();
}

function hideModelIdDropdown(): void {
  modelIdDropdown.classList.remove('open');
  activeIdx = -1;
}

function moveActiveModelId(delta: number): void {
  const items = modelIdDropdown.querySelectorAll<HTMLLIElement>('.model-option');
  if (!items.length) return;
  activeIdx = Math.max(0, Math.min(activeIdx + delta, items.length - 1));
  items.forEach((el, i) => el.classList.toggle('active', i === activeIdx));
  items[activeIdx]?.scrollIntoView({ block: 'nearest' });
}

async function fetchModels(): Promise<void> {
  const providerId = modelFields.providerId.value;
  const provider = providers.find((p) => p.id === providerId);
  const type = modelFields.endpointType.value as EndpointType;
  if (!provider?.baseURL) return;

  refreshIcon.classList.add('spinning');
  refreshModelsBtn.disabled = true;

  try {
    const fetched = await window.settingsAPI.listModels(provider.baseURL, provider.apiKey, type);
    if (
      providerId !== modelFields.providerId.value ||
      type !== modelFields.endpointType.value
    ) return;
    allModelIds = fetched;
    renderModelIdDropdown(modelFields.model.value);
  } catch {
    // User can still type a model ID manually.
  } finally {
    refreshIcon.classList.remove('spinning');
    refreshModelsBtn.disabled = false;
  }
}

// ── Creation & sub-tab switching ─────────────────────────────────────────────

async function createModel(kind: ModelKind): Promise<void> {
  if (!await prepareChangeSelected()) return;
  if (activeSubtab !== 'providers') syncFormToSelectedModel();
  const list = listForKind(kind);
  const count = list.length + 1;
  const model: AnyModel = kind === 'text'
    ? {
        ...DEFAULT_CLEANUP_MODEL,
        id: genId(),
        name: `Cleanup ${count}`,
        providerId: '',
        regexReplacements: (DEFAULT_CLEANUP_MODEL.regexReplacements ?? []).map((r) => ({ ...r }))
      }
    : {
        ...DEFAULT_TRANSCRIBE_MODEL,
        id: genId(),
        name: `Transcribe ${count}`,
        providerId: '',
        regexReplacements: []
      };
  list.push(model);
  activeSubtab = kind;
  selectedModelIdByKind[kind] = model.id;
  renderSubtabs();
  renderModelList();
  loadSelectedModelToForm();
  persistModelStructure(kind, true);
  const nextName = await promptRename(
    kind === 'text' ? 'Name cleanup model' : 'Name transcription model',
    model.name
  );
  if (nextName) {
    model.name = nextName;
    renderModelList();
    persistModelStructure(kind);
  }
}

async function createProvider(): Promise<void> {
  if (!await prepareChangeSelected()) return;
  syncFormToSelectedProvider();
  const provider: ProviderConfig = {
    ...DEFAULT_PROVIDER,
    id: genId(),
    name: `Provider ${providers.length + 1}`
  };
  providers.push(provider);
  selectedProviderId = provider.id;
  renderProviderList();
  loadSelectedProviderToForm();
  persistProviderStructure(true);
  const nextName = await promptRename('Name provider', provider.name);
  if (nextName) {
    provider.name = nextName;
    renderProviderList();
    persistProviderStructure();
  }
}

async function switchSubtab(target: ActiveSubtab): Promise<void> {
  if (target === activeSubtab) return;
  closeModelDropdown();
  closeProviderDropdown();
  if (!await prepareChangeSelected()) return;
  activeSubtab = target;
  renderSubtabs();
  if (target === 'providers') {
    renderProviderList();
    loadSelectedProviderToForm();
  } else {
    renderModelList();
    loadSelectedModelToForm();
  }
}

// ── Init & exports ───────────────────────────────────────────────────────────

export function initModels(
  onDirtyChange: (dirty: boolean) => void,
  onSaved: (saved: Settings) => void,
  onSaveError: (message: string) => void,
  onStructureSaved: (saved: Settings) => void
): void {
  markDirtyExternal = () => {
    dirtyVersion += 1;
    onDirtyChange(readFormSnapshot() !== savedFormSnapshot);
  };

  prepareChangeSelected = async () => {
    try {
      await saveQueue;
      if (!formModified) return true;
      if (!await window.settingsAPI.confirmDiscardModel()) return false;
      const saved = await window.settingsAPI.get();
      loadModels(saved);
      onSaved(saved);
      return true;
    } catch (err) {
      onSaveError((err as Error).message ?? 'Failed to switch.');
      return false;
    }
  };

  persistModelStructure = (kind, clearCurrent = false) => {
    const snapshot = listForKind(kind).map((model) => ({
      ...model,
      regexReplacements: (model.regexReplacements ?? []).map((rule) => ({ ...rule }))
    }));
    const version = dirtyVersion;
    const run = async (): Promise<void> => {
      try {
        const saved = await window.settingsAPI.saveModelStructure(kind, snapshot);
        onStructureSaved(saved);
        if (clearCurrent && dirtyVersion === version) onSaved(saved);
      } catch (err) {
        onSaveError((err as Error).message ?? 'Failed to save model list.');
        console.error(err);
      }
    };
    saveQueue = saveQueue.then(run, run);
  };

  persistProviderStructure = (clearCurrent = false) => {
    const snapshot = providers.map((p) => ({ ...p }));
    const version = dirtyVersion;
    const run = async (): Promise<void> => {
      try {
        const saved = await window.settingsAPI.saveProviderStructure(snapshot);
        loadModels(saved);
        onStructureSaved(saved);
        if (clearCurrent && dirtyVersion === version) onSaved(saved);
      } catch (err) {
        onSaveError((err as Error).message ?? 'Failed to save providers.');
        console.error(err);
      }
    };
    saveQueue = saveQueue.then(run, run);
  };

  subtabTranscribe.addEventListener('click', () => switchSubtab('transcribe'));
  subtabText.addEventListener('click', () => switchSubtab('text'));
  subtabProviders.addEventListener('click', () => switchSubtab('providers'));

  // ── Model picker events ──
  modelTrigger.addEventListener('click', () => {
    if (isModelDropdownOpen()) closeModelDropdown();
    else openModelDropdown();
  });

  const switchModelTo = async (id: string): Promise<void> => {
    const current = getSelectedModel();
    if (id === current?.id || modelTrigger.disabled) return;
    modelTrigger.disabled = true;
    try {
      if (!await prepareChangeSelected()) return;
      selectedModelIdByKind[activeModelKind()] = id;
      renderModelList();
      loadSelectedModelToForm();
    } finally {
      modelTrigger.disabled = listForKind(activeModelKind()).length === 0;
    }
  };

  modelDropdownList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.profile-grip') || target.closest('.profile-action')) return;
    const id = target.closest<HTMLLIElement>('.profile-option')?.dataset.id;
    if (!id) return;
    closeModelDropdown();
    switchModelTo(id);
  });

  modelTrigger.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const visible = listForKind(activeModelKind());
    const current = getSelectedModel();
    const i = visible.findIndex((m) => m.id === current?.id);
    const next = visible[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) switchModelTo(next.id);
  });

  // ── Provider picker events ──
  providerTrigger.addEventListener('click', () => {
    if (isProviderDropdownOpen()) closeProviderDropdown();
    else openProviderDropdown();
  });

  const switchProviderTo = async (id: string): Promise<void> => {
    const current = getSelectedProvider();
    if (id === current?.id || providerTrigger.disabled) return;
    providerTrigger.disabled = true;
    try {
      if (!await prepareChangeSelected()) return;
      selectedProviderId = id;
      renderProviderList();
      loadSelectedProviderToForm();
    } finally {
      providerTrigger.disabled = false;
    }
  };

  providerDropdownList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.profile-grip') || target.closest('.profile-action')) return;
    const id = target.closest<HTMLLIElement>('.profile-option')?.dataset.id;
    if (!id) return;
    closeProviderDropdown();
    switchProviderTo(id);
  });

  providerTrigger.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const current = getSelectedProvider();
    const i = providers.findIndex((p) => p.id === current?.id);
    const next = providers[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) switchProviderTo(next.id);
  });

  document.addEventListener('mousedown', (e) => {
    if (isModelDropdownOpen() && !modelPicker.contains(e.target as Node)) closeModelDropdown();
    if (isProviderDropdownOpen() && !providerPicker.contains(e.target as Node)) closeProviderDropdown();
  });

  modelPicker.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isModelDropdownOpen()) {
      closeModelDropdown();
      modelTrigger.focus();
    }
  });

  providerPicker.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isProviderDropdownOpen()) {
      closeProviderDropdown();
      providerTrigger.focus();
    }
  });

  initListReorder(modelDropdownList, commitModelOrderFromDom);
  initListReorder(providerDropdownList, commitProviderOrderFromDom);

  addModelBtn.addEventListener('click', () => createModel(activeModelKind()));
  addFirstModelBtn.addEventListener('click', () => createModel(activeModelKind()));
  addProviderBtn.addEventListener('click', createProvider);
  addFirstProviderBtn.addEventListener('click', createProvider);

  modelFields.customArgs.addEventListener('input', checkCustomArgsJson);
  modelFields.customArgs.addEventListener('keydown', handleJsonTextareaTab);
  formatCustomArgsBtn.addEventListener('click', formatCustomArgsJson);

  addModelReplacementBtn.addEventListener('click', () => {
    if (addModelReplacementBtn.disabled) return;
    addModelReplacementRow({ pattern: '', replacement: '' });
    markDirtyExternal();
    modelReplacementList.querySelector<HTMLInputElement>('.profile-replacement-row:last-child .profile-replacement-pattern')?.focus();
  });

  modelFields.endpointType.addEventListener('change', () => {
    allModelIds = [];
    hideModelIdDropdown();
    syncGuidance();
  });

  modelFields.providerId.addEventListener('change', () => {
    allModelIds = [];
    hideModelIdDropdown();
  });

  copyPromptBtn.addEventListener('click', () => {
    navigator.clipboard
      .writeText(effectivePrompt())
      .then(() => {
        copyIcon.classList.add('hidden');
        copyDoneIcon.classList.remove('hidden');
        window.clearTimeout(copyResetTimer);
        copyResetTimer = window.setTimeout(() => {
          copyIcon.classList.remove('hidden');
          copyDoneIcon.classList.add('hidden');
        }, 1200);
      })
      .catch(() => {});
  });

  modelFields.prompt.addEventListener('input', syncCopyButton);

  revealBtn.addEventListener('click', () => {
    const isHidden = providerFields.apiKey.type === 'password';
    providerFields.apiKey.type = isHidden ? 'text' : 'password';
    eyeShow.classList.toggle('hidden', isHidden);
    eyeHide.classList.toggle('hidden', !isHidden);
  });

  providerFields.baseURL.addEventListener('focus', renderURLDropdown);
  providerFields.baseURL.addEventListener('input', renderURLDropdown);
  providerFields.baseURL.addEventListener('blur', hideURLDropdown);

  providerFields.baseURL.addEventListener('keydown', (e) => {
    if (!baseURLDropdown.classList.contains('open')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActiveURL(+1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActiveURL(-1);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (!providerFields.baseURL.value.trim() && activeURLIdx < 0) return;
      const items = baseURLDropdown.querySelectorAll<HTMLLIElement>('.base-url-option');
      const selected = items[activeURLIdx >= 0 ? activeURLIdx : 0];
      if (selected) {
        if (e.key === 'Enter') e.preventDefault();
        selectURL(selected.textContent ?? '');
      }
    } else if (e.key === 'Escape') {
      hideURLDropdown();
    }
  });

  refreshModelsBtn.addEventListener('click', () => {
    allModelIds = [];
    fetchModels();
  });

  modelFields.model.addEventListener('focus', () => {
    if (allModelIds.length > 0) renderModelIdDropdown(modelFields.model.value);
    else fetchModels();
  });
  modelFields.model.addEventListener('blur', () => setTimeout(hideModelIdDropdown, 120));
  modelFields.model.addEventListener('input', () => {
    if (allModelIds.length > 0) renderModelIdDropdown(modelFields.model.value);
  });

  modelFields.model.addEventListener('keydown', (e) => {
    if (!modelIdDropdown.classList.contains('open')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActiveModelId(+1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActiveModelId(-1);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (e.key === 'Enter' && activeIdx < 0) return;
      if (e.key === 'Tab' && !modelFields.model.value.trim() && activeIdx < 0) return;
      const items = modelIdDropdown.querySelectorAll<HTMLLIElement>('.model-option');
      const selected = items[activeIdx >= 0 ? activeIdx : 0];
      if (selected) {
        if (e.key === 'Enter') e.preventDefault();
        selectModelId(selected.textContent ?? '');
      }
    } else if (e.key === 'Escape') {
      hideModelIdDropdown();
    }
  });

  for (const el of Object.values(modelFields)) {
    const event = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(event, markDirtyExternal);
  }
  for (const el of Object.values(providerFields)) {
    el.addEventListener('input', markDirtyExternal);
  }
}

export function loadModels(s: Settings): void {
  providers = (s.providers ?? []).map((p) => ({ ...p }));
  transcriptionModels = (s.transcriptionModels ?? []).map((model) => ({
    ...model,
    ...(model.customArgs ? { customArgs: structuredClone(model.customArgs) } : {}),
    regexReplacements: (model.regexReplacements ?? []).map((rule) => ({ ...rule }))
  }));
  cleanupModels = (s.cleanupModels ?? []).map((model) => ({
    ...model,
    ...(model.customArgs ? { customArgs: structuredClone(model.customArgs) } : {}),
    regexReplacements: (model.regexReplacements ?? []).map((rule) => ({ ...rule }))
  }));
  if (!providers.some((p) => p.id === selectedProviderId)) {
    selectedProviderId = providers[0]?.id ?? '';
  }
  if (!transcriptionModels.some((m) => m.id === selectedModelIdByKind.transcribe)) {
    selectedModelIdByKind.transcribe = transcriptionModels[0]?.id ?? '';
  }
  if (!cleanupModels.some((m) => m.id === selectedModelIdByKind.text)) {
    selectedModelIdByKind.text = cleanupModels[0]?.id ?? '';
  }
  renderSubtabs();
  renderModelList();
  renderProviderList();
  if (activeSubtab === 'providers') loadSelectedProviderToForm();
  else loadSelectedModelToForm();
}

export type ActiveDraft =
  | { target: 'provider'; provider: ProviderConfig }
  | { target: 'model'; kind: ModelKind; model: AnyModel };

export function selectedDraft(): ActiveDraft | null {
  if (activeSubtab === 'providers') {
    const active = getSelectedProvider();
    if (!active) return null;
    syncFormToSelectedProvider();
    return { target: 'provider', provider: { ...active } };
  }

  const active = getSelectedModel();
  if (!active) return null;
  if (!checkCustomArgsJson()) {
    throw new Error('Fix invalid custom arguments JSON before saving.');
  }
  const rows = [...modelReplacementList.querySelectorAll<HTMLElement>('.profile-replacement-row')];
  let invalid = false;
  for (const row of rows) {
    const ok = checkModelReplacementPattern(
      row.querySelector<HTMLInputElement>('.profile-replacement-pattern')!,
      row.querySelector<HTMLElement>('.profile-replacement-error')!
    );
    if (!ok) invalid = true;
  }
  if (invalid) throw new Error('Fix invalid regex replacement patterns before saving.');
  syncFormToSelectedModel();
  validateModelReplacements(active.regexReplacements);
  return {
    target: 'model',
    kind: activeModelKind(),
    model: {
      ...active,
      regexReplacements: (active.regexReplacements ?? []).map((rule) => ({ ...rule }))
    }
  };
}

export function flushModelSave(): Promise<void> {
  return saveQueue;
}

export function currentModelDirtyVersion(): number {
  return dirtyVersion;
}

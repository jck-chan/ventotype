import { app } from 'electron';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { openSync, fsyncSync, closeSync } from 'node:fs';
import {
  AppSettings,
  CleanupModel,
  DEFAULT_MODE,
  DEFAULT_PROVIDER,
  DEFAULT_TRANSCRIBE_MODEL,
  defaultSettingsFor,
  JsonObject,
  JsonValue,
  ModeConfig,
  ModelKind,
  ModelsData,
  ModesData,
  ProviderConfig,
  ProvidersData,
  ReasoningEffort,
  Settings,
  TextEndpointType,
  TranscriptionModel
} from '@shared/types';
import { readJsonFile, writeJsonAtomic } from '../user-data/json-io';
import { userDataPaths } from '../user-data/paths';
import { runUserDataMigrations } from '../user-data/runner';
import { validateModelReplacements } from '@shared/model-replacements';
import { createTextReplacementSet, readTextReplacementSets, validateTextReplacementSets, writeTextReplacementSets } from './text-replacement-sets';

const DEFAULTS: Settings = defaultSettingsFor(process.platform);
const revision = (sets: Settings['textReplacementSets']): string =>
  createHash('sha256').update(JSON.stringify(sets)).digest('hex');

const VALID_REASONING_EFFORTS = new Set<ReasoningEffort>([
  '', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'
]);

type StoreEvents = {
  change: (next: Settings, prev: Settings) => void;
};

function sanitizeProvider(provider: ProviderConfig): ProviderConfig {
  return {
    id: provider.id,
    name: provider.name,
    baseURL: (provider.baseURL ?? '').trim(),
    apiKey: (provider.apiKey ?? '').trim()
  };
}

function sanitizeCustomArgs(value: unknown): JsonObject | undefined {
  if (value === undefined || value === null) return undefined;

  let obj: Record<string, unknown>;
  if (Array.isArray(value)) {
    // Migrate legacy `{ key, value }[]` array format into a plain JSON object.
    obj = {};
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const key = typeof (item as { key?: unknown }).key === 'string'
        ? (item as { key: string }).key.trim()
        : '';
      if (!key) continue;
      obj[key] = (item as { value?: unknown }).value ?? '';
    }
  } else if (typeof value === 'object') {
    obj = value as Record<string, unknown>;
  } else {
    throw new Error('Custom arguments must be a JSON object.');
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(obj);
  } catch {
    throw new Error('Custom arguments must be JSON-serializable.');
  }
  if (!serialized) {
    throw new Error('Custom arguments must be JSON-serializable.');
  }
  if (serialized.length > 20_000) {
    throw new Error('Custom arguments JSON is too large.');
  }
  const parsed = JSON.parse(serialized) as JsonObject;
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

function sanitizeTranscriptionModel(model: TranscriptionModel): TranscriptionModel {
  const customArgs = sanitizeCustomArgs(model.customArgs);
  return {
    id: model.id,
    name: model.name,
    type: model.type,
    providerId: model.providerId ?? '',
    model: model.model ?? '',
    language: model.language ?? '',
    ...(model.prompt !== undefined ? { prompt: model.prompt } : {}),
    ...(customArgs ? { customArgs } : {}),
    regexReplacements: validateModelReplacements(model.regexReplacements)
  };
}

const VALID_TEXT_ENDPOINTS = new Set<TextEndpointType>([
  'openai-chat',
  'openai-tool',
  'vercel-chat',
  'vercel-tool'
]);

function sanitizeCleanupModel(model: CleanupModel): CleanupModel {
  const type: TextEndpointType = VALID_TEXT_ENDPOINTS.has(model.type) ? model.type : 'openai-chat';
  const reasoningEffort: ReasoningEffort =
    model.reasoningEffort && VALID_REASONING_EFFORTS.has(model.reasoningEffort)
      ? model.reasoningEffort
      : '';
  const customArgs = sanitizeCustomArgs(model.customArgs);
  return {
    id: model.id,
    name: model.name,
    type,
    providerId: model.providerId ?? '',
    model: model.model ?? '',
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(model.prompt !== undefined ? { prompt: model.prompt } : {}),
    ...(customArgs ? { customArgs } : {}),
    regexReplacements: validateModelReplacements(model.regexReplacements)
  };
}

function reconcileModelsWithProviders(
  transcriptionModels: TranscriptionModel[],
  cleanupModels: CleanupModel[],
  providers: ProviderConfig[]
): { transcriptionModels: TranscriptionModel[]; cleanupModels: CleanupModel[] } {
  const providerIds = new Set(providers.map((p) => p.id));
  return {
    transcriptionModels: transcriptionModels.map((m) => ({
      ...m,
      providerId: providerIds.has(m.providerId) ? m.providerId : ''
    })),
    cleanupModels: cleanupModels.map((m) => ({
      ...m,
      providerId: providerIds.has(m.providerId) ? m.providerId : ''
    }))
  };
}

function reconcileModesWithModels(
  modes: ModeConfig[],
  transcriptionModels: TranscriptionModel[],
  cleanupModels: CleanupModel[]
): ModeConfig[] {
  const transcribeIds = new Set(transcriptionModels.map((m) => m.id));
  const cleanupIds = new Set(cleanupModels.map((m) => m.id));

  return modes.map((mode) => ({
    ...mode,
    transcriptionModelId: transcribeIds.has(mode.transcriptionModelId)
      ? mode.transcriptionModelId
      : '',
    cleanupModelId: mode.cleanupModelId && cleanupIds.has(mode.cleanupModelId)
      ? mode.cleanupModelId
      : null
  }));
}

export class SettingsStore extends EventEmitter {
  private readonly storeDir: string;
  private readonly settingsPath: string;
  private readonly providersPath: string;
  private readonly modelsPath: string;
  private readonly modesPath: string;
  private readonly textReplacementsDir: string;
  private readonly textReplacementsMetadata: string;
  private current: Settings;

  constructor() {
    super();
    const electronUserDataDir = app.getPath('userData');
    runUserDataMigrations(electronUserDataDir);
    const paths = userDataPaths(electronUserDataDir);
    this.storeDir = paths.storeDir;
    this.settingsPath = paths.settings;
    this.providersPath = paths.providers;
    this.modelsPath = paths.models;
    this.modesPath = paths.modes;
    this.textReplacementsDir = paths.textReplacementsDir;
    this.textReplacementsMetadata = paths.textReplacementsMetadata;
    this.current = this.load();
  }

  get value(): Settings {
    return { ...this.current };
  }

  get dataDir(): string {
    return this.storeDir;
  }

  get ruleSetsDir(): string {
    return this.textReplacementsDir;
  }

  ensureFile(): string {
    if (!readJsonFile(this.settingsPath)) this.saveAppSettings(this.current);
    if (!readJsonFile(this.providersPath)) this.saveProviders(this.current);
    if (!readJsonFile(this.modelsPath)) this.saveModels(this.current);
    if (!readJsonFile(this.modesPath)) this.saveModes(this.current);
    return this.settingsPath;
  }

  update(patch: Partial<Settings>): Settings {
    if (patch.textReplacementSets !== undefined) this.refreshTextReplacementSets();
    const prev = this.current;
    const textReplacementSets = patch.textReplacementSets === undefined
      ? prev.textReplacementSets
      : validateTextReplacementSets(patch.textReplacementSets);
    if (patch.textReplacementSets !== undefined &&
        patch.textReplacementSetsRevision !== prev.textReplacementSetsRevision) {
      throw new Error('Rule set files changed outside Settings. Reload the Text replacements tab before saving.');
    }
    const providers = patch.providers === undefined
      ? prev.providers
      : patch.providers.map(sanitizeProvider);
    const rawTranscription = patch.transcriptionModels === undefined
      ? prev.transcriptionModels
      : patch.transcriptionModels.map(sanitizeTranscriptionModel);
    const rawCleanup = patch.cleanupModels === undefined
      ? prev.cleanupModels
      : patch.cleanupModels.map(sanitizeCleanupModel);
    const { transcriptionModels, cleanupModels } = reconcileModelsWithProviders(
      rawTranscription, rawCleanup, providers
    );
    const rawModes = patch.modes === undefined ? prev.modes : patch.modes;
    const modes = reconcileModesWithModels(rawModes, transcriptionModels, cleanupModels);
    const activeModeId = patch.activeModeId ?? prev.activeModeId;
    const next: Settings = {
      ...prev, ...patch, providers, transcriptionModels, cleanupModels, modes, activeModeId, textReplacementSets,
      textReplacementSetsRevision: revision(textReplacementSets)
    };
    if (patch.textReplacementSets !== undefined) {
      writeTextReplacementSets(this.textReplacementsDir, this.textReplacementsMetadata,
        prev.textReplacementSets, next.textReplacementSets);
    }
    if (['toggleShortcut', 'cancelShortcut', 'audioFormat', 'useBuiltInMicOnly',
      'warmUpOnRecord', 'typingMode', 'copyToClipboard', 'historyRetentionHours'].some((key) => key in patch)) this.saveAppSettings(next);
    if (patch.providers !== undefined) this.saveProviders(next);
    const modelsChanged =
      patch.providers !== undefined ||
      patch.transcriptionModels !== undefined ||
      patch.cleanupModels !== undefined;
    if (modelsChanged) this.saveModels(next);
    if (patch.modes !== undefined || patch.activeModeId !== undefined || modelsChanged) {
      this.saveModes(next);
    }
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  updateActiveProvider(provider: ProviderConfig): Settings {
    if (typeof provider.id !== 'string' || typeof provider.name !== 'string') {
      throw new Error('A provider needs an ID and name.');
    }
    const prev = this.current;
    const validated = sanitizeProvider(provider);
    const providers = prev.providers.some((p) => p.id === validated.id)
      ? prev.providers.map((p) => (p.id === validated.id ? validated : p))
      : [...prev.providers, validated];
    const next: Settings = { ...prev, providers };
    this.saveProviders(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  /** Persist provider list order, names, additions, and deletions without writing the open form. */
  updateProviderStructure(incoming: ProviderConfig[]): Settings {
    if (!Array.isArray(incoming) ||
        new Set(incoming.map((p) => p.id)).size !== incoming.length) {
      throw new Error('Invalid provider list.');
    }
    const prev = this.current;
    const existing = new Map(prev.providers.map((p) => [p.id, p]));
    const providers = incoming.map((item) => {
      if (typeof item.id !== 'string' || typeof item.name !== 'string') {
        throw new Error('A provider needs an ID and name.');
      }
      const source = existing.get(item.id) ?? item;
      return sanitizeProvider({ ...source, id: item.id, name: item.name });
    });
    const { transcriptionModels, cleanupModels } = reconcileModelsWithProviders(
      prev.transcriptionModels, prev.cleanupModels, providers
    );
    const next: Settings = { ...prev, providers, transcriptionModels, cleanupModels };
    this.saveProviders(next);
    this.saveModels(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  updateActiveModel(kind: ModelKind, model: TranscriptionModel | CleanupModel): Settings {
    const prev = this.current;
    let transcriptionModels = prev.transcriptionModels;
    let cleanupModels = prev.cleanupModels;

    if (kind === 'transcribe') {
      const validated = sanitizeTranscriptionModel(model as TranscriptionModel);
      transcriptionModels = prev.transcriptionModels.some((m) => m.id === validated.id)
        ? prev.transcriptionModels.map((m) => (m.id === validated.id ? validated : m))
        : [...prev.transcriptionModels, validated];
    } else {
      const validated = sanitizeCleanupModel(model as CleanupModel);
      cleanupModels = prev.cleanupModels.some((m) => m.id === validated.id)
        ? prev.cleanupModels.map((m) => (m.id === validated.id ? validated : m))
        : [...prev.cleanupModels, validated];
    }

    const reconciled = reconcileModelsWithProviders(transcriptionModels, cleanupModels, prev.providers);
    const modes = reconcileModesWithModels(prev.modes, reconciled.transcriptionModels, reconciled.cleanupModels);
    const next: Settings = { ...prev, ...reconciled, modes };
    this.saveModels(next);
    this.saveModes(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  /** Persist list order, names, additions, and deletions for one model category without writing the open form. */
  updateModelStructure(kind: ModelKind, incoming: (TranscriptionModel | CleanupModel)[]): Settings {
    if (!Array.isArray(incoming) ||
        new Set(incoming.map((m) => m.id)).size !== incoming.length) {
      throw new Error('Invalid model list.');
    }

    const prev = this.current;
    let transcriptionModels = prev.transcriptionModels;
    let cleanupModels = prev.cleanupModels;

    if (kind === 'transcribe') {
      const existing = new Map(prev.transcriptionModels.map((m) => [m.id, m]));
      transcriptionModels = (incoming as TranscriptionModel[]).map((item) => {
        if (typeof item.id !== 'string' || typeof item.name !== 'string') {
          throw new Error('A model needs an ID and name.');
        }
        const source = existing.get(item.id) ?? item;
        return sanitizeTranscriptionModel({ ...source, id: item.id, name: item.name });
      });
    } else {
      const existing = new Map(prev.cleanupModels.map((m) => [m.id, m]));
      cleanupModels = (incoming as CleanupModel[]).map((item) => {
        if (typeof item.id !== 'string' || typeof item.name !== 'string') {
          throw new Error('A model needs an ID and name.');
        }
        const source = existing.get(item.id) ?? item;
        return sanitizeCleanupModel({ ...source, id: item.id, name: item.name });
      });
    }

    const reconciled = reconcileModelsWithProviders(transcriptionModels, cleanupModels, prev.providers);
    const modes = reconcileModesWithModels(prev.modes, reconciled.transcriptionModels, reconciled.cleanupModels);
    const next: Settings = { ...prev, ...reconciled, modes };
    this.saveModels(next);
    this.saveModes(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  updateModes(incoming: ModeConfig[], activeModeId: string): Settings {
    if (!Array.isArray(incoming) ||
        new Set(incoming.map((m) => m.id)).size !== incoming.length ||
        (incoming.length > 0 && !incoming.some((m) => m.id === activeModeId))) {
      throw new Error('Invalid mode list.');
    }
    const prev = this.current;
    const validated: ModeConfig[] = incoming.map((mode) => {
      if (typeof mode.id !== 'string' || typeof mode.name !== 'string') {
        throw new Error('A mode needs an ID and name.');
      }
      return {
        id: mode.id,
        name: mode.name,
        transcriptionModelId: typeof mode.transcriptionModelId === 'string' ? mode.transcriptionModelId : '',
        cleanupModelId: typeof mode.cleanupModelId === 'string' && mode.cleanupModelId ? mode.cleanupModelId : null
      };
    });
    const modes = reconcileModesWithModels(validated, prev.transcriptionModels, prev.cleanupModels);
    const nextActiveId = modes.some((m) => m.id === activeModeId) ? activeModeId : '';
    const next: Settings = { ...prev, modes, activeModeId: nextActiveId };
    this.saveModes(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  setActiveModeId(id: string): Settings {
    if (!this.current.modes.some((mode) => mode.id === id)) {
      throw new Error('Mode not found.');
    }
    const prev = this.current;
    const next = { ...prev, activeModeId: id };
    this.saveModes(next);
    this.current = next;
    this.emit('change', next, prev);
    return { ...next };
  }

  createTextReplacementSet(): Settings {
    this.refreshTextReplacementSets();
    const prev = this.current;
    createTextReplacementSet(this.textReplacementsDir, this.textReplacementsMetadata);
    this.refreshTextReplacementSets();
    this.emit('change', this.current, prev);
    return { ...this.current };
  }

  on<K extends keyof StoreEvents>(event: K, listener: StoreEvents[K]): this {
    return super.on(event, listener);
  }

  private load(): Settings {
    const appSettings = readJsonFile<Partial<AppSettings>>(this.settingsPath) ?? {};
    const providersData = readJsonFile<Partial<ProvidersData>>(this.providersPath) ?? {};
    const modelsData = readJsonFile<Partial<ModelsData>>(this.modelsPath) ?? {};
    const modesData = readJsonFile<Partial<ModesData>>(this.modesPath) ?? {};
    const textReplacementSetErrors: Settings['textReplacementSetErrors'] = [];
    const textReplacementSets = readTextReplacementSets(this.textReplacementsDir,
      this.textReplacementsMetadata, (error) => textReplacementSetErrors.push(error));

    const providers = (
      Array.isArray(providersData.providers)
        ? providersData.providers
        : [{ ...DEFAULT_PROVIDER }]
    ).map(sanitizeProvider);

    const rawTranscription = (
      Array.isArray(modelsData.transcriptionModels)
        ? modelsData.transcriptionModels
        : [{ ...DEFAULT_TRANSCRIBE_MODEL, providerId: providers[0]?.id ?? '', regexReplacements: [] }]
    ).map(sanitizeTranscriptionModel);
    const rawCleanup = (modelsData.cleanupModels ?? []).map(sanitizeCleanupModel);
    const { transcriptionModels, cleanupModels } = reconcileModelsWithProviders(
      rawTranscription, rawCleanup, providers
    );

    const rawModes = Array.isArray(modesData.modes)
      ? modesData.modes
      : [{ ...DEFAULT_MODE, transcriptionModelId: transcriptionModels[0]?.id ?? '' }];
    const modes = reconcileModesWithModels(rawModes, transcriptionModels, cleanupModels);
    const activeModeId = modes.some((m) => m.id === modesData.activeModeId)
      ? modesData.activeModeId!
      : (modes[0]?.id ?? '');

    return {
      ...DEFAULTS,
      ...appSettings,
      providers,
      transcriptionModels,
      cleanupModels,
      modes,
      activeModeId,
      textReplacementSets,
      textReplacementSetErrors,
      textReplacementSetsRevision: revision(textReplacementSets)
    };
  }

  private saveAppSettings(settings: AppSettings): void {
    writeJsonAtomic(this.settingsPath, {
      toggleShortcut: settings.toggleShortcut,
      cancelShortcut: settings.cancelShortcut,
      audioFormat: settings.audioFormat,
      useBuiltInMicOnly: settings.useBuiltInMicOnly,
      warmUpOnRecord: settings.warmUpOnRecord,
      typingMode: settings.typingMode,
      copyToClipboard: settings.copyToClipboard,
      historyRetentionHours: settings.historyRetentionHours
    });
    this.fsyncDirectoryBestEffort(this.storeDir);
  }

  refreshTextReplacementSets(): void {
    const textReplacementSetErrors: Settings['textReplacementSetErrors'] = [];
    const textReplacementSets = readTextReplacementSets(this.textReplacementsDir,
      this.textReplacementsMetadata, (error) => textReplacementSetErrors.push(error));
    this.current = {
      ...this.current,
      textReplacementSets,
      textReplacementSetErrors,
      textReplacementSetsRevision: revision(textReplacementSets)
    };
  }

  private saveProviders(settings: ProvidersData): void {
    writeJsonAtomic(this.providersPath, {
      providers: settings.providers
    });
    this.fsyncDirectoryBestEffort(this.storeDir);
  }

  private saveModels(settings: ModelsData): void {
    writeJsonAtomic(this.modelsPath, {
      transcriptionModels: settings.transcriptionModels,
      cleanupModels: settings.cleanupModels
    });
    this.fsyncDirectoryBestEffort(this.storeDir);
  }

  private saveModes(settings: ModesData): void {
    writeJsonAtomic(this.modesPath, {
      modes: settings.modes,
      activeModeId: settings.activeModeId
    });
    this.fsyncDirectoryBestEffort(this.storeDir);
  }

  private fsyncDirectoryBestEffort(dir: string): void {
    let fd: number | undefined;

    try {
      fd = openSync(dir, 'r');
      fsyncSync(fd);
    } catch {
      // Some platforms/filesystems do not allow directory fsync.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}

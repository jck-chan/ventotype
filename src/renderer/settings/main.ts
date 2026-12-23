import '@fontsource-variable/source-serif-4';
import {
  CleanupModel,
  DictationError,
  HistoryEntry,
  HistorySummary,
  ModeConfig,
  ModelKind,
  PlaygroundRunResult,
  ProviderConfig,
  Settings,
  TranscriptionModel
} from '@shared/types';
import { PermissionId, PermissionState } from '@shared/permissions';
import {
  appSettingsPatch,
  initAppSettings,
  loadAppSettings,
  openAtLoginValue
} from './app-settings';
import { initInfoTips } from './info-tip';
import { initHistory, loadHistory } from './history';
import { initLastError } from './last-error';
import { initModes, loadModes } from './modes';
import {
  captureSavedSnapshot,
  currentModelDirtyVersion,
  flushModelSave,
  initModels,
  loadModels,
  selectedDraft,
  setModelModified
} from './models';
import { initPermissions } from './permissions';
import { initPlayground, loadPlaygroundModes } from './playground';
import { initTabs } from './tabs';
import { initTextReplacements, loadTextReplacements } from './text-replacements';

declare global {
  interface Window {
    settingsAPI: {
      get: () => Promise<Settings>;
      set: (patch: Partial<Settings>) => Promise<Settings>;
      saveActiveProvider: (provider: ProviderConfig) => Promise<Settings>;
      saveProviderStructure: (providers: ProviderConfig[]) => Promise<Settings>;
      saveActiveModel: (kind: ModelKind, model: TranscriptionModel | CleanupModel) => Promise<Settings>;
      saveModelStructure: (kind: ModelKind, models: (TranscriptionModel | CleanupModel)[]) => Promise<Settings>;
      saveModes: (modes: ModeConfig[], activeModeId: string) => Promise<Settings>;
      setActiveMode: (id: string) => Promise<Settings>;
      confirmDiscardModel: () => Promise<boolean>;
      setDirty: (dirty: boolean) => void;
      openTextReplacementsFolder: () => Promise<string>;
      createTextReplacementSet: () => Promise<Settings>;
      refreshTextReplacementSets: () => Promise<Settings>;
      openLogFile: () => Promise<void>;
      openUserDataFolder: () => Promise<void>;
      listModels: (baseURL: string, apiKey: string, type: string) => Promise<string[]>;
      getLoginItem: () => Promise<boolean>;
      setLoginItem: (enable: boolean) => Promise<void>;
      getLastError: () => Promise<DictationError | null>;
      dismissLastError: () => Promise<void>;
      onLastErrorChanged: (cb: (error: DictationError) => void) => void;
      setCapturingShortcut: (capturing: boolean) => Promise<void>;
      onFnShortcut: (cb: (accelerator: string) => void) => void;
      getPermissions: () => Promise<PermissionState[]>;
      requestPermission: (id: PermissionId) => Promise<PermissionState>;
      openPermissionSettings: (id: PermissionId) => Promise<void>;
      playgroundTranscribe: (
        audio: ArrayBuffer,
        mimeType: string,
        modeId: string
      ) => Promise<PlaygroundRunResult>;
      listHistory: () => Promise<HistorySummary[]>;
      getHistoryEntry: (id: string) => Promise<HistoryEntry | null>;
      readHistoryAudio: (id: string) => Promise<{
        data: Uint8Array;
        mimeType: string;
        suggestedFileName: string;
      } | null>;
      exportHistoryAudio: (id: string) => Promise<boolean>;
      deleteHistoryEntry: (id: string) => Promise<boolean>;
      clearHistory: (includePinned?: boolean) => Promise<number>;
      setHistoryPinned: (id: string, pinned: boolean) => Promise<HistorySummary | null>;
      openHistoryFolder: () => Promise<string>;
      onHistoryChanged: (cb: (summaries: HistorySummary[]) => void) => void;
    };
  }
}

const statusEl = document.getElementById('status') as HTMLSpanElement;

let modelDirty = false;
let appSavePromise: Promise<void> = Promise.resolve();

function refreshDirtyState(): void {
  document.title = modelDirty ? 'VentoType *' : 'VentoType';
  setModelModified(modelDirty);
  window.settingsAPI.setDirty(modelDirty);
}

function setDirtyState(dirty: boolean): void {
  modelDirty = dirty;
  refreshDirtyState();
}

function markAppSettingsDirty(): void {
  const patch = appSettingsPatch();
  const openAtLogin = openAtLoginValue();
  appSavePromise = appSavePromise.then(async () => {
    await Promise.all([
      window.settingsAPI.set(patch),
      window.settingsAPI.setLoginItem(openAtLogin)
    ]);
  }).catch((err) => {
    showStatus((err as Error).message || 'Failed to save settings.', 'err');
  });
}

function markClean(): void {
  modelDirty = false;
  refreshDirtyState();
}

let statusTimer: ReturnType<typeof setTimeout> | null = null;

function showStatus(msg: string, type: 'ok' | 'err'): void {
  statusEl.textContent = msg;
  statusEl.className = `status-msg ${type}`;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusEl.textContent = '';
    statusEl.className = 'status-msg';
  }, 3000);
}

async function load(): Promise<void> {
  try {
    const [s, openAtLogin] = await Promise.all([
      window.settingsAPI.get(),
      window.settingsAPI.getLoginItem()
    ]);
    loadModes(s);
    loadModels(s);
    loadAppSettings(s, openAtLogin);
    loadTextReplacements(s);
    loadPlaygroundModes(s);
    await loadHistory();
    markClean();
  } catch (err) {
    showStatus('Failed to load settings.', 'err');
    console.error(err);
  }
}

async function save(): Promise<void> {
  try {
    await flushModelSave();
    const version = currentModelDirtyVersion();
    const draft = selectedDraft();
    if (!draft) return;
    const saved = draft.target === 'provider'
      ? await window.settingsAPI.saveActiveProvider(draft.provider)
      : await window.settingsAPI.saveActiveModel(draft.kind, draft.model);
    if (draft.target === 'provider') loadModels(saved);
    loadModes(saved);
    loadPlaygroundModes(saved);
    if (currentModelDirtyVersion() === version) {
      captureSavedSnapshot();
      modelDirty = false;
    }
    refreshDirtyState();
    showStatus(draft.target === 'provider' ? 'Provider saved.' : 'Model saved.', 'ok');
  } catch (err) {
    showStatus((err as Error).message ?? 'Failed to save.', 'err');
    console.error(err);
  }
}

initTabs();
initInfoTips();
initLastError();
initPermissions();
initPlayground();
initHistory(showStatus);
initAppSettings(markAppSettingsDirty);
initTextReplacements(showStatus);

initModes(
  (saved) => {
    loadPlaygroundModes(saved);
  },
  (message) => {
    showStatus(message, 'err');
  }
);

initModels(
  setDirtyState,
  (saved) => {
    modelDirty = false;
    refreshDirtyState();
    loadModes(saved);
    loadPlaygroundModes(saved);
  },
  (message) => {
    modelDirty = true;
    refreshDirtyState();
    showStatus(message, 'err');
  },
  (saved) => {
    loadModes(saved);
    loadPlaygroundModes(saved);
  }
);

document.addEventListener('keydown', (e) => {
  if (((navigator.platform.startsWith('Mac') && e.metaKey) ||
      (!navigator.platform.startsWith('Mac') && e.ctrlKey)) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
  }
});

load();

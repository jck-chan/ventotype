/**
 * Preload for the settings window.
 * Intentionally avoids @shared imports so Rollup emits a single self-contained
 * file — sandboxed preloads cannot require() split chunk files.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('settingsAPI', {
  get: () => ipcRenderer.invoke('settings:get'),
  set: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
  saveActiveProvider: (provider: unknown) =>
    ipcRenderer.invoke('settings:save-active-provider', provider),
  saveProviderStructure: (providers: unknown) =>
    ipcRenderer.invoke('settings:save-provider-structure', providers),
  saveActiveModel: (kind: string, model: unknown) =>
    ipcRenderer.invoke('settings:save-active-model', kind, model),
  saveModelStructure: (kind: string, models: unknown) =>
    ipcRenderer.invoke('settings:save-model-structure', kind, models),
  saveModes: (modes: unknown, activeModeId: unknown) =>
    ipcRenderer.invoke('settings:save-modes', modes, activeModeId),
  setActiveMode: (id: string) => ipcRenderer.invoke('settings:set-active-mode', id),
  confirmDiscardModel: () => ipcRenderer.invoke('settings:confirm-discard-model'),
  setDirty: (dirty: boolean) => ipcRenderer.send('settings:set-dirty', dirty),
  openTextReplacementsFolder: () => ipcRenderer.invoke('text-replacements:open-folder'),
  createTextReplacementSet: () => ipcRenderer.invoke('text-replacements:create-set'),
  refreshTextReplacementSets: () => ipcRenderer.invoke('text-replacements:refresh'),
  openLogFile: () => ipcRenderer.invoke('shell:open-log-file'),
  openUserDataFolder: () => ipcRenderer.invoke('shell:open-user-data-folder'),
  listModels: (baseURL: string, apiKey: string, type: string) =>
    ipcRenderer.invoke('api:list-models', baseURL, apiKey, type),
  getLoginItem: () => ipcRenderer.invoke('app:get-login-item'),
  setLoginItem: (enable: boolean) => ipcRenderer.invoke('app:set-login-item', enable),
  getLastError: () => ipcRenderer.invoke('dictation:get-last-error'),
  dismissLastError: () => ipcRenderer.invoke('dictation:dismiss-last-error'),
  onLastErrorChanged: (cb: (error: unknown) => void) => {
    ipcRenderer.on('dictation:last-error-changed', (_e, error: unknown) => cb(error));
  },
  setCapturingShortcut: (capturing: boolean) =>
    ipcRenderer.invoke('shortcuts:set-capturing', capturing),
  onFnShortcut: (cb: (accelerator: string) => void) => {
    ipcRenderer.on('shortcuts:fn-pressed', (_e, accelerator: string) => cb(accelerator));
  },
  getPermissions: () => ipcRenderer.invoke('permissions:get-all'),
  requestPermission: (id: string) => ipcRenderer.invoke('permissions:request', id),
  openPermissionSettings: (id: string) => ipcRenderer.invoke('permissions:open-settings', id),
  playgroundTranscribe: (audio: ArrayBuffer, mimeType: string, modeId: string) =>
    ipcRenderer.invoke('playground:transcribe', audio, mimeType, modeId),
  listHistory: () => ipcRenderer.invoke('history:list'),
  getHistoryEntry: (id: string) => ipcRenderer.invoke('history:get', id),
  readHistoryAudio: (id: string) => ipcRenderer.invoke('history:read-audio', id),
  exportHistoryAudio: (id: string) => ipcRenderer.invoke('history:export-audio', id),
  deleteHistoryEntry: (id: string) => ipcRenderer.invoke('history:delete', id),
  clearHistory: (includePinned?: boolean) => ipcRenderer.invoke('history:clear-all', includePinned),
  setHistoryPinned: (id: string, pinned: boolean) =>
    ipcRenderer.invoke('history:set-pinned', id, pinned),
  openHistoryFolder: () => ipcRenderer.invoke('history:open-folder'),
  onHistoryChanged: (cb: (summaries: unknown) => void) => {
    ipcRenderer.on('history:changed', (_e, summaries: unknown) => cb(summaries));
  }
});

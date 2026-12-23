import { ipcMain, IpcMainInvokeEvent, shell, app, BrowserWindow, dialog } from 'electron';
import { writeFileSync } from 'node:fs';
import { IPC } from '@shared/ipc-channels';
import {
  CleanupModel,
  EndpointType,
  ModeConfig,
  ModelKind,
  PlaygroundRunResult,
  ProviderConfig,
  resolveCleanupModel,
  resolveTranscriptionModel,
  Settings,
  TextReplacementSet,
  TranscriptionModel
} from '@shared/types';
import { applyTextReplacements } from '@shared/text-replacements';
import { PermissionId } from '@shared/permissions';
import { SettingsStore } from './services/settings-store';
import { HistoryStore } from './services/history-store';
import { DictationController } from './services/dictation-controller';
import { Transcriber } from './services/transcriber';
import { ShortcutManager } from './services/shortcuts';
import {
  checkPermissions,
  openPermissionSettings,
  requestPermission
} from './services/permissions';
import { log } from './services/logger';

async function listOpenAiModels(baseURL: string, apiKey: string): Promise<string[]> {
  const url = `${baseURL.replace(/\/$/, '')}/models`;
  const res = await fetch(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as { data: { id: string }[] };
  return (data.data ?? []).map((m: { id: string }) => m.id).sort();
}

async function listOpenRouterModels(baseURL: string, apiKey: string): Promise<string[]> {
  const url = `${baseURL.replace(/\/$/, '')}/models?output_modalities=transcription`;
  const res = await fetch(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as { data: { id: string }[] };
  return (data.data ?? []).map((m: { id: string }) => m.id).sort();
}

async function listVercelModels(baseURL: string, type: EndpointType): Promise<string[]> {
  const url = new URL('/v1/models', baseURL);
  // The model catalog is public. Sending an invalid model key makes it return 401.
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as { data?: { id: string; type?: string }[] };
  const modelType = type === 'vercel-transcribe' ? 'transcription' : 'language';
  return (data.data ?? []).filter((model) => model.type === modelType).map((model) => model.id).sort();
}

function isOpenRouterBaseURL(baseURL: string): boolean {
  try {
    return new URL(baseURL).hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return false;
  }
}

function isOfficialOpenAIBaseURL(baseURL: string): boolean {
  try {
    const hostname = new URL(baseURL).hostname.toLowerCase();
    return hostname === 'api.openai.com' || hostname.endsWith('.api.openai.com');
  } catch {
    return false;
  }
}

function isOpenAITranscriptionModel(id: string): boolean {
  return id === 'whisper-1' ||
    id === 'gpt-transcribe' || id.startsWith('gpt-transcribe-') ||
    /^gpt-4o-(?:mini-)?transcribe(?:-|$)/.test(id);
}

export function registerIpcHandlers(
  store: SettingsStore,
  controller: DictationController,
  transcriber: Transcriber,
  shortcuts: ShortcutManager,
  historyStore: HistoryStore
): void {
  // Settings
  ipcMain.handle(IPC.Settings.Get, () => store.value);
  ipcMain.handle(IPC.Settings.Set, (_e: IpcMainInvokeEvent, patch: Partial<Settings>) =>
    store.update(patch)
  );
  ipcMain.handle(
    IPC.Settings.SaveActiveProvider,
    (_e: IpcMainInvokeEvent, provider: ProviderConfig) =>
      store.updateActiveProvider(provider)
  );
  ipcMain.handle(
    IPC.Settings.SaveProviderStructure,
    (_e: IpcMainInvokeEvent, providers: ProviderConfig[]) =>
      store.updateProviderStructure(providers)
  );
  ipcMain.handle(
    IPC.Settings.SaveActiveModel,
    (_e: IpcMainInvokeEvent, kind: ModelKind, model: TranscriptionModel | CleanupModel) =>
      store.updateActiveModel(kind, model)
  );
  ipcMain.handle(
    IPC.Settings.SaveModelStructure,
    (_e: IpcMainInvokeEvent, kind: ModelKind, models: (TranscriptionModel | CleanupModel)[]) =>
      store.updateModelStructure(kind, models)
  );
  ipcMain.handle(
    IPC.Settings.SaveModes,
    (_e: IpcMainInvokeEvent, modes: ModeConfig[], activeModeId: string) =>
      store.updateModes(modes, activeModeId)
  );
  ipcMain.handle(IPC.Settings.SetActiveMode, (_e: IpcMainInvokeEvent, id: string) =>
    store.setActiveModeId(id)
  );
  ipcMain.handle(IPC.Settings.ConfirmDiscardModel, (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    return dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'Unsaved model',
      message: 'You have unsaved model changes.',
      detail: 'Switch models and discard these changes?',
      buttons: ['Keep Editing', 'Discard Changes'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }) === 1;
  });

  ipcMain.handle(IPC.TextReplacements.OpenFolder, () => shell.openPath(store.ruleSetsDir));
  ipcMain.handle(IPC.TextReplacements.CreateSet, () => store.createTextReplacementSet());
  ipcMain.handle(IPC.TextReplacements.Refresh, () => {
    store.refreshTextReplacementSets();
    return store.value;
  });

  // Settings is recording a shortcut: the keys belong to that field, not to dictation.
  ipcMain.handle(IPC.Shortcuts.SetCapturing, (_e: IpcMainInvokeEvent, capturing: boolean) =>
    shortcuts.setSuspended(capturing)
  );

  // Audio blob from overlay renderer after recording stops
  ipcMain.on(IPC.Dictation.AudioBlob, (_e, audio: ArrayBuffer, mimeType: string, durationMs: number) => {
    log.info(`[record] stopped  duration: ${(durationMs / 1000).toFixed(2)}s`);
    controller.handleAudio(audio, mimeType, durationMs).catch((err) => log.error('[ipc] handleAudio', err));
  });

  // Recording error from renderer
  ipcMain.on(IPC.Dictation.RecordError, (_e, message: string) => {
    controller.handleRecordError(message);
  });

  // Open troubleshooting files in the OS default editor/viewer.
  ipcMain.handle(IPC.Shell.OpenLogFile, () => shell.openPath(log.logFile));
  ipcMain.handle(IPC.Shell.OpenUserDataFolder, () => shell.openPath(store.dataDir));

  // Last dictation failure — the overlay only flashes it, Settings keeps it.
  ipcMain.handle(IPC.Dictation.GetLastError, () => controller.lastDictationError);
  ipcMain.handle(IPC.Dictation.DismissLastError, () => controller.clearLastError());

  // OS permissions
  ipcMain.handle(IPC.Permissions.GetAll, () => checkPermissions());
  ipcMain.handle(IPC.Permissions.Request, (_e: IpcMainInvokeEvent, id: PermissionId) =>
    requestPermission(id)
  );
  ipcMain.handle(IPC.Permissions.OpenSettings, (_e: IpcMainInvokeEvent, id: PermissionId) =>
    openPermissionSettings(id)
  );

  // Login item (open at login)
  ipcMain.handle(IPC.App.GetLoginItem, () =>
    app.getLoginItemSettings().openAtLogin
  );
  ipcMain.handle(IPC.App.SetLoginItem, (_e: IpcMainInvokeEvent, enable: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enable });
  });

  // OpenRouter filters the catalog server-side. OpenAI's /models response has
  // only IDs, so filter its known file-transcription family on the client.
  // Other compatible servers keep their full list: their IDs are not standardized.
  ipcMain.handle(
    IPC.Api.ListModels,
    async (_e: IpcMainInvokeEvent, baseURL: string, apiKey: string, type: EndpointType) => {
      if (type === 'vercel-transcribe' || type === 'vercel-chat') {
        return listVercelModels(baseURL, type);
      }
      if (type === 'openai-transcribe' && isOpenRouterBaseURL(baseURL)) {
        return listOpenRouterModels(baseURL, apiKey);
      }
      const models = await listOpenAiModels(baseURL, apiKey);
      if (type === 'openai-transcribe' && isOfficialOpenAIBaseURL(baseURL)) {
        return models.filter(isOpenAITranscriptionModel);
      }
      return models;
    }
  );

  // Playground: run a saved Mode (transcription + optional AI text cleanup)
  // against an in-app recording or dropped file and hand back the raw responses.
  ipcMain.handle(
    IPC.Playground.Transcribe,
    async (_e: IpcMainInvokeEvent, audio: ArrayBuffer, mimeType: string, modeId: string): Promise<PlaygroundRunResult> => {
      const settings = store.value;
      const mode = settings.modes.find((m) => m.id === modeId);
      if (!mode) throw new Error('Mode not found.');
      const transcriptionModel = resolveTranscriptionModel(settings, mode);
      if (!transcriptionModel) throw new Error('No transcription model selected for this mode.');
      const result = await transcriber.transcribe({ audio, mimeType }, transcriptionModel);
      if (!result.ok || !result.text) return result;

      const applyPhase = (value: string, afterCleanup: boolean): string => {
        for (const set of settings.textReplacementSets as TextReplacementSet[]) {
          if (set.enabled && Boolean(set.afterCleanup) === afterCleanup) {
            value = applyTextReplacements(value, set.replacements);
          }
        }
        return value;
      };

      let text = applyPhase(result.text, false);
      const cleanupModel = resolveCleanupModel(settings, mode);
      if (!cleanupModel || !text) {
        return { ...result, text: text ? applyPhase(text, true) : text };
      }

      const cleanup = await transcriber.cleanText(text, cleanupModel);
      const finalText = cleanup.ok ? applyPhase(cleanup.text, true) : text;
      return {
        ...result,
        text: finalText,
        ok: cleanup.ok,
        status: cleanup.status,
        statusText: cleanup.statusText,
        elapsedMs: result.elapsedMs + cleanup.elapsedMs,
        raw: { transcription: result.raw, cleanup: cleanup.raw },
        cleanup
      };
    }
  );

  // History
  ipcMain.handle(IPC.History.List, () => historyStore.list());
  ipcMain.handle(IPC.History.Get, (_e: IpcMainInvokeEvent, id: string) => historyStore.get(id));
  ipcMain.handle(IPC.History.ReadAudio, (_e: IpcMainInvokeEvent, id: string) => historyStore.readAudio(id));
  ipcMain.handle(IPC.History.ExportAudio, async (event: IpcMainInvokeEvent, id: string) => {
    const audio = historyStore.readAudio(id);
    if (!audio) throw new Error('Audio file is no longer available.');
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = win
      ? await dialog.showSaveDialog(win, {
          title: 'Export audio',
          defaultPath: audio.suggestedFileName
        })
      : await dialog.showSaveDialog({
          title: 'Export audio',
          defaultPath: audio.suggestedFileName
        });
    if (result.canceled || !result.filePath) return false;
    writeFileSync(result.filePath, Buffer.from(audio.data));
    return true;
  });
  ipcMain.handle(IPC.History.Delete, (_e: IpcMainInvokeEvent, id: string) => historyStore.delete(id));
  ipcMain.handle(IPC.History.ClearAll, (_e: IpcMainInvokeEvent, includePinned?: boolean) =>
    historyStore.clearAll(Boolean(includePinned))
  );
  ipcMain.handle(IPC.History.SetPinned, (_e: IpcMainInvokeEvent, id: string, pinned: boolean) =>
    historyStore.setPinned(id, pinned)
  );
  ipcMain.handle(IPC.History.OpenFolder, () => shell.openPath(historyStore.historyDir));
}

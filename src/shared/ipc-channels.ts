export const IPC = {
  Settings: {
    Get: 'settings:get',
    Set: 'settings:set',
    SaveActiveProvider: 'settings:save-active-provider',
    SaveProviderStructure: 'settings:save-provider-structure',
    SaveActiveModel: 'settings:save-active-model',
    SaveModelStructure: 'settings:save-model-structure',
    SaveModes: 'settings:save-modes',
    SetActiveMode: 'settings:set-active-mode',
    ConfirmDiscardModel: 'settings:confirm-discard-model',
    SetDirty: 'settings:set-dirty'
  },
  TextReplacements: {
    OpenFolder: 'text-replacements:open-folder',
    CreateSet: 'text-replacements:create-set',
    Refresh: 'text-replacements:refresh'
  },
  Dictation: {
    Start: 'dictation:start',
    Stop: 'dictation:stop',
    Cancel: 'dictation:cancel',
    AudioBlob: 'dictation:audio-blob',
    StateChanged: 'dictation:state-changed',
    RecordError: 'dictation:record-error',
    GetLastError: 'dictation:get-last-error',
    DismissLastError: 'dictation:dismiss-last-error',
    LastErrorChanged: 'dictation:last-error-changed'
  },
  Shortcuts: {
    FnPressed: 'shortcuts:fn-pressed',
    SetCapturing: 'shortcuts:set-capturing'
  },
  Overlay: {
    ShowError: 'overlay:show-error'
  },
  Shell: {
    OpenLogFile: 'shell:open-log-file',
    OpenUserDataFolder: 'shell:open-user-data-folder'
  },
  Api: {
    ListModels: 'api:list-models'
  },
  Playground: {
    Transcribe: 'playground:transcribe'
  },
  Permissions: {
    GetAll: 'permissions:get-all',
    Request: 'permissions:request',
    OpenSettings: 'permissions:open-settings'
  },
  App: {
    GetLoginItem: 'app:get-login-item',
    SetLoginItem: 'app:set-login-item'
  },
  History: {
    List: 'history:list',
    Get: 'history:get',
    ReadAudio: 'history:read-audio',
    ExportAudio: 'history:export-audio',
    Delete: 'history:delete',
    ClearAll: 'history:clear-all',
    SetPinned: 'history:set-pinned',
    OpenFolder: 'history:open-folder',
    Changed: 'history:changed'
  }
} as const;

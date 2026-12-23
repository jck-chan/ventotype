import { join } from 'node:path';
import {
  HISTORY_AUDIO_DIR,
  HISTORY_DIR,
  HISTORY_ENTRIES_DIR,
  HISTORY_INDEX_FILE,
  MODES_FILE,
  MODELS_FILE,
  PROFILES_FILE,
  PROVIDERS_FILE,
  SETTINGS_FILE,
  TEXT_REPLACEMENTS_DIR,
  TEXT_REPLACEMENTS_METADATA_FILE,
  USER_DATA_MANIFEST_FILE,
  USER_DATA_SUBDIR
} from '@shared/user-data';


export function userDataStoreDir(electronUserDataDir: string): string {
  return join(electronUserDataDir, USER_DATA_SUBDIR);
}

export function userDataPaths(electronUserDataDir: string) {
  const storeDir = userDataStoreDir(electronUserDataDir);
  return {
    storeDir,
    manifest: join(storeDir, USER_DATA_MANIFEST_FILE),
    settings: join(storeDir, SETTINGS_FILE),
    profiles: join(storeDir, PROFILES_FILE),
    providers: join(storeDir, PROVIDERS_FILE),
    models: join(storeDir, MODELS_FILE),
    modes: join(storeDir, MODES_FILE),
    textReplacementsDir: join(storeDir, TEXT_REPLACEMENTS_DIR),
    textReplacementsMetadata: join(storeDir, TEXT_REPLACEMENTS_METADATA_FILE),
    historyDir: join(storeDir, HISTORY_DIR),
    historyIndex: join(storeDir, HISTORY_DIR, HISTORY_INDEX_FILE),
    historyEntriesDir: join(storeDir, HISTORY_DIR, HISTORY_ENTRIES_DIR),
    historyAudioDir: join(storeDir, HISTORY_DIR, HISTORY_AUDIO_DIR)
  };
}

export function storeRelativePath(filename: string): string {
  return `${USER_DATA_SUBDIR}/${filename}`;
}

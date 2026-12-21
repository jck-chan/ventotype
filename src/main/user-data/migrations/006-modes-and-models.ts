import { randomUUID } from 'node:crypto';
import {
  DEFAULT_TAG_REGEX_REPLACEMENTS,
  ModeConfig,
  ModelRegexReplacement,
  TranscribeEndpointType
} from '@shared/types';
import { MODES_FILE, MODELS_FILE, PROFILES_FILE } from '@shared/user-data';
import { storeRelativePath } from '../paths';
import type { Migration } from '../types';

interface V6TranscriptionModel {
  id: string;
  name: string;
  type: TranscribeEndpointType;
  baseURL: string;
  apiKey: string;
  model: string;
  language: string;
  prompt?: string;
  executionMessage?: string;
  regexReplacements?: ModelRegexReplacement[];
}

interface SavedProfile {
  id?: string;
  name?: string;
  type?: string;
  baseURL?: string;
  apiKey?: string;
  model?: string;
  language?: string;
  prompt?: string;
  executionMessage?: string;
  regexReplacements?: ModelRegexReplacement[];
}

function isChatType(type: string | undefined): boolean {
  return type === 'openai-chat' || type === 'vercel-chat';
}

/**
 * Splits legacy `profiles.json` into `models.json` (`transcriptionModels` + `cleanupModels`)
 * and `modes.json` (one mode per migrated transcription model, preserving the active selection).
 */
export const splitProfilesIntoModesAndModels: Migration = {
  version: 6,
  description: 'split connection profiles into models and modes',
  up(ctx) {
    const profilesPath = storeRelativePath(PROFILES_FILE);
    const modelsPath = storeRelativePath(MODELS_FILE);
    const modesPath = storeRelativePath(MODES_FILE);

    const data = ctx.readJson(profilesPath) as {
      profiles?: SavedProfile[];
      activeProfileId?: string;
    } | null;

    if (!data || !Array.isArray(data.profiles) || data.profiles.length === 0) {
      if (ctx.fileExists(profilesPath)) ctx.deleteFile(profilesPath);
      return;
    }

    const transcriptionModels: V6TranscriptionModel[] = [];
    const modes: ModeConfig[] = [];
    const modeIdByProfileId = new Map<string, string>();

    for (const profile of data.profiles) {
      const modelId = typeof profile.id === 'string' && profile.id ? profile.id : randomUUID();
      const name = typeof profile.name === 'string' && profile.name ? profile.name : 'main';
      const type = (profile.type ?? 'openai-transcribe') as TranscribeEndpointType;
      const existingRules = Array.isArray(profile.regexReplacements)
        ? profile.regexReplacements.map((r) => ({ ...r }))
        : [];
      const hasCustomPrompt = typeof profile.prompt === 'string' && profile.prompt.trim().length > 0;
      const hasTagRule = existingRules.some((r) => r.pattern.includes('<t>') || r.pattern.includes('</t>'));

      // Chat profiles that relied on the built-in prompt previously unwrapped `<|t|>` in code;
      // the built-in prompt now uses `<t>...</t>` and unwraps via regex replacements.
      const regexReplacements =
        isChatType(type) && !hasCustomPrompt && !hasTagRule
          ? [...DEFAULT_TAG_REGEX_REPLACEMENTS.map((r) => ({ ...r })), ...existingRules]
          : existingRules;

      const model: V6TranscriptionModel = {
        id: modelId,
        name,
        type,
        baseURL: typeof profile.baseURL === 'string' ? profile.baseURL : '',
        apiKey: typeof profile.apiKey === 'string' ? profile.apiKey : '',
        model: typeof profile.model === 'string' ? profile.model : '',
        language: typeof profile.language === 'string' ? profile.language : '',
        ...(typeof profile.prompt === 'string' ? { prompt: profile.prompt } : {}),
        ...(typeof profile.executionMessage === 'string' ? { executionMessage: profile.executionMessage } : {}),
        regexReplacements
      };
      transcriptionModels.push(model);

      const modeId = randomUUID();
      modes.push({
        id: modeId,
        name,
        transcriptionModelId: modelId,
        cleanupModelId: null
      });
      modeIdByProfileId.set(modelId, modeId);
    }

    const activeModeId =
      modeIdByProfileId.get(data.activeProfileId ?? '') ?? modes[0]?.id ?? '';

    ctx.writeJson(modelsPath, { transcriptionModels, cleanupModels: [] });
    ctx.writeJson(modesPath, { modes, activeModeId });
    ctx.deleteFile(profilesPath);
    ctx.log(`migrated ${transcriptionModels.length} profile(s) into models.json and modes.json`);
  }
};

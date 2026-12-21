import { randomUUID } from 'node:crypto';
import { ProviderConfig } from '@shared/types';
import { MODELS_FILE, PROVIDERS_FILE } from '@shared/user-data';
import { storeRelativePath } from '../paths';
import type { Migration } from '../types';

interface LegacyModelRecord {
  id?: string;
  name?: string;
  providerId?: string;
  baseURL?: string;
  apiKey?: string;
  [key: string]: unknown;
}

function guessProviderName(baseURL: string, fallbackIndex: number): string {
  if (!baseURL) return `Provider ${fallbackIndex}`;
  try {
    const host = new URL(baseURL).hostname.toLowerCase();
    if (host === 'api.openai.com' || host.endsWith('.api.openai.com')) return 'OpenAI';
    if (host === 'openrouter.ai') return 'OpenRouter';
    if (host === 'ai-gateway.vercel.sh') return 'Vercel AI Gateway';
    return host || `Provider ${fallbackIndex}`;
  } catch {
    return `Provider ${fallbackIndex}`;
  }
}

function uniqueName(base: string, existing: ProviderConfig[]): string {
  if (!existing.some((p) => p.name === base)) return base;
  let n = 2;
  while (existing.some((p) => p.name === `${base} (${n})`)) n += 1;
  return `${base} (${n})`;
}

/**
 * Extracts `baseURL` and `apiKey` from models in `models.json` into reusable
 * entries in `providers.json`, deduplicating identical `(baseURL, apiKey)` pairs.
 */
export const extractProviders: Migration = {
  version: 7,
  description: 'extract providers (baseURL + apiKey) out of models into providers.json',
  up(ctx) {
    const modelsPath = storeRelativePath(MODELS_FILE);
    const providersPath = storeRelativePath(PROVIDERS_FILE);

    const data = ctx.readJson(modelsPath) as {
      transcriptionModels?: LegacyModelRecord[];
      cleanupModels?: LegacyModelRecord[];
    } | null;

    if (!data) return;

    const existingProvidersData = ctx.readJson(providersPath) as { providers?: ProviderConfig[] } | null;
    const providers: ProviderConfig[] = Array.isArray(existingProvidersData?.providers)
      ? existingProvidersData!.providers.map((p) => ({ ...p }))
      : [];

    const byKey = new Map<string, string>();
    for (const p of providers) {
      byKey.set(`${p.baseURL}\0${p.apiKey}`, p.id);
    }

    const ensureProvider = (baseURL: string, apiKey: string): string => {
      const key = `${baseURL}\0${apiKey}`;
      const found = byKey.get(key);
      if (found) return found;
      const id = randomUUID();
      const baseName = guessProviderName(baseURL, providers.length + 1);
      const name = uniqueName(baseName, providers);
      providers.push({ id, name, baseURL, apiKey });
      byKey.set(key, id);
      return id;
    };

    const migrateList = (list: LegacyModelRecord[] | undefined): LegacyModelRecord[] => {
      if (!Array.isArray(list)) return [];
      return list.map((item) => {
        const next = { ...item };
        if (typeof next.providerId !== 'string' || !next.providerId) {
          const baseURL = typeof next.baseURL === 'string' ? next.baseURL.trim() : '';
          const apiKey = typeof next.apiKey === 'string' ? next.apiKey.trim() : '';
          next.providerId = ensureProvider(baseURL, apiKey);
        }
        delete next.baseURL;
        delete next.apiKey;
        return next;
      });
    };

    const transcriptionModels = migrateList(data.transcriptionModels);
    const cleanupModels = migrateList(data.cleanupModels);

    if (providers.length === 0) {
      providers.push({ id: randomUUID(), name: 'Default provider', baseURL: '', apiKey: '' });
    }

    ctx.writeJson(providersPath, { providers });
    ctx.writeJson(modelsPath, { transcriptionModels, cleanupModels });
    ctx.log(`extracted ${providers.length} provider(s) into providers.json`);
  }
};

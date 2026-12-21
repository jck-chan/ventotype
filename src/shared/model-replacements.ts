import type { ModelRegexReplacement } from './types';

export const MAX_MODEL_REPLACEMENTS = 100;

/** Validate data received over IPC and from models.json before it is applied. */
export function validateModelReplacements(value: unknown): ModelRegexReplacement[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MODEL_REPLACEMENTS) {
    throw new Error(`Model replacements must contain at most ${MAX_MODEL_REPLACEMENTS} rules.`);
  }

  return value.map((rule, index) => {
    if (!rule || typeof rule !== 'object' ||
        typeof rule.pattern !== 'string' || typeof rule.replacement !== 'string' ||
        !rule.pattern || rule.pattern.length > 500 || rule.replacement.length > 10_000) {
      throw new Error(`Model replacement ${index + 1} needs a pattern and a valid replacement.`);
    }
    try {
      new RegExp(rule.pattern, 'g');
    } catch (error) {
      throw new Error(`Model replacement ${index + 1} has an invalid regular expression: ${(error as Error).message}`);
    }
    return { pattern: rule.pattern, replacement: rule.replacement };
  });
}

/** Run each rule once, in list order. Empty replacement text removes a match. */
export function applyModelReplacements(text: string, rules: ModelRegexReplacement[] = []): string {
  for (const rule of rules) {
    text = text.replace(new RegExp(rule.pattern, 'g'), rule.replacement);
  }
  return text;
}

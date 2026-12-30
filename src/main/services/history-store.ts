import { app } from 'electron';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, extname, join } from 'node:path';
import {
  HistoryAudio,
  HistoryChunk,
  HistoryEntry,
  HistorySource,
  HistoryStatus,
  HistorySummary
} from '@shared/types';
import { readJsonFile, writeJsonAtomic } from '../user-data/json-io';
import { userDataPaths } from '../user-data/paths';
import { log } from './logger';

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const PREVIEW_MAX_CHARS = 200;
const SAFE_ID_RE = /^[a-zA-Z0-9-]+$/;

export interface SaveHistoryAudioInput {
  buffer: ArrayBuffer | Uint8Array | Buffer;
  mimeType: string;
  durationMs?: number;
  originalFileName?: string;
}

export interface SaveHistoryInput {
  id?: string;
  createdAt?: number;
  status: HistoryStatus;
  source: HistorySource;
  modeId?: string;
  modeName: string;
  transcriptionModelId?: string;
  transcriptionModelName: string;
  cleanupModelId?: string;
  cleanupModelName?: string;
  audio?: SaveHistoryAudioInput | null;
  chunks: HistoryChunk[];
  finalText: string;
  error?: string;
}

export interface ReadHistoryAudioResult {
  data: Uint8Array;
  mimeType: string;
  suggestedFileName: string;
}

type HistoryStoreEvents = {
  change: (summaries: HistorySummary[]) => void;
};

export function extensionForMimeType(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(';')[0].trim();
  if (normalized === 'audio/mpeg' || normalized === 'audio/mp3') return 'mp3';
  if (normalized === 'audio/wav' || normalized === 'audio/wave' || normalized === 'audio/x-wav') return 'wav';
  if (normalized === 'audio/webm') return 'webm';
  if (normalized === 'audio/ogg') return 'ogg';
  if (normalized === 'audio/mp4' || normalized === 'audio/m4a' || normalized === 'audio/x-m4a') return 'm4a';
  if (normalized === 'audio/flac') return 'flac';
  return 'bin';
}

export function formatExportFileName(entry: Pick<HistoryEntry, 'id' | 'createdAt' | 'audio'>): string {
  if (entry.audio?.originalFileName) {
    return basename(entry.audio.originalFileName);
  }
  const d = new Date(entry.createdAt);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  const shortId = entry.id.replace(/-/g, '').slice(0, 8);
  const ext = entry.audio
    ? extname(entry.audio.storedFileName).replace(/^\./, '') || extensionForMimeType(entry.audio.mimeType)
    : 'mp3';
  return `ventotype-${stamp}-${shortId}.${ext}`;
}

function makePreviewText(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= PREVIEW_MAX_CHARS) return compact;
  return `${compact.slice(0, PREVIEW_MAX_CHARS - 1)}…`;
}

function computeExpiresAt(createdAt: number, retentionHours: number | null): number | null {
  if (retentionHours === null || !Number.isFinite(retentionHours) || retentionHours < 0) {
    return null;
  }
  if (retentionHours === 0) {
    return createdAt;
  }
  return createdAt + Math.round(retentionHours * 60 * 60 * 1000);
}

function toBuffer(input: ArrayBuffer | Uint8Array | Buffer): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return Buffer.from(input);
}

function safeUnlink(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.error('[history] failed to unlink file', filePath, err);
    }
  }
}

export class HistoryStore extends EventEmitter {
  private readonly dir: string;
  private readonly indexPath: string;
  private readonly entriesDir: string;
  private readonly audioDir: string;
  private summaries: HistorySummary[] = [];
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized = false;

  constructor(
    private readonly getRetentionHours: () => number | null,
    userDataDir?: string
  ) {
    super();
    const paths = userDataPaths(userDataDir ?? app.getPath('userData'));
    this.dir = paths.historyDir;
    this.indexPath = paths.historyIndex;
    this.entriesDir = paths.historyEntriesDir;
    this.audioDir = paths.historyAudioDir;
  }

  get historyDir(): string {
    return this.dir;
  }

  get enabled(): boolean {
    return this.getRetentionHours() !== 0;
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.ensureDirs();
    this.summaries = this.loadIndex();
    this.sweepExpired();
    this.sweepOrphans();
    this.scheduleNextSweep();
  }

  stop(): void {
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.initialized = false;
  }

  list(): HistorySummary[] {
    return this.summaries.map((item) => ({ ...item }));
  }

  get(id: string): HistoryEntry | null {
    if (!SAFE_ID_RE.test(id)) return null;
    const entry = readJsonFile<HistoryEntry>(this.entryPath(id));
    if (!entry || entry.id !== id) return null;
    return entry;
  }

  save(input: SaveHistoryInput): HistoryEntry | null {
    if (!this.enabled) return null;
    this.ensureDirs();
    const id = input.id && SAFE_ID_RE.test(input.id) ? input.id : randomUUID();
    const createdAt = input.createdAt ?? Date.now();
    const expiresAt = computeExpiresAt(createdAt, this.getRetentionHours());

    let audioMeta: HistoryAudio | null = null;
    if (input.audio) {
      const buf = toBuffer(input.audio.buffer);
      const ext = extensionForMimeType(input.audio.mimeType);
      const storedFileName = `${id}.${ext}`;
      writeFileSync(join(this.audioDir, storedFileName), buf);
      const originalFileName = input.audio.originalFileName
        ? basename(input.audio.originalFileName).trim() || undefined
        : undefined;
      audioMeta = {
        storedFileName,
        ...(originalFileName ? { originalFileName } : {}),
        mimeType: input.audio.mimeType,
        ...(input.audio.durationMs !== undefined ? { durationMs: input.audio.durationMs } : {}),
        sizeBytes: buf.byteLength
      };
    }

    const entry: HistoryEntry = {
      id,
      createdAt,
      expiresAt,
      status: input.status,
      source: input.source,
      ...(input.modeId ? { modeId: input.modeId } : {}),
      modeName: input.modeName,
      ...(input.transcriptionModelId ? { transcriptionModelId: input.transcriptionModelId } : {}),
      transcriptionModelName: input.transcriptionModelName,
      ...(input.cleanupModelId ? { cleanupModelId: input.cleanupModelId } : {}),
      ...(input.cleanupModelName ? { cleanupModelName: input.cleanupModelName } : {}),
      audio: audioMeta,
      chunks: input.chunks,
      finalText: input.finalText,
      ...(input.error ? { error: input.error } : {})
    };

    writeJsonAtomic(this.entryPath(id), entry);

    const summary: HistorySummary = {
      id,
      createdAt,
      expiresAt,
      status: entry.status,
      source: entry.source,
      modeName: entry.modeName,
      previewText: makePreviewText(entry.finalText || entry.error || ''),
      ...(audioMeta?.durationMs !== undefined ? { durationMs: audioMeta.durationMs } : {}),
      hasAudio: audioMeta !== null
    };

    this.summaries = [summary, ...this.summaries.filter((s) => s.id !== id)]
      .sort((a, b) => b.createdAt - a.createdAt);
    this.saveIndex();
    this.scheduleNextSweep();
    this.emit('change', this.list());
    return entry;
  }

  readAudio(id: string): ReadHistoryAudioResult | null {
    const entry = this.get(id);
    if (!entry?.audio) return null;
    const safeName = basename(entry.audio.storedFileName);
    const fullPath = join(this.audioDir, safeName);
    if (!existsSync(fullPath)) return null;
    const buf = readFileSync(fullPath);
    return {
      data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      mimeType: entry.audio.mimeType,
      suggestedFileName: formatExportFileName(entry)
    };
  }

  delete(id: string): boolean {
    if (!SAFE_ID_RE.test(id)) return false;
    const exists = this.summaries.some((s) => s.id === id);
    this.removeEntryFiles(id);
    if (!exists) return false;
    this.summaries = this.summaries.filter((s) => s.id !== id);
    this.saveIndex();
    this.scheduleNextSweep();
    this.emit('change', this.list());
    return true;
  }

  clearAll(includePinned = false): number {
    const kept: HistorySummary[] = [];
    let removed = 0;
    for (const summary of this.summaries) {
      if (!includePinned && summary.pinned) {
        kept.push(summary);
      } else {
        this.removeEntryFiles(summary.id);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.summaries = kept;
      this.saveIndex();
      this.scheduleNextSweep();
      this.emit('change', this.list());
    }
    return removed;
  }

  setPinned(id: string, pinned: boolean): HistorySummary | null {
    if (!SAFE_ID_RE.test(id)) return null;
    const idx = this.summaries.findIndex((s) => s.id === id);
    if (idx === -1) return null;

    const updatedSummary: HistorySummary = {
      ...this.summaries[idx],
      pinned
    };
    this.summaries[idx] = updatedSummary;
    this.saveIndex();

    const entry = this.get(id);
    if (entry) {
      writeJsonAtomic(this.entryPath(id), { ...entry, pinned });
    }

    this.scheduleNextSweep();
    this.emit('change', this.list());
    return { ...updatedSummary };
  }

  applyRetentionChange(retentionHours: number | null): number {
    let changed = false;
    this.summaries = this.summaries.map((summary) => {
      if (summary.source !== 'dictation' || summary.pinned) return summary;
      const nextExpiresAt = computeExpiresAt(summary.createdAt, retentionHours);
      if (summary.expiresAt === nextExpiresAt) return summary;
      changed = true;
      const entry = this.get(summary.id);
      if (entry) {
        writeJsonAtomic(this.entryPath(summary.id), { ...entry, expiresAt: nextExpiresAt });
      }
      return { ...summary, expiresAt: nextExpiresAt };
    });

    if (changed) {
      this.saveIndex();
    }

    const removed = this.sweepExpired();
    if (changed && removed === 0) {
      this.emit('change', this.list());
    }
    return removed;
  }

  sweepExpired(now = Date.now()): number {
    const kept: HistorySummary[] = [];
    let removed = 0;
    for (const summary of this.summaries) {
      if (!summary.pinned && summary.expiresAt !== null && now >= summary.expiresAt) {
        this.removeEntryFiles(summary.id);
        removed += 1;
      } else {
        kept.push(summary);
      }
    }
    if (removed > 0) {
      this.summaries = kept;
      this.saveIndex();
      this.emit('change', this.list());
      log.info(`[history] swept ${removed} expired entr${removed === 1 ? 'y' : 'ies'}`);
    }
    this.scheduleNextSweep(now);
    return removed;
  }

  private scheduleNextSweep(now = Date.now()): void {
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (!this.initialized) return;

    let earliestExpiresAt: number | null = null;
    for (const summary of this.summaries) {
      if (summary.pinned || summary.expiresAt === null) continue;
      if (earliestExpiresAt === null || summary.expiresAt < earliestExpiresAt) {
        earliestExpiresAt = summary.expiresAt;
      }
    }
    if (earliestExpiresAt === null) return;

    const delayMs = Math.min(SWEEP_INTERVAL_MS, Math.max(1_000, earliestExpiresAt - now));
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sweepExpired();
    }, delayMs);
    this.sweepTimer.unref?.();
  }

  sweepOrphans(): number {
    const knownIds = new Set(this.summaries.map((s) => s.id));
    let removed = 0;

    for (const dir of [this.entriesDir, this.audioDir]) {
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir)) {
        if (file.startsWith('.')) continue;
        const id = file.slice(0, file.length - extname(file).length);
        if (!knownIds.has(id)) {
          safeUnlink(join(dir, file));
          removed += 1;
        }
      }
    }

    if (removed > 0) {
      log.info(`[history] cleaned ${removed} orphan file${removed === 1 ? '' : 's'}`);
    }
    return removed;
  }

  on<K extends keyof HistoryStoreEvents>(event: K, listener: HistoryStoreEvents[K]): this {
    return super.on(event, listener);
  }

  private ensureDirs(): void {
    for (const dir of [this.dir, this.entriesDir, this.audioDir]) {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }
  }

  private entryPath(id: string): string {
    return join(this.entriesDir, `${id}.json`);
  }

  private loadIndex(): HistorySummary[] {
    const raw = readJsonFile<unknown>(this.indexPath);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is HistorySummary =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as HistorySummary).id === 'string' &&
        SAFE_ID_RE.test((item as HistorySummary).id) &&
        typeof (item as HistorySummary).createdAt === 'number'
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  private saveIndex(): void {
    writeJsonAtomic(this.indexPath, this.summaries);
  }

  private removeEntryFiles(id: string): void {
    const entry = this.get(id);
    if (entry?.audio?.storedFileName) {
      safeUnlink(join(this.audioDir, basename(entry.audio.storedFileName)));
    } else if (existsSync(this.audioDir)) {
      for (const file of readdirSync(this.audioDir)) {
        if (file.startsWith(`${id}.`)) {
          safeUnlink(join(this.audioDir, file));
        }
      }
    }
    safeUnlink(this.entryPath(id));
  }
}

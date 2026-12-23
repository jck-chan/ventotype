import { HistoryChunkStage, HistoryEntry, HistorySummary } from '@shared/types';

type StatusCallback = (msg: string, type: 'ok' | 'err') => void;

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const historyCount = $('historyCount');
const openFolderBtn = $<HTMLButtonElement>('historyOpenFolderBtn');
const clearBtn = $<HTMLButtonElement>('historyClearBtn');
const emptyEl = $('historyEmpty');
const layoutEl = $('historyLayout');
const listEl = $('historyList');
const detailEl = $('historyDetail');
const placeholderEl = $('historyDetailPlaceholder');

const jsonDialog = $<HTMLDialogElement>('historyJsonDialog');
const jsonTitle = $('historyJsonTitle');
const jsonBody = $('historyJsonBody');
const copyJsonBtn = $<HTMLButtonElement>('historyCopyJson');
const closeJsonBtn = $<HTMLButtonElement>('historyCloseJson');

let summaries: HistorySummary[] = [];
let selectedId: string | null = null;
let currentAudioUrl: string | null = null;
let detailLoadToken = 0;
let notify: StatusCallback = () => {};

function revokeAudioUrl(): void {
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
}

function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatShortTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatExpiry(entry: Pick<HistoryEntry, 'pinned' | 'expiresAt'>): string {
  if (entry.pinned) return 'Pinned (kept)';
  if (entry.expiresAt === null) return 'Never expires';
  return `Deletes ${formatShortTime(entry.expiresAt)}`;
}

function openJsonDialog(title: string, payload: unknown): void {
  jsonTitle.textContent = title;
  try {
    jsonBody.textContent = typeof payload === 'string'
      ? payload
      : JSON.stringify(payload, null, 2);
  } catch {
    jsonBody.textContent = String(payload);
  }
  jsonDialog.showModal();
}

function createStageBlock(label: string, stage: HistoryChunkStage): HTMLElement {
  const block = document.createElement('div');
  block.className = 'history-stage';

  const head = document.createElement('div');
  head.className = 'history-stage-head';

  const title = document.createElement('span');
  title.className = 'history-stage-title';
  const elapsed = Math.max(0, stage.endedAt - stage.startedAt);
  title.textContent = `${label} · ${formatDuration(elapsed) || '0 ms'}`;

  const rawBtn = document.createElement('button');
  rawBtn.type = 'button';
  rawBtn.className = 'btn-secondary history-mini-btn';
  rawBtn.textContent = 'View raw JSON';
  rawBtn.addEventListener('click', () => openJsonDialog(`${label} raw response`, stage.rawResponse));

  head.append(title, rawBtn);

  const text = document.createElement('pre');
  text.className = 'history-text-box';
  text.textContent = stage.text || '(Empty)';

  block.append(head, text);
  return block;
}

function renderList(): void {
  historyCount.textContent = summaries.length === 1
    ? '1 item'
    : `${summaries.length} items`;

  const hasItems = summaries.length > 0;
  emptyEl.hidden = hasItems;
  layoutEl.hidden = !hasItems;
  clearBtn.disabled = !summaries.some((s) => !s.pinned);

  listEl.textContent = '';
  for (const item of summaries) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `history-item${item.id === selectedId ? ' active' : ''}`;
    btn.dataset['id'] = item.id;

    const top = document.createElement('div');
    top.className = 'history-item-top';

    const time = document.createElement('span');
    time.className = 'history-item-time';
    time.textContent = formatShortTime(item.createdAt);

    const badges = document.createElement('span');
    badges.className = 'history-item-badges';
    if (item.pinned) {
      const pin = document.createElement('span');
      pin.className = 'history-badge pinned';
      pin.textContent = 'Pinned';
      badges.append(pin);
    }
    if (item.status === 'failed') {
      const errBadge = document.createElement('span');
      errBadge.className = 'history-badge failed';
      errBadge.textContent = 'Failed';
      badges.append(errBadge);
    }
    top.append(time, badges);

    const meta = document.createElement('div');
    meta.className = 'history-item-meta';
    const dur = formatDuration(item.durationMs);
    meta.textContent = dur ? `${item.modeName} · ${dur}` : item.modeName;

    const preview = document.createElement('div');
    preview.className = 'history-item-preview';
    preview.textContent = item.previewText || '(Empty transcript)';

    btn.append(top, meta, preview);
    btn.addEventListener('click', () => {
      void selectEntry(item.id);
    });
    listEl.append(btn);
  }
}

async function selectEntry(id: string | null): Promise<void> {
  selectedId = id;
  renderList();
  revokeAudioUrl();
  detailEl.textContent = '';

  if (!id) {
    detailEl.hidden = true;
    placeholderEl.hidden = false;
    return;
  }

  const token = ++detailLoadToken;
  const entry = await window.settingsAPI.getHistoryEntry(id);
  if (token !== detailLoadToken) return;

  if (!entry) {
    detailEl.hidden = true;
    placeholderEl.hidden = false;
    return;
  }

  placeholderEl.hidden = true;
  detailEl.hidden = false;
  renderDetail(entry, token);
}

function renderDetail(entry: HistoryEntry, token: number): void {
  detailEl.textContent = '';

  // Header
  const head = document.createElement('div');
  head.className = 'history-detail-head';

  const metaWrap = document.createElement('div');
  metaWrap.className = 'history-detail-meta';

  const title = document.createElement('div');
  title.className = 'history-detail-time';
  title.textContent = formatDateTime(entry.createdAt);

  const sub = document.createElement('div');
  sub.className = 'history-detail-sub';
  const models = entry.cleanupModelName
    ? `${entry.transcriptionModelName} → ${entry.cleanupModelName}`
    : entry.transcriptionModelName;
  sub.textContent = `${entry.modeName} · ${models} · ${formatExpiry(entry)}`;

  metaWrap.append(title, sub);

  const actions = document.createElement('div');
  actions.className = 'history-detail-actions';

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'btn-secondary history-mini-btn';
  pinBtn.textContent = entry.pinned ? 'Unpin' : 'Pin';
  pinBtn.addEventListener('click', async () => {
    await window.settingsAPI.setHistoryPinned(entry.id, !entry.pinned);
  });

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn-secondary history-mini-btn danger-text';
  delBtn.textContent = 'Delete';
  delBtn.addEventListener('click', async () => {
    await window.settingsAPI.deleteHistoryEntry(entry.id);
    notify('History item deleted.', 'ok');
  });

  actions.append(pinBtn, delBtn);
  head.append(metaWrap, actions);
  detailEl.append(head);

  // Error banner for failed entries
  if (entry.status === 'failed' && entry.error) {
    const errBox = document.createElement('div');
    errBox.className = 'history-error-box';
    errBox.textContent = entry.error;
    detailEl.append(errBox);
  }

  // Audio card
  if (entry.audio) {
    const audioCard = document.createElement('div');
    audioCard.className = 'history-audio-card';

    const audioEl = document.createElement('audio');
    audioEl.controls = true;
    audioEl.className = 'history-audio-player';

    const audioFoot = document.createElement('div');
    audioFoot.className = 'history-audio-foot';

    const audioMeta = document.createElement('span');
    audioMeta.className = 'history-audio-meta';
    const parts = [
      entry.audio.originalFileName || entry.audio.storedFileName,
      formatDuration(entry.audio.durationMs),
      formatBytes(entry.audio.sizeBytes)
    ].filter(Boolean);
    audioMeta.textContent = parts.join(' · ');

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn-secondary history-mini-btn';
    exportBtn.textContent = 'Export audio';
    exportBtn.addEventListener('click', async () => {
      try {
        const exported = await window.settingsAPI.exportHistoryAudio(entry.id);
        if (exported) notify('Audio exported.', 'ok');
      } catch (err) {
        notify((err as Error).message || 'Failed to export audio.', 'err');
      }
    });

    audioFoot.append(audioMeta, exportBtn);
    audioCard.append(audioEl, audioFoot);
    detailEl.append(audioCard);

    void window.settingsAPI.readHistoryAudio(entry.id).then((audioData) => {
      if (token !== detailLoadToken || !audioData) return;
      const bytes = new Uint8Array(audioData.data);
      const blob = new Blob([bytes], { type: audioData.mimeType });
      revokeAudioUrl();
      currentAudioUrl = URL.createObjectURL(blob);
      audioEl.src = currentAudioUrl;
    });
  }

  // Final output
  if (entry.finalText || entry.status === 'completed') {
    const finalSection = document.createElement('div');
    finalSection.className = 'history-section';

    const finalHead = document.createElement('div');
    finalHead.className = 'history-stage-head';

    const finalTitle = document.createElement('span');
    finalTitle.className = 'history-stage-title';
    finalTitle.textContent = 'Final output';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-secondary history-mini-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.disabled = !entry.finalText;
    copyBtn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(entry.finalText);
      notify('Copied to clipboard.', 'ok');
    });

    finalHead.append(finalTitle, copyBtn);

    const finalBox = document.createElement('pre');
    finalBox.className = 'history-text-box';
    finalBox.textContent = entry.finalText || '(Empty transcript)';

    finalSection.append(finalHead, finalBox);
    detailEl.append(finalSection);
  }

  // Pipeline chunks
  if (entry.chunks.length > 0) {
    const chunksWrap = document.createElement('div');
    chunksWrap.className = 'history-chunks';

    entry.chunks.forEach((chunk, index) => {
      if (entry.chunks.length > 1) {
        const chunkLabel = document.createElement('div');
        chunkLabel.className = 'history-chunk-label';
        chunkLabel.textContent = `Chunk ${index + 1} (${formatDuration(chunk.startMs) || '0s'} – ${formatDuration(chunk.endMs) || '0s'})`;
        chunksWrap.append(chunkLabel);
      }
      if (chunk.transcription) {
        chunksWrap.append(createStageBlock('Transcription', chunk.transcription));
      }
      if (chunk.cleanup) {
        chunksWrap.append(createStageBlock('AI text cleanup', chunk.cleanup));
      }
    });

    if (chunksWrap.childElementCount > 0) {
      detailEl.append(chunksWrap);
    }
  }
}

function applySummaries(next: HistorySummary[]): void {
  summaries = next;
  if (selectedId && !summaries.some((s) => s.id === selectedId)) {
    selectedId = summaries[0]?.id ?? null;
  } else if (!selectedId && summaries.length > 0) {
    selectedId = summaries[0].id;
  }
  void selectEntry(selectedId);
}

export function initHistory(onStatus: StatusCallback): void {
  notify = onStatus;

  openFolderBtn.addEventListener('click', () => {
    void window.settingsAPI.openHistoryFolder();
  });

  clearBtn.addEventListener('click', async () => {
    const removed = await window.settingsAPI.clearHistory(false);
    if (removed > 0) {
      notify(`Cleared ${removed} history item${removed === 1 ? '' : 's'}.`, 'ok');
    }
  });

  closeJsonBtn.addEventListener('click', () => jsonDialog.close());
  copyJsonBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(jsonBody.textContent ?? '');
    notify('Copied raw JSON.', 'ok');
  });

  window.settingsAPI.onHistoryChanged((next) => {
    applySummaries(next);
  });
}

export async function loadHistory(): Promise<void> {
  const list = await window.settingsAPI.listHistory();
  applySummaries(list);
}

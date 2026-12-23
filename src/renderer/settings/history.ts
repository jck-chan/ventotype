import { HistoryChunkStage, HistoryEntry, HistorySummary } from '@shared/types';

type StatusCallback = (msg: string, type: 'ok' | 'err') => void;

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const historyCount = $('historyCount');
const openFolderBtn = $<HTMLButtonElement>('historyOpenFolderBtn');
const clearBtn = $<HTMLButtonElement>('historyClearBtn');
const emptyEl = $('historyEmpty');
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

const TIME_ICON_SVG =
  '<svg class="history-time-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9"/>' +
  '<path d="M12 7v5l3 2"/>' +
  '</svg>';

const COPY_ICON_SVG =
  '<svg class="history-copy-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<rect x="9" y="9" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>' +
  '<svg class="history-copy-done hidden" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M5 13l4 4L19 7" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>';

function formatSeconds(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const roundedUp = Math.ceil(ms) / 1000;
  return `${roundedUp.toFixed(3)}s`;
}

function createTimeMetric(ms: number): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = 'history-time-metric';
  wrap.innerHTML = TIME_ICON_SVG;
  const val = document.createElement('span');
  val.textContent = formatSeconds(ms);
  wrap.append(val);
  return wrap;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatExpiry(entry: Pick<HistoryEntry, 'pinned' | 'expiresAt'>): string {
  if (entry.pinned) return 'Pinned (kept)';
  if (entry.expiresAt === null) return 'Never expires';
  return `Expires ${formatShortTime(entry.expiresAt)}`;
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

  const titleGroup = document.createElement('div');
  titleGroup.className = 'history-stage-title-group';

  const title = document.createElement('span');
  title.className = 'history-stage-title';
  title.textContent = label;

  const elapsed = Math.max(0, stage.endedAt - stage.startedAt);
  titleGroup.append(title, createTimeMetric(elapsed));

  const actions = document.createElement('div');
  actions.className = 'history-stage-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn-secondary icon-btn small';
  copyBtn.title = `Copy ${label.toLowerCase()}`;
  copyBtn.setAttribute('aria-label', `Copy ${label.toLowerCase()}`);
  copyBtn.innerHTML = COPY_ICON_SVG;
  copyBtn.disabled = !stage.text;
  let resetTimer: number | undefined;
  copyBtn.addEventListener('click', () => {
    void navigator.clipboard.writeText(stage.text).then(() => {
      const copyIcon = copyBtn.querySelector('.history-copy-icon');
      const doneIcon = copyBtn.querySelector('.history-copy-done');
      copyIcon?.classList.add('hidden');
      doneIcon?.classList.remove('hidden');
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        copyIcon?.classList.remove('hidden');
        doneIcon?.classList.add('hidden');
      }, 1500);
    });
  });

  const rawBtn = document.createElement('button');
  rawBtn.type = 'button';
  rawBtn.className = 'btn-secondary history-mini-btn';
  rawBtn.textContent = 'View raw JSON';
  rawBtn.addEventListener('click', () => openJsonDialog(`${label} raw response`, stage.rawResponse));

  actions.append(copyBtn, rawBtn);
  head.append(titleGroup, actions);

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
  listEl.hidden = !hasItems;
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
    const modeSpan = document.createElement('span');
    modeSpan.textContent = item.modeName;
    meta.append(modeSpan);
    if (item.durationMs !== undefined && item.durationMs > 0) {
      meta.append(createTimeMetric(item.durationMs));
    }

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
  for (const part of [entry.modeName, models, formatExpiry(entry)]) {
    const chip = document.createElement('span');
    chip.textContent = part;
    sub.append(chip);
  }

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

    const audioMeta = document.createElement('div');
    audioMeta.className = 'history-audio-meta';
    const fileSpan = document.createElement('span');
    fileSpan.className = 'history-audio-file';
    fileSpan.textContent = entry.audio.originalFileName || entry.audio.storedFileName;
    audioMeta.append(fileSpan);
    if (entry.audio.durationMs !== undefined && entry.audio.durationMs > 0) {
      audioMeta.append(createTimeMetric(entry.audio.durationMs));
    }
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(entry.audio.sizeBytes);
    audioMeta.append(sizeSpan);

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

  // Pipeline stages (Transcription + optional AI text cleanup)
  if (entry.chunks.length > 0) {
    const chunksWrap = document.createElement('div');
    chunksWrap.className = 'history-chunks';

    entry.chunks.forEach((chunk, index) => {
      if (entry.chunks.length > 1) {
        const chunkLabel = document.createElement('div');
        chunkLabel.className = 'history-chunk-label';
        const labelText = document.createElement('span');
        labelText.textContent = `Chunk ${index + 1}`;
        const rangeText = document.createElement('span');
        rangeText.className = 'history-time-metric';
        rangeText.innerHTML = TIME_ICON_SVG;
        const rangeVal = document.createElement('span');
        rangeVal.textContent = `${formatSeconds(chunk.startMs)} – ${formatSeconds(chunk.endMs)}`;
        rangeText.append(rangeVal);
        chunkLabel.append(labelText, rangeText);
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
  const prevSelected = selectedId ? summaries.find((s) => s.id === selectedId) : undefined;
  summaries = next;
  let nextSelectedId = selectedId;
  if (nextSelectedId && !summaries.some((s) => s.id === nextSelectedId)) {
    nextSelectedId = summaries[0]?.id ?? null;
  } else if (!nextSelectedId && summaries.length > 0) {
    nextSelectedId = summaries[0].id;
  }

  const nextSelected = nextSelectedId ? summaries.find((s) => s.id === nextSelectedId) : undefined;
  const sameEntryUnchanged =
    nextSelectedId !== null &&
    nextSelectedId === selectedId &&
    prevSelected !== undefined &&
    nextSelected !== undefined &&
    prevSelected.pinned === nextSelected.pinned &&
    prevSelected.expiresAt === nextSelected.expiresAt;

  if (sameEntryUnchanged) {
    renderList();
    return;
  }

  void selectEntry(nextSelectedId);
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

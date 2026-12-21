import { ModeConfig, PlaygroundRunResult, Settings } from '@shared/types';
import { getMicrophoneStream } from '../shared/microphone';
import { AudioRecording, startAudioRecording } from '../shared/recording';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const modeSelect = $<HTMLSelectElement>('playgroundMode');
const recordBtn = $<HTMLButtonElement>('playgroundRecordBtn');
const recordLabel = $('playgroundRecordLabel');
const browseBtn = $<HTMLButtonElement>('playgroundBrowseBtn');
const dropzone = $<HTMLDivElement>('playgroundDropzone');
const fileInput = $<HTMLInputElement>('playgroundFileInput');
const errorEl = $('playgroundError');
const clipSection = $<HTMLDivElement>('playgroundClip');
const clipName = $('playgroundClipName');
const audioPreview = $<HTMLAudioElement>('playgroundAudioPreview');
const sendBtn = $<HTMLButtonElement>('playgroundSendBtn');
const resultSection = $<HTMLDivElement>('playgroundResult');
const resultStatus = $('playgroundResultStatus');
const resultMeta = $('playgroundResultMeta');
const transcriptEl = $<HTMLTextAreaElement>('playgroundTranscript');
const inspectBtn = $<HTMLButtonElement>('playgroundInspectBtn');
const jsonDialog = $<HTMLDialogElement>('playgroundJsonDialog');
const jsonBody = $('playgroundJsonBody');
const copyJsonBtn = $<HTMLButtonElement>('playgroundCopyJson');
const closeJsonBtn = $<HTMLButtonElement>('playgroundCloseJson');

let modes: ModeConfig[] = [];
let clipBlob: Blob | null = null;
let clipMimeType = '';
let clipObjectUrl: string | null = null;
let lastRaw: unknown = null;

let recorder: AudioRecording | null = null;
let recordStream: MediaStream | null = null;
let audioFormat: Settings['audioFormat'] = 'mp3';
let useBuiltInMicOnly = true;

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function clearError(): void {
  errorEl.hidden = true;
  errorEl.textContent = '';
}

function setClip(blob: Blob, mimeType: string, label: string): void {
  clipBlob = blob;
  clipMimeType = mimeType;
  clipName.textContent = label;
  if (clipObjectUrl) URL.revokeObjectURL(clipObjectUrl);
  clipObjectUrl = URL.createObjectURL(blob);
  audioPreview.src = clipObjectUrl;
  clipSection.hidden = false;
  resultSection.hidden = true;
  lastRaw = null;
}

function selectedMode(): ModeConfig | undefined {
  return modes.find((m) => m.id === modeSelect.value);
}

// ── In-app recording ─────────────────────────────────────────────────────────
async function startRecording(): Promise<void> {
  clearError();
  try {
    recordStream = await getMicrophoneStream(useBuiltInMicOnly);
  } catch (err) {
    showError((err as Error).message || 'Microphone access denied.');
    return;
  }

  try {
    recorder = await startAudioRecording(recordStream, audioFormat);
  } catch (err) {
    recordStream.getTracks().forEach((track) => track.stop());
    recordStream = null;
    showError((err as Error).message || 'Could not start recording.');
    return;
  }

  recordBtn.classList.add('recording');
  recordLabel.textContent = 'Stop';
}

async function stopRecording(): Promise<void> {
  if (!recorder) return;
  const active = recorder;
  recorder = null;
  recordBtn.classList.remove('recording');
  recordLabel.textContent = 'Record';
  try {
    const blob = await active.stop();
    if (!blob.size) throw new Error('No audio captured.');
    setClip(blob, blob.type, 'In-app recording');
  } catch (err) {
    showError((err as Error).message || 'Could not finish recording.');
  } finally {
    recordStream?.getTracks().forEach((track) => track.stop());
    recordStream = null;
  }
}

function toggleRecording(): void {
  if (recorder) stopRecording();
  else startRecording();
}

// ── Dropped / picked file ────────────────────────────────────────────────────
/** The OS doesn't always set `File.type` (notably for .flac) — fall back to the extension. */
function guessMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase();
  const byExt: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    webm: 'audio/webm',
    flac: 'audio/flac'
  };
  return (ext && byExt[ext]) || 'application/octet-stream';
}

function handleFile(file: File): void {
  clearError();
  setClip(file, guessMimeType(file), file.name);
}

// ── Send to the chosen mode ──────────────────────────────────────────────────
async function send(): Promise<void> {
  const mode = selectedMode();
  if (!mode) {
    showError('Add a mode first, in the Modes tab.');
    return;
  }
  if (!clipBlob) return;

  clearError();
  sendBtn.disabled = true;
  sendBtn.textContent = mode.cleanupModelId ? 'Transcribing & cleaning…' : 'Transcribing…';
  resultSection.hidden = true;

  try {
    const buffer = await clipBlob.arrayBuffer();
    const result = await window.settingsAPI.playgroundTranscribe(buffer, clipMimeType, mode.id);
    renderResult(result);
  } catch (err) {
    showError((err as Error).message || 'Request failed.');
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = 'Transcribe';
  }
}

function renderResult(result: PlaygroundRunResult): void {
  lastRaw = result.raw;
  resultSection.hidden = false;
  resultStatus.textContent = `${result.status} ${result.statusText}`.trim();
  resultStatus.className = result.ok ? 'ok' : 'err';
  if (result.cleanup) {
    const transcribeMs = Math.max(0, result.elapsedMs - result.cleanup.elapsedMs);
    resultMeta.textContent =
      `Transcribe ${transcribeMs}ms + Cleanup ${result.cleanup.elapsedMs}ms (${result.elapsedMs}ms total)`;
  } else {
    resultMeta.textContent = `${result.endpoint}  ·  ${result.elapsedMs}ms`;
  }
  transcriptEl.value = result.ok
    ? result.text || '(empty transcript)'
    : typeof result.raw === 'string'
      ? result.raw
      : formatRaw(result.raw);
}

function formatRaw(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

export function loadPlaygroundModes(s: Settings): void {
  modes = s.modes ?? [];
  audioFormat = s.audioFormat ?? 'mp3';
  useBuiltInMicOnly = s.useBuiltInMicOnly ?? true;
  const previous = modeSelect.value;
  modeSelect.innerHTML = '';

  for (const m of modes) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name;
    modeSelect.appendChild(opt);
  }

  const keep = modes.some((m) => m.id === previous) ? previous : s.activeModeId;
  if (modes.some((m) => m.id === keep)) modeSelect.value = keep;
}

function fixDurationDisplay(): void {
  if (Number.isFinite(audioPreview.duration)) return;
  audioPreview.currentTime = 1e101;
  const onTimeUpdate = (): void => {
    audioPreview.removeEventListener('timeupdate', onTimeUpdate);
    audioPreview.currentTime = 0;
  };
  audioPreview.addEventListener('timeupdate', onTimeUpdate);
}

export function initPlayground(): void {
  recordBtn.addEventListener('click', toggleRecording);
  browseBtn.addEventListener('click', () => fileInput.click());
  audioPreview.addEventListener('loadedmetadata', fixDurationDisplay);

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) handleFile(file);
    fileInput.value = '';
  });

  sendBtn.addEventListener('click', send);

  inspectBtn.addEventListener('click', () => {
    jsonBody.textContent = formatRaw(lastRaw);
    jsonDialog.showModal();
  });
  closeJsonBtn.addEventListener('click', () => jsonDialog.close());
  copyJsonBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(formatRaw(lastRaw)).catch(() => {});
  });
}

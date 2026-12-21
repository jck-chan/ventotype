import { CleanupModel, ModeConfig, Settings, TranscriptionModel } from '@shared/types';
import { promptRename } from './rename-dialog';

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const modePicker = $('modePicker');
const modeTrigger = $<HTMLButtonElement>('modeTrigger');
const modeTriggerLabel = $('modeTriggerLabel');
const modeDropdown = $<HTMLUListElement>('modeDropdown');
const addModeBtn = $<HTMLButtonElement>('addMode');
const emptyModesState = $('emptyModesState');
const addFirstModeBtn = $<HTMLButtonElement>('addFirstMode');
const modeFormPanel = $('modeFormPanel');
const transcriptionSelect = $<HTMLSelectElement>('modeTranscriptionModel');
const cleanupSelect = $<HTMLSelectElement>('modeCleanupModel');
const cleanupHint = $('modeCleanupHint');

const GRIP_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const PENCIL_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const DUPLICATE_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const TRASH_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="M3 6h18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<path d="M8 6V4h8v2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M6 6l1 14h10l1-14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M10 11v5M14 11v5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

let modes: ModeConfig[] = [];
let transcriptionModels: TranscriptionModel[] = [];
let cleanupModels: CleanupModel[] = [];
let activeModeId = '';
let modeSavePromise: Promise<void> = Promise.resolve();

let onModesSavedExternal: (saved: Settings) => void = () => {};
let onModeErrorExternal: (message: string) => void = () => {};

const genId = (): string => crypto.randomUUID();

function getActiveMode(): ModeConfig | undefined {
  return modes.find((m) => m.id === activeModeId) ?? modes[0];
}

function renderModeList(): void {
  modeDropdown.innerHTML = '';

  for (const m of modes) {
    const li = document.createElement('li');
    li.className = m.id === activeModeId ? 'profile-option active' : 'profile-option';
    li.dataset.id = m.id;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(m.id === activeModeId));

    const grip = document.createElement('span');
    grip.className = 'profile-grip';
    grip.title = 'Drag to reorder';
    grip.innerHTML = GRIP_SVG;

    const main = document.createElement('span');
    main.className = 'mode-option-main';

    const name = document.createElement('span');
    name.className = 'profile-option-name';
    name.textContent = m.name;
    main.append(name);

    if (m.id === activeModeId) {
      const badge = document.createElement('span');
      badge.className = 'mode-using-badge';
      badge.textContent = 'Using';
      main.append(badge);
    }

    li.append(grip, main, rowAction(m, 'duplicate'), rowAction(m, 'rename'), rowAction(m, 'delete'));
    modeDropdown.appendChild(li);
  }

  const active = getActiveMode();
  modeTriggerLabel.replaceChildren();
  if (active) {
    modeTriggerLabel.textContent = active.name;
  } else {
    const empty = document.createElement('span');
    empty.className = 'profile-modified';
    empty.textContent = 'No modes';
    modeTriggerLabel.append(empty);
  }
}

function rowAction(m: ModeConfig, kind: 'duplicate' | 'rename' | 'delete'): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = kind === 'delete' ? 'profile-action danger' : 'profile-action';
  btn.title = kind === 'duplicate' ? 'Duplicate' : kind === 'rename' ? 'Rename' : 'Delete';
  btn.setAttribute('aria-label', `${btn.title} ${m.name}`);
  btn.innerHTML = kind === 'duplicate' ? DUPLICATE_SVG : kind === 'rename' ? PENCIL_SVG : TRASH_SVG;
  btn.addEventListener('click', () => {
    if (kind === 'duplicate') duplicateMode(m.id);
    else if (kind === 'rename') renameMode(m.id);
    else deleteMode(m.id);
  });
  return btn;
}

function renderModelSelects(): void {
  const active = getActiveMode();
  const hasMode = Boolean(active);
  emptyModesState.hidden = hasMode;
  modeFormPanel.hidden = !hasMode;
  modeTrigger.disabled = !hasMode;
  if (!active) return;

  transcriptionSelect.innerHTML = '';
  const noneTranscribe = document.createElement('option');
  noneTranscribe.value = '';
  noneTranscribe.textContent = 'None';
  transcriptionSelect.appendChild(noneTranscribe);
  for (const m of transcriptionModels) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name;
    transcriptionSelect.appendChild(opt);
  }
  transcriptionSelect.value =
    transcriptionModels.some((m) => m.id === active.transcriptionModelId)
      ? active.transcriptionModelId
      : '';

  cleanupSelect.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'None (disabled)';
  cleanupSelect.appendChild(noneOpt);
  for (const m of cleanupModels) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name;
    cleanupSelect.appendChild(opt);
  }
  cleanupSelect.value =
    active.cleanupModelId && cleanupModels.some((m) => m.id === active.cleanupModelId)
      ? active.cleanupModelId
      : '';

  cleanupHint.textContent = cleanupModels.length === 0
    ? 'Add a Cleanup model in the Models tab to enable AI text cleanup.'
    : 'Runs after transcription to polish text, fix punctuation, or remove hesitations.';
}

function openDropdown(): void {
  if (modes.length === 0) return;
  modeDropdown.classList.add('open');
  modeTrigger.setAttribute('aria-expanded', 'true');
}

function closeDropdown(): void {
  modeDropdown.classList.remove('open');
  modeTrigger.setAttribute('aria-expanded', 'false');
}

function isDropdownOpen(): boolean {
  return modeDropdown.classList.contains('open');
}

function persistModes(): void {
  const snapshot = modes.map((m) => ({ ...m }));
  const selectedId = activeModeId;
  const run = async (): Promise<void> => {
    try {
      const saved = await window.settingsAPI.saveModes(snapshot, selectedId);
      onModesSavedExternal(saved);
    } catch (err) {
      onModeErrorExternal((err as Error).message ?? 'Failed to save modes.');
      console.error(err);
    }
  };
  modeSavePromise = modeSavePromise.then(run, run);
}

async function switchMode(id: string): Promise<void> {
  if (id === activeModeId || modeTrigger.disabled) return;
  modeTrigger.disabled = true;
  try {
    await modeSavePromise;
    const saved = await window.settingsAPI.setActiveMode(id);
    loadModes(saved);
    onModesSavedExternal(saved);
  } catch (err) {
    onModeErrorExternal((err as Error).message ?? 'Failed to switch mode.');
    console.error(err);
  } finally {
    modeTrigger.disabled = false;
  }
}

function duplicateMode(id: string): void {
  const index = modes.findIndex((m) => m.id === id);
  if (index < 0) return;
  const original = modes[index];
  let number = 1;
  while (modes.some((m) => m.name === `${original.name} (${number})`)) number += 1;
  const copy: ModeConfig = {
    ...original,
    id: genId(),
    name: `${original.name} (${number})`
  };
  modes.splice(index + 1, 0, copy);
  activeModeId = copy.id;
  closeDropdown();
  renderModeList();
  renderModelSelects();
  persistModes();
}

async function renameMode(id: string): Promise<void> {
  const mode = modes.find((m) => m.id === id);
  if (!mode) return;
  closeDropdown();
  const nextName = await promptRename('Rename mode', mode.name);
  if (!nextName) return;
  mode.name = nextName;
  renderModeList();
  persistModes();
}

function deleteMode(id: string): void {
  const mode = modes.find((m) => m.id === id);
  if (!mode) return;
  if (!confirm(`Delete "${mode.name}"? This cannot be undone.`)) return;
  modes = modes.filter((m) => m.id !== id);
  if (id === activeModeId) activeModeId = modes[0]?.id ?? '';
  closeDropdown();
  renderModeList();
  renderModelSelects();
  persistModes();
}

function initModeReorder(): void {
  let dragging: HTMLLIElement | null = null;

  modeDropdown.addEventListener('pointerdown', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLLIElement>('.profile-option');
    if (row && (e.target as HTMLElement).closest('.profile-grip')) row.draggable = true;
  });

  modeDropdown.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLLIElement>('.profile-option');
    if (!row) return;
    dragging = row;
    row.classList.add('dragging');
    e.dataTransfer?.setData('text/plain', row.dataset.id ?? '');
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });

  modeDropdown.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

    const rows = modeDropdown.querySelectorAll<HTMLLIElement>('.profile-option:not(.dragging)');
    let after: HTMLLIElement | null = null;
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (e.clientY < box.top + box.height / 2) {
        after = row;
        break;
      }
    }
    if (after === dragging) return;
    if (after) modeDropdown.insertBefore(dragging, after);
    else modeDropdown.appendChild(dragging);
  });

  modeDropdown.addEventListener('drop', (e) => e.preventDefault());

  modeDropdown.addEventListener('pointerup', () => {
    if (dragging) return;
    for (const row of modeDropdown.querySelectorAll<HTMLLIElement>('.profile-option')) {
      row.draggable = false;
    }
  });

  modeDropdown.addEventListener('dragend', () => {
    dragging?.classList.remove('dragging');
    dragging = null;
    for (const row of modeDropdown.querySelectorAll<HTMLLIElement>('.profile-option')) {
      row.draggable = false;
    }
    const reordered: ModeConfig[] = [];
    for (const row of modeDropdown.querySelectorAll<HTMLLIElement>('.profile-option')) {
      const mode = modes.find((m) => m.id === row.dataset.id);
      if (mode) reordered.push(mode);
    }
    if (reordered.length !== modes.length) {
      renderModeList();
      return;
    }
    if (reordered.every((m, i) => m.id === modes[i].id)) return;
    modes = reordered;
    persistModes();
  });
}

export function initModes(
  onModesSaved: (saved: Settings) => void,
  onModeError: (message: string) => void
): void {
  onModesSavedExternal = onModesSaved;
  onModeErrorExternal = onModeError;

  modeTrigger.addEventListener('click', () => {
    if (isDropdownOpen()) closeDropdown();
    else openDropdown();
  });

  modeDropdown.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.profile-grip') || target.closest('.profile-action')) return;
    const id = target.closest<HTMLLIElement>('.profile-option')?.dataset.id;
    if (!id) return;
    closeDropdown();
    switchMode(id);
  });

  modeTrigger.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = modes.findIndex((m) => m.id === activeModeId);
    const next = modes[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) switchMode(next.id);
  });

  document.addEventListener('mousedown', (e) => {
    if (isDropdownOpen() && !modePicker.contains(e.target as Node)) closeDropdown();
  });

  modePicker.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isDropdownOpen()) {
      closeDropdown();
      modeTrigger.focus();
    }
  });

  initModeReorder();

  const createMode = async (): Promise<void> => {
    const mode: ModeConfig = {
      id: genId(),
      name: `Mode ${modes.length + 1}`,
      transcriptionModelId: '',
      cleanupModelId: null
    };
    modes.push(mode);
    activeModeId = mode.id;
    renderModeList();
    renderModelSelects();
    persistModes();
    const nextName = await promptRename('Rename mode', mode.name);
    if (nextName) {
      mode.name = nextName;
      renderModeList();
      persistModes();
    }
  };

  addModeBtn.addEventListener('click', createMode);
  addFirstModeBtn.addEventListener('click', createMode);

  transcriptionSelect.addEventListener('change', () => {
    const active = getActiveMode();
    if (!active) return;
    active.transcriptionModelId = transcriptionSelect.value;
    persistModes();
  });

  cleanupSelect.addEventListener('change', () => {
    const active = getActiveMode();
    if (!active) return;
    active.cleanupModelId = cleanupSelect.value || null;
    persistModes();
  });
}

export function loadModes(s: Settings): void {
  transcriptionModels = (s.transcriptionModels ?? []).map((m) => ({
    ...m,
    regexReplacements: (m.regexReplacements ?? []).map((r) => ({ ...r }))
  }));
  cleanupModels = (s.cleanupModels ?? []).map((m) => ({
    ...m,
    regexReplacements: (m.regexReplacements ?? []).map((r) => ({ ...r }))
  }));
  modes = (s.modes ?? []).map((m) => ({ ...m }));
  activeModeId = modes.some((m) => m.id === s.activeModeId)
    ? s.activeModeId
    : (modes[0]?.id ?? '');
  renderModeList();
  renderModelSelects();
}

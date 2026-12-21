const dialog = document.getElementById('renameDialog') as HTMLDialogElement;
const labelEl = document.getElementById('renameDialogLabel') as HTMLLabelElement;
const input = document.getElementById('renameInput') as HTMLInputElement;
const cancelBtn = document.getElementById('renameCancel') as HTMLButtonElement;

let initialized = false;
let resolver: ((value: string | null) => void) | null = null;

function initOnce(): void {
  if (initialized) return;
  initialized = true;
  cancelBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    const resolve = resolver;
    resolver = null;
    if (!resolve) return;
    if (dialog.returnValue === 'save') {
      resolve(input.value.trim() || 'Untitled');
    } else {
      resolve(null);
    }
  });
}

export function promptRename(title: string, currentName: string): Promise<string | null> {
  initOnce();
  if (dialog.open) dialog.close();
  labelEl.textContent = title;
  input.value = currentName;
  dialog.showModal();
  input.select();
  return new Promise((resolve) => {
    resolver = resolve;
  });
}

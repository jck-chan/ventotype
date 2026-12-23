const INFO_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M12 11v5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<circle cx="12" cy="7.5" r="1.1" fill="currentColor"/>' +
  '</svg>';

export function createInfoTip(tooltip: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'info-tip';
  button.dataset['tooltip'] = tooltip;
  button.setAttribute('aria-label', tooltip);
  button.innerHTML = INFO_ICON_SVG;
  return button;
}

export function initInfoTips(root: ParentNode = document): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('.info-tip')) {
    const tooltip = button.dataset['tooltip']?.trim();
    if (tooltip && !button.hasAttribute('aria-label')) {
      button.setAttribute('aria-label', tooltip);
    }
    if (!button.querySelector('svg')) {
      button.innerHTML = INFO_ICON_SVG;
    }
  }
}

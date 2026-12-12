/** Keep the SVG and stable accessible label in the Studio; preserve legacy button text. */
export function syncLiveControl(button: HTMLElement | null, pressed: boolean, legacyText?: string): void {
  if (!button) return;
  if (button.hasAttribute('aria-pressed')) button.setAttribute('aria-pressed', String(pressed));
  else if (legacyText !== undefined) button.textContent = legacyText;
}

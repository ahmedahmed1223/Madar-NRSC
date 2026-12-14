const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]';

export function canFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected || element.matches(':disabled') || element.closest('[inert], [aria-hidden="true"]')) return false;
  // Chromium can return a layout box for an input inside closed details, even
  // though focus() is ignored. Only the first summary subtree remains reachable.
  let closed = element.parentElement?.closest('details:not([open])');
  while (closed) {
    if (!closed.querySelector(':scope > summary')?.contains(element)) return false;
    closed = closed.parentElement?.closest('details:not([open])');
  }
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible';
}

export function tabStops(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => element.tabIndex >= 0 && canFocus(element));
}

/** Keeps browser Tab navigation within a modal or a mobile navigation drawer. */
export function trapTab(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'defaultPrevented' | 'preventDefault'>, container: HTMLElement) {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  const stops = tabStops(container);
  const index = stops.indexOf(document.activeElement as HTMLElement);
  if (index >= 0 && (event.shiftKey ? index > 0 : index < stops.length - 1)) return;
  event.preventDefault();
  (stops[event.shiftKey ? stops.length - 1 : 0] || container).focus();
}

/** Position of an entry created by this SPA. Older/external entries have no position. */
export function browserHistoryIndex(): number | undefined {
  const index = window.history.state?.nrcsHistoryIndex;
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/** A preview frame may disable history writes. Its controls still update React state. */
export function writeBrowserHistory(mode: 'push' | 'replace', state: unknown, address?: string) {
  try {
    const position = browserHistoryIndex();
    const index = position === undefined ? 0 : position + (mode === 'push' ? 1 : 0);
    const indexedState = state == null || (typeof state === 'object' && !Array.isArray(state))
      ? { ...(state as Record<string, unknown> | null), nrcsHistoryIndex: index }
      : state;
    if (mode === 'push') window.history.pushState(indexedState, '', address);
    else window.history.replaceState(indexedState, '', address);
  } catch {
    // The address bar is optional when the host restricts it.
  }
}

export function browserAddress(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

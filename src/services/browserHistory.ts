/** Position of an entry created by this SPA. Older/external entries have no position. */
export function browserHistoryIndex(): number | undefined {
  const index = window.history.state?.nrcsHistoryIndex;
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/** A native same-origin entry index also covers history written by an older
 * Madar release. Do not compare a native index with an app-local counter. */
export type BrowserHistoryPosition = { source: 'native' | 'madar'; index: number };
export function browserHistoryPosition(): BrowserHistoryPosition | undefined {
  // Optional browser Navigation API is used only to identify the position;
  // actual history traversals continue through the existing History API.
  const navigation = (window as Window & {
    navigation?: { currentEntry?: { index?: number } | null };
  }).navigation;
  const nativeIndex = navigation?.currentEntry?.index;
  if (typeof nativeIndex === 'number' && Number.isSafeInteger(nativeIndex) && nativeIndex >= 0) {
    return { source: 'native', index: nativeIndex };
  }
  const index = browserHistoryIndex();
  return index === undefined ? undefined : { source: 'madar', index };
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

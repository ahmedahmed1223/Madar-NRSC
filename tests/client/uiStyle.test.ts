import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isUiStyle, resolveUiStyle } from '../../src/shared/uiStyle';

function createStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

function createDocumentMock() {
  const classes = new Set<string>();
  const dataset: Record<string, string | undefined> = {};
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const documentMock = {
    documentElement: {
      dataset,
      classList: {
        add: (...items: string[]) => items.forEach((i) => classes.add(i)),
        remove: (...items: string[]) => items.forEach((i) => classes.delete(i)),
        toggle: (item: string, force?: boolean) => {
          const next = force ?? !classes.has(item);
          if (next) classes.add(item);
          else classes.delete(item);
          return next;
        },
        contains: (item: string) => classes.has(item),
      },
    },
    querySelector: () => null,
    addEventListener: (event: string, fn: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
    },
  };
  return { documentMock, dataset, classes };
}

describe('UI style contract and preference state', () => {
  let storage: ReturnType<typeof createStorageMock>;
  let doc: ReturnType<typeof createDocumentMock>;

  beforeEach(() => {
    vi.resetModules();
    storage = createStorageMock();
    doc = createDocumentMock();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('document', doc.documentMock);
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      addEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('validates and resolves uiStyle defaults safely', () => {
    expect(isUiStyle('modern')).toBe(true);
    expect(isUiStyle('classic')).toBe(true);
    expect(isUiStyle('toString')).toBe(false);
    expect(isUiStyle('unknown')).toBe(false);
    expect(resolveUiStyle(undefined)).toBe('modern');
    expect(resolveUiStyle('classic')).toBe('classic');
    expect(resolveUiStyle('invalid')).toBe('modern');
  });

  it('follows organization uiStyle unless overridden per device', async () => {
    const theme = await import('../../src/services/theme');
    const seen: string[] = [];
    const unsubscribe = theme.subscribeUiStyle((next) => seen.push(next));

    expect(theme.currentUiStyle()).toBe('modern');
    expect(theme.uiStylePreference()).toBe('organization');
    expect(doc.dataset.uiStyle).toBe('modern');

    theme.applyOrganizationUiStyle('classic');
    expect(storage.getItem('nrcs-org-ui-style')).toBe('classic');
    expect(theme.organizationUiStyle()).toBe('classic');
    expect(theme.currentUiStyle()).toBe('classic');
    expect(doc.dataset.uiStyle).toBe('classic');
    expect(seen).toEqual(['classic']);

    theme.setUiStylePreference('modern');
    expect(storage.getItem('nrcs-ui-style')).toBe('modern');
    expect(theme.uiStylePreference()).toBe('modern');
    expect(theme.currentUiStyle()).toBe('modern');
    expect(doc.dataset.uiStyle).toBe('modern');

    // Organization changes must not override an explicit per-device preference.
    theme.applyOrganizationUiStyle('classic');
    expect(theme.currentUiStyle()).toBe('modern');
    expect(doc.dataset.uiStyle).toBe('modern');

    // Reverting to organization falls back immediately to the saved organization style.
    theme.setUiStylePreference('organization');
    expect(storage.getItem('nrcs-ui-style')).toBeNull();
    expect(theme.uiStylePreference()).toBe('organization');
    expect(theme.currentUiStyle()).toBe('classic');
    expect(doc.dataset.uiStyle).toBe('classic');
    expect(seen).toEqual(['classic', 'modern', 'classic']);

    unsubscribe();
  });
});

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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

  it('temporarily renders broadcast dark without persisting or losing a day preference', async () => {
    storage.setItem('nrcs-theme', 'light');
    const theme = await import('../../src/services/theme');
    theme.setBroadcastAppearance(true);
    expect(theme.currentTheme()).toBe('dark');
    expect(theme.themePreference()).toBe('light');
    expect(storage.getItem('nrcs-theme')).toBe('light');
    expect(doc.dataset.broadcastAppearance).toBe('dark');
    theme.setBroadcastAppearance(false);
    expect(theme.currentTheme()).toBe('light');
    expect(doc.dataset.broadcastAppearance).toBeUndefined();
    expect(storage.getItem('nrcs-theme')).toBe('light');
  });

  it('keeps a chosen dark preference and respects a new selection made while broadcasting', async () => {
    storage.setItem('nrcs-theme', 'dark');
    doc.classes.add('dark');
    const theme = await import('../../src/services/theme');
    theme.setBroadcastAppearance(true);
    theme.setBroadcastAppearance(false);
    expect(theme.currentTheme()).toBe('dark');
    theme.setBroadcastAppearance(true);
    theme.setTheme('light');
    expect(theme.currentTheme()).toBe('dark');
    expect(storage.getItem('nrcs-theme')).toBe('light');
    theme.setBroadcastAppearance(false);
    expect(theme.currentTheme()).toBe('light');
  });

  it('restores the original rendered preference when storage is unavailable', async () => {
    const unavailable = () => { throw new Error('storage unavailable'); };
    vi.stubGlobal('localStorage', { getItem: unavailable, setItem: unavailable, removeItem: unavailable });
    const theme = await import('../../src/services/theme');
    theme.setBroadcastAppearance(true);
    expect(theme.currentTheme()).toBe('dark');
    theme.setBroadcastAppearance(false);
    expect(theme.currentTheme()).toBe('light');
  });

  it('validates and resolves uiStyle defaults safely', () => {
    expect(isUiStyle('modern')).toBe(true);
    expect(isUiStyle('classic')).toBe(true);
    expect(isUiStyle('midone')).toBe(true);
    expect(isUiStyle('toString')).toBe(false);
    expect(isUiStyle('unknown')).toBe(false);
    expect(resolveUiStyle(undefined)).toBe('modern');
    expect(resolveUiStyle('classic')).toBe('classic');
    expect(resolveUiStyle('midone')).toBe('midone');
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

  it('restores the saved Midone device preference on a fresh page and can return to organization', async () => {
    const theme = await import('../../src/services/theme');
    theme.applyOrganizationUiStyle('classic');
    theme.setUiStylePreference('midone');
    expect(storage.getItem('nrcs-ui-style')).toBe('midone');
    expect(doc.dataset.uiStyle).toBe('midone');

    vi.resetModules();
    doc = createDocumentMock();
    vi.stubGlobal('document', doc.documentMock);
    const reloaded = await import('../../src/services/theme');
    expect(reloaded.currentUiStyle()).toBe('midone');
    expect(reloaded.uiStylePreference()).toBe('midone');
    expect(doc.dataset.uiStyle).toBe('midone');
    reloaded.setUiStylePreference('organization');
    expect(doc.dataset.uiStyle).toBe('classic');
    reloaded.applyOrganizationUiStyle('midone');
    expect(doc.dataset.uiStyle).toBe('midone');
    expect(storage.getItem('nrcs-org-ui-style')).toBe('midone');
  });

  it('corrects an older cached bootstrap result to the persisted effective style', async () => {
    storage.setItem('nrcs-ui-style', 'midone');
    doc.dataset.uiStyle = 'modern';
    const theme = await import('../../src/services/theme');
    expect(theme.currentUiStyle()).toBe('midone');
    expect(doc.dataset.uiStyle).toBe('midone');
  });
  it('keeps the organization and device preferences coherent when storage cannot be accessed', async () => {
    const unavailable = () => { throw new Error('storage unavailable'); };
    vi.stubGlobal('localStorage', { getItem: unavailable, setItem: unavailable, removeItem: unavailable });
    const theme = await import('../../src/services/theme');
    expect(theme.currentUiStyle()).toBe('modern');
    theme.applyOrganizationUiStyle('midone');
    expect(theme.organizationUiStyle()).toBe('midone');
    expect(theme.currentUiStyle()).toBe('midone');
    expect(doc.dataset.uiStyle).toBe('midone');
    theme.setUiStylePreference('classic');
    expect(theme.uiStylePreference()).toBe('classic');
    theme.applyOrganizationUiStyle('modern');
    expect(theme.currentUiStyle()).toBe('classic');
    expect(doc.dataset.uiStyle).toBe('classic');
    theme.setUiStylePreference('organization');
    expect(theme.currentUiStyle()).toBe('modern');
    expect(doc.dataset.uiStyle).toBe('modern');
  });

  it('does not resurrect stale persisted preferences when writes or removal fail', async () => {
    storage.setItem('nrcs-ui-style', 'classic');
    storage.setItem('nrcs-org-ui-style', 'modern');
    const unavailable = () => { throw new Error('storage full'); };
    vi.stubGlobal('localStorage', { ...storage, setItem: unavailable, removeItem: unavailable });
    const theme = await import('../../src/services/theme');
    expect(theme.currentUiStyle()).toBe('classic');
    theme.setUiStylePreference('modern');
    expect(theme.currentUiStyle()).toBe('modern');
    theme.applyOrganizationUiStyle('midone');
    expect(theme.currentUiStyle()).toBe('modern');
    theme.setUiStylePreference('organization');
    expect(theme.uiStylePreference()).toBe('organization');
    expect(theme.currentUiStyle()).toBe('midone');
    expect(doc.dataset.uiStyle).toBe('midone');
  });

  it('defaults Midone to editorial blue while keeping the institution palette independent', async () => {
    storage.setItem('nrcs-color-palette', 'olive');
    const theme = await import('../../src/services/theme');
    theme.applyColorPalette('olive');
    expect(theme.midonePalettePreference()).toBe('editorial');
    expect(doc.dataset.midonePalette).toBe('editorial');
    theme.setUiStylePreference('midone');
    theme.setMidonePalettePreference('organization');
    expect(doc.dataset.midonePalette).toBe('organization');
    expect(doc.dataset.colorPalette).toBe('olive');
    expect(storage.getItem('nrcs-color-palette')).toBe('olive');
    theme.applyColorPalette('violet');
    expect(doc.dataset.colorPalette).toBe('violet');
    expect(theme.midonePalettePreference()).toBe('organization');
    theme.setMidonePalettePreference('editorial');
    expect(doc.dataset.midonePalette).toBe('editorial');
    expect(doc.dataset.colorPalette).toBe('violet');
    expect(storage.getItem('nrcs-color-palette')).toBe('violet');
    theme.setUiStylePreference('classic');
    expect(theme.midonePalettePreference()).toBe('editorial');
  });

  it('restores Midone organization colors after reload, even with an obsolete bootstrap attribute', async () => {
    const theme = await import('../../src/services/theme');
    theme.setMidonePalettePreference('organization');
    expect(storage.getItem('nrcs-midone-palette')).toBe('organization');
    vi.resetModules();
    doc = createDocumentMock();
    doc.dataset.midonePalette = 'editorial';
    vi.stubGlobal('document', doc.documentMock);
    const reloaded = await import('../../src/services/theme');
    expect(reloaded.midonePalettePreference()).toBe('organization');
    expect(doc.dataset.midonePalette).toBe('organization');
    storage.setItem('nrcs-midone-palette', 'invalid');
    expect(reloaded.midonePalettePreference()).toBe('editorial');
  });

  it('retains the selected Midone colors for the current page when browser storage denies writes', async () => {
    storage.setItem('nrcs-midone-palette', 'editorial');
    const unavailable = () => { throw new Error('storage unavailable'); };
    vi.stubGlobal('localStorage', { ...storage, setItem: unavailable });
    const theme = await import('../../src/services/theme');
    theme.setMidonePalettePreference('organization');
    expect(theme.midonePalettePreference()).toBe('organization');
    expect(doc.dataset.midonePalette).toBe('organization');
  });
  const bootstrap = () => readFileSync(new URL('../../public/theme-init.js', import.meta.url), 'utf8');
  it.each(['/on-air', '/studio-screen/episode-1', '/monitor-room/camera-1', '/breaking'])(
    'keeps the Midone shell dark from bootstrap through authorized workspace startup on %s', async pathname => {
      storage.setItem('nrcs-theme', 'light');
      storage.setItem('nrcs-org-ui-style', 'midone');
      const root = { ...doc.documentMock.documentElement,
        setAttribute(name: string, value: string) {
          if (name === 'data-broadcast-appearance') doc.dataset.broadcastAppearance = value;
        } };
      runInNewContext(bootstrap(), { localStorage: storage, window: { location: { pathname } },
        document: { documentElement: root, querySelector: () => null } });
      expect(doc.classes.has('dark')).toBe(true);
      const theme = await import('../../src/services/theme');
      expect(theme.broadcastAppearanceActive()).toBe(true);
      expect(theme.themePreference()).toBe('light');
      theme.setBroadcastAppearance(false);
      expect(doc.classes.has('dark')).toBe(false);
      expect(storage.getItem('nrcs-theme')).toBe('light');
    });
  it.each([['modern', '/on-air'], ['classic', '/breaking'], ['midone', '/breaking-news'], ['midone', '/news/new']])(
    'does not override %s at %s before startup', (style, pathname) => {
      storage.setItem('nrcs-theme', 'light');
      storage.setItem('nrcs-ui-style', style);
      runInNewContext(bootstrap(), { localStorage: storage, window: { location: { pathname } },
        document: { documentElement: { ...doc.documentMock.documentElement, setAttribute: vi.fn() } } });
      expect(doc.classes.has('dark')).toBe(false);
    });
  it.each([
    [null, null, 'modern'],
    ['modern', 'midone', 'modern'],
    ['classic', 'midone', 'classic'],
    ['midone', 'classic', 'midone'],
    [null, 'midone', 'midone'],
    ['old-invalid-style', 'midone', 'midone'],
    ['unknown', 'unknown', 'modern'],
  ])('sets the correct UI style before React loads (%s / %s)', (device, organization, expected) => {
    if (device) storage.setItem('nrcs-ui-style', device);
    if (organization) storage.setItem('nrcs-org-ui-style', organization);
    const attributes: Record<string, string> = {};
    runInNewContext(bootstrap(), {
      localStorage: storage,
      window: { matchMedia: () => ({ matches: false }) },
      document: { documentElement: { classList: { add: vi.fn() }, setAttribute: (name: string, value: string) => { attributes[name] = value; } } },
    });
    expect(attributes['data-ui-style']).toBe(expected);
  });

  it.each([[null, 'editorial'], ['organization', 'organization'], ['unknown', 'editorial']])('sets the Midone palette before React loads (%s)', (preference, expected) => {
    if (preference) storage.setItem('nrcs-midone-palette', preference);
    storage.setItem('nrcs-color-palette', 'olive');
    const attributes: Record<string, string> = {};
    runInNewContext(bootstrap(), {
      localStorage: storage,
      window: { matchMedia: () => ({ matches: false }) },
      document: { documentElement: { classList: { add: vi.fn() }, setAttribute: (name: string, value: string) => { attributes[name] = value; } } },
    });
    expect(attributes['data-midone-palette']).toBe(expected);
    expect(attributes['data-color-palette']).toBe('olive');
  });
  it('uses the safe default in the bootstrap when localStorage is denied', () => {
    const attributes: Record<string, string> = {};
    runInNewContext(bootstrap(), {
      localStorage: { getItem: () => { throw new Error('storage unavailable'); } },
      document: { documentElement: { setAttribute: (name: string, value: string) => { attributes[name] = value; } } },
    });
    expect(attributes['data-ui-style']).toBe('modern');
    expect(attributes['data-midone-palette']).toBe('editorial');
  });
});

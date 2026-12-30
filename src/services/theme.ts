import { resolveColorPalette } from '../shared/appearancePalette';
import { resolveMidonePalettePreference, resolveUiStyle, isUiStyle, type MidonePalettePreference, type UiStyle, type UiStylePreference } from '../shared/uiStyle';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'nrcs-theme';
const listeners = new Set<(mode: ThemeMode) => void>();
// theme-init only sets this marker when overriding a light preference.
let broadcastAppearance = typeof document !== 'undefined' && document.documentElement?.dataset?.broadcastAppearance === 'dark';
let requestedMode: ThemeMode | undefined = broadcastAppearance ? 'light' : undefined;

export function applyColorPalette(value: unknown) {
  const palette = resolveColorPalette(value);
  const root = document.documentElement;
  if (root.dataset.colorPalette === palette) return;
  root.dataset.colorPalette = palette;
  try {
    localStorage.setItem('nrcs-color-palette', palette);
  } catch {
    // The server supplies the institution's palette on the next visit.
  }
}

function savedPreference(): ThemeMode | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
}

const systemPrefersDark = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;

export function currentTheme(): ThemeMode {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

function renderTheme(mode: ThemeMode, animate: boolean) {
  const root = document.documentElement;
  if (animate) {
    root.classList.add('theme-transition');
    window.setTimeout(() => root.classList.remove('theme-transition'), 250);
  }
  root.classList.toggle('dark', mode === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#0b1120' : '#0f172a');
  listeners.forEach((l) => l(mode));
}

function apply(mode: ThemeMode, animate: boolean) {
  requestedMode = mode;
  renderTheme(broadcastAppearance ? 'dark' : mode, animate);
}

/** This is a render-only override for the protected Midone broadcast shell.
 * It never changes the user's saved preference, including when storage is unavailable. */
export function setBroadcastAppearance(enabled: boolean) {
  if (broadcastAppearance === enabled) return;
  requestedMode ??= currentTheme();
  broadcastAppearance = enabled;
  const root = document.documentElement;
  if (enabled) root.dataset.broadcastAppearance = 'dark';
  else delete root.dataset.broadcastAppearance;
  renderTheme(enabled ? 'dark' : requestedMode, false);
}

export function broadcastAppearanceActive() { return broadcastAppearance; }

/** Sets and remembers the day/night preference on this device. */
export function setTheme(mode: ThemeMode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // storage unavailable: the choice lasts for this page only
  }
  apply(mode, true);
}

export type ThemePreference = ThemeMode | 'system';

/** What the colleague chose on this device ('system' follows the operating system). */
export function themePreference(): ThemePreference {
  return savedPreference() ?? 'system';
}

export function setThemePreference(pref: ThemePreference) {
  if (pref !== 'system') return setTheme(pref);
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage unavailable
  }
  apply(systemPrefersDark() ? 'dark' : 'light', true);
}

export function subscribeTheme(listener: (mode: ThemeMode) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Until the user picks a mode, follow the operating system.
if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (!savedPreference()) apply(systemPrefersDark() ? 'dark' : 'light', true);
  });
}

// --- Reduced motion -----------------------------------------------------------

export const MOTION_LEVELS = {
  balanced: 'متوازن', lively: 'حيوي', reduced: 'مخفّف', off: 'بدون حركة',
} as const;
export type MotionLevel = keyof typeof MOTION_LEVELS;
let motionKey = 'madar-motion';
let motion: MotionLevel = 'balanced';
const motionListeners = new Set<() => void>();
export const motionLevel = () => motion;
export const subscribeMotion = (notify: () => void) => {
  motionListeners.add(notify);
  return () => { motionListeners.delete(notify); };
};
export const reducedMotion = () => motion === 'reduced' || motion === 'off';

function applyMotion(level: MotionLevel) {
  motion = level;
  const root = document.documentElement;
  root.dataset.motion = level;
  root.classList.toggle('reduce-motion', reducedMotion());
  motionListeners.forEach(notify => notify());
}

/** Shared seats keep separate choices. The previous device setting is only a fallback. */
export function bindMotionPreference(account?: string, database?: string | null) {
  motionKey = account ? 'madar-motion:' + JSON.stringify([database, account]) : 'madar-motion';
  let next: MotionLevel = 'balanced';
  try {
    const saved = localStorage.getItem(motionKey);
    if (saved && Object.hasOwn(MOTION_LEVELS, saved)) next = saved as MotionLevel;
    else if (localStorage.getItem('nrcs-reduce-motion') === '1') next = 'reduced';
  } catch { /* session only */ }
  applyMotion(next);
}

export function setMotionLevel(level: MotionLevel) {
  if (!Object.hasOwn(MOTION_LEVELS, level)) return;
  try { localStorage.setItem(motionKey, level); } catch { /* session only */ }
  applyMotion(level);
}

export function setReducedMotion(on: boolean) {
  setMotionLevel(on ? 'reduced' : 'balanced');
}

// --- Text size ----------------------------------------------------------------

const TEXT_KEY = 'nrcs-text-scale';

/** Interface text sizes a colleague may choose on their device; everything scales with the text. */
export const TEXT_SCALES = [
  { id: 'compact', name: 'مضغوط', hint: 'أصغر، لعرض أكثر على الشاشة' },
  { id: 'normal', name: 'عادي', hint: 'الحجم الأساسي' },
  { id: 'large', name: 'كبير', hint: 'أوضح للقراءة الطويلة' },
  { id: 'larger', name: 'أكبر', hint: 'لضعف النظر أو الشاشات البعيدة' },
] as const;
export type TextScale = (typeof TEXT_SCALES)[number]['id'];

export function textScale(): TextScale {
  try {
    const saved = localStorage.getItem(TEXT_KEY);
    return TEXT_SCALES.some((s) => s.id === saved) ? (saved as TextScale) : 'normal';
  } catch {
    return 'normal';
  }
}

export function setTextScale(scale: TextScale) {
  try {
    if (scale === 'normal') localStorage.removeItem(TEXT_KEY);
    else localStorage.setItem(TEXT_KEY, scale);
  } catch {
    // storage unavailable: lasts for this page only
  }
  if (scale === 'normal') delete document.documentElement.dataset.textScale;
  else document.documentElement.dataset.textScale = scale;
}

// --- UI style (modern / classic / midone) -------------------------------------

const UI_STYLE_KEY = 'nrcs-ui-style';
const ORG_UI_STYLE_KEY = 'nrcs-org-ui-style';
const uiStyleListeners = new Set<(style: UiStyle) => void>();
// Undefined means storage is authoritative; remember failed writes/removals for this page.
let volatileUiStylePreference: UiStylePreference | undefined;
let volatileOrganizationUiStyle: UiStyle | undefined;

function savedUiStylePreference(): UiStyle | null {
  if (volatileUiStylePreference !== undefined) {
    return volatileUiStylePreference === 'organization' ? null : volatileUiStylePreference;
  }
  try {
    const v = localStorage.getItem(UI_STYLE_KEY);
    return isUiStyle(v) ? v : null;
  } catch {
    return null;
  }
}

export function organizationUiStyle(): UiStyle {
  if (volatileOrganizationUiStyle !== undefined) return volatileOrganizationUiStyle;
  try {
    return resolveUiStyle(localStorage.getItem(ORG_UI_STYLE_KEY));
  } catch {
    return resolveUiStyle(undefined);
  }
}

export function uiStylePreference(): UiStylePreference {
  return savedUiStylePreference() ?? 'organization';
}

export function currentUiStyle(): UiStyle {
  return savedUiStylePreference() ?? organizationUiStyle();
}

function applyUiStyleDom(style: UiStyle, animate: boolean) {
  const root = document.documentElement;
  if (animate && root.dataset.uiStyle !== style && typeof window !== 'undefined') {
    root.classList.add('theme-transition');
    window.setTimeout(() => root.classList.remove('theme-transition'), 250);
  }
  root.dataset.uiStyle = style;
  uiStyleListeners.forEach((l) => l(style));
}

export function setUiStylePreference(pref: UiStylePreference) {
  try {
    if (pref === 'organization') localStorage.removeItem(UI_STYLE_KEY);
    else localStorage.setItem(UI_STYLE_KEY, pref);
    volatileUiStylePreference = undefined;
  } catch {
    volatileUiStylePreference = pref;
  }
  const effective = pref === 'organization' ? organizationUiStyle() : pref;
  applyUiStyleDom(effective, true);
}

export function applyOrganizationUiStyle(value: unknown) {
  const orgStyle = resolveUiStyle(value);
  const prevOrg = organizationUiStyle();
  try {
    localStorage.setItem(ORG_UI_STYLE_KEY, orgStyle);
    volatileOrganizationUiStyle = undefined;
  } catch {
    volatileOrganizationUiStyle = orgStyle;
  }
  const effective = savedUiStylePreference() ?? orgStyle;
  const root = document.documentElement;
  const prevEffective = root.dataset.uiStyle;
  root.dataset.uiStyle = effective;
  if (prevOrg !== orgStyle || prevEffective !== effective) {
    uiStyleListeners.forEach((l) => l(effective));
  }
}

export function subscribeUiStyle(listener: (style: UiStyle) => void): () => void {
  uiStyleListeners.add(listener);
  return () => uiStyleListeners.delete(listener);
}

// --- Midone palette: a personal appearance preference, not a server setting ---
const MIDONE_PALETTE_KEY = 'nrcs-midone-palette';
let volatileMidonePalette: MidonePalettePreference | undefined;

export function midonePalettePreference(): MidonePalettePreference {
  if (volatileMidonePalette !== undefined) return volatileMidonePalette;
  try {
    return resolveMidonePalettePreference(localStorage.getItem(MIDONE_PALETTE_KEY));
  } catch {
    return resolveMidonePalettePreference(undefined);
  }
}

export function setMidonePalettePreference(value: MidonePalettePreference) {
  const preference = resolveMidonePalettePreference(value);
  try {
    localStorage.setItem(MIDONE_PALETTE_KEY, preference);
    volatileMidonePalette = undefined;
  } catch {
    volatileMidonePalette = preference;
  }
  document.documentElement.dataset.midonePalette = preference;
}
// Reconcile the runtime with preferences even if an older cached PWA bootstrap set the DOM style.
if (typeof document !== 'undefined') {
  document.documentElement.dataset.uiStyle = currentUiStyle();
  document.documentElement.dataset.midonePalette = midonePalettePreference();
}

// Paper is always printed in the day palette: the night theme would print light text on white.
if (typeof window !== 'undefined') {
  let wasDark = false;
  window.addEventListener('beforeprint', () => {
    wasDark = document.documentElement.classList.contains('dark');
    if (wasDark) document.documentElement.classList.remove('dark');
  });
  window.addEventListener('afterprint', () => {
    if (wasDark) document.documentElement.classList.add('dark');
    wasDark = false;
  });
}

import { useEffect, useState, useSyncExternalStore } from 'react';
import { dataStore } from '../services/dataStore';
import { AIR_TEXT_SIZES, type AirDisplayMode, type AirTextSize } from '../shared/airDisplay';

export const STUDIO_DISPLAY_PROFILES = [
  { id: 'central', name: 'الشاشة المركزية' },
  { id: 'secondary', name: 'شاشة العرض الثانية' },
] as const;

type ProfileId = typeof STUDIO_DISPLAY_PROFILES[number]['id'];
export const displayProtocols = ['NDI', 'SRT', 'RTP', 'AirPlay'] as const;
type ProtocolResults = Partial<Record<typeof displayProtocols[number], { result: 'passed' | 'failed'; at: number }>>;
type Profile = { mode?: AirDisplayMode; fontSize?: AirTextSize; device?: { width: number; height: number; fullscreen: boolean; at: number; results?: ProtocolResults } };
type Profiles = Partial<Record<ProfileId, Profile>>;
type State = { key: string | null; id: ProfileId | ''; profiles: Profiles; selectionFailed: boolean; storageFailed: boolean };

const profileId = (value: unknown): value is ProfileId => value === 'central' || value === 'secondary';
const scopeKey = (userId: string, dbId: string | null) =>
  dbId ? `nrcs-studio-display-v1:${encodeURIComponent(userId)}:${encodeURIComponent(dbId)}` : null;

function readProfiles(key: string): Profiles {
  const value: unknown = JSON.parse(window.localStorage.getItem(key) || '{}');
  if (!value || typeof value !== 'object') return {};
  const profiles: Profiles = {};
  for (const { id } of STUDIO_DISPLAY_PROFILES) {
    if (!Object.hasOwn(value, id)) continue;
    const details = (value as Record<string, unknown>)[id];
    if (!details || typeof details !== 'object') continue;
    const { mode, fontSize, device } = details as Profile;
    const results: ProtocolResults = {};
    for (const protocol of displayProtocols) {
      const record = device?.results?.[protocol];
      if (device && record && ['passed', 'failed'].includes(record.result) && Number.isSafeInteger(record.at) &&
          record.at >= device.at && record.at <= Date.now()) results[protocol] = record;
    }
    profiles[id] = {
      mode: mode === 'OPERATIONAL' || mode === 'TEXT' ? mode : undefined,
      fontSize: AIR_TEXT_SIZES.find(size => size === fontSize),
      device: device && Number.isSafeInteger(device.width) && Number.isSafeInteger(device.height) &&
        typeof device.fullscreen === 'boolean' && Number.isSafeInteger(device.at) && device.at > 0 && device.at <= Date.now() ? { ...device, results } : undefined,
    };
  }
  return profiles;
}

function load(key: string | null): State {
  const state: State = { key, id: '', profiles: {}, selectionFailed: false, storageFailed: false };
  if (!key) return state;
  try {
    // Reloads retain the slot. A browser may initially clone sessionStorage when
    // duplicating a tab or opening it with an opener; the slot stays explicitly selectable.
    const id = window.sessionStorage.getItem(key + ':window');
    if (profileId(id)) state.id = id;
  } catch { state.selectionFailed = true; }
  try { state.profiles = readProfiles(key); }
  catch { /* Corrupt/unavailable preferences never override the default presentation. */ }
  return state;
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(() => notify());

export function useStudioDisplayProfile(userId: string) {
  const dbId = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceDatabase(userId), () => null);
  const key = scopeKey(userId, dbId);
  const [saved, setSaved] = useState(() => load(key));
  const current = saved.key === key ? saved : load(key);
  if (current !== saved) setSaved(current);
  const liveKey = () => scopeKey(userId, dataStore.workspaceDatabase(userId));
  useEffect(() => {
    if (!key) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      try {
        const profiles = readProfiles(key);
        setSaved(state => state.key === key && !state.storageFailed ? { ...state, profiles } : state);
      } catch { /* Keep the open window stable if storage is unavailable. */ }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  const select = (value: string) => {
    if (!key || key !== liveKey() || (value !== '' && !profileId(value))) return;
    let selectionFailed = false;
    try {
      if (value) window.sessionStorage.setItem(key + ':window', value);
      else window.sessionStorage.removeItem(key + ':window');
    } catch { selectionFailed = true; }
    setSaved({ ...current, id: value, selectionFailed });
  };

  const update = (patch: Partial<Profile>) => {
    if (!key || key !== liveKey() || !current.id) return;
    let profiles = current.profiles;
    try { if (!current.storageFailed) profiles = readProfiles(key); }
    catch { /* Use the current window when storage cannot be read. */ }
    profiles = { ...profiles, [current.id]: { ...profiles[current.id], ...patch } };
    let storageFailed = false;
    try { window.localStorage.setItem(key, JSON.stringify(profiles)); }
    catch { storageFailed = true; }
    setSaved({ ...current, profiles, storageFailed });
  };

  return { presentationKey: JSON.stringify([userId, dbId]), id: current.id, preferences: current.id ? current.profiles[current.id] ?? {} : {},
    available: key !== null, warning: current.selectionFailed || current.storageFailed, select, update };
}

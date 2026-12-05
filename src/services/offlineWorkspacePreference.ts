import type { OfflinePersonalTab } from '../components/tasks/OfflinePersonalPanel';

export type OfflineWorkspaceReadiness = 'preparing' | 'ready' | 'manual' | 'unavailable';

export const offlineWorkspacePreferenceKey = 'madar:offline-workspace:disable-automatic';

export function automaticOfflineWorkspaceEnabled() {
  try { return localStorage.getItem(offlineWorkspacePreferenceKey) !== 'true'; }
  catch { return false; }
}

export function saveAutomaticOfflineWorkspace(enabled: boolean) {
  try {
    if (enabled) localStorage.removeItem(offlineWorkspacePreferenceKey);
    else localStorage.setItem(offlineWorkspacePreferenceKey, 'true');
  } catch { /* The preference remains active in the current app session. */ }
}

export function offlineTabForPath(path: string): OfflinePersonalTab {
  const section = path.split('/')[1];
  switch (section) {
    case 'personal-tasks': return 'tasks';
    case 'personal-notes': return 'notes';
    case 'my-roster': return 'roster';
    case 'media': return 'uploads';
    default: return 'achievements';
  }
}

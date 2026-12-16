import type { OfflinePersonalTab } from '../components/tasks/OfflinePersonalPanel';

export type OfflineSnapshotReadiness = 'preparing' | 'unavailable' | `ready:${string}`;
export type OfflineWorkspaceReadiness = OfflineSnapshotReadiness | 'manual';

export function preparedModules(snapshot: { tasks: boolean; roster: boolean; media: boolean } | undefined, workLog: boolean, rosterCached: boolean) {
  return [
    { name: 'سجل العمل', ready: workLog },
    { name: 'مهامي الشخصية', ready: !!snapshot?.tasks },
    { name: 'ملاحظاتي', ready: !!snapshot },
    { name: 'جدول دوامي', ready: !!snapshot?.roster && rosterCached },
    { name: 'الرفع الميداني', ready: !!snapshot?.media },
  ];
}

export function offlineReadinessLabel(value: OfflineWorkspaceReadiness) {
  switch (value) {
    case 'preparing': return 'جارٍ تجهيز بيانات العمل على الجهاز…';
    case 'manual': return 'يُفتح العمل دون اتصال يدويًا';
    case 'unavailable': return 'تعذّر تجهيز بيانات الجهاز تلقائيًا';
    default: return 'بيانات العمل جاهزة على هذا الجهاز للأقسام التالية فقط · ' + value.slice('ready:'.length);
  }
}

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

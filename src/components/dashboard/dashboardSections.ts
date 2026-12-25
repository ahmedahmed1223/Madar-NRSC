import { useRef, useState } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { useLiveData } from '../../hooks/useLiveData';
import { dashboardTabChoice, sanitizeDashboardPreferences, visibleDashboardTabs, type DashboardPreferences, type DashboardTab } from '../../shared/dashboardPreferences';

const sections = [
  { id: 'work', label: 'عملي الآن' },
  { id: 'air', label: 'البث والنشرات اليوم' },
  { id: 'management', label: 'مؤشرات الإدارة' },
] as const;

function readChoice(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

/** The selection is device-only; layout preferences use the existing private
 * workspace record. Always re-evaluate active permissions before rendering. */
export function useDashboardSections(userId: string, canSeeAir: boolean, canManage: boolean) {
  useLiveData(['workspacePrefs']);
  const key = 'madar-dashboard-section:' + userId;
  const scope = dataStore.workspaceEntryScope(userId);
  const [choice, setChoice] = useState<{ key: string; value: string | null }>(() => ({ key, value: readChoice(key) }));
  const [status, setStatus] = useState<{ userId: string; scope: string | null; pending: boolean; error?: string }>({ userId, scope, pending: false });
  const sequence = useRef(0);
  const preferences = sanitizeDashboardPreferences(apiService.getWorkspaceDashboardSections());
  const authorized = sections.filter(tab => tab.id === 'work' || (tab.id === 'air' ? canSeeAir : canManage));
  const tabs = visibleDashboardTabs(preferences, authorized.map(tab => tab.id)).map(id => authorized.find(tab => tab.id === id)!);
  const selectedId = dashboardTabChoice(choice.key === key ? choice.value : readChoice(key), tabs.map(tab => tab.id));
  const selected = sections.find(tab => tab.id === selectedId)!;
  const select = (value: DashboardTab) => {
    if (!tabs.some(tab => tab.id === value)) return;
    setChoice({ key, value });
    try { localStorage.setItem(key, value); } catch { /* Keep current choice in memory. */ }
  };
  const pending = (status.userId === userId && status.scope === scope && status.pending) || dataStore.hasPendingWrite('workspacePrefs', userId);
  const save = async (value: DashboardPreferences) => {
    if (apiService.getCurrentUser().id !== userId || !scope || dataStore.workspaceEntryScope(userId) !== scope) return;
    const version = ++sequence.current;
    setStatus({ userId, scope, pending: true });
    try {
      apiService.saveWorkspaceDashboardSections(sanitizeDashboardPreferences(value));
      const outcome = await dataStore.awaitWrite('workspacePrefs', userId);
      if (version !== sequence.current || dataStore.workspaceEntryScope(userId) !== scope) return;
      setStatus({ userId, scope, pending: false, error: outcome.ok || outcome.pending ? undefined : outcome.message || 'تعذّر حفظ تخصيص الرئيسية.' });
    } catch (error) {
      if (version !== sequence.current || dataStore.workspaceEntryScope(userId) !== scope) return;
      setStatus({ userId, scope, pending: false, error: error instanceof Error ? error.message : 'تعذّر حفظ تخصيص الرئيسية.' });
    }
  };
  return { tabs, authorized, selected, select, preferences, save, scope, status: { pending, error: status.userId === userId && status.scope === scope ? status.error : undefined } };
}

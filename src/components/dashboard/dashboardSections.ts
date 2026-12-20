import { useState } from 'react';

type DashboardTab = 'work' | 'air' | 'management';
const sections = [
  { id: 'work', label: 'عملي الآن' },
  { id: 'air', label: 'البث والنشرات اليوم' },
  { id: 'management', label: 'مؤشرات الإدارة' },
] as const;

/** Preferences can select only a tab authorized in the current session. */
export function useDashboardSections(userId: string, canSeeAir: boolean, canManage: boolean) {
  const key = 'madar-dashboard-section:' + userId;
  const tabs = sections.filter(tab => tab.id === 'work' || (tab.id === 'air' ? canSeeAir : canManage));
  const [choice, setChoice] = useState<{ key: string; value: string | null }>(() => {
    try { return { key, value: localStorage.getItem(key) }; }
    catch { return { key, value: null }; }
  });
  const selected = tabs.find(item => choice.key === key && item.id === choice.value) ?? sections[0];
  const select = (value: DashboardTab) => {
    if (!tabs.some(tab => tab.id === value)) return;
    setChoice({ key, value });
    try { localStorage.setItem(key, value); } catch { /* Keep the current choice in memory. */ }
  };
  return { tabs, selected, select };
}

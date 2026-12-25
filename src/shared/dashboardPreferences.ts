/** Personal homepage presentation only. These identifiers never grant access
 * to a screen or a collection; the current user's permissions remain decisive. */
export const DASHBOARD_TAB_KEYS = ['work', 'air', 'management'] as const;
export type DashboardTab = typeof DASHBOARD_TAB_KEYS[number];
export const DASHBOARD_PANEL_KEYS = [
  'work-metrics', 'setup', 'work-overview', 'work-approved', 'work-trend', 'work-distribution',
  'work-queue', 'work-tasks', 'work-guests', 'air-metrics', 'air-preview', 'air-schedule', 'air-guests',
  'management-today', 'management-exceptions',
] as const;
export type DashboardPanel = typeof DASHBOARD_PANEL_KEYS[number];
export interface DashboardPreferences {
  order: DashboardTab[];
  hidden: DashboardTab[];
  panelOrder: DashboardPanel[];
  hiddenPanels: DashboardPanel[];
}

function keys<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  return Array.isArray(value) ? [...new Set(value.filter((key): key is T => typeof key === 'string' && allowed.includes(key as T)))] : [];
}

export function sanitizeDashboardPreferences(value: unknown): DashboardPreferences {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const order = [...new Set([...keys(raw.order, DASHBOARD_TAB_KEYS), ...DASHBOARD_TAB_KEYS])];
  return {
    order, hidden: keys(raw.hidden, DASHBOARD_TAB_KEYS),
    panelOrder: [...new Set([...keys(raw.panelOrder, DASHBOARD_PANEL_KEYS), ...DASHBOARD_PANEL_KEYS])],
    hiddenPanels: keys(raw.hiddenPanels, DASHBOARD_PANEL_KEYS),
  };
}

export function visibleDashboardTabs(value: DashboardPreferences, authorized: readonly DashboardTab[]): DashboardTab[] {
  const allowed = value.order.filter(key => authorized.includes(key));
  const visible = allowed.filter(key => !value.hidden.includes(key));
  return visible.length ? visible : DASHBOARD_TAB_KEYS.filter(key => authorized.includes(key)).slice(0, 1);
}

export function dashboardTabChoice(choice: string | null, visible: readonly DashboardTab[]): DashboardTab {
  return visible.find(key => key === choice) ?? visible[0] ?? 'work';
}

/** Reorder within the presented group without displacing inaccessible/other-group ids. */
export function reorderDashboardKeys<T extends string>(order: readonly T[], group: readonly T[], key: T, direction: -1 | 1): T[] {
  const index = group.indexOf(key);
  const neighbor = index < 0 ? undefined : group[index + direction];
  if (!neighbor) return [...order];
  const from = order.indexOf(key);
  const to = order.indexOf(neighbor);
  const next = [...order];
  if (from >= 0 && to >= 0) [next[from], next[to]] = [next[to], next[from]];
  return next;
}

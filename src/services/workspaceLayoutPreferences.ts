import { MAX_WORKSPACE_RECORDS, workspaceRecordKey, type WorkspaceRecord } from './workspaceRecords';

export interface WorkspaceLayoutPreferences {
  width: number; // Zero uses the page's recommended width.
  collapsed: boolean;
  tabWidth: number;
  pinned: string[];
  order: string[];
}

export const defaultLayout: WorkspaceLayoutPreferences = {
  width: 0, collapsed: false, tabWidth: 256, pinned: [], order: [],
};

export function cleanLayout(input: Partial<WorkspaceLayoutPreferences>, records: readonly WorkspaceRecord[]) {
  const valid = new Set(records.map(workspaceRecordKey));
  const ids = (value: unknown) => Array.isArray(value)
    ? [...new Set(value.slice(0, MAX_WORKSPACE_RECORDS).filter((id): id is string => typeof id === 'string' && valid.has(id)))]
    : [];
  const { width, tabWidth } = input;
  return {
    width: typeof width === 'number' && Number.isInteger(width) && width >= 75 && width <= 100 ? width : 0,
    collapsed: input.collapsed === true,
    tabWidth: typeof tabWidth === 'number' && Number.isInteger(tabWidth) && tabWidth >= 128 && tabWidth <= 352 ? tabWidth : defaultLayout.tabWidth,
    pinned: ids(input.pinned), order: ids(input.order),
  };
}

export function orderedTabs<T extends WorkspaceRecord>(records: readonly T[], layout: WorkspaceLayoutPreferences): T[] {
  const rank = (ref: T) => {
    const key = workspaceRecordKey(ref);
    const index = layout.order.indexOf(key);
    return (layout.pinned.includes(key) ? 0 : MAX_WORKSPACE_RECORDS + 1) + (index < 0 ? MAX_WORKSPACE_RECORDS : index);
  };
  return [...records].sort((a, b) => rank(a) - rank(b));
}

export function moveTab(records: readonly WorkspaceRecord[], layout: WorkspaceLayoutPreferences, from: string, to: string) {
  if (from === to || layout.pinned.includes(from) !== layout.pinned.includes(to)) return layout;
  const order = orderedTabs(records, layout).map(workspaceRecordKey);
  const source = order.indexOf(from);
  const target = order.indexOf(to);
  if (source < 0 || target < 0) return layout;
  order.splice(source, 1);
  order.splice(target, 0, from);
  return { ...layout, order };
}

export const workspaceLayoutKey = (database: string, user: string) =>
  'madar-workspace-layout:v1:' + JSON.stringify([database, user]);

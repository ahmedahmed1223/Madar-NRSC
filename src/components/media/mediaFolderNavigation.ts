import { isMediaFolderId } from '../../shared/mediaFolders';

export interface FolderTrail {
  entries: (string | null)[];
  index: number;
}

export function navigateFolders(trail: FolderTrail, id: string | null): FolderTrail {
  if (trail.entries[trail.index] === id) return trail;
  const entries = [...trail.entries.slice(0, trail.index + 1), id].slice(-50);
  return { entries, index: entries.length - 1 };
}

export function folderHistoryTarget(trail: FolderTrail, visible: { has(id: string): boolean }, step: -1 | 1) {
  for (let i = trail.index + step; i >= 0 && i < trail.entries.length; i += step) {
    const id = trail.entries[i];
    if (id !== trail.entries[trail.index] && (id === null || visible.has(id))) return i;
  }
}

export const folderPreferencesKey = (db: string | null, user: string, station?: string | null) =>
  db ? 'madar.media.tree:' + JSON.stringify([db, user, station ?? null]) : null;

export const DEFAULT_TREE_WIDTH = 224;
export const MIN_TREE_WIDTH = 180;
export const MAX_TREE_WIDTH = 360;
export const treeWidth = (width: number) => Number.isFinite(width)
  ? Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, Math.round(width))) : DEFAULT_TREE_WIDTH;

export function readFolderPreferences(raw: string | null) {
  let item: { current?: string; pins?: string[]; width?: number; hidden?: boolean } = {};
  try { item = JSON.parse(raw || '{}') || {}; } catch { /* Use defaults. */ }
  return {
    current: isMediaFolderId(item.current) ? item.current : null,
    pins: Array.isArray(item.pins) ? [...new Set(item.pins.filter(isMediaFolderId))] : [],
    width: treeWidth(item.width ?? DEFAULT_TREE_WIDTH),
    hidden: item.hidden === true,
  };
}

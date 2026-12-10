import { DEFAULT_NEWS_FILTER, sanitizeNewsFilterDefinition, type SavedNewsFilterDefinition } from '../shared/savedNewsFilters';
import { isValidSavedTaskFilterDefinition, type SavedTaskFilterDefinition } from './savedTaskFilters';

type ViewDefinition = { news: SavedNewsFilterDefinition; tasks: SavedTaskFilterDefinition };
export type SharedViewKind = keyof ViewDefinition;
const marker = '#madar-view=';
const limit = 1200;

export function shareableNewsView(input: SavedNewsFilterDefinition) {
  const { activeTab, selectedPriority, onlyMine, sortKey, sortDir, columns, density } = sanitizeNewsFilterDefinition(input);
  return {
    ...DEFAULT_NEWS_FILTER, activeTab: activeTab === 'TRASH' ? 'ALL' as const : activeTab,
    selectedPriority, onlyMine, sortKey, sortDir, columns, density,
  };
}

export function shareableTaskView(input: SavedTaskFilterDefinition): SavedTaskFilterDefinition {
  const { selectedStatus, priorityFilter, period, overdueOnly, mineOnly, sort, taskView, pageSize, columns, density } = input;
  return {
    selectedStatus, priorityFilter, categoryFilter: 'ALL', period: period === 'CUSTOM' ? 'ALL' : period,
    overdueOnly, mineOnly, sort, taskView, pageSize, columns, density,
  };
}

const restrict: { [Kind in SharedViewKind]: (input: ViewDefinition[Kind]) => ViewDefinition[Kind] } = {
  news: shareableNewsView, tasks: shareableTaskView,
};

export function workspaceViewLink<Kind extends SharedViewKind>(origin: string, kind: Kind, view: ViewDefinition[Kind]) {
  const url = new URL('/' + kind, origin);
  url.hash = marker + encodeURIComponent(JSON.stringify({ version: 1, kind, view: restrict[kind](view) }));
  return url.href;
}

export function readWorkspaceView<Kind extends SharedViewKind>(kind: Kind, hash: string): ViewDefinition[Kind] | null {
  if (!hash.startsWith(marker) || hash.length > limit) return null;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(hash.slice(marker.length)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const { version, kind: actual, view } = parsed as Record<string, unknown>;
    if (version !== 1 || actual !== kind || !view || typeof view !== 'object' || Array.isArray(view)) return null;
    const checked = kind === 'news' ? sanitizeNewsFilterDefinition(view) : isValidSavedTaskFilterDefinition(view) ? view : null;
    return checked ? restrict[kind](checked as ViewDefinition[Kind]) : null;
  } catch { return null; }
}

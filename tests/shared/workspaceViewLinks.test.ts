import { describe, expect, it } from 'vitest';
import { DEFAULT_NEWS_FILTER, type SavedNewsFilterDefinition } from '../../src/shared/savedNewsFilters';
import { readWorkspaceView, workspaceViewLink } from '../../src/services/workspaceViewLinks';
import type { SavedTaskFilterDefinition } from '../../src/services/savedTaskFilters';

const origin = 'https://madar.example';
const task: SavedTaskFilterDefinition = {
  selectedStatus: 'TODO', priorityFilter: 'HIGH', categoryFilter: 'private-category',
  period: 'CUSTOM', from: '2026-12-01', to: '2026-12-31', overdueOnly: false, mineOnly: true,
  searchQuery: 'اسم خاص', assigneeFilter: 'private-assignee', sort: 'DUE', taskView: 'LIST', pageSize: '50',
  columns: ['due'], density: 'compact',
};

describe('portable list view settings', () => {
  it('shares allowed controls without the sender’s identities, custom dates or search text', () => {
    const news: SavedNewsFilterDefinition = {
      ...DEFAULT_NEWS_FILTER, activeTab: 'BREAKING', density: 'compact',
      columns: ['category'], selectedPriority: 'HIGH', selectedSource: 'private-source',
      selectedCategory: 'private-category', authorId: 'private-author', searchQuery: 'اسم التحرير', fromDate: '2026-12-01',
    };
    const link = new URL(workspaceViewLink(origin, 'news', news));
    expect(link.pathname).toBe('/news');
    expect(link.search).toBe('');
    expect(decodeURIComponent(link.hash)).not.toMatch(/private-|اسم|2026/);
    expect(readWorkspaceView('news', link.hash)).toMatchObject({ authorId: 'ALL', activeTab: 'BREAKING', columns: ['category'], density: 'compact' });
    const taskLink = new URL(workspaceViewLink(origin, 'tasks', task));
    expect(taskLink.pathname).toBe('/tasks');
    expect(decodeURIComponent(taskLink.hash)).not.toMatch(/private-|اسم|2026/);
    expect(readWorkspaceView('tasks', taskLink.hash)).toEqual({ ...task, categoryFilter: 'ALL', period: 'ALL',
      from: undefined, to: undefined, searchQuery: undefined, assigneeFilter: undefined });
  });

  it('strips private criteria from a crafted incoming link and rejects malformed or cross-screen payloads', () => {
    const hash = '#madar-view=' + encodeURIComponent(JSON.stringify({ version: 1, kind: 'tasks',
      view: { ...task, scope: 'all', stationId: 'private-station', title: 'private-title' } }));
    const received = readWorkspaceView('tasks', hash);
    expect(JSON.stringify(received)).not.toMatch(/private-|scope|assigneeFilter|searchQuery/);
    expect(readWorkspaceView('news', hash)).toBeNull();
    expect(readWorkspaceView('tasks', '#madar-view=%')).toBeNull();
    expect(readWorkspaceView('tasks', '#madar-view=' + 'a'.repeat(1200))).toBeNull();
  });
});

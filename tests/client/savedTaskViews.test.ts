import { describe, expect, it } from 'vitest';
import {
  createSavedTaskFilter, definitionsEqual, loadSavedTaskFilters, readDefaultSavedTaskFilter,
  persistSavedTaskFilters, withDefaultSavedTaskFilter, type SavedTaskFilterDefinition,
} from '../../src/services/savedTaskFilters';

const legacy: SavedTaskFilterDefinition = {
  selectedStatus: 'ALL', priorityFilter: 'ALL', categoryFilter: 'ALL', period: 'ALL',
  overdueOnly: false, mineOnly: false,
};

describe('personal task views', () => {
  it('keeps legacy settings while matching the full view when it has presentation values', () => {
    expect(definitionsEqual(legacy, { ...legacy, searchQuery: 'المساء' })).toBe(false);
    expect(definitionsEqual(legacy, { ...legacy, sort: 'TITLE' })).toBe(false);
    expect(definitionsEqual(legacy, { ...legacy, assigneeFilter: 'assigned-person' })).toBe(false);
    expect(definitionsEqual(legacy, { ...legacy, pageSize: '50' })).toBe(false);
    expect(definitionsEqual(legacy, { ...legacy, searchQuery: '', sort: 'FOLLOW_UP', assigneeFilter: 'ALL', pageSize: '25' })).toBe(true);
  });

  it('round-trips one default per account without deleting other views', () => {
    const records = new Map<string, string>();
    const storage = {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => { records.set(key, value); },
    };
    const morning = createSavedTaskFilter('الصباح', legacy);
    const evening = createSavedTaskFilter('المساء', { ...legacy, searchQuery: 'آخر الأخبار', sort: 'TITLE', taskView: 'LIST' });
    const oldDefault = withDefaultSavedTaskFilter([morning, evening], morning.id);
    const next = withDefaultSavedTaskFilter(oldDefault, evening.id);
    expect(persistSavedTaskFilters('u1', next, storage)).toBe(true);
    expect(loadSavedTaskFilters('u1', storage)).toHaveLength(2);
    expect(readDefaultSavedTaskFilter('u1', storage)?.definition).toMatchObject({ searchQuery: 'آخر الأخبار', sort: 'TITLE', taskView: 'LIST' });
    expect(readDefaultSavedTaskFilter('u2', storage)).toBeUndefined();
    expect(withDefaultSavedTaskFilter(next, evening.id).some(view => view.isDefault)).toBe(false);
  });
});

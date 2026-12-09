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

it('round-trips two different named task column layouts and keeps legacy layouts untouched', () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
  };
  const morning = createSavedTaskFilter('الصباح', { ...legacy, searchQuery: 'صباح', columns: ['assignee'] });
  const evening = createSavedTaskFilter('المساء', { ...legacy, searchQuery: 'مساء', columns: ['due'] });
  const minimal = createSavedTaskFilter('الأساسي', { ...legacy, columns: [] });
  const old = createSavedTaskFilter('قديم', legacy);
  const invalid = { ...minimal, id: 'invalid', definition: { ...legacy, columns: ['assignee', 'assignee', 'secret'] } };
  storage.setItem('madar-saved-task-filters:u1', JSON.stringify([morning, evening, minimal, old, invalid]));
  const loaded = loadSavedTaskFilters('u1', storage);
  expect(loaded).toEqual([morning, evening, minimal, old]);
  expect(loaded[3].definition).not.toHaveProperty('columns');
  expect(loadSavedTaskFilters('u2', storage)).toEqual([]);
  expect(definitionsEqual(legacy, { ...legacy, columns: [] })).toBe(false);
  expect(definitionsEqual(legacy, { ...legacy, columns: ['assignee', 'due'] })).toBe(true);
  expect(definitionsEqual(morning.definition, { ...morning.definition, columns: ['due'] })).toBe(false);
});

it('distinguishes named compact and standard task density while keeping old presets unchanged', () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
  };
  const compactDefinition = { ...legacy, density: 'compact' as const };
  const normalDefinition = { ...legacy, density: 'standard' as const };
  const compact = createSavedTaskFilter('مضغوطة', compactDefinition);
  const normal = createSavedTaskFilter('عادية', normalDefinition);
  const old = createSavedTaskFilter('قديم', legacy);
  const invalid = { ...old, id: 'invalid-density', definition: { ...legacy, density: 'unknown' } };
  expect(definitionsEqual(compact.definition, normal.definition)).toBe(false);
  expect(definitionsEqual(legacy, normal.definition)).toBe(true);
  expect(persistSavedTaskFilters('u1', withDefaultSavedTaskFilter([compact, normal, old], compact.id), storage)).toBe(true);
  expect(readDefaultSavedTaskFilter('u1', storage)?.definition).toMatchObject({ density: 'compact' });
  expect(loadSavedTaskFilters('u1', storage)[2].definition).not.toHaveProperty('density');
  expect(loadSavedTaskFilters('u2', storage)).toEqual([]);
  storage.setItem('madar-saved-task-filters:u1', JSON.stringify([invalid, normal]));
  expect(loadSavedTaskFilters('u1', storage)).toEqual([normal]);
});

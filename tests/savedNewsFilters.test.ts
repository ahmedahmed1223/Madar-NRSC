import { expect, it } from 'vitest';
import { readWorkContext, writeWorkContext } from '../src/shared/workContext';
import { DEFAULT_NEWS_FILTER, sameNewsFilterDefinition, sanitizeNewsFilterDefinition, savedNewsFilterError } from '../src/shared/savedNewsFilters';

const filter = (overrides = {}) => ({ schemaVersion: 1, name: 'My news', pinned: false, definition: { ...DEFAULT_NEWS_FILTER }, ...overrides });

it('accepts supported filters with boundary-length names and search', () => {
  expect(savedNewsFilterError(filter())).toBeNull();
  expect(savedNewsFilterError(filter({ name: 'n'.repeat(80), definition: { ...DEFAULT_NEWS_FILTER, searchQuery: 's'.repeat(200), activeTab: 'UNDER_REVIEW', onlyMine: true } }))).toBeNull();
});
it('preserves the existing Arabic category-name filter without silently resetting it', () => {
  expect(savedNewsFilterError(filter({ definition: { ...DEFAULT_NEWS_FILTER, selectedCategory: 'السياسة' } }))).toBeNull();
});
it('accepts older filters and preserves a valid source in newer ones', () => {
  expect(sanitizeNewsFilterDefinition(DEFAULT_NEWS_FILTER)).toEqual(DEFAULT_NEWS_FILTER);
  const definition = { ...DEFAULT_NEWS_FILTER, selectedSource: 'source-1' };
  expect(savedNewsFilterError(filter({ definition }))).toBeNull();
  expect(sanitizeNewsFilterDefinition(definition)).toEqual(definition);
  expect(savedNewsFilterError(filter({ definition: { ...definition, selectedSource: '../source' } }))).not.toBeNull();
});
it('rejects unknown fields and oversized names without accepting executable queries', () => {
  for (const value of [filter({ name: '' }), filter({ name: '   ' }), filter({ name: 'n'.repeat(81) }), filter({ query: 'SELECT *' }), filter({ schemaVersion: 2 })]) {
    expect(savedNewsFilterError(value)).not.toBeNull();
  }
  expect(savedNewsFilterError(filter({ definition: { ...DEFAULT_NEWS_FILTER, url: 'https://example.com' } }))).not.toBeNull();
});
it('rejects unsupported status priority dates and unsafe references', () => {
  for (const definition of [
    { activeTab: 'RUN_SCRIPT' }, { selectedPriority: 'UNKNOWN' }, { searchQuery: 's'.repeat(201) },
    { fromDate: '2026-02-30' }, { fromDate: '2026-10-11', toDate: '2026-10-10' },
    { authorId: '../secret' }, { selectedCategory: 'c'.repeat(129) }, { onlyMine: 'true' },
  ]) expect(savedNewsFilterError(filter({ definition: { ...DEFAULT_NEWS_FILTER, ...definition } }))).not.toBeNull();
});

it('validates a named view sorting pair without changing legacy definitions', () => {
  const sorted = { ...DEFAULT_NEWS_FILTER, activeTab: 'DRAFT', selectedSource: 'source-1', sortKey: 'title', sortDir: 'asc' };
  expect(savedNewsFilterError(filter({ definition: sorted }))).toBeNull();
  expect(sanitizeNewsFilterDefinition(sorted)).toEqual(sorted);
  expect(sanitizeNewsFilterDefinition({ ...sorted, sortKey: 'script' })).toEqual({ ...DEFAULT_NEWS_FILTER, activeTab: 'DRAFT', selectedSource: 'source-1' });
  expect(savedNewsFilterError(filter({ definition: { ...DEFAULT_NEWS_FILTER, sortKey: 'title' } }))).not.toBeNull();
  expect(savedNewsFilterError(filter({ definition: { ...DEFAULT_NEWS_FILTER, sortDir: 'asc' } }))).not.toBeNull();
  expect(savedNewsFilterError(filter({ definition: { ...sorted, sortDir: 'SIDEWAYS' } }))).not.toBeNull();
});

it('does not confuse a different sort with a save confirmed after a lost acknowledgement', () => {
  expect(sameNewsFilterDefinition(DEFAULT_NEWS_FILTER, { ...DEFAULT_NEWS_FILTER, selectedSource: 'ALL' })).toBe(true);
  const sorted = { ...DEFAULT_NEWS_FILTER, sortKey: 'title', sortDir: 'asc' } as const;
  expect(sameNewsFilterDefinition(sorted, { ...sorted })).toBe(true);
  expect(sameNewsFilterDefinition(sorted, { ...sorted, sortDir: 'desc' })).toBe(false);
  expect(sameNewsFilterDefinition(DEFAULT_NEWS_FILTER, sorted)).toBe(false);
});

it('resumes the temporary sort only for the same account and news desk', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) || null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  expect(writeWorkContext(storage, 'editor-a', 'ALL', {
    schemaVersion: 1, page: 0, definition: { ...DEFAULT_NEWS_FILTER, sortKey: 'title', sortDir: 'asc' },
  })).toBe(true);
  expect(readWorkContext(storage, 'editor-a', 'ALL').definition).toMatchObject({ sortKey: 'title', sortDir: 'asc' });
  expect(readWorkContext(storage, 'editor-b', 'ALL').definition).not.toHaveProperty('sortKey');
  expect(readWorkContext(storage, 'editor-a', 'BREAKING').definition).not.toHaveProperty('sortKey');
});

it('distinguishes legacy, empty and changed columns when reconciling a lost save response', () => {
  const noColumns = { ...DEFAULT_NEWS_FILTER, columns: [] };
  const morning = { ...DEFAULT_NEWS_FILTER, columns: ['category', 'priority'] as const };
  const withMorning = sanitizeNewsFilterDefinition(morning);
  expect(withMorning.columns).toEqual(['category', 'priority']);
  expect(sanitizeNewsFilterDefinition({ ...morning, columns: ['invalid'] })).not.toHaveProperty('columns');
  expect(sameNewsFilterDefinition(noColumns, DEFAULT_NEWS_FILTER)).toBe(false);
  expect(sameNewsFilterDefinition(noColumns, withMorning)).toBe(false);
  expect(sameNewsFilterDefinition(withMorning, { ...withMorning, columns: ['priority', 'category'] })).toBe(true);
  expect(sameNewsFilterDefinition(withMorning, { ...withMorning, columns: ['author', 'priority'] })).toBe(false);
});

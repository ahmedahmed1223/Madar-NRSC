import { expect, it } from 'vitest';
import { sanitizeNewsListPreferences } from '../src/shared/newsListPreferences';
it('defaults to standard density, fifty results and all optional columns', () => {
  expect(sanitizeNewsListPreferences(null)).toEqual({ pageSize: 50, columns: ['category', 'priority', 'author', 'updatedAt'], density: 'standard' });
});
it('accepts hiding every optional column with a supported page size and compact density', () => {
  expect(sanitizeNewsListPreferences({ pageSize: 25, columns: [], density: 'compact' })).toEqual({ pageSize: 25, columns: [], density: 'compact' });
});
it('filters untrusted preferences and duplicate columns', () => {
  expect(sanitizeNewsListPreferences({ pageSize: -1, columns: ['author', 'author', 'unknown'], density: 'dense' })).toEqual({ pageSize: 50, columns: ['author'], density: 'standard' });
});

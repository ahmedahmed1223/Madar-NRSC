import { expect, it } from 'vitest';
import { sanitizeNewsListPreferences } from '../src/shared/newsListPreferences';
it('defaults to fifty results and all optional columns', () => {
  expect(sanitizeNewsListPreferences(null)).toEqual({ pageSize: 50, columns: ['category', 'priority', 'author', 'updatedAt'] });
});
it('accepts hiding every optional column and a supported page size', () => {
  expect(sanitizeNewsListPreferences({ pageSize: 25, columns: [] })).toEqual({ pageSize: 25, columns: [] });
});
it('filters untrusted preferences and duplicate columns', () => {
  expect(sanitizeNewsListPreferences({ pageSize: -1, columns: ['author', 'author', 'unknown'] })).toEqual({ pageSize: 50, columns: ['author'] });
});

it('keeps per-view density local to an account and database and removes deleted views', async () => {
  const { readNewsViewDensity, rememberNewsViewDensity } = await import('../src/shared/newsListPreferences');
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  const own = { userId: 'usr-1', dbId: 'news-db' };
  const other = { userId: 'usr-2', dbId: 'news-db' };
  expect(rememberNewsViewDensity(own, 'view-1', 'compact', storage)).toBe(true);
  expect(rememberNewsViewDensity(own, 'view-2', 'standard', storage)).toBe(true);
  expect(readNewsViewDensity(own, 'view-1', storage)).toBe('compact');
  expect(readNewsViewDensity(other, 'view-1', storage)).toBeUndefined();
  expect(readNewsViewDensity({ ...own, dbId: 'second-db' }, 'view-1', storage)).toBeUndefined();
  expect(readNewsViewDensity(own, 'before-upgrade', storage)).toBeUndefined();
  expect(rememberNewsViewDensity(own, 'view-1', undefined, storage)).toBe(true);
  expect(readNewsViewDensity(own, 'view-1', storage)).toBeUndefined();
  expect(readNewsViewDensity(own, 'view-2', storage)).toBe('standard');
  expect(rememberNewsViewDensity(own, 'view-2', undefined, storage)).toBe(true);
  expect(entries.size).toBe(0);
});

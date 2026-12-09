import { afterEach, expect, it, vi } from 'vitest';
import { readPinnedTaskContexts, setPinnedTaskContext, taskContextKey } from '../../src/services/taskContextResume';

afterEach(() => vi.unstubAllGlobals());

it('persists only bounded unique record references and does not mix account, database or station', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const context = taskContextKey('employee-a', 'db-a', 'station-a');
  const sorts = ['PRIORITY', 'DUE'] as const;
  const item = { id: 'task-a', view: 'LIST', sort: 'PRIORITY', split: true, title: 'private title',
    onAir: 'publish', draft: 'private draft' } as const;
  expect(setPinnedTaskContext(context, sorts, item)).toBe(true);
  expect(setPinnedTaskContext(context, sorts, { ...item, sort: 'DUE' })).toBe(true);
  expect(readPinnedTaskContexts(context, sorts)).toEqual([{ id: 'task-a', view: 'LIST', sort: 'DUE', split: true }]);
  expect([...values.values()].join()).not.toMatch(/private|onAir|publish/);
  for (const other of [taskContextKey('employee-b', 'db-a', 'station-a'), taskContextKey('employee-a', 'db-b', 'station-a'),
    taskContextKey('employee-a', 'db-a', 'station-b'), null]) expect(readPinnedTaskContexts(other, sorts)).toEqual([]);
  for (let i = 2; i <= 6; i++) expect(setPinnedTaskContext(context, sorts, { ...item, id: 'task-' + i })).toBe(true);
  expect(setPinnedTaskContext(context, sorts, { ...item, id: 'extra-task' })).toBe(false);
  expect(readPinnedTaskContexts(context, sorts).map(ref => ref.id)).toEqual(['task-a', 'task-2', 'task-3', 'task-4', 'task-5', 'task-6']);
  expect(setPinnedTaskContext(context, sorts, 'task-a')).toBe(true);
  expect(readPinnedTaskContexts(context, sorts)).toHaveLength(5);
});

import { describe, expect, it } from 'vitest';
import { clearRecent, loadRecent, rememberRecent } from '../../src/services/recentItems';
import { recentRefForScreen, visibleRecent } from '../../src/shared/commandPalette';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    values,
  };
}

describe('recent records', () => {
  const scope = { userId: 'user-1', databaseId: 'db-a' };

  it('retains only allowed reference fields and isolates distinct accounts and databases', () => {
    const local = storage();
    const untrustedEntry = { kind: 'news' as const, id: 'nws-one', title: 'خاص', openedAt: 'today', payload: { secret: true } };
    rememberRecent(scope, untrustedEntry, local);
    expect(loadRecent(scope, local)).toEqual([{ kind: 'news', id: 'nws-one' }]);
    expect([...local.values.values()].join('')).not.toMatch(/خاص|payload|openedAt/);
    expect(loadRecent({ ...scope, databaseId: 'db-b' }, local)).toEqual([]);
    expect(loadRecent({ ...scope, userId: 'user-2' }, local)).toEqual([]);
    expect(loadRecent({ ...scope, databaseId: '' }, local)).toEqual([]);
    clearRecent({ ...scope, databaseId: 'db-b' }, local);
    expect(loadRecent(scope, local)).toHaveLength(1);
  });

  it('drops old unscoped history instead of joining it to the wrong database', () => {
    const local = storage();
    local.setItem('nrcs-recent-items:user-1', JSON.stringify([{ kind: 'news', id: 'nws-one', title: 'قديم' }]));
    expect(loadRecent(scope, local)).toEqual([]);
    expect(local.getItem('nrcs-recent-items:user-1')).toBeNull();
  });

  it('records anchored real destination ids, not draft, air, review actions or raw URLs', () => {
    expect(recentRefForScreen('news-editor', 'nws-one')).toEqual({ kind: 'news', id: 'nws-one' });
    expect(recentRefForScreen('program-detail', 'prg-two')).toEqual({ kind: 'program', id: 'prg-two' });
    expect(recentRefForScreen('tasks', 'task-a')).toEqual({ kind: 'task', id: 'task-a' });
    expect(recentRefForScreen('news-editor', 'new')).toBeNull();
    expect(recentRefForScreen('on-air', 'nws-one')).toBeNull();
    expect(recentRefForScreen('news-editor', '/news/nws-one?air=1')).toBeNull();
    expect(recentRefForScreen('tasks', 'assign:foreign')).toBeNull();
  });

  it('resolves labels from authorized current data and never keeps deleted labels', () => {
    const refs = [{ kind: 'news' as const, id: 'nws-one' }, { kind: 'task' as const, id: 'task-b' }];
    expect(visibleRecent(refs, entry => entry.id === 'nws-one' ? 'العنوان الحالي' : null))
      .toEqual([{ kind: 'news', id: 'nws-one', title: 'العنوان الحالي' }]);
    expect(visibleRecent(refs, () => null)).toEqual([]);
  });
});

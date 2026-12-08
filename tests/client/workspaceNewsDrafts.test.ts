import { describe, expect, it } from 'vitest';
import { parsePath, routeToPath, sameScreenAddress } from '../../src/services/router';
import { readNewsWorkspace, writeNewsWorkspace } from '../../src/services/newsWorkspace';

const first = 'draft-abc123-000000000001';
const second = 'draft-abc123-000000000002';

function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

describe('news workspace reference isolation', () => {
  it('keeps route identity across reload without treating two draft routes as the same screen', () => {
    const path = routeToPath({ nav: 'news-editor', newsDraftId: first, newsBreaking: true });
    expect(parsePath(path)).toEqual({ view: 'news', id: 'new', newsDraftId: first, newsBreaking: true });
    expect(sameScreenAddress(path, '/news/new?breaking=1&draft=' + second)).toBe(false);
    expect(parsePath('/news/new?draft=../foreign')).toEqual({ view: 'news', id: 'new' });
    expect(routeToPath({ nav: 'news-editor', newsDraftId: first, newsId: 'nws-1' })).toBe('/news/nws-1');
  });

  it('persists only validated references for the current account and database', () => {
    const session = storage();
    const refs = [{ id: first, breaking: true, slot: 1, title: 'do not persist' }, { id: second, breaking: false, slot: 2 }];
    expect(writeNewsWorkspace(session, 'database-1', 'editor-1', refs)).toBe(true);
    expect(readNewsWorkspace(session, 'database-1', 'editor-1')).toEqual([{ id: first, breaking: true, slot: 1 }, { id: second, breaking: false, slot: 2 }]);
    expect(readNewsWorkspace(session, 'database-1', 'editor-2')).toEqual([]);
    expect(readNewsWorkspace(session, 'database-2', 'editor-1')).toEqual([]);
    expect(writeNewsWorkspace(session, null, 'editor-1', refs)).toBe(false);
  });
});

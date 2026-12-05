import { describe, expect, it } from 'vitest';
import { archiveSearchRequest, archiveSearchSample, spellingAlternative } from '../../src/components/archive/archiveSearchSupport';

describe('archive search scope', () => {
  it('includes only filters supported by the selected search and preserves the typed query', () => {
    const context = { source: 'workspace/source', folder: 'id:news', deep: true, state: 'archived',
      category: 'politics', tag: 'عاجل', type: 'video/mp4', from: '2026-11-01', to: '2026-11-02', limit: '24' } as const;
    const storage = archiveSearchRequest({ ...context, mode: 'storage' }, 'مُقابلة ٢', 'next');
    expect(storage.path).toBe('/storage/workspace%2Fsource/entries');
    expect(Object.fromEntries(storage.params)).toEqual({ folder: 'id:news', deep: '1', q: 'مُقابلة ٢', cursor: 'next' });
    expect(storage.scope).toBe(archiveSearchRequest({ ...context, mode: 'storage', category: 'media' }, '', '').scope);
    expect(archiveSearchRequest({ ...context, mode: 'storage', deep: false }, '', '').scope).not.toBe(storage.scope);
    const transcripts = archiveSearchRequest({ ...context, mode: 'transcripts' }, 'مقابلة', '');
    expect(Object.fromEntries(transcripts.params)).toEqual({ state: 'archived', q: 'مقابلة' });
    const materials = archiveSearchRequest({ ...context, mode: 'materials' }, 'مقابلة', '');
    expect(materials.params.get('from')).toBe(String(Date.parse('2026-11-01T00:00:00Z')));
    expect(materials.params.get('to')).toBe(String(Date.parse('2026-11-02T23:59:59.999Z')));
    expect(materials.params.get('limit')).toBe('24');
    expect(materials.scope).not.toBe(archiveSearchRequest({ ...context, mode: 'materials', category: 'media' }, '', '').scope);
  });

  it('samples only fields actually searchable in each mode', () => {
    const item = { title: 'أرشيف المقابلات', tags: ['خبر الميدان'], name: 'فيديو ١.mp4',
      matches: [{ text: 'عبارة في التفريغ' }] };
    expect(archiveSearchSample('materials', [item])).toEqual([['أرشيف المقابلات', 'خبر الميدان']]);
    expect(archiveSearchSample('storage', [item])).toEqual([['فيديو ١.mp4']]);
    expect(archiveSearchSample('transcripts', [item])).toEqual([['عبارة في التفريغ']]);
    expect(archiveSearchSample('materials', [{ title: 'مادة أرشيفية' }])).toEqual([]);
  });

  it('offers a different literal retry only for Arabic spellings affected by folding', () => {
    expect(spellingAlternative('أَرْشِيف ٢.mp4')).toBe('ارشيف 2.mp4');
    expect(spellingAlternative('مقابلات')).toBeNull();
    expect(spellingAlternative('VIDEO 2.mp4')).toBeNull();
  });
});

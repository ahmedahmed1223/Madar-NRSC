import { expect, it } from 'vitest';
import { createSearchIndex } from '../../src/shared/arabicSearch';
import { matchesRecordQuery } from '../../src/shared/search';
import { matchScreens } from '../../src/shared/commandPalette';
import { filterNewsList, type NewsListQuery } from '../../src/shared/newsListQuery';
import { archiveSampleMatches, spellingAlternative } from '../../src/components/archive/archiveSearchSupport';

const rows = [
  { id: 'NEWS-021', title: 'الأخبار من بتّير' },
  { id: 'NEWS-0210', title: 'مراجعة أخبار بتير' },
  { id: '003', title: 'مراجعه الموعد في القرى' },
];
const matches = (query: string) => filterNewsList({
  items: rows, categories: [], authorId: 'ALL', tab: 'ALL', selectedPriority: 'ALL', selectedSource: 'ALL', searchQuery: query,
} as NewsListQuery);
const index = createSearchIndex<typeof rows[number]>({ id: row => row.id, matchExactId: true, title: row => [row.title] });

it.each([['الأخبار', 'الاخبار'], ['بتّير', 'بتير'], ['مراجعة', 'مراجعه'], ['القرى', 'القري']])(
  'unifies %s and %s across the quick index, newsroom, shared lists and archive suggestions', (first, second) => {
    expect(matches(first).length).toBeGreaterThan(0);
    expect(matches(first)).toEqual(matches(second));
    expect(index.search(rows, first)).toEqual(index.search(rows, second));
    expect(matchScreens(first, () => true)).toEqual(matchScreens(second, () => true));
    for (const row of rows) {
      expect(matchesRecordQuery(first, row.id, row.title)).toBe(matchesRecordQuery(second, row.id, row.title));
      for (const mode of ['materials', 'storage', 'transcripts'] as const) {
        expect(archiveSampleMatches(mode, first, [row.title])).toBe(archiveSampleMatches(mode, second, [row.title]));
      }
    }
  });

it('keeps case, punctuation, leading zeroes, station visibility and permission filters on opaque keys', () => {
  for (const query of ['NEWS-021', '003']) {
    expect(matches(query)).toEqual(rows.filter(row => row.id === query));
    expect(index.search(rows, query).map(hit => hit.item)).toEqual(matches(query));
  }
  for (const query of ['news-021', 'NEWS_021', '021', '3']) {
    expect(matches(query)).toEqual([]);
    expect(index.search(rows, query)).toEqual([]);
  }
  expect(index.search(rows.slice(1), rows[0].id)).toEqual([]);
  expect(matchScreens('monitor-room', () => false).some(hit => hit.nav === 'monitor-room')).toBe(false);
  expect(matchScreens('monitor-room', () => true).some(hit => hit.nav === 'monitor-room')).toBe(true);
  expect(spellingAlternative('NEWS-021_مُراجَعة.MP4')).toBe('NEWS-021_مراجعه.MP4');
});

import { expect, it } from 'vitest';
import { combineCoverageReviews, type CoverageResearch } from '../../src/shared/coverageResearch';

it('M043 combines 25 articles without losing late gaps, repeated issues or cross-page dates', () => {
  const pages: CoverageResearch[] = [0, 12, 24].map(start => ({
    storyId: 'story', scope: { dbId: 'main', userId: 'a' }, timeZone: 'Asia/Hebron',
    context: { title: 'تغطية' }, angles: ['context'],
    articles: Array.from({ length: start === 24 ? 1 : 12 }, (_, i) => ({
      id: String(start + i), title: i === 0 ? 'تطور جديد' : String(start + i),
      eventDate: { precision: 'day', value: start === 24 ? '2026-12-16' : '2026-12-15' },
    })),
    gaps: start === 24 ? [{ kind: 'missing-source-record', articleIds: ['24'] }] : [],
  }));
  const report = combineCoverageReviews([...pages, pages[2]]);
  expect(report.articles).toHaveLength(25);
  expect(report.angles).toEqual(['context']);
  expect(report.gaps).toEqual([{ kind: 'missing-source-record', articleIds: ['24'] },
    { kind: 'different-dates', articleIds: ['0', '12', '24'] }]);
  expect(() => combineCoverageReviews([...pages, { ...pages[2], scope: { dbId: 'main', userId: 'b' } }])).toThrow();
});

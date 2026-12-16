import { expect, it } from 'vitest';
import { wallboardCycle } from '../../src/shared/newsWorkflow';
import { guideLabel, webOrigins } from '../../src/shared/verificationLabels';

it('rotates seven items once in three pages and drops an expired priority immediately', () => {
  const rows = Array.from({ length: 7 }, (_, id) => ({
    id, status: 'PUBLISHED', isBreaking: true, priority: id === 6 ? 'CRITICAL' : 'HIGH', updatedAt: '2026-01-01T00:00:00Z',
    breakingUntil: new Date(id === 6 ? 30000 : 60000).toISOString(),
  } as const));
  const all = [0, 10000, 20000].flatMap(time => {
    const page = wallboardCycle(rows, time);
    expect(page.activeBreaking).toHaveLength(7);
    expect(page.breaking[0].id).toBe(6);
    return page.breaking.map(r => r.id);
  });
  expect(new Set(all).size).toBe(7);
  expect(wallboardCycle(rows, 30000).activeBreaking.map(r => r.id)).not.toContain(6);
});

it('changes the print reference after a single instruction changes', () => {
  expect(guideLabel({ entries: ['راجع'] })).not.toBe(guideLabel({ entries: ['أرسل'] }));
});

it('groups tracking copies and flags identical headlines without claiming independent sources', () => {
  const title = 'تقرير من الميدان اليوم';
  const result = webOrigins(['https://example.org/report?id=4', 'https://example.org/report?utm_source=a&id=4#main',
    'https://example.com/report'].map(url => ({ url, title })));
  expect(result.origins.size).toBe(2);
  expect(result.origins.get('https://example.org/report?id=4')?.count).toBe(2);
  expect(result.repeatedTitles).toBe(1);
});

import { expect, it } from 'vitest';
import { compareTicker } from '../../src/shared/tickerComparison';

it('identifies duplicates and a correction without changing the current ticker', () => {
  const current = Array.from({ length: 20 }, (_, index) => 'الخبر ' + index);
  const proposed = [...current, current[2], current[8]];
  proposed[6] = 'تصحيح الخبر السادس';
  const comparison = compareTicker(current, proposed);
  expect(comparison.changes.filter(row => row.duplicate).map(row => row.index)).toEqual([20, 21]);
  expect(comparison.changes.filter(row => row.previous).map(row => row.previous)).toEqual(['الخبر 6']);
  expect(comparison.removed).toEqual([]);
  expect(current).toHaveLength(20);
  expect(current[6]).toBe('الخبر 6');
});

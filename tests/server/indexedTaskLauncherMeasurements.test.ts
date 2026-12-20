import { expect, it } from 'vitest';
import { slowSaveBreakdown } from './indexedTaskLauncherMeasurements';

it('ties the slowest save requests to their own timings, including ties and warm request order', () => {
  const resultingRows = slowSaveBreakdown([
    { phase: 'indexed', client: 23, server: 22, admission: 1, business: 19, response: 2, before: 0.4, httpReaders: 50, pendingSearch: true },
    { phase: 'indexed', client: 39, server: 38, admission: 28, business: 8, response: 2, before: 0.3, httpReaders: 50, pendingSearch: false },
    { phase: 'indexed', client: 23, server: 22, admission: 4, business: 10, response: 8, before: 0.5, httpReaders: 50, pendingSearch: true },
    { phase: 'save-only', client: 58, server: 57, admission: 5, business: 50, response: 2, before: 0.3, httpReaders: 0, pendingSearch: false },
  ], 'indexed', 2);
  expect(resultingRows).toEqual([
    { round: 2, client: 39, server: 38, before: 0.3, admission: 28, business: 8, response: 2, httpReaders: 50, pendingSearch: false },
    { round: 1, client: 23, server: 22, before: 0.4, admission: 1, business: 19, response: 2, httpReaders: 50, pendingSearch: true },
  ]);
});

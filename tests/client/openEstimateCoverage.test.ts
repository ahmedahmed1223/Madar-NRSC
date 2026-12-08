import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OpenEstimateCoverage } from '../../src/components/workload/OpenEstimateCoverage';

it('makes receipt time, report period, explicit zero and unknown capacity unambiguous in Arabic', () => {
  const snapshot = { receivedAt: '2026-12-08T08:00:00.000Z', receivedAtLabel: '٨ كانون الأول، ١٠:٠٠ ص', periodLabel: 'آخر 7 أيام' };
  const withZero = renderToStaticMarkup(createElement(OpenEstimateCoverage, {
    ...snapshot, totals: { total: 2, estimated: 1, unestimated: 1, minutes: 0 },
  }));
  expect(withZero).toMatch(/[1١] من [2٢]/);
  expect(withZero).toMatch(/[0٠] دقيقة/);
  expect(withZero).toContain('dateTime="2026-12-08T08:00:00.000Z"');
  expect(withZero).toContain('الفترة المختارة (آخر 7 أيام) تخصّ الإنجاز فقط');
  expect(withZero).toContain('الطاقة المتاحة غير قابلة للتقدير');
  const unknown = renderToStaticMarkup(createElement(OpenEstimateCoverage, {
    ...snapshot, totals: { total: 2, estimated: 0, unestimated: 2, minutes: null },
  }));
  expect(unknown).toContain('غير متاح');
  expect(unknown).not.toMatch(/[0٠] دقيقة/);
});

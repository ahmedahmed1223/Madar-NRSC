import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { workLogPeriodBounds } from '../../src/shared/workLogListFilters';
import { signIn, stationDay } from './helpers';

test('leaving a focused achievement restores the station week for rows, summary and export', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const week = workLogPeriodBounds(await stationDay(page), 'week')!;
    const seen = new Map<string, string[]>();
    page.on('response', response => {
      const { pathname, searchParams } = new URL(response.url());
      if (!response.ok() || !pathname.startsWith('/api/v1/work-log')) return;
      if (searchParams.has('entryId')) {
        seen.set('focus', [searchParams.get('entryId')!, searchParams.get('from') || '', searchParams.get('to') || '']);
      } else if (searchParams.has('includeRows') || searchParams.get('view') === 'reports') {
        seen.set(pathname, [searchParams.get('from') || '', searchParams.get('to') || '']);
      }
    });
    // A stale link still opens the focused view without creating or changing any record.
    await page.goto('/work-log-reports/old-entry');
    await expect.poll(() => seen.get('focus')).toEqual(['old-entry', '', '']);
    await page.getByRole('button', { name: 'عرض كل الإنجازات', exact: true }).click();
    const range = page.getByRole('region', { name: 'فترة المتابعة' });
    const form = page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    const verifyWeek = async (offset: number) => {
      const from = addDaysIso(week.from, offset);
      const to = addDaysIso(week.to, offset);
      await expect(range.getByRole('button', { name: 'الأسبوع' })).toHaveAttribute('aria-pressed', 'true');
      await expect(range.locator('time')).toHaveCount(2);
      await expect(form.getByLabel('من تاريخ', { exact: true })).toHaveValue(from);
      await expect(form.getByLabel('إلى تاريخ', { exact: true })).toHaveValue(to);
      await expect.poll(() => seen.get('/api/v1/work-log')).toEqual([from, to]);
      await expect.poll(() => seen.get('/api/v1/work-log/rows')).toEqual([from, to]);
    };
    await verifyWeek(0);
    await range.getByRole('button', { name: 'الفترة السابقة' }).click();
    await verifyWeek(-7);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

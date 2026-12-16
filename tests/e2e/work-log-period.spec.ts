import { test, expect } from '@playwright/test';
import { signIn, stationDay } from './helpers';
import { workLogPeriodBounds } from '../../src/shared/workLogListFilters';

test('team summary, rows and export dates start on station week and follow one range', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block',
    viewport: { width: 1366, height: 768 }, timezoneId: 'Asia/Riyadh' });
  try {
    const today = await stationDay(page);
    const seen = new Map<string, string[]>();
    page.on('response', response => {
      const { pathname, searchParams } = new URL(response.url());
      if (!response.ok() || !pathname.startsWith('/api/v1/work-log')) return;
      if (searchParams.has('includeRows') || searchParams.get('view') === 'reports') {
        seen.set(pathname, [searchParams.get('from') || '', searchParams.get('to') || '']);
      }
    });
    const verify = async (from: string, to: string) => {
      await expect.poll(() => seen.get('/api/v1/work-log')).toEqual([from, to]);
      await expect.poll(() => seen.get('/api/v1/work-log/rows')).toEqual([from, to]);
      await expect(page.getByLabel('ملخص متابعة سجل العمل')).toBeVisible();
      const form = page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
      await expect(form.getByLabel('من تاريخ', { exact: true })).toHaveValue(from);
      await expect(form.getByLabel('إلى تاريخ', { exact: true })).toHaveValue(to);
    };
    await page.goto('/work-log-reports');
    const range = page.getByRole('region', { name: 'فترة المتابعة' });
    const week = workLogPeriodBounds(today, 'week')!;
    await verify(week.from, week.to);
    await page.screenshot({ path: info.outputPath('period-desktop.png') });
    await range.getByRole('button', { name: 'اليوم' }).click();
    await verify(today, today);
    await range.getByRole('button', { name: 'الشهر' }).click();
    const month = workLogPeriodBounds(today, 'month')!;
    await verify(month.from, month.to);
    await page.setViewportSize({ width: 360, height: 800 });
    await range.getByRole('button', { name: 'مخصصة' }).click();
    await range.getByLabel('بداية الفترة').fill('2025-01-01');
    await range.getByLabel('نهاية الفترة').fill('2025-01-05');
    await expect(range.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).resolves.toBe(true);
    await page.screenshot({ path: info.outputPath('period-mobile.png'), animations: 'disabled' });
    await range.getByRole('button', { name: 'تطبيق الفترة' }).click();
    await verify('2025-01-01', '2025-01-05');
    await range.getByRole('button', { name: 'الكل' }).click();
    await verify('', '');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

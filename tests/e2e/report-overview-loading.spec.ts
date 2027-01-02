import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('authorized overview reads overlap without showing incomplete data or repeating the summary', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let allow = () => {};
  const access = new Promise<void>(resolve => { allow = resolve; });
  let summaries = 0;
  let news = 0;
  try {
    await page.route('**/api/v1/reports/management/access', async route => {
      const response = await route.fetch();
      await access;
      await route.fulfill({ response });
    });
    await page.route('**/api/v1/reports/news?*', async route => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    });
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/data/operational-summary') summaries++;
      if (new URL(request.url()).pathname === '/api/v1/reports/news') news++;
    });
    await page.goto('/reports');
    await expect(page.getByText('جارٍ التحقق من نطاق التقارير…', { exact: true })).toBeVisible();
    expect([summaries, news]).toEqual([0, 0]);
    allow();
    await expect(page.getByText('جارٍ تحميل أرقام التقرير من الخادم…', { exact: true })).toBeVisible();
    await expect.poll(() => [summaries, news]).toEqual([1, 1]);
    const chart = page.getByText('الأعمال حسب حالة الإنجاز', { exact: true });
    await expect(chart).toBeHidden();
    await expect(page.locator('[data-midone-kpis]')).toHaveCount(0);
    release();
    await expect(chart).toBeVisible();
    await expect(page.locator('[data-midone-kpis]')).toBeVisible();
    expect([summaries, news]).toEqual([1, 1]);
  } finally {
    allow();
    release();
    await close();
  }
});

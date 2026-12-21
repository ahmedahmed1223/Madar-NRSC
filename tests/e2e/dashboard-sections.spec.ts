import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('my achievements distinguishes unavailable data from zero and links to the same personal day', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const card = page.getByTestId('my-achievements');
    await expect(card).toBeVisible();
    let day = '';
    let unavailable = true;
    await page.route('**/api/v1/work-log/mine?**', route => {
      const params = new URL(route.request().url()).searchParams;
      if (!params.has('totalsOnly')) return route.continue();
      day = params.get('from') || '';
      expect(params.get('to')).toBe(day);
      if (unavailable) return route.fulfill({ json: {} });
      return route.fulfill({ json: { totals: { total: 5, counted: 2, pending: 2, returned: 1 } } });
    });
    const refresh = card.getByRole('button', { name: 'تحديث إنجازاتي اليوم' });
    await refresh.click();
    await expect(card).toContainText('تعذّر تحديث');
    await expect(card).not.toContainText('لم تُسجّل');
    unavailable = false;
    await refresh.click();
    const counts = await page.evaluate(() => [2, 2, 1].map(value => new Intl.NumberFormat('ar').format(value)));
    await expect(card.getByRole('definition')).toHaveText(counts);
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const report = page.waitForRequest(req => req.url().includes('/api/v1/work-log/mine?') && !req.url().includes('totalsOnly'));
    await card.getByRole('button', { name: 'تقرير إنجازي' }).click();
    await expect(page.getByRole('heading', { name: 'تقرير إنجازي' })).toBeVisible();
    const query = new URL((await report).url()).searchParams;
    expect(query.get('from')).toBe(day);
    expect(query.get('to')).toBe(day);
    await page.goBack();
    await page.getByTestId('my-work').getByRole('button', { name: 'تخصيص عملي' }).click();
    const display = page.getByRole('checkbox', { name: 'عرض إنجازاتي اليوم' });
    await display.uncheck();
    await expect(card).toHaveCount(0);
    await display.check();
    await page.keyboard.press('Escape');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'إضافة إنجاز' }).click();
    await expect(page.getByRole('tab', { name: 'إضافة إنجاز' })).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('home separates work, broadcast readiness and management and restores the last permitted section', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  try {
    const tabs = page.getByRole('tablist', { name: 'أقسام الرئيسية' });
    const work = tabs.getByRole('tab', { name: 'عملي الآن' });
    const air = tabs.getByRole('tab', { name: 'البث والنشرات اليوم' });
    const manager = tabs.getByRole('tab', { name: 'مؤشرات الإدارة' });
    await expect(work).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('my-work').getByRole('button', { name: 'تخصيص عملي' })).toBeVisible();
    const kpis = page.getByRole('region', { name: 'مؤشرات غرفة الأخبار اليوم' }).getByRole('listitem');
    await expect(kpis).toHaveCount(4);
    await expect(kpis.last()).toBeInViewport({ ratio: 1 });
    await work.press('ArrowLeft');
    await expect(air).toBeFocused();
    await expect(page.getByRole('region', { name: 'نشرات اليوم', exact: true })).toBeVisible();
    await expect(page.getByTestId('my-work')).toHaveCount(0);
    await page.reload();
    await expect(air).toHaveAttribute('aria-selected', 'true');
    await air.press('End');
    await expect(manager).toBeFocused();
    await expect(page.getByTestId('today-status')).toBeVisible();
    await expect(page.locator('#admin-exception-summary')).toBeVisible();
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(tabs).toBeVisible();
      expect(await tabs.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await manager.press('Home');
    await expect(work).toBeFocused();
    await expect(page.getByTestId('my-work')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a saved managerial selection does not give a non-manager access to management data', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    await page.evaluate(id => localStorage.setItem('madar-dashboard-section:' + id, 'management'), user.id);
    await page.reload();
    await expect(page.getByTestId('my-work')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'مؤشرات الإدارة' })).toHaveCount(0);
    await expect(page.getByTestId('today-status')).toHaveCount(0);
    await expect(page.locator('#admin-exception-summary')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

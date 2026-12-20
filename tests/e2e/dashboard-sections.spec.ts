import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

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

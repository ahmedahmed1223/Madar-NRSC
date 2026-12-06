import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('home switches between operational charts and loads the appropriate work-log scope', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  try {
    await page.route('**/api/v1/work-log/mine?*', route => route.fulfill({ json: { totals: { recorded: 3, approved: 2, pending: 1, returned: 0 } } }));
    await page.route('**/api/v1/work-log?*includeRows=0', route => route.fulfill({ json: { report: { totals: { recorded: 6, approved: 4, pending: 3, returned: 1 } } } }));
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'نظرة على العمل' });
    for (const [tab, legend] of [['المهام', 'متأخرة'], ['التكليفات', 'تكليفات جارية'], ['النشرات', 'قيد الإعداد اليوم'], ['البرامج', 'نشطة']]) {
      await overview.getByRole('button', { name: tab, exact: true }).click();
      await expect(overview.getByRole('button', { name: tab, exact: true })).toHaveAttribute('aria-pressed', 'true');
      const bar = overview.getByRole('button', { name: new RegExp('^' + legend + ' ') });
      await bar.click();
      await expect(bar).toHaveAttribute('aria-pressed', 'true');
      await expect(overview.getByRole('status', { name: 'تفصيل المؤشر' })).toContainText(legend);
    }
    await overview.getByRole('button', { name: 'سجل العمل', exact: true }).click();
    await expect(overview.getByRole('button', { name: 'معتمد 2', exact: true })).toBeVisible();
    await overview.getByRole('button', { name: 'سجل الفريق', exact: true }).click();
    await expect(overview.getByRole('button', { name: 'معتمد 4', exact: true })).toBeVisible();
    await expect(overview.getByRole('button', { name: 'متابعة سجل الفريق' })).toBeVisible();
  } finally { await admin.close(); }
});

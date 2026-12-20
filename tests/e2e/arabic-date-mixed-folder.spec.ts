import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-021 preserves native calendar editing and the entire mixed-direction delete name', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    locale: 'en-US', viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/bookings');
    const calendar = page.getByLabel('اليوم', { exact: true });
    await calendar.focus();
    await calendar.fill('2026-12-19');
    await calendar.blur();
    await expect(calendar).toHaveValue('2026-12-19');
    await expect(calendar.locator('..').locator('bdi')).toContainText('ديسمبر');
    await calendar.focus();
    await expect(calendar).toHaveCSS('opacity', '1');
    const endpoint = '**/api/v1/storage/destinations';
    await page.route(endpoint, route => route.fulfill({ json: { data: [{
      id: 'test', label: 'وجهة تجريبية', provider: 'gdrive', root: '', writable: true, binding: 'fixture',
    }] } }));
    const name = 'QA | تجريبي - مجلد';
    await page.route(endpoint + '/test?**', route => route.fulfill({ json: { data: {
      entries: [{ folder: true, name, size: 0, modifiedAt: '2026-12-19T00:00:00Z' }], watches: [],
    } } }));
    await page.goto('/media-storage');
    await expect(page.getByRole('button', { name: 'حذف ' + name, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    await page.goto('/episodes');
    const all = page.locator('#episodes-program-filter option[value="ALL"]');
    await expect(all).toHaveText(/^جميع البرامج \(\d+\)$/);
    await expect(all).toHaveAccessibleName(/^جميع البرامج \(\d+\)$/);
  } finally { await close(); }
});

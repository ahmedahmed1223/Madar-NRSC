import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('distinguishes bridge and deletion selection, explains stale status and clears disabled rows', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    let fresh = false;
    let disabled = false;
    const sends: string[] = [];
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        sends.push(path);
        return route.fulfill({ status: 405, json: { error: 'No commands in this fixture' } });
      }
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'] }],
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { page: 0, pageCount: 1, total: 1, revision: disabled ? 2 : 1,
        items: [{ id: 'u1', title: 'عاجل تجريبي', state: disabled ? 'disabled' : 'selected', enabled: !disabled }],
      } });
      if (path.endsWith('/urgent/on-air')) return route.fulfill({ json: {
        lastReadAt: Date.now() - 10000, freshUntil: Date.now() + (fresh ? 30000 : -1000), tracked: null, layer: 7, templateKey: 'Urgent',
      } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    const selection = page.getByRole('checkbox', { name: 'اختيار عاجل تجريبي', exact: true });
    const playback = page.getByRole('region', { name: 'تشغيل العواجل' });
    await expect(page.getByText('محدّد في الجسر', { exact: true })).toBeVisible();
    await expect(selection).not.toBeChecked();
    await selection.check();
    await expect(playback.getByRole('button', { name: 'مراجعة تشغيل المحدد (1)' })).toBeDisabled();
    await expect(playback.getByText('حدّث حالة العرض من الجسر قبل المراجعة.', { exact: true })).toBeVisible();
    fresh = true;
    await playback.getByRole('button', { name: 'تحديث حالة العرض' }).click();
    await expect(playback.getByRole('button', { name: 'مراجعة تشغيل المحدد (1)' })).toBeEnabled();
    await page.getByRole('checkbox', { name: 'تحديد للحذف: عاجل تجريبي' }).check();
    await selection.uncheck();
    await expect(page.getByText('محدّد للحذف', { exact: true })).toBeVisible();
    await expect(playback.getByRole('button', { name: 'مراجعة تشغيل المحدد', exact: true })).toBeDisabled();
    await selection.check();
    await expect(playback.getByRole('button', { name: 'مراجعة تشغيل المحدد (1)' })).toBeEnabled();
    disabled = true;
    await page.getByRole('button', { name: 'تحديث الجدول' }).click();
    await expect(selection).not.toBeChecked();
    await expect(selection).toBeDisabled();
    await expect(playback.getByRole('button', { name: 'مراجعة تشغيل المحدد', exact: true })).toBeDisabled();
    expect(sends).toEqual([]);
  } finally { await account.close(); }
});

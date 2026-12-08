import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('shares one selection without skipping ineligible rows or bypassing review', async ({ browser }, info) => {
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
    const toolbar = page.getByRole('group', { name: 'إجراءات المحدد من العواجل' });
    const row = page.getByRole('row').filter({ hasText: 'عاجل تجريبي' });
    await expect(row.getByRole('checkbox')).toHaveCount(1);
    const playback = page.getByRole('region', { name: 'تشغيل العواجل' });
    await expect(page.getByText('محدّد في الجسر', { exact: true })).toBeVisible();
    await expect(selection).not.toBeChecked();
    await selection.check();
    const reviewSelection = toolbar.getByRole('button', { name: 'مراجعة تشغيل المحدد (1)' });
    await expect(reviewSelection).toBeEnabled();
    await expect(toolbar.getByText('اضغط لتحديث حالة العرض أولًا، ثم افتح المراجعة.', { exact: true })).toBeVisible();
    const stillStale = page.waitForResponse(response => response.url().endsWith('/urgent/on-air') && response.request().method() === 'GET');
    await reviewSelection.click();
    await stillStale;
    await expect(toolbar.getByText('اضغط لتحديث حالة العرض أولًا، ثم افتح المراجعة.')).toBeVisible();
    expect(sends).toEqual([]);
    fresh = true;
    const refreshed = page.waitForResponse(response => response.url().endsWith('/urgent/on-air') && response.request().method() === 'GET');
    await reviewSelection.click();
    await refreshed;
    await expect(playback.getByText('قراءة مؤكّدة من الجسر')).toBeVisible();
    await expect(toolbar.getByText('راجع ترتيب العرض في المعاينة قبل تأكيد البث.')).toBeVisible();
    await expect(reviewSelection).toBeEnabled();
    expect(sends).toEqual([]);
    const remove = toolbar.getByRole('button', { name: 'حذف المحدد (1)', exact: true });
    await remove.click();
    await expect(page.getByRole('alertdialog')).toContainText('العدد 1');
    await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(selection).toBeChecked();
    disabled = true;
    await page.getByRole('button', { name: 'تحديث الجدول' }).click();
    await expect(selection).not.toBeChecked();
    await selection.check();
    await expect(toolbar.getByRole('button', { name: 'مراجعة تشغيل المحدد (1)' })).toBeDisabled();
    await expect(toolbar.getByText(/غير صالحة للدورة/)).toBeVisible();
    await expect(remove).toBeEnabled();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(row.getByRole('checkbox')).toHaveCount(1);
      expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await toolbar.screenshot({ path: info.outputPath('urgent-selection-' + width + '.png') });
    }
    expect(sends).toEqual([]);
  } finally { await account.close(); }
});

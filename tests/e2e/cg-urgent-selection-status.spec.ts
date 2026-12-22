import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a failed service air read is not an empty layer and recovers without an active manual item', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let available = false;
  const commands: string[] = [];
  try {
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        const action = route.request().postDataJSON().action;
        if (action !== 'inspect' && action !== 'inspectExit') commands.push(action);
        return route.fulfill({ json: { plan: { layer: 7, templateKey: 'Urgent', fields: [] } } });
      }
      if (path === '/api/v1/cg') return route.fulfill({ json: { canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'] }] } });
      if (path.endsWith('/urgent/on-air')) return available ? route.fulfill({ json: {
        layer: 7, templateKey: 'Urgent', lastReadAt: Date.now(), freshUntil: Date.now() + 30000,
        tracked: { layer: 7, key: 'Urgent', name: 'طبقة الاختبار', at: 1700000000000, hideAt: 0, source: 'bridge', by: '' },
      } }) : route.fulfill({ status: 503, json: { error: 'قراءة الجسر غير متاحة' } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { revision: 1, page: 0, pageCount: 1, total: 1, items: [{ id: 'test', title: 'خبر تجريبي', state: 'ready' }] } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    const card = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await expect(card.getByText(/تعذّرت قراءة طبقة العاجل/)).toBeVisible();
    await expect(page.getByText('تعذّر تحديث الاتصال بالجسر', { exact: true })).toBeVisible();
    const edit = card.getByRole('button', { name: 'تصحيح النص على الهواء' });
    await expect(edit).toBeDisabled();
    const start = page.getByRole('button', { name: 'مراجعة تشغيل الكل' });
    await expect(start).toBeDisabled();
    available = true;
    await card.getByRole('button', { name: 'تحديث حالة العرض' }).click();
    await expect(card.getByText('قراءة مؤكّدة من الجسر')).toBeVisible();
    await expect(edit).toBeEnabled();
    await expect(start).toBeEnabled();
    await expect(card.getByRole('button', { name: 'إخفاء العاجل' })).toBeEnabled();
    await expect(page.getByText('الاتصال بالجسر متاح', { exact: true })).toBeVisible();
    expect(commands).toEqual([]);
  } finally { await close(); }
});

test('urgent row highlights are personal and independent of selection and air safety', async ({ browser }, info) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    const commands: string[] = [];
    const items = [
      { id: 'u1', title: 'النص المباشر', state: 'on_air' },
      { id: 'u2', title: 'النص الجاهز', state: 'ready' },
      { id: 'u3', title: 'نص محفوظ', state: 'saved' },
      { id: 'u4', title: 'نص معطّل', state: 'ready', enabled: false },
      { id: 'u5', title: 'نص معتمد', state: 'approved' },
    ];
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        commands.push(path);
        return route.fulfill({ status: 405, json: {} });
      }
      if (path === '/api/v1/cg') return route.fulfill({ json: { canEdit: true, canAir: false,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['urgent'] }],
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { revision: 1, page: 0, pageCount: 1, total: items.length, items } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    const board = page.getByRole('table', { name: 'جدول العواجل' });
    const row = (n: number) => board.getByRole('row').filter({ hasText: items[n].title });
    const toggle = page.getByRole('button', { name: 'تمييز حالات العواجل' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(row(0)).toHaveClass(/bg-red-50/);
    await expect(row(1)).toHaveClass(/bg-emerald-50/);
    await expect(row(4)).toHaveClass(/bg-emerald-50/);
    await expect(row(2)).not.toHaveClass(/bg-emerald/);
    await expect(row(3)).not.toHaveClass(/bg-emerald/);
    await row(1).getByRole('checkbox').check();
    await expect(row(1)).toHaveClass(/bg-blue-50/);
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), width === 1366);
      const colors = await board.locator('tbody tr').evaluateAll(rows => rows.map(row => getComputedStyle(row).backgroundColor));
      expect(new Set([colors[0], colors[1], colors[2], colors[4]]).size).toBe(4);
      expect(await board.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await board.screenshot({ path: info.outputPath('urgent-highlight-' + width + '.png') });
    }
    await toggle.click();
    await expect(row(0)).not.toHaveClass(/bg-red/);
    await expect(row(0).getByText('على الهواء', { exact: true })).toBeVisible();
    await expect(row(0).getByRole('checkbox')).toBeDisabled();
    await expect(row(1).getByRole('checkbox')).toBeChecked();
    await expect(row(1)).toHaveClass(/bg-blue-50/);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(row(1)).not.toHaveClass(/bg-emerald/);
    await toggle.click();
    await expect(row(1)).toHaveClass(/bg-emerald-50/);
    expect(commands).toEqual([]);
  } finally { await account.close(); }
});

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

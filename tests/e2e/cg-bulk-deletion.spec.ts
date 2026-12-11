import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('bulk deletion confirms the saved rows and keeps playout separate', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const station = { id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent', 'bulletins', 'ticker'] };
  const urgentRows = Array.from({ length: 22 }, (_, index) => ({
    id: 'u' + index,
    title: index === 21 ? 'خبر خارج البحث' : 'خبر الاختبار ' + index,
    enabled: index !== 1,
    state: index === 0 ? 'on_air' : index === 1 ? 'disabled' : 'saved',
  }));
  const bulletinRows = ['صف أول', 'صف ثان', 'صف ثالث'].map((title, index) => ({
    id: 'r' + index, values: { Title: title }, media: [], skipped: false,
  }));
  const draft = { items: ['عنوان من المسودة', 'عنوان آخر', 'عنوان ثان من المسودة'], revision: 'd1',
    canManage: true, canRemove: true, canClear: true };
  let urgentRevision = 1;
  let bulletinRevision = 1;
  const mutations: object[] = [];
  const listing = (items: unknown[], currentPage: number) => ({
    items: items.slice(currentPage * 20, (currentPage + 1) * 20),
    page: currentPage, pageCount: Math.max(1, Math.ceil(items.length / 20)), total: items.length,
  });
  try {
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const url = new URL(route.request().url());
      const endpoint = url.pathname.replace('/api/v1/cg', '').replace('/gaza', '');
      const method = route.request().method();
      const body = method === 'POST' ? route.request().postDataJSON() : null;
      const currentPage = Number(url.searchParams.get('page') ?? 0);
      if (body && body.action !== 'inspectExit') mutations.push(body);
      switch (endpoint) {
        case '': return route.fulfill({ json: { stations: [station], canEdit: true, canAir: true } });
        case '/urgent': {
          if (body) {
            expect(body).toMatchObject({ action: 'remove', revision: urgentRevision });
            expect(body.id).not.toBe('u0');
            urgentRows.splice(urgentRows.findIndex(row => row.id === body.id), 1);
            return route.fulfill({ json: { id: body.id, revision: ++urgentRevision } });
          }
          const matched = urgentRows.filter(row => row.title.includes(url.searchParams.get('search') ?? ''));
          return route.fulfill({ json: { ...listing(matched, currentPage), revision: urgentRevision, collectionTotal: urgentRows.length } });
        }
        case '/urgent/manual': return route.fulfill({ json: { live: { itemId: 'u0', layer: 7, review: 'live' } } });
        case '/bulletins': return route.fulfill({ json: listing([{ id: 'daily', title: 'موجز اليوم', state: 'saved' }], 0) });
        case '/bulletins/daily/schedule': return route.fulfill({ json: { items: [{ status: 'scheduled' }] } });
        case '/bulletins/management/review':
          expect(body).toMatchObject({ id: 'daily', revision: bulletinRevision, operation: 'clear' });
          return route.fulfill({ json: { name: 'موجز اليوم', rowCount: bulletinRows.length, pendingCount: 1, review: 'clear-daily' } });
        case '/bulletins/management/confirm':
          expect(body).toEqual({ review: 'clear-daily' });
          bulletinRows.splice(0);
          return route.fulfill({ json: { id: 'daily', revision: ++bulletinRevision, operation: 'clear' } });
        case '/bulletins/editor':
        case '/bulletins/daily/editor': {
          if (body) {
            expect(body).toMatchObject({ action: 'remove', id: 'daily', revision: bulletinRevision });
            bulletinRows.splice(bulletinRows.findIndex(row => row.id === body.rowId), 1);
            bulletinRevision++;
          }
          return route.fulfill({ json: { id: 'daily', name: 'موجز اليوم', revision: bulletinRevision,
            page: 0, pageCount: 1, total: bulletinRows.length, rows: bulletinRows,
            fields: [{ name: 'Title', label: 'العنوان' }], onAir: false } });
        }
        case '/ticker':
          if (body) {
            expect(body).toMatchObject({ action: 'remove', revision: draft.revision });
            draft.items.splice(body.index, 1);
            draft.revision += 'v';
          }
          return route.fulfill({ json: { state: 'editing', draft } });
        case '/ticker/published':
          return route.fulfill({ json: listing([{ title: 'عنوان منشور مستقل' }], 0) });
        default: return route.fulfill({ json: {} });
      }
    });
    await page.goto('/breaking');
    let toolbar = page.getByRole('group', { name: 'إجراءات المحدد من العواجل' });
    await page.getByRole('searchbox', { name: 'بحث العواجل' }).fill('خبر الاختبار');
    await page.getByRole('button', { name: 'بحث', exact: true }).click();
    await toolbar.getByRole('button', { name: /تحديد كل النتائج/ }).click({ timeout: 10_000 });
    await expect(page.getByRole('checkbox', { name: 'اختيار خبر الاختبار 1', exact: true })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'اختيار خبر الاختبار 0', exact: true })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: 'اختيار خبر الاختبار 2', exact: true })).toBeChecked();
    await toolbar.getByRole('button', { name: 'حذف المحدد (20)', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('غزة');
    expect(mutations).toEqual([]);
    await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await toolbar.getByRole('button', { name: 'حذف المحدد (20)', exact: true }).click();
    await dialog.getByRole('button', { name: 'حذف 20', exact: true }).click();
    await expect(page.getByText('تم حذف 20 من العواجل المحفوظة.')).toBeVisible();
    expect(urgentRows.map(row => row.id)).toEqual(['u0', 'u21']);

    toolbar = page.getByRole('group', { name: 'تحديد الصفوف للحذف' });
    const sections = page.getByRole('tablist', { name: 'أقسام غرفة الأخبار' });
    await sections.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await page.getByRole('searchbox', { name: 'بحث في مسودة الشريط' }).fill('من المسودة');
    await toolbar.getByRole('checkbox', { name: 'تحديد الصفحة' }).check();
    await toolbar.getByRole('button', { name: 'حذف المحدد (2)', exact: true }).click();
    await expect(dialog).toContainText('مسودة الشريط');
    await dialog.getByRole('button', { name: 'حذف 2', exact: true }).click();
    await expect(page.getByText('تم حذف 2 من أخبار المسودة.')).toBeVisible();
    expect(draft.items).toEqual(['عنوان آخر']);

    await sections.getByRole('tab', { name: 'الموجز', exact: true }).click();
    await page.getByRole('button', { name: 'فتح موجز اليوم' }).click();
    await page.getByRole('checkbox', { name: 'تحديد صف الموجز 1' }).check();
    await page.getByRole('checkbox', { name: 'تحديد صف الموجز 3' }).check();
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS) {
      await toolbar.screenshot({ path: info.outputPath('graphics-selection-mobile.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      await toolbar.screenshot({ path: info.outputPath('graphics-selection-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await toolbar.getByRole('button', { name: 'حذف المحدد (2)', exact: true }).click();
    await expect(dialog).toContainText('موجز اليوم');
    await expect(dialog).toContainText('توجد مواعيد عرض');
    const beforeConflict = mutations.length;
    bulletinRevision++;
    await dialog.getByRole('button', { name: 'حذف 2', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'تأكّد حذف 0 من 2' })).toBeVisible();
    expect(mutations).toHaveLength(beforeConflict);
    expect(bulletinRows).toHaveLength(3);
    await page.getByRole('checkbox', { name: 'تحديد صف الموجز 1' }).check();
    await page.getByRole('checkbox', { name: 'تحديد صف الموجز 3' }).check();
    await toolbar.getByRole('button', { name: 'حذف المحدد (2)', exact: true }).click();
    await dialog.getByRole('button', { name: 'حذف 2', exact: true }).click();
    await expect(page.getByText('تم حذف 2 من صفوف الموجز.')).toBeVisible();
    expect(bulletinRows.map(row => row.id)).toEqual(['r1']);
    await toolbar.getByRole('checkbox', { name: 'تحديد الصفحة' }).check();
    await toolbar.getByRole('button', { name: 'حذف المحدد (1)', exact: true }).click();
    await expect(dialog).toContainText('مواعيد مرتبطة: 1');
    expect(bulletinRows).toHaveLength(1);
    await dialog.getByRole('button', { name: 'حذف 1', exact: true }).click();
    await expect(page.getByText('تم حذف 1 من صفوف الموجز.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'موجز اليوم' })).toBeVisible();
    expect(bulletinRows).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await close(); }
});

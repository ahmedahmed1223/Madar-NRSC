import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('configured CG newsroom renders all three desks on mobile with playout disabled', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      const list = { items: [], page: 0, pageCount: 1, total: 0 };
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['urgent', 'bulletins', 'ticker'] }],
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { ...list, revision: 1, total: 1,
        fields: [{ name: 'Title', label: 'العنوان' }], items: [{ id: 'ug1', title: 'عاجل اختبار الجسر', state: 'ready', values: { Title: 'العنوان' } }],
      } });
      if (path.endsWith('/bulletins')) return route.fulfill({ json: { ...list, total: 1,
        items: [{ id: 'b1', title: 'موجز اختبار الجسر', rows: 2, state: 'saved' }],
      } });
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { ...list, total: 1, items: [{ id: 't1', title: 'خبر الشريط المنشور', state: 'saved' }] } });
      if (path.endsWith('/ticker')) return route.fulfill({ json: { state: 'idle', maxItemLength: 200 } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    await expect(page.getByRole('heading', { name: 'التحكم بالجرافيك' })).toBeVisible();
    await expect(page.getByText('أوامر البث معطّلة لهذه المحطة.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'عاجل اختبار الجسر' })).toBeVisible();
    await page.getByRole('combobox', { name: 'أقسام غرفة الأخبار' }).selectOption('bulletins');
    await expect(page.getByRole('button', { name: 'فتح موجز اختبار الجسر' })).toBeVisible();
    await page.getByRole('combobox', { name: 'أقسام غرفة الأخبار' }).selectOption('ticker');
    await expect(page.getByText('خبر الشريط المنشور', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});

test('CG reviews a manual urgent and reconciles a ticker publication conflict', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = account;
    const commandActions: string[] = [];
    const empty = { items: [], page: 0, pageCount: 1, total: 0 };
    const urgent = { id: 'urgent-1', title: 'خبر عاجل للاختبار', state: 'ready', enabled: true, values: { Title: 'خبر عاجل للاختبار' } };
    const draft = { revision: 'draft-1', items: ['خبر المسودة'], canManage: true, canRemove: true, canClear: true };
    let live = false;
    let published = false;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON() as Record<string, unknown> | null;
      const action = body?.action;
      if (typeof action === 'string') commandActions.push(action);
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent', 'ticker'] }],
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { ...empty, total: 1, revision: 3,
        fields: [{ name: 'Title', label: 'العنوان' }], items: [urgent],
      } });
      if (path.endsWith('/urgent/manual')) {
        if (action === 'options') return route.fulfill({ json: { durations: [15] } });
        if (action === 'preview') return route.fulfill({ json: { preview: {
          layer: 7, values: urgent.values, autoHideSeconds: 15, review: 'display-1',
        } } });
        if (action === 'show') {
          expect(body).toMatchObject({ itemId: 'urgent-1', autoHideSeconds: 15, review: 'display-1' });
          live = true;
          return route.fulfill({ json: { sceneConfirmed: true } });
        }
        return route.fulfill({ json: live ? { live: { itemId: 'urgent-1', layer: 7, review: 'hide-1' } } : {} });
      }
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { ...empty, total: 1, items: [
        { id: 'ticker-1', title: published ? 'الشريط بعد النشر' : 'الشريط قبل النشر', state: 'saved' },
      ] } });
      if (path.endsWith('/ticker')) {
        if (action === 'publish') return route.fulfill({ status: 409, json: { code: 'ticker_conflict', error: 'تغيّر المنشور' } });
        if (action === 'review_conflict') return route.fulfill({ json: { state: 'locked', draft,
          conflict: { review: 'ticker-review-1', items: ['هذا هو المنشور الحالي'] },
        } });
        if (action === 'append') {
          expect(body).toMatchObject({ revision: 'draft-1', review: 'ticker-review-1' });
          published = true;
        }
        return route.fulfill({ json: { state: published ? 'available' : 'locked', draft: published ? undefined : draft } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    await page.getByRole('button', { name: 'معاينة العرض', exact: true }).click();
    const manual = page.getByRole('dialog', { name: 'معاينة عرض العاجل' });
    await manual.getByRole('button', { name: 'تحميل خيارات العرض' }).click();
    await manual.getByRole('button', { name: 'مراجعة العرض' }).click();
    await expect(manual.getByText('الطبقة 7 · 15 ثانية')).toBeVisible();
    await manual.getByRole('button', { name: 'تأكيد العرض على الهواء' }).click();
    await expect(manual.getByRole('status').filter({ hasText: 'أكد الجسر عرض العاجل' })).toBeVisible();
    await manual.getByRole('button', { name: 'إغلاق' }).click();
    await page.getByRole('tab', { name: 'الشريط', exact: true }).click();
    await page.getByRole('button', { name: 'مراجعة النشر' }).click();
    const publication = page.getByRole('dialog', { name: 'مراجعة نشر الشريط' });
    await publication.getByRole('button', { name: 'نشر الشريط الآن' }).click();
    await expect(publication.getByText('هذا هو المنشور الحالي')).toBeVisible();
    await publication.getByRole('button', { name: 'إلحاق بالمنشور' }).click();
    await expect(page.getByText('الشريط بعد النشر')).toBeVisible();
    expect(commandActions).toEqual(['options', 'preview', 'show', 'publish', 'review_conflict', 'append']);
  } finally {
    await account.close();
  }
});

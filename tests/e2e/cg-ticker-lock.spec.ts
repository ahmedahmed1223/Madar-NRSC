import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('ticker scheduling cannot silently switch to a different draft revision while the dialog is open', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    let revision = 'r1';
    const events: unknown[] = [];
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/cg') return route.fulfill({ json: {
        canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['ticker'] }],
      } });
      if (path.endsWith('/published')) return route.fulfill({ json: { items: [], page: 0, pageCount: 1, total: 0 } });
      if (request.method() === 'POST') events.push(request.postDataJSON());
      return route.fulfill({ json: { state: 'editing', draft: { revision, items: ['خبر ' + revision], canManage: true } } });
    });
    await page.goto('/breaking');
    const schedule = page.getByRole('button', { name: 'جدولة النشر', exact: true });
    await schedule.click();
    const dialog = page.getByRole('dialog', { name: 'جدولة نشر الشريط' });
    const submit = dialog.getByRole('button', { name: 'حفظ الموعد' });
    await expect(submit).toBeEnabled();
    revision = 'r2';
    await expect(submit).toBeDisabled({ timeout: 12_000 });
    await expect(dialog).toContainText('تغيّرت المسودة');
    await page.keyboard.press('Escape');
    await schedule.click();
    await dialog.locator('input[type="datetime-local"]').fill('2040-12-31T22:00');
    await submit.click();
    await expect(dialog).toHaveCount(0);
    expect(events).toEqual([{ action: 'schedule', revision: 'r2', publishAtMs: expect.any(Number) }]);
  } finally { await page.context().close(); }
});

for (const mode of ['service', 'linked'] as const) {
  test(mode + ' ticker needs an actionable lock and current edit authority before handover', async ({ browser }) => {
    const { page } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
    try {
      const events: unknown[] = [];
      let canEdit = true;
      let fail = false;
      let snapshot: object = { state: 'locked', owner: 'مشرف', lock: null };
      await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/api/v1/cg') return route.fulfill({ json: {
          canEdit: mode === 'linked' || canEdit, canAir: false,
          stations: [{ id: 'gaza', name: 'غزة', configured: true, identityMode: mode, modules: ['ticker'] }],
        } });
        if (path.endsWith('/identity')) return route.fulfill({ json: { permissions: { ticker: canEdit ? 'edit' : 'read' } } });
        if (path.endsWith('/published')) return route.fulfill({ json: { items: [], page: 0, pageCount: 1, total: 0 } });
        if (request.method() === 'POST') {
          events.push(request.postDataJSON());
          snapshot = { state: 'locked', owner: 'مشرف', lock: { waiting: true, canRequest: false } };
          return route.fulfill({ status: 409, json: { code: 'ticker_lock_pending', error: 'طلب تسليم قائم' } });
        }
        if (fail) return route.fulfill({ status: 503, json: { error: 'انقطع الربط' } });
        return route.fulfill({ json: snapshot });
      });
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const refresh = async () => {
        const read = page.waitForResponse(response => response.url().includes('/gaza/ticker?'));
        await button('تحديث المسودة').click();
        await read;
      };
      const handover = button('طلب تسليم المسودة');
      await page.goto('/breaking');
      await expect(page.getByText(/المسودة قيد التحرير/)).toBeVisible();
      await expect(handover).toHaveCount(0);
      snapshot = { state: 'locked', lock: { canRequest: true } };
      await refresh();
      await expect(handover).toHaveCount(0);
      snapshot = { state: 'open', lock: { canRequest: true, revision: 'old' } };
      await refresh();
      await expect(button('تسلّم المسودة')).toBeVisible();
      await expect(handover).toHaveCount(0);
      snapshot = { state: 'locked', lock: { canRequest: true, revision: 'new' } };
      await refresh();
      await handover.click();
      await expect(page.getByText(/طلب تسليم المسودة بانتظار/)).toBeVisible();
      await expect(handover).toHaveCount(0);
      expect(events).toEqual([{ action: 'request_lock', revision: 'new' }]);
      const draft = { revision: 'r1', items: ['مسودة تدريب'], sharedDraftKey: 'shared', rowKeys: ['row1'] };
      snapshot = { state: 'editing', draft: { ...draft, canManage: false, scheduledAt: '2026-12-31T18:00:00Z' } };
      await refresh();
      await expect(page.getByText('مسودة تدريب', { exact: true })).toBeVisible();
      await expect(button('إضافة خبر')).toHaveCount(0);
      snapshot = { state: 'editing', draft: { ...draft, canManage: true }, lock: { response: 'review', requester: 'زميل' } };
      await refresh();
      await expect(button('متابعة التحرير')).toBeEnabled();
      await expect(button('مراجعة النشر')).toBeDisabled();
      await expect(button('جدولة النشر')).toBeDisabled();
      fail = true;
      await refresh();
      await expect(page.getByText('انقطع الربط')).toBeVisible();
      await expect(button('متابعة التحرير')).toBeDisabled();
      fail = false;
      canEdit = false;
      snapshot = { state: 'locked', lock: { canRequest: true, revision: 'r3' } };
      await page.reload();
      await expect(page.getByText(/تتيح عرض الشريط فقط/)).toBeVisible();
      await expect(handover).toHaveCount(0);
      expect(events).toHaveLength(1);
    } finally { await page.context().close(); }
  });
}

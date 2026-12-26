import { expect, test } from '@playwright/test';
import type { SyncOp } from '../../src/shared/collections';
import { signIn } from './helpers';

test('MDR-015 bounds stalled presence traffic and renews only on the next heartbeat', async ({ browser }) => {
  const path = '/api/v1/chat/presence/heartbeat';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let canceled = 0;
  let requests = 0;
  let accepted = 0;
  const { page, errors } = await signIn(browser, 'editor@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.clock.install();
      page.on('requestfailed', request => { if (new URL(request.url()).pathname === path) canceled++; });
      page.on('response', response => { if (new URL(response.url()).pathname === path && response.status() === 204) accepted++; });
      await page.route('**' + path, async route => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({});
        if (++requests > 1) return route.continue();
        await gate;
        try { await route.fulfill({ status: 401, json: { error: 'late heartbeat' } }); } catch { /* Timeout canceled this request. */ }
      });
    },
  });
  try {
    await expect.poll(() => requests).toBe(1);
    await page.clock.fastForward(15_000);
    await expect.poll(() => canceled).toBe(1);
    expect(requests).toBe(1);
    release();
    await page.clock.fastForward(46_000);
    await expect.poll(() => accepted).toBe(1);
    expect(requests).toBe(2);
    expect((await (await page.request.get('/api/v1/auth/me')).json()).user.email).toBe('editor@akhbar.tv');
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('#login-email')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    // No editor locks were opened. Avoid sidebar navigation if a late 401
    // incorrectly ended the session and return the actual failing assertion.
    release();
    await page.context().close();
  }
});

test('MDR-030 empty episode remains unready and a delayed script save never claims success early', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const id = 'ep-102';
  const text = 'هذه مقدمة اختبار المزامنة قبل إدراج أي فقرات.';
  let intercepted = 0;
  try {
    await page.goto('/episodes/' + id);
    const readiness = page.locator('#episode-readiness');
    await expect(readiness.getByRole('heading', { name: 'جاهزية مواد الفقرات: لا فقرات مضافة بعد' })).toBeVisible();
    await expect(readiness.getByText('أضف فقرات الرانداون أولاً.')).toBeVisible();
    await page.goto('/episodes/' + id + '?stage=script');
    const intro = page.getByRole('textbox', { name: 'نص مقدمة الحلقة للمذيع' });
    await expect(intro).toBeEditable();
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
      if (ops.some(op => op.c === 'episodes' && op.id === id && op.d?.introScript === text)) {
        intercepted++;
        await gate;
      }
      return route.continue();
    });
    await intro.fill(text);
    await intro.press('Control+s');
    const progress = page.getByRole('status', { name: 'حالة حفظ السكريبت' });
    await expect.poll(() => intercepted).toBe(1);
    await expect(progress).toHaveText('جارٍ الحفظ على الخادم...');
    await expect(page.getByTitle('إرسال التغييرات المعلقة الآن')).toBeVisible({ timeout: 8500 });
    await expect(page.getByText(/بانتظار تأكيد الخادم/).first()).toBeVisible();
    expect(await progress.textContent()).not.toContain('تم الحفظ');
    release();
    await expect(progress).toHaveText('تم الحفظ على الخادم');
    await expect(page.getByTitle('إرسال التغييرات المعلقة الآن')).toHaveCount(0);
    expect(intercepted).toBe(1);
    await page.reload();
    await expect(intro).toHaveValue(text);
    await page.goto('/episodes/' + id);
    await expect(readiness.getByText('أضف فقرات الرانداون أولاً.')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { release(); await close(); }
});

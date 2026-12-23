import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';
test.use({ actionTimeout: 10_000 });
test('text-only bulletin airs and follows saved script with configurable screen defaults', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const id = `text-air-${Date.now()}`;
  const data = await (await page.request.get('/api/v1/data')).json();
  const script = 'نص مذيع فقط دون أي ملف فيديو مرتبط بالنشرة.';
  const nextScript = 'نص الفقرة التالية بعد استعادة الاتصال بغرفة التحكم.';
  const send = async (ops: any[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.every((r: any) => r.ok)).toBe(true);
  };
  try {
    await send([{ c: 'bulletins', op: 'upsert', id, d: { ...data.collections.bulletins[0].d, id, title: id, status: 'PLANNING', approvalSteps: [] } },
      { c: 'bulletinStories', op: 'upsert', id: `${id}-story`, d: { ...data.collections.bulletinStories[0].d, id: `${id}-story`, bulletinId: id, newsId: undefined, type: 'READER', script, slug: 'قصة نصية', rank: 1000, status: 'DRAFT', clipMediaId: undefined, clipSeconds: 0 } },
      { c: 'bulletinStories', op: 'upsert', id: `${id}-next`, d: { ...data.collections.bulletinStories[0].d, id: `${id}-next`, bulletinId: id, newsId: undefined, type: 'READER', script: nextScript, slug: 'قصة تالية', rank: 2000, status: 'DRAFT', clipMediaId: undefined, clipSeconds: 0 } }]);
    await page.goto(`/bulletins/${id}`);
    for (const name of ['فتح قصة نصية', 'فتح قصة تالية']) {
      await page.getByRole('button', { name, exact: true }).click();
      await page.getByTestId('story-editor').getByRole('button', { name: /حفظ واعتماد للهواء|اعتمادي/ }).click();
      await expect(page.getByTestId('story-editor')).not.toBeVisible();
    }
    await openNav(page, 'الإعدادات');
    await page.getByRole('button', { name: /عرض الهواء/ }).click();
    const snapshot = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0].d;
    const original = await snapshot();
    const displayPreview = page.getByRole('region', { name: 'معاينة العرض' });
    for (const width of ['1280', '1920']) {
      await displayPreview.getByLabel('مقاس الشاشة').selectOption(width);
      const reader = displayPreview.getByLabel('قراءة نص المذيع', { exact: true });
      await expect(reader).toContainText('نعود بعد الفاصل');
      expect(await reader.evaluate(el => {
        const screen = el.closest('svg')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const line = [...range.getClientRects()].at(-1)!;
        return line.width > 0 && line.bottom <= screen.bottom && el.scrollHeight <= el.clientHeight;
      })).toBe(true);
    }
    expect(await snapshot()).toEqual(original);
    if (await page.getByLabel('عرض الكنترول الافتراضي', { exact: true }).inputValue() === 'TEXT') {
      await page.getByLabel('عرض الكنترول الافتراضي', { exact: true }).selectOption('OPERATIONAL');
      await page.getByRole('button', { name: 'حفظ إعدادات العرض', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: 'حُفظت إعدادات العرض' })).toBeVisible();
    }
    await page.getByLabel('عرض الكنترول الافتراضي', { exact: true }).selectOption('TEXT');
    expect((await snapshot()).onAirDisplayMode).not.toBe('TEXT');
    await page.getByRole('button', { name: 'حفظ إعدادات العرض', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت إعدادات العرض' })).toBeVisible();
    expect((await snapshot()).studioDisplayMode).toBe(original.studioDisplayMode);
    await page.route('**/api/v1/cg', route => route.fulfill({ json: { canCapture: true,
      stations: [{ id: 'gaza', name: 'غزة', configured: true, identityMode: 'service', captureEnabled: true }],
    } }));
    const captures = '/api/v1/cg/gaza/output/captures';
    const captureId = 'fe37d2ed39f14c008ae9bf8cb29ebe22';
    const jpeg = Buffer.from(await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]), 'base64');
    await page.route('**' + captures, route => {
      expect(route.request().method()).toBe('POST');
      return route.fulfill({ json: { id: captureId, state: 'ready', kind: 'photo', source: 'primary',
        completedAt: Date.now(), expiresAt: Date.now() + 60_000, captureReceipt: 'test-receipt' } });
    });
    await page.route('**' + captures + '/' + captureId + '/file', route => {
      expect(route.request().headers()['x-nrcs-capture']).toBe('test-receipt');
      return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
    });
    await openNav(page, 'وضع الهواء');
    await page.getByLabel('الحلقة أو النشرة', { exact: true }).selectOption(id);
    await expect(page.getByRole('radio', { name: 'نص المذيع', exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'بدء البث', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('الاستديو والملقّن');
    await confirmation.getByRole('button', { name: 'إلغاء' }).click();
    await expect(page.getByRole('button', { name: 'بدء البث', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'بدء البث', exact: true }).click();
    await confirmation.getByRole('button', { name: /تأكيد بدء البث|بث المحتوى السابق/ }).click();
    await expect(page.getByRole('region', { name: 'نص المذيع على الهواء' })).toContainText(script);
    await expect(page.getByRole('link', { name: /التقاط صورة من البث/ })).toHaveCount(0);
    await page.getByRole('button', { name: /التقاط صورة من البث/ }).click();
    const preview = page.getByRole('dialog', { name: 'صورة من خرج البث' });
    await expect(preview.getByRole('img', { name: 'صورة ملتقطة من خرج البث' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    const rundown = page.getByRole('region', { name: 'الرانداون' });
    await rundown.getByRole('searchbox', { name: 'بحث فقرات الرانداون' }).fill('لا يوجد هذا العنوان');
    await expect(rundown.getByText('قصة نصية', { exact: true })).toBeVisible();
    await expect(rundown.getByText('قصة تالية', { exact: true })).toHaveCount(0);
    const presenter = await signIn(browser, 'presenter@akhbar.tv');
    try {
      const crew = await signIn(browser, 'crew@akhbar.tv');
      try {
        for (const colleague of [presenter, crew]) {
          await openNav(colleague.page, 'شاشة الاستديو');
          await colleague.page.getByLabel('الحلقة', { exact: true }).selectOption(id);
          await expect(colleague.page.getByRole('region', { name: 'نص المذيع على الهواء' })).toContainText(script);
        }
        await expect(page.getByRole('region', { name: 'نص المذيع على الهواء' })).toContainText(script);
        const presenterScreen = presenter.page.getByRole('region', { name: 'نص المذيع على الهواء' });
        await presenter.page.context().setOffline(true);
        await page.getByRole('button', { name: 'الفقرة التالية', exact: true }).click();
        await expect(crew.page.getByRole('region', { name: 'نص المذيع على الهواء' })).toContainText(nextScript);
        await expect(presenterScreen).toContainText(script);
        await presenter.page.context().setOffline(false);
        await expect(presenterScreen).toContainText(nextScript, { timeout: 20_000 });
      } finally {
        await crew.close();
      }
    } finally {
      await presenter.page.context().setOffline(false);
      await presenter.close();
    }
  } finally { await close(); }
});

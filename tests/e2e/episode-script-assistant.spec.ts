import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('reviews only selected assistant paragraphs against the local presenter script and respects a permission downgrade', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let producer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const read = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const initial = await read();
    const actor = initial.users.find((row: { d: { email: string } }) => row.d.email === 'producer@akhbar.tv');
    const original = initial.episodes.find((row: { id: string }) => row.id === 'ep-102');
    const change = async (collection: 'users' | 'settings', id: string, patch: object) => {
      const row = (await read())[collection].find((item: { id: string }) => item.id === id);
      const result = await admin.page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c: collection, id, op: 'upsert', baseV: row.v, d: { ...row.d, ...patch } }] },
      });
      expect((await result.json()).results).toMatchObject([{ ok: true }]);
    };
    const settings = initial.settings[0];
    await change('settings', settings.id, { moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } });
    await change('users', actor.id, { customPermissions: ['episodes.view', 'episodes.edit', 'rundown.edit'] });
    producer = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const { page } = producer;
    const sideEffects: string[] = [];
    await page.route('**/api/v1/ai-workspace/**/generate*', route => { sideEffects.push('generate'); return route.abort(); });
    await page.route('**/api/v1/data/sync', route => {
      for (const op of route.request().postDataJSON().ops) if (op.c === 'episodes') sideEffects.push('episode write');
      return route.continue();
    });
    const keep = 'فقرة أولى. <b>نص عادي</b>';
    const skip = 'فقرة إضافية للاستبعاد.';
    await page.route('**/api/v1/ai-workspace/threads/*/turns*', route => route.fulfill({ json: {
      data: [{ id: 'qa-synthetic', input: 'مقدمة', output: keep + '\n\n' + skip, createdAt: Date.now(), state: 'complete' }],
    } }));
    await page.goto('/episodes/' + original.id + '?stage=script');
    const field = page.locator('#intro-script-textarea');
    await expect(field).toBeEditable();
    const prefix = 'مسودة خاصة. ';
    const selected = 'نص سيستبدل';
    const suffix = ' نهاية محفوظة.';
    const draft = prefix + selected + suffix;
    await field.fill(draft);
    const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    const insert = dock.getByRole('button', { name: 'استخدام الرد في المحرر' });
    const review = page.getByRole('dialog', { name: 'مراجعة مقدمة الحلقة' });
    const apply = review.getByRole('button', { name: 'إدراج في المسودة', exact: true });
    await launcher.click();
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await expect(dock.getByText(keep)).toBeVisible();
    await insert.click();
    await expect(review).toContainText(original.d.title);
    await expect(review.getByRole('radio', { name: 'استبدال النص المحدد' })).toHaveCount(0);
    await expect(field).toHaveValue(draft);
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(field).toHaveValue(draft);
    await field.focus();
    await field.evaluate((el, range) => (el as HTMLTextAreaElement).setSelectionRange(range[0], range[1]),
      [prefix.length, prefix.length + selected.length]);
    await launcher.click();
    await insert.click();
    await review.getByRole('radio', { name: 'استبدال النص المحدد' }).check();
    await review.getByRole('checkbox', { name: 'اختيار الفقرة 2' }).uncheck();
    const preview = review.getByRole('region', { name: 'المقدمة بعد الإدراج' });
    await expect(preview).toContainText(prefix + keep + suffix);
    await expect(preview).not.toContainText(skip);
    await expect(preview.locator('b')).toHaveCount(0);
    await expect(field).toHaveValue(draft);
    expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await review.getByRole('checkbox', { name: 'اختيار الفقرة 1' }).uncheck();
    await expect(apply).toBeDisabled();
    await review.getByRole('checkbox', { name: 'اختيار الفقرة 1' }).check();
    await apply.press('Enter');
    await expect(review).toHaveCount(0);
    await expect(field).toHaveValue(prefix + keep + suffix);
    await page.getByRole('button', { name: 'تراجع عن تعديل النص' }).click();
    await expect(field).toHaveValue(draft);
    await page.setViewportSize({ width: 1440, height: 900 });
    await launcher.click();
    await insert.click();
    await expect(preview).toContainText(draft + '\n\n' + keep + '\n\n' + skip);
    await apply.click();
    await expect(field).toHaveValue(draft + '\n\n' + keep + '\n\n' + skip);
    await launcher.click();
    await insert.click();
    await expect(review).toBeVisible();
    const reset = page.waitForResponse(async response => response.url().includes('/api/v1/data/changes?') &&
      response.ok() && (await response.json()).reset === true);
    await change('users', actor.id, { customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'] });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await reset;
    await expect(review).toHaveCount(0);
    await expect(field).toHaveAttribute('readonly', '');
    await expect(field).toHaveValue(original.d.introScript);
    await launcher.click();
    await expect(dock).toBeVisible();
    await expect(insert).toHaveCount(0);
    expect((await read()).episodes.find((row: { id: string }) => row.id === original.id)).toEqual(original);
    expect(sideEffects).toEqual([]);
  } finally {
    await producer?.page.context().close();
    await admin.page.context().close();
  }
});

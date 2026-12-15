import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('anchor assistant applies a reviewed headline only to the story draft and saves it to the rundown', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const requests: string[] = [];
  try {
    await page.route('**/api/v1/ai/copilot', route => {
      requests.push(route.request().method());
      return route.abort();
    });
    const id = 'headline-' + Date.now();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const seed = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'bulletins', op: 'upsert', id,
        d: { ...collections.bulletins[0].d, id, title: 'مراجعة عنوان القصة', status: 'PLANNING' } }] },
    });
    expect((await seed.json()).results[0].ok).toBe(true);
    await page.goto('/bulletins/' + id);
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /قراءة/ }).click();
    const form = page.getByTestId('story-editor');
    const title = form.locator('#story-slug');
    const script = form.locator('#story-script');
    const proposed = 'افتتاح مكتبة الحي';
    const original = proposed + '. استقبلت المكتبة الزوار اليوم.';
    await title.fill('عنوان مؤقت');
    await script.fill(original);
    await form.getByRole('button', { name: 'مساعد نص المذيع', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
    await panel.getByRole('button', { name: 'توليد العناوين والشارات' }).click();
    await panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
    const generate = panel.getByRole('button', { name: 'توليد المقترحات' });
    await generate.click();
    const use = panel.getByRole('button', { name: 'استخدام عنوان القصة' });
    await expect(use).toBeEnabled();
    await expect(title).toHaveValue('عنوان مؤقت');
    await title.fill('تعديل أحدث');
    await expect(use).toBeDisabled();
    await generate.click();
    await use.click();
    await expect(title).toHaveValue(proposed);
    await expect(script).toHaveValue(original);
    await expect(form.getByText(/تغيّر عنوان المسودة/)).toBeVisible();
    await form.getByRole('button', { name: 'حفظ', exact: true }).click();
    const open = page.getByRole('button', { name: 'فتح ' + proposed, exact: true });
    await expect(open).toBeVisible();
    await page.reload();
    await open.click();
    await expect(title).toHaveValue(proposed);
    await expect(script).toHaveValue(original);
    expect(requests).toEqual([]);
  } finally { await close(); }
});

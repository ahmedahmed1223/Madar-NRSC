import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const width of [390, 820, 1024, 1366]) {
  test('story and bulletin assistants are reachable without expanding the toolbar at ' + width, async ({ browser }, info) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: width === 1366 ? 768 : 900 }, serviceWorkers: 'block',
    });
    try {
      await page.goto('/bulletins/bul-demo-main');
      const rundown = page.getByTestId('bulletin-rundown');
      const assistant = rundown.getByRole('button', { name: 'فتح مساعد مدار للنشرة' });
      await expect(assistant).toContainText('مساعد النشرة');
      await expect(assistant).toBeInViewport();
      const action = rundown.getByRole('button', { name: 'مساعد القصة: القمة الاقتصادية', exact: true });
      await expect(action).toBeVisible();
      await action.click();
      const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('button', { name: 'توليد العناوين والشارات' })).toBeInViewport();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (width === 1366) {
        await page.locator('#story-slug').press('Escape');
        await expect(page.getByTestId('story-editor')).toBeVisible();
      } else {
        await panel.getByRole('button', { name: 'إغلاق', exact: true }).click();
      }
      await expect(panel).toBeHidden();
      const tools = page.getByTestId('story-editor');
      if (width === 820) await page.evaluate(() => document.documentElement.classList.add('dark'));
      await tools.locator('#story-slug').evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath('story-fields-' + width + '.png') });
      for (const [label, mode] of [['تدقيق لغوي', 'التدقيق الأسلوبي'], ['مساعد نص المذيع', 'الصياغة التلفزيونية'], ['اقتراح عنوان', 'توليد العناوين والشارات']]) {
        const button = tools.getByRole('button', { name: label, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport();
        await button.click();
        await expect(panel.getByRole('button', { name: mode, pressed: true })).toBeVisible();
        await panel.getByRole('button', { name: 'إغلاق', exact: true }).click();
        await expect(panel).toBeHidden();
      }
    } finally { await close(); }
  });
}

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
    await form.getByRole('button', { name: 'اقتراح عنوان', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
    await expect(panel.getByRole('button', { name: 'توليد العناوين والشارات', pressed: true })).toBeVisible();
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
    await form.getByRole('button', { name: 'تراجع عن العنوان' }).click();
    await expect(title).toHaveValue('تعديل أحدث');
    await form.getByRole('button', { name: 'اقتراح شارة', exact: true }).click();
    await panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
    await generate.click();
    await panel.getByRole('button', { name: 'إضافة الشارة للمسودة' }).click();
    await expect(form.getByLabel('نص الشارة 1', { exact: true })).not.toHaveValue('');
    await expect(title).toHaveValue('تعديل أحدث');
    await form.getByRole('button', { name: 'اقتراح عنوان', exact: true }).click();
    await panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
    await generate.click();
    await use.click();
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

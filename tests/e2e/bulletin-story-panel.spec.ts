import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const width of [390, 1024, 1440]) {
  test('rundown keeps per-story drafts and applies only reviewed local changes at ' + width, async ({ browser }, testInfo) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: 900 }, serviceWorkers: 'block',
    });
    try {
      let generated = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().includes('/ai/')) generated++;
      });
      await page.goto('/bulletins/bul-demo-main');
      await page.getByRole('button', { name: 'فتح القمة الاقتصادية', exact: true }).click();
      if (width === 1024) await page.evaluate(() => document.documentElement.classList.add('dark'));
      const editor = page.getByTestId('story-editor');
      const script = editor.locator('#story-script');
      const nav = page.getByRole('complementary', { name: 'قصص النشرة' });
      await expect(nav).toContainText('المتبقي');
      if (width === 1440) await expect(nav.getByRole('table')).toBeVisible();
      if (width === 390) await expect(nav.getByRole('combobox')).toBeVisible();
      const source = 'وصل أحمد الى المكان في ١٢:٣٠، ثم اكد الخبر.';
      await script.fill(source);
      await expect(nav).toContainText('تشمل تعديلك غير المحفوظ');
      const change = async (id: string, title: string) => {
        if (await nav.getByRole('combobox').isVisible()) await nav.getByRole('combobox').selectOption(id);
        else await nav.getByRole('button', { name: new RegExp(title) }).click();
        await expect(editor.locator('#story-slug')).toHaveValue(title);
      };
      await change('bst-demo-3', 'مراسلنا من مقر القمة');
      await expect(script).not.toHaveValue(source);
      await change('bst-demo-2', 'القمة الاقتصادية');
      await expect(script).toHaveValue(source);
      await expect(script).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('rundown.png') });
      await editor.getByRole('button', { name: 'تدقيق لغوي', exact: true }).click();
      const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
      if (width >= 1024) {
        const [panelBox, scriptBox] = await Promise.all([panel.boundingBox(), script.boundingBox()]);
        expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(scriptBox!.x);
      }
      await panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
      await panel.getByRole('button', { name: 'فحص النص محليًا' }).click();
      const edits = panel.getByRole('region', { name: 'تصحيحات التدقيق المحلي' });
      await edits.getByRole('checkbox', { name: /الى.*إلى/ }).check();
      if (width >= 1024) {
        await expect.poll(async () => {
          const toolbar = await page.locator('.app-topbar').boundingBox();
          return Math.round((await panel.boundingBox())!.y - toolbar!.y - toolbar!.height);
        }).toBeGreaterThanOrEqual(0);
      }
      await expect(script).toHaveValue(source);
      await edits.getByRole('button', { name: 'تطبيق التصحيحات المحددة' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('rundown-assistant.png') });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await edits.getByRole('button', { name: 'تطبيق التصحيحات المحددة' }).click();
      await expect(script).toHaveValue(source.replace('الى', 'إلى'));
      await expect(panel).not.toBeVisible();
      expect(generated).toBe(0);
      await editor.getByRole('button', { name: 'إعادة للتعديل', exact: true }).click();
      const prompt = page.getByRole('dialog', { name: 'إعادة القصة للتعديل' });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'إلغاء' }).click();
      await expect(script).toHaveValue(source.replace('الى', 'إلى'));
      const data = await (await page.request.get('/api/v1/data')).json();
      const saved = data.collections.bulletinStories.find((row: { id: string }) => row.id === 'bst-demo-2');
      expect(saved.d.script).toContain('انطلقت اليوم');
      expect(saved.d.status).toBe('READY');
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

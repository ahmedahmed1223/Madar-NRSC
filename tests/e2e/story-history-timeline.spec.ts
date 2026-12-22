import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const width of [390, 1280]) {
  test('bulletin story preserves timed layers and compares revisions at ' + width, async ({ browser }, testInfo) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: 844 }, serviceWorkers: 'block',
    });
    try {
      const title = 'توقيت قصة تجريبية ' + width + ' ' + Date.now();
      await page.goto('/bulletins');
      await page.getByRole('tab', { name: 'نشرات اليوم' }).click();
      await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
      const form = page.locator('#form-page-root');
      await form.getByRole('radio', { name: /نشرة فارغة/ }).click();
      await form.getByLabel('عنوان النشرة', { exact: true }).fill(title);
      await form.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click();
      await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
      await page.getByRole('menuitem', { name: /تقرير/ }).first().click();
      const editor = page.getByTestId('story-editor');
      const script = editor.locator('#story-script');
      const save = editor.getByRole('button', { name: 'حفظ', exact: true });
      await editor.locator('#story-slug').fill(title);
      await script.fill('النص القديم');
      await editor.getByRole('button', { name: 'اختيار من مكتبة الوسائط' }).click();
      const media = page.getByRole('dialog', { name: 'إرفاق من مكتبة الوسائط' });
      await media.locator('input[type=file]').setInputFiles({
        name: 'report.webm', mimeType: 'video/webm', buffer: await readFile('scripts/graphics-lab/fixture/video.webm'),
      });
      await media.getByRole('button', { name: 'اعتماد المرفقات' }).last().click();
      await editor.locator('#story-clip-seconds').fill('5');

      const montage = editor.getByRole('tab', { name: /المونتاج/ });
      const panel = editor.getByRole('region', { name: 'مونتاج المادة' });
      const clips = panel.getByRole('button', { name: /^تحديد المقطع لقطة القصة/ });
      await montage.click();
      await expect(script).toBeHidden();
      await panel.getByRole('combobox', { name: 'مصدر المقطع' }).selectOption('video:story-clip');
      const add = panel.getByRole('button', { name: 'إضافة إلى الشريط' });
      await add.click();
      await panel.getByLabel('المدة بالثواني', { exact: true }).fill('2');
      await panel.getByRole('combobox', { name: 'طبقة الإضافة' }).selectOption('1');
      await add.click();
      await expect(clips).toHaveCount(2);
      await expect(panel.getByLabel('طبقة المقطع')).toHaveValue('1');
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await panel.screenshot({ path: testInfo.outputPath('story-montage.png') });
      await editor.getByRole('tab', { name: 'تحرير القصة' }).click();
      await expect(script).toHaveValue('النص القديم');
      await montage.click();
      await expect(clips).toHaveCount(2);
      await save.click();
      await expect(editor).toBeHidden();

      const data = (await (await page.request.get('/api/v1/data')).json()).collections;
      const story = data.bulletinStories.find((row: { d: { slug: string } }) => row.d.slug === title).d;
      expect(story.mediaTimeline).toMatchObject([{ sourceId: 'story-clip', durationMs: 2000 }, { layer: 1 }]);
      const storyUrl = '/bulletins/' + story.bulletinId + '?story=' + story.id;
      await page.goto(storyUrl);
      await montage.click();
      await expect(clips).toHaveCount(2);
      for (const remaining of [1, 0]) {
        await clips.first().click();
        await panel.getByRole('button', { name: 'إزالة المقطع من الشريط' }).click();
        await expect(clips).toHaveCount(remaining);
      }
      await editor.getByRole('tab', { name: 'تحرير القصة' }).click();
      await script.fill('النص الجديد');
      await save.click();
      await expect(editor).toBeHidden();
      await page.goto(storyUrl);
      await montage.click();
      await expect(panel).toBeVisible();
      await expect(clips).toHaveCount(0);
      await editor.getByRole('tab', { name: 'تحرير القصة' }).click();
      await editor.getByRole('button', { name: 'سجل النسخ' }).click();
      const history = page.getByRole('dialog', { name: 'سجل نسخ قصة النشرة' });
      const timeline = history.getByRole('list', { name: 'التسلسل الزمني لنسخ القصة' });
      await expect(timeline.getByRole('button', { name: /النسخة الحالية/ })).toContainText('المونتاج');
      await timeline.getByRole('button').nth(1).click();
      await history.getByText('مقارنة النص بالنسخة الحالية').click();
      await expect(history.locator('del')).toContainText('القديم');
      await expect(history.locator('ins')).toContainText('الجديد');
      await history.screenshot({ path: testInfo.outputPath('story-history.png') });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

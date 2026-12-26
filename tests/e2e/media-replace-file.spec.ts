import { expect, test } from '@playwright/test';
import { mp3Fixture } from '../uploadFixtures';
import { openNav, signIn } from './helpers';

for (const manual of [false, true]) {
  test(`replacing a library upload ${manual ? 'keeps the editor title and allows detaching the file' : 'updates the generated title'} before saving`, async ({ browser }) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block', viewport: manual ? { width: 390, height: 844 } : { width: 1366, height: 768 },
    });
    try {
      await openNav(page, 'مكتبة الوسائط');
      await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
      const picker = page.locator('#media-file-input');
      const title = page.locator('#media-title-input');
      const url = page.locator('#media-url-input');
      const description = page.locator('#media-desc-textarea');
      const choose = async (name: string) => {
        await expect(picker).toBeEnabled();
        await picker.setInputFiles({ name, mimeType: 'audio/mpeg', buffer: mp3Fixture });
        await expect(page.getByRole('status').filter({ hasText: name })).toBeVisible();
        await expect(url).not.toBeEditable();
        await expect(url).toHaveValue(/\/api\/v1\/media\/files\//);
        await expect(url.locator('..').getByRole('button', { name: 'مسح' })).toHaveCount(0);
        return url.inputValue();
      };
      const first = await choose('حديث السوق.mp3');
      await expect(title).toHaveValue('حديث السوق');
      const expectedTitle = manual ? 'تسجيل خاص من الميناء' : 'أصوات الميناء';
      if (manual) await title.fill(expectedTitle);
      await description.fill('تسجيل للمراجعة');
      await expect(page.getByText('استبدال الملف', { exact: true })).toBeVisible();
      let selected = await choose('أصوات الميناء.mp3');
      expect(selected).not.toEqual(first);
      await expect(title).toHaveValue(expectedTitle);
      if (manual) {
        await expect(page.locator('#media-title-review')).toBeVisible();
        await page.getByRole('button', { name: 'إزالة الملف من النموذج' }).click();
        await expect(url).toBeEditable();
        await expect(url).toHaveValue('');
        await expect(title).toHaveValue(expectedTitle);
        await expect(description).toHaveValue('تسجيل للمراجعة');
        await expect(page.getByRole('status').filter({ hasText: 'أصوات الميناء.mp3' })).toHaveCount(0);
        await url.fill('https://example.invalid/audio.mp3');
        await url.locator('..').getByRole('button', { name: 'مسح' }).click();
        await expect(url).toHaveValue('');
        selected = await choose('أصوات الميناء.mp3');
        await expect(title).toHaveValue(expectedTitle);
        await page.getByRole('button', { name: 'استخدام اسم الملف' }).click();
        await expect(title).toHaveValue('أصوات الميناء');
        await title.fill(expectedTitle);
      }
      await expect(page.locator('#media-title-review')).toHaveCount(0);
      const sync = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/v1/data/sync')
        && request.postDataJSON().ops.some((op: { c: string }) => op.c === 'media'));
      await page.getByRole('button', { name: 'حفظ في مكتبة مدار' }).click();
      const ops = (await sync).postDataJSON().ops.filter((op: { c: string }) => op.c === 'media');
      expect(ops).toHaveLength(1);
      expect(ops[0].d).toMatchObject({
        title: expectedTitle, description: 'تسجيل للمراجعة', originalName: 'أصوات الميناء.mp3',
        fileName: 'أصوات الميناء.mp3', url: selected, fileUrl: selected,
      });
      await page.getByRole('button', { name: 'فتح المادة', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'معاينة المادة: ' + expectedTitle })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

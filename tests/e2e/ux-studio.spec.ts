import { visitScreen } from './ux-navigation';
import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

for (const theme of ['light', 'dark'] as const) {
  test('studio controls stay reachable on short phones in ' + theme, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 320, height: 610 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
        await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({
          json: { data: { enabled: false, allowedModels: [] } },
        }));
      },
    });
    try {
      await visitScreen(page, '/settings');
      await openSettingsSection(page, 'قوائم الإنتاج');
      const category = page.getByPlaceholder(/اسم تصنيف جديد/);
      await category.evaluate(el => el.closest('form')!.scrollIntoView({ block: 'center', inline: 'nearest' }));
      const main = page.locator('#app-main');
      await expect.poll(() => main.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath('st-01-' + theme + '.png'), animations: 'disabled' });
      await category.fill('تصنيف تجريبي');
      await expect(page.getByRole('button', { name: 'إضافة تصنيف', exact: true })).toBeEnabled();
      await category.clear();

      await page.locator('.aiw-launcher').click();
      const dock = page.locator('.aiw-dock');
      await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
      const draft = dock.getByLabel('اكتب رسالتك');
      await expect(draft).toBeFocused();
      await expect.poll(() => draft.evaluate(el => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el;
      })).toBe(true);
      await page.screenshot({ path: info.outputPath('st-02-' + theme + '.png'), animations: 'disabled' });
      await page.keyboard.type('draft');
      await expect(draft).toHaveValue('draft');
      await draft.clear();

      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  test('montage operator can choose a file or folder and reach private projects in ' + theme, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'media@akhbar.tv', {
      viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
        await page.route('**/api/v1/media-archive/**', route => route.fulfill({ json: { enabled: false } }));
      },
    });
    try {
      await visitScreen(page, '/media');
      const files = page.getByRole('button', { name: 'اختيار ملفات', exact: true });
      const folder = page.getByRole('button', { name: 'اختيار مجلد', exact: true });
      const hint = page.getByText(/اسحب ملفات أو مجلدات/);
      await expect(files).toBeVisible();
      await expect(folder).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath('st-03-' + theme + '.png'), animations: 'disabled' });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        const fileBox = (await files.boundingBox())!;
        const hintBox = (await hint.boundingBox())!;
        expect(fileBox.y).toEqual((await folder.boundingBox())!.y);
        expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(fileBox.y);
      }
      await visitScreen(page, '/media-projects');
      await page.getByRole('button', { name: 'مشروع خاص جديد' }).click();
      const editor = page.getByRole('form', { name: 'محرر الخط الزمني' });
      await editor.getByRole('textbox', { name: 'اسم المشروع الخاص' }).fill('مونتاج تجريبي');
      await editor.getByRole('button', { name: 'إلغاء إنشاء المشروع' }).click();
      await page.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
      await expect(editor).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

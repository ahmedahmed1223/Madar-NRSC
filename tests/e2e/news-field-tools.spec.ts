import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [width, height] of [[390, 844], [820, 1180], [1366, 768]]) {
  test('news field icons open their tool and apply only the reviewed headline at ' + width, async ({ browser }, info) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height }, serviceWorkers: 'block' });
    const calls: string[] = [];
    try {
      await page.route('**/api/v1/ai/copilot', route => {
        calls.push(route.request().method());
        return route.abort();
      });
      await page.goto('/news/new');
      if (width === 820) await page.evaluate(() => document.documentElement.classList.add('dark'));
      const main = page.locator('#news-headline-input');
      const ticker = page.locator('#news-short-title-input');
      const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
      const proposed = 'افتتاح مكتبة الحي';
      const text = proposed + '. استقبلت المكتبة الزوار اليوم.';
      await main.fill('خبر من المدينة');
      await ticker.fill('عنوان الشريط الأول');
      await body.fill(text);
      const panel = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
      const open = async (name: string, mode: string) => {
        const button = page.getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport();
        await button.click();
        await expect(panel.getByRole('button', { name: mode, exact: true, pressed: true })).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      };
      await main.scrollIntoViewIfNeeded();
      await expect(page.getByRole('button', { name: 'إعداد شارات الخبر' })).toBeVisible();
      await page.screenshot({ path: info.outputPath('news-fields.png') });
      await page.getByRole('button', { name: 'إعداد شارات الخبر' }).click();
      await expect(page.locator('#cg-headline-text')).toHaveValue('عنوان الشريط الأول');
      await page.keyboard.press('Escape');
      await expect(page.locator('#cg-headline-text')).toBeHidden();
      for (const [name, mode] of [['اقتراح مقدمة المذيع', 'مقدمة المذيع'], ['تدقيق نص الخبر بالمساعد', 'التدقيق الأسلوبي'], ['صياغة نص الخبر للتلفزيون', 'الصياغة التلفزيونية']]) {
        await open(name, mode);
        await panel.getByRole('button', { name: 'إغلاق', exact: true }).click();
        await expect(panel).toBeHidden();
      }
      for (const short of [false, true]) {
        await open(short ? 'اقتراح عنوان مختصر للشريط' : 'اقتراح عنوان الخبر', 'توليد العناوين والشارات');
        await panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
        await panel.getByRole('button', { name: 'توليد المقترحات' }).click();
        const use = panel.getByRole('button', { name: short ? 'استخدام العنوان المختصر' : 'استخدام العنوان', exact: true });
        await expect(use).toBeEnabled();
        await expect(ticker).toHaveValue('عنوان الشريط الأول');
        await expect(main).toHaveValue(short ? 'عنوان محرر يدويًا' : 'خبر من المدينة');
        await use.click();
        await expect(panel).toBeHidden();
        await expect(main).toHaveValue(short ? 'عنوان محرر يدويًا' : proposed);
        await expect(ticker).toHaveValue(short ? proposed : 'عنوان الشريط الأول');
        await expect(body).toContainText(text);
        if (!short) await main.fill('عنوان محرر يدويًا');
      }
      expect(calls).toEqual([]);
      await page.getByRole('button', { name: 'إلغاء إنشاء الخبر', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء الإنشاء', exact: true }).click();
      await expect(page).not.toHaveURL(/\/news\/new/);
    } finally { await close(); }
  });
}

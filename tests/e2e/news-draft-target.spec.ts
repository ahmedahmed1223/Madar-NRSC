import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('local backup cannot move Save draft out from under a laptop pointer', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 1280, height: 720 } });
  try {
    await page.clock.install();
    await page.goto('/news/new');
    const title = page.locator('#news-headline-input');
    const save = page.getByRole('button', { name: 'حفظ كمسودة', exact: true });
    await expect(title).toBeEditable();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1500));
    const headline = 'ثبات زر المسودة ' + Date.now();
    await title.fill(headline);
    const status = page.getByRole('status', { name: 'حالة حفظ الخبر' });
    await expect(status).toHaveText('تغييرات غير محفوظة');
    const box = await save.boundingBox();
    if (!box) throw new Error('Save draft is not visible');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.clock.fastForward(600);
    await expect(status).toContainText('نسخة احتياطية على هذا الجهاز');
    await expect(save).toBeEnabled();
    expect(await save.evaluate((button, point) => button.contains(document.elementFromPoint(point.x, point.y)), { x, y })).toBe(true);
    await page.clock.resume();
    await page.mouse.click(x, y);
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return data.collections.news.some((row: { d: { title: string } }) => row.d.title === headline);
    }).toBe(true);
  } finally { await close(); }
});

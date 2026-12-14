import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('ticker rotates five headlines per source, retains a place across an alert and respects personal visibility', async ({browser}, info) => {
  let incoming = false;
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.collections.news = [];
        data.collections.notifications = [];
        data.collections.wires = Array.from({ length: 9 }, (_, index) => {
          const id = 'wire-ticker-' + index;
          const date = new Date(Date.now() - 60000 * (index + 1)).toISOString();
          return { c: 'wires', id, v: 1, p: index, d: {
            id, sourceId: index < 6 ? 'src-a' : 'src-b', sourceName: index < 6 ? 'وكالة الساحل' : 'وكالة المدينة',
            title: 'تحديث ' + (index + 1) + ' حول استعدادات المدينة لافتتاح معرض الكتاب السنوي',
            summary: '', publishedAt: date, fetchedAt: date,
          } };
        });
        await route.fulfill({ response, json: data });
      });
      await page.route('**/api/v1/announcements', route => route.fulfill({ json: { rows: incoming ? [{
        id: 'demo-notice', title: 'موعد الاجتماع', authorId: 'other', isRecipient: true, body: 'للمراجعة',
        createdAt: new Date(Date.now() - 60000).toISOString(), priority: 'normal', requiresAcknowledgment: false,
      }] : [] } }));
    },
  });
  try {
    const strip = page.getByRole('region', { name: 'شريط المتابعة' });
    await expect(strip).toContainText('وكالة الساحل');
    const next = strip.getByRole('button', { name: 'العنوان التالي' });
    await strip.getByRole('button', { name: 'إيقاف الشريط مؤقتًا' }).click();
    for (let i = 2; i <= 5; i++) {
      await next.click();
      await expect(strip).toContainText('تحديث ' + i + ' ');
    }
    await next.click();
    await expect(strip).toContainText('تحديث 7 ');
    await expect(strip).toContainText('وكالة المدينة');
    await page.screenshot({ path: info.outputPath('ticker-desktop.png'), animations: 'disabled' });
    await page.setViewportSize({width: 360, height: 800});
    expect(await strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('ticker-mobile.png'), animations: 'disabled' });
    await strip.getByRole('button', { name: 'استئناف الشريط' }).click();
    await page.mouse.move(40, 520);
    incoming = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    // Mandatory announcement dialog retains focus until the announcement is withdrawn.
    await expect(page.locator('.follow-strip')).toContainText('موعد الاجتماع');
    incoming = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(strip).toContainText('تحديث 7 ');
    await strip.getByRole('button', { name: 'إعدادات شريط المتابعة' }).click();
    const dialog = page.getByRole('dialog', { name: 'إعدادات شريط المتابعة' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('.aiw-launcher')).toBeHidden();
    await page.screenshot({ path: info.outputPath('ticker-settings.png'), animations: 'disabled' });
    await dialog.getByLabel('إظهار شريط المتابعة').uncheck();
    await dialog.getByRole('button', { name: 'حفظ التفضيلات' }).click();
    await expect(strip).toHaveCount(0);
    await page.reload();
    await page.setViewportSize({width: 1366, height: 768});
    await page.getByRole('button', {name: /^الحساب /}).click();
    await expect(strip).toHaveCount(0);
    await page.getByRole('button', {name:'إعدادات شريط المتابعة'}).click();
    await dialog.getByRole('button', {name:'استعادة الافتراضي'}).click();
    await dialog.getByRole('button', {name:'حفظ التفضيلات'}).click();
    await expect(strip).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.goto('/'); await close(); }
});

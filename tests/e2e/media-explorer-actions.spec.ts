import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('registered media keeps a permission-scoped share link and explorer preferences', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' });
  const guest = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const id = 'explorer-share-pdf';
    const title = 'وثيقة اختبار المستكشف';
    const write = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'media', op: 'upsert', id, d: {
        id, title, fileName: 'explorer-fixture.pdf', mediaType: 'PDF', mimeType: 'application/pdf', url: '/explorer-fixture.pdf', tags: [],
      } }] },
    });
    expect((await write.json()).results[0]).toMatchObject({ ok: true });
    await page.goto('/media');
    const library = page.getByRole('region', { name: 'مواد مكتبة الوسائط' });
    const copy = library.getByRole('button', { name: `نسخ الرابط · ${title}`, exact: true });
    await expect(copy).toBeVisible();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async (value: string) => { document.body.dataset.copied = value; } },
    }));
    await copy.click();
    const link = new URL(`/media/${id}`, page.url()).href;
    await expect.poll(() => page.locator('body').getAttribute('data-copied')).toBe(link);
    await expect(copy).toHaveAttribute('title', 'تم نسخ الرابط');
    const modes = page.getByRole('group', { name: 'طريقة عرض المواد' });
    await modes.getByRole('button', { name: 'جدول التفاصيل' }).click();
    await expect(library).toHaveAttribute('data-media-view', 'details');
    await page.reload();
    await expect(library).toHaveAttribute('data-media-view', 'details');
    await modes.getByRole('button', { name: 'معرض المعاينة' }).click();
    await expect(library).toHaveAttribute('data-media-view', 'gallery');
    await library.getByRole('button', { name: `معاينة سريعة · ${title}`, exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'المعاينة السريعة' })).toContainText(title);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(copy).toBeVisible();
    await page.goto(link);
    await expect(page.getByRole('dialog', { name: `معاينة المادة: ${title}` })).toBeVisible();
    const publicPage = await guest.newPage();
    await publicPage.goto(link);
    await expect(publicPage.locator('#login-email')).toBeVisible();
    await expect(publicPage.getByRole('dialog', { name: `معاينة المادة: ${title}` })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await guest.close();
    await close();
  }
});
test('mobile long press selects a material without opening its quick preview', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const id = 'explorer-touch-pdf';
    const title = 'وثيقة تحديد باللمس';
    const write = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'media', op: 'upsert', id, d: {
        id, title, fileName: 'touch-fixture.pdf', mediaType: 'PDF', mimeType: 'application/pdf', url: '/touch-fixture.pdf', tags: [],
      } }] },
    });
    expect((await write.json()).results[0]).toMatchObject({ ok: true });
    await page.goto('/media');
    const tile = page.getByRole('button', { name: `معاينة سريعة · ${title}`, exact: true });
    await expect(tile).toBeVisible();
    const touch = { pointerType: 'touch', pointerId: 2, isPrimary: true, clientX: 100, clientY: 100, bubbles: true };
    await tile.dispatchEvent('pointerdown', touch);
    await tile.dispatchEvent('pointermove', { ...touch, clientY: 145 });
    await expect(page.getByRole('checkbox', { name: `تحديد ${title}`, exact: true })).toHaveCount(0);
    await tile.dispatchEvent('pointerup', touch);
    await tile.dispatchEvent('pointerdown', touch);
    const selected = page.getByRole('checkbox', { name: `تحديد ${title}`, exact: true });
    await expect(selected).toBeChecked();
    await tile.dispatchEvent('pointerup', touch);
    await tile.dispatchEvent('click');
    await expect(page.getByRole('complementary', { name: 'المعاينة السريعة' })).toHaveCount(0);
    await expect(selected).toBeChecked();
    await expect(page.getByRole('button', { name: 'نسخ روابط المحدد' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

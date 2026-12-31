import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { mp3Fixture } from '../uploadFixtures';

test('media preview keeps storage lookups single-flight and resumes without closing its player', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.goto('/media');
    await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
    await page.locator('#media-file-input').setInputFiles({ name: 'qa-poll.mp3', mimeType: 'audio/mpeg', buffer: mp3Fixture });
    await page.getByLabel('عنوان المادة أو الملف').fill('اختبار تحديث مكان التخزين');
    await page.getByRole('button', { name: 'حفظ في مكتبة مدار' }).click();
    const open = page.getByRole('button', { name: 'معاينة المادة: اختبار تحديث مكان التخزين' });
    await expect(open).toBeVisible();
    await page.clock.install();
    let requests = 0;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/storage/locations/*', async route => {
      const ordinal = ++requests;
      if (ordinal === 1) await hold;
      await route.fulfill({ json: { data: { local: true, copies: [] } } }).catch(() => {});
    });
    try {
      await open.click();
      const preview = page.getByRole('dialog', { name: 'معاينة المادة: اختبار تحديث مكان التخزين' });
      await expect(preview).toBeVisible();
      const player = await preview.locator('audio').elementHandle();
      await expect.poll(() => requests).toBe(1);
      await page.clock.fastForward(16_000);
      // Browser network dispatch occurs on a different task than the virtual timer.
      // Leave a short observation window to catch a second outstanding request.
      await page.waitForTimeout(500);
      expect(requests).toBe(1);
      release();
      await expect(preview.getByText('خادم مدار · نسخة متاحة', { exact: true })).toBeVisible();
      await page.clock.fastForward(16_000);
      await expect.poll(() => requests).toBe(2);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.clock.fastForward(16_000);
      await page.waitForTimeout(500);
      expect(requests).toBe(2);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect.poll(() => requests).toBe(3);
      await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }));
      await page.clock.fastForward(16_000);
      await page.waitForTimeout(500);
      expect(requests).toBe(3);
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
        window.dispatchEvent(new Event('online'));
      });
      await expect.poll(() => requests).toBe(4);
      expect(await preview.locator('audio').evaluate((node, old) => node.isSameNode(old), player)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await page.clock.fastForward(16_000);
      await page.waitForTimeout(500);
      expect(requests).toBe(4);
    } finally { release(); }
  } finally { await close(); }
});

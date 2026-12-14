import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [width, height] of [[1440, 844], [390, 844], [640, 320]]) {
  test(`shared modal keeps focus and fits a ${width}px viewport`, async ({ browser }) => {
    const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
      viewport: { width, height },
    });
    await page.locator('main').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('?');
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading') });
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    await expect(dialog.getByRole('searchbox')).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
    if (width === 390) {
      // Reproduce the trailing device settings while the offline workspace is loading.
      const summary = dialog.getByText('إعدادات الجهاز التجريبية', { exact: true });
      await dialog.evaluate(el => {
        const settings = document.createElement('details');
        const toggle = document.createElement('summary');
        toggle.textContent = 'إعدادات الجهاز التجريبية';
        settings.append(toggle, document.createElement('input'));
        el.append(settings);
        el.tabIndex = -1;
        el.focus();
      });
      await page.keyboard.press('Shift+Tab');
      await expect(summary).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await expect(dialog.locator('details[open] > input')).toBeFocused();
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
    expect(errors).toEqual([]);
    await page.keyboard.press('?');
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: `test-results/modal-${width}.png` });
    await close();
  });
}

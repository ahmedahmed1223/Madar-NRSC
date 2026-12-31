import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('default news filters do not measure table columns before a user resizes one', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.addInitScript(() => {
        localStorage.setItem('nrcs-ui-style', 'midone');
        const original = Element.prototype.getBoundingClientRect;
        const counter = window as Window & { __newsHeaderReads?: number };
        counter.__newsHeaderReads = 0;
        Element.prototype.getBoundingClientRect = function () {
          if (this.tagName === 'TH' && this.closest('[data-news-list]')) counter.__newsHeaderReads!++;
          return original.call(this);
        };
      });
    },
  });
  try {
    await openNav(page, 'الأخبار');
    const table = page.locator('[data-news-list]');
    await expect(table).toBeVisible();
    await expect(table).not.toHaveAttribute('data-custom-widths', 'true');
    const search = page.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true });
    await page.evaluate(() => { (window as Window & { __newsHeaderReads?: number }).__newsHeaderReads = 0; });
    await search.fill('madar-qa-no-match-87541');
    await expect(page.getByText('لا نتائج لـ«madar-qa-no-match-87541»', { exact: false }).first()).toBeVisible();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await page.evaluate(() => (window as Window & { __newsHeaderReads?: number }).__newsHeaderReads)).toBe(0);
    await search.fill('');
    await expect(table.locator('tbody tr[data-news-id]').first()).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    const grip = table.getByRole('separator', { name: 'عرض عمود عنوان الخبر والموضوع' });
    const drag = async () => {
      await grip.scrollIntoViewIfNeeded();
      const box = await grip.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width / 2 - 40, box!.y + box!.height / 2, { steps: 5 });
      await expect(table).toHaveAttribute('data-custom-widths', 'true');
    };
    await drag();
    // Losing capture restores the default size, not a stale first preview.
    await grip.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    await page.mouse.up();
    await expect(table).not.toHaveAttribute('data-custom-widths', 'true');
    await drag();
    await page.mouse.up();
    await expect(table).toHaveAttribute('data-custom-widths', 'true');
    const saved = await grip.getAttribute('aria-valuenow');
    await page.reload();
    await expect(table).toHaveAttribute('data-custom-widths', 'true');
    await expect(grip).toHaveAttribute('aria-valuenow', saved!);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(table).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await grip.press('Home');
    await expect(table).not.toHaveAttribute('data-custom-widths', 'true');
    await grip.press('ArrowLeft');
    await expect(table).toHaveAttribute('data-custom-widths', 'true');
    await grip.press('Home');
    await expect(table).not.toHaveAttribute('data-custom-widths', 'true');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

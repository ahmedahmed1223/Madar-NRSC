import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-006: full conversation search does not cover unread filters or wrap into a square button', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/messages');
    const nav = page.getByRole('navigation', { name: 'المحادثات', exact: true });
    const search = nav.getByRole('button', { name: 'بحث في كل المحادثات', exact: true });
    const unread = nav.getByRole('button', { name: /^غير مقروءة/ });
    for (const width of [1440, 390, 320, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(search).toBeVisible();
      await expect(unread).toBeVisible();
      const [button, filter] = await Promise.all([search.boundingBox(), unread.boundingBox()]);
      expect(button!.width).toBeGreaterThan(85);
      expect(button!.y + button!.height).toBeLessThanOrEqual(filter!.y);
      const input = nav.getByRole('searchbox', { name: 'بحث في المحادثات', exact: true });
      const field = (await input.boundingBox())!;
      expect(field.y + field.height).toBeLessThanOrEqual(button!.y);
      expect(field.width).toBeGreaterThanOrEqual((await nav.boundingBox())!.width - 24);
      expect(await search.evaluate(node => {
        const text = Array.from(node.childNodes).find(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
        if (!text) return 0;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length;
      })).toBe(1);
      await unread.click();
      await expect(unread).toHaveAttribute('aria-pressed', 'true');
      await search.click();
      const dialog = page.getByRole('dialog', { name: 'بحث في كل المحادثات' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'إغلاق', exact: true }).click();
    }
  } finally {
    await close();
  }
});

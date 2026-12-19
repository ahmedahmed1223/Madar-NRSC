import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-006: full conversation search does not cover unread filters or wrap into a square button', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/messages');
    const nav = page.getByRole('navigation', { name: 'المحادثات', exact: true });
    const search = nav.getByRole('button', { name: 'بحث في كل المحادثات', exact: true });
    const unread = nav.getByRole('button', { name: /^غير مقروءة/ });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(search).toBeVisible();
      await expect(unread).toBeVisible();
      const [button, filter] = await Promise.all([search.boundingBox(), unread.boundingBox()]);
      expect(button!.width).toBeGreaterThan(85);
      expect(button!.y + button!.height).toBeLessThanOrEqual(filter!.y);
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

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('intercom returns focus to its opener even when pointer activation did not focus it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    const trigger = page.getByRole('button', { name: /^المحادثة الداخلية/ });
    const drawer = page.getByRole('dialog', { name: 'المحادثة الداخلية بين الأقسام' });
    // Some pointer interactions open buttons without moving focus first.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await trigger.evaluate(button => button.addEventListener('mousedown', event => event.preventDefault(), { once: true }));
    await trigger.click();
    await expect(drawer).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(drawer).toBeFocused();
    await drawer.getByRole('button', { name: 'إغلاق المحادثة' }).click();
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await close();
  }
});

test('notifications and route navigation retain focus ownership when the intercom closes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    const trigger = page.getByRole('button', { name: /^المحادثة الداخلية/ });
    const drawer = page.getByRole('dialog', { name: 'المحادثة الداخلية بين الأقسام' });
    const bell = page.getByRole('button', { name: /^الإشعارات/ });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(drawer).toBeFocused();
    await bell.focus();
    await page.keyboard.press('Enter');
    await expect(drawer).toHaveCount(0);
    await expect(bell).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).not.toBeFocused();
    await expect.poll(() => page.evaluate(() => {
      const focused = document.activeElement;
      return focused?.getAttribute('aria-controls') === 'notification-inbox' ||
        !!focused?.closest('#notification-inbox');
    })).toBe(true);
    await page.keyboard.press('Escape');

    await trigger.click();
    await drawer.getByRole('button', { name: /الرسائل الخاصة/ }).click();
    await expect(page).toHaveURL(/\/messages(?:\/|$)/);
    await expect(drawer).toHaveCount(0);
    await expect(trigger).not.toBeFocused();
  } finally {
    await close();
  }
});

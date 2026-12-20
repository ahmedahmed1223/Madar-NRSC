import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`MDR-002: the first-run tour offer does not intercept the intercom at ${viewport.width}px`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport,
      beforeNavigate: async page => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'webdriver', { get: () => false });
        });
      },
    });
    try {
      await page.goto('/');
      const offer = page.getByRole('region', { name: 'جولة سريعة على «مدار»؟' });
      await expect(offer).toBeVisible();
      // An optional offer belongs to the workspace flow, never a blocking overlay.
      await expect(offer).not.toHaveCSS('position', 'fixed');
      await page.getByRole('button', { name: /محادثة الأقسام|المحادثة الداخلية/ }).first().click();
      const drawer = page.getByRole('dialog', { name: 'المحادثة الداخلية بين الأقسام' });
      await expect(drawer).toBeVisible();
      await drawer.getByRole('textbox', { name: 'نص الرسالة' }).click({ trial: true });
      await drawer.getByRole('button', { name: 'إغلاق المحادثة' }).click();
      await expect(offer).toBeVisible();
      await offer.getByRole('button', { name: 'ابدأ الجولة' }).click();
      await expect(page.getByRole('dialog', { name: 'أهلاً في «مدار»' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(offer).toBeHidden();
    } finally {
      await close();
    }
  });
}

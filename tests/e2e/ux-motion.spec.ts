import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const style of ['modern', 'classic']) {
  test(`${style} dialog and drawer respect motion preferences and restore focus`, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv');
    try {
      if (style === 'classic') {
        await page.getByRole('button', { name: /^المظهر:/ }).click();
        await page.getByRole('menuitemradio', { name: 'الكلاسيكية' }).click();
        await page.keyboard.press('Escape');
      }
      await expect(page.locator('html')).toHaveAttribute('data-ui-style', style);
      for (const reducedMotion of ['no-preference', 'reduce'] as const) {
        const reduced = reducedMotion === 'reduce';
        await page.emulateMedia({ reducedMotion });
        await page.setViewportSize({ width: 1366, height: 768 });
        const item = page.locator('#workspace-navigation:not([inert]) .nav-item:not([aria-current])').first();
        await item.focus();
        await expect(item).toBeFocused();
        await page.keyboard.press('?');
        const modal = page.locator('.workspace-dialog');
        await expect(modal).toHaveCSS('animation-name', reduced ? 'none' : 'madar-reveal-dialog');
        await expect(modal.getByRole('searchbox')).toBeFocused();
        if (!reduced && style === 'modern') await page.screenshot({ path: info.outputPath('shortcuts.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
        await expect(item).toBeFocused();
        if (!reduced && style === 'modern') await page.screenshot({ path: info.outputPath('focus-returned.png'), animations: 'disabled' });

        await page.setViewportSize({ width: 390, height: 844 });
        const opener = page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true });
        await opener.press('Enter');
        const drawer = page.getByRole('dialog', { name: 'القائمة الرئيسية' });
        await expect(drawer).toHaveCSS('animation-name', reduced ? 'none' : 'madar-open-drawer');
        await expect(drawer.getByRole('button', { name: 'إغلاق القائمة', exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(drawer).toHaveCount(0);
        await expect(opener).toBeFocused();
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

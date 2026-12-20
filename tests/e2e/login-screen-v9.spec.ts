import { expect, test } from '@playwright/test';

test('sign-in and recovery fit in the first viewport on mobile and laptops', async ({ page }) => {
  for (const [width, height] of [[390,844],[1440,900]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.locator('#login-password')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const field of [
      page.locator('.login-page img').first(), page.locator('#login-email'), page.locator('#login-password'),
      page.getByRole('button', { name: 'تسجيل الدخول', exact: true }),
      page.getByText('هل نسيت كلمة المرور؟', { exact: true }),
    ]) {
      await expect(field).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

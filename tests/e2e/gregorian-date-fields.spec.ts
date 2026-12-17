import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('Arabic screens render native date fields with explicit Gregorian locale and preserve ISO input', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'سجل التدقيق');
    const date = page.locator('#audit-from-day');
    await expect(date).toHaveAttribute('lang', 'en-GB');
    await expect(date).toHaveCSS('direction', 'ltr');
    await date.fill('2026-12-17');
    await expect(date).toHaveValue('2026-12-17');

    await openNav(page, 'المصادر');
    await page.getByRole('button', { name: 'رصد يدوي', exact: true }).click();
    const dateTime = page.getByRole('form', { name: 'رصد يدوي' }).locator('input[type="datetime-local"]');
    await expect(dateTime).toHaveAttribute('lang', 'en-GB');
    await dateTime.fill('2026-10-14T13:37');
    await expect(dateTime).toHaveValue('2026-10-14T13:37');
    expect(await page.locator('html').getAttribute('lang')).toBe('ar');
  } finally { await close(); }
});

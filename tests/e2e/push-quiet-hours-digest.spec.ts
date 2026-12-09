import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('quiet hours digest is an opt-in preference saved on the server and restored on reload', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/alerts');
    const quiet = page.getByRole('region', { name: 'ساعات الهدوء' });
    const mode = quiet.getByRole('combobox', { name: 'تنبيهات الجهاز خلال ساعات الهدوء' });
    await expect(mode).toHaveValue('skip');
    await expect(mode).toBeDisabled();
    await quiet.getByLabel('بداية ساعات الهدوء').fill('22:00');
    await quiet.getByLabel('نهاية ساعات الهدوء').fill('22:00');
    await expect(mode).toBeDisabled();
    await quiet.getByLabel('نهاية ساعات الهدوء').fill('06:00');
    await expect(mode).toBeEnabled();
    await mode.selectOption('digest');
    await page.getByRole('button', { name: 'حفظ الإعدادات' }).click();
    await expect(page.getByText('حُفظت إعدادات تنبيهاتك')).toBeVisible();
    await page.reload();
    await expect(mode).toHaveValue('digest');
    await mode.selectOption('skip');
    await page.getByRole('button', { name: 'حفظ الإعدادات' }).click();
    await expect(page.getByText('حُفظت إعدادات تنبيهاتك')).toBeVisible();
    await page.reload();
    await expect(mode).toHaveValue('skip');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the mobile offline reminder respects postpone, hide and the guide', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const reminder = page.getByRole('region', { name: 'ثبّت مدار للعمل من الجوال' });
    await expect(reminder).toBeVisible();
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const key = 'madar.pwa-offline-intro.' + user.id;
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), key)).toBe('seen');

    await reminder.getByRole('button', { name: 'ذكّرني بعد أسبوع' }).click();
    await expect(reminder).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: /^(صباح الخير|مساء الخير)،/ })).toBeVisible();
    await expect(reminder).toHaveCount(0);

    await page.evaluate(key => localStorage.setItem(key, String(Date.now() - 1000)), key);
    await page.reload();
    await expect(reminder).toBeVisible();
    await reminder.getByRole('button', { name: 'عدم العرض مجددًا' }).click();
    await page.reload();
    await expect(page.getByRole('heading', { name: /^(صباح الخير|مساء الخير)،/ })).toBeVisible();
    await expect(reminder).toHaveCount(0);
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('hidden');

    await page.evaluate(key => localStorage.removeItem(key), key);
    await page.reload();
    await reminder.getByRole('link', { name: 'شرح التثبيت والعمل دون اتصال' }).click();
    await expect(page).toHaveURL(/\/guide\/howto-offline$/);
    await expect(page.getByRole('heading', { name: 'استعمال «مدار» دون اتصال' })).toBeVisible();
  } finally {
    await page.context().close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a producer can open Guests from Programs and cannot save an invalid email', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv');
  try {
    const navigation = page.locator('aside nav');
    const programs = navigation.getByRole('button', { name: /^البرامج، (طي|توسيع) المجموعة/ })
      .and(navigation.locator('button[aria-expanded]'));
    if (await programs.getAttribute('aria-expanded') === 'false') await programs.click();
    await navigation.getByRole('button', { name: 'الضيوف', exact: true }).click();
    await expect(page).toHaveURL(/\/guests$/);
    await expect(page.getByRole('heading', { name: 'الضيوف', exact: true })).toBeVisible();

    const name = 'ضيف التحقق من البريد غير الصالح';
    const guestWrites: string[] = [];
    page.on('request', request => {
      if (!request.url().endsWith('/api/v1/data/sync') || request.method() !== 'POST') return;
      for (const operation of request.postDataJSON()?.ops || []) {
        if (operation.c === 'guests') guestWrites.push(operation.id);
      }
    });
    await page.getByRole('button', { name: 'إضافة ضيف جديد', exact: true }).click();
    await page.locator('#guest-fullname-input').fill(name);
    const email = page.getByRole('textbox', { name: 'البريد الإلكتروني', exact: true });
    await email.fill('not-an-email');
    await page.getByRole('button', { name: 'حفظ في الأرشيف', exact: true }).click();

    await expect(email).toBeFocused();
    await expect(email).toHaveValue('not-an-email');
    expect(await email.evaluate(field => (field as HTMLInputElement).validity.typeMismatch)).toBe(true);
    expect(guestWrites).toEqual([]);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.guests.some((row: { d: { fullName: string } }) => row.d.fullName === name)).toBe(false);
  } finally {
    await close();
  }
});

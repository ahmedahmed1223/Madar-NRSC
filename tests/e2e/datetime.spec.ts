import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('the sign-in screen shows the station clock and date', async ({ page }) => {
  await page.goto('/');
  const clock = page.getByRole('timer').first();
  await expect(clock).toBeVisible();
  await expect(clock).toContainText(/\d{2}:\d{2}/);
  await expect(clock).toContainText(/20\d\d/);
});

test('date and time are set once for the whole station and apply to everyone', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  await openNav(admin.page, 'الإعدادات');
  await admin.page.getByRole('navigation', { name: 'أقسام الإعدادات' }).getByRole('button', { name: /التاريخ والوقت/ }).click();
  await admin.page.getByRole('radio', { name: /توقيت المحطة الموحد/ }).click();
  await admin.page.getByRole('radio', { name: /12 ساعة/ }).click();
  await admin.page.getByRole('button', { name: 'حفظ للجميع' }).click();
  await expect(admin.page.getByText('حُفظت إعدادات التاريخ والوقت').first()).toBeVisible();
  const adminToolbar = admin.page.getByRole('banner');
  await expect(adminToolbar.getByText('بتوقيت المحطة', { exact: true })).toBeVisible();

  // Another colleague, another browser: the same conventions without doing anything.
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const editorToolbar = editor.page.getByRole('banner');
  await expect(editorToolbar.getByText('بتوقيت المحطة', { exact: true })).toBeVisible();
  await expect(editorToolbar.getByTitle('الساعة بتوقيت المحطة').getByText(/\d{2}:\d{2}(?::\d{2})?\s*[صم]/)).toBeVisible();

  // Back to the defaults so other tests see device time and a 24-hour clock.
  await admin.page.getByRole('button', { name: /الافتراضي/ }).click();
  await admin.page.getByRole('button', { name: 'حفظ للجميع' }).click();
  await expect(adminToolbar.getByText('بتوقيت المحطة', { exact: true })).toHaveCount(0);
  expect([...admin.errors, ...editor.errors]).toEqual([]);
  await admin.close();
  await editor.close();
});

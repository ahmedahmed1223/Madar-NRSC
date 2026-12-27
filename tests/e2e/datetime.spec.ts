import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('the sign-in screen shows the station clock and date', async ({ page }) => {
  await page.goto('/');
  const clock = page.getByRole('timer').first();
  await expect(clock).toBeVisible();
  await expect(clock).toContainText(/\d{2}:\d{2}/);
  await expect(clock).toContainText(/20\d\d/);
});

test('Gregorian by default, system or Umm al-Qura for display only, with unchanged calendar day', async ({ browser }) => {
  test.setTimeout(110_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { locale: 'en-US', serviceWorkers: 'block' });
  const { page } = admin;
  const section = async () => {
    await openNav(page, 'الإعدادات');
    await page.getByRole('navigation', { name: 'أقسام الإعدادات' }).getByRole('button', { name: /التاريخ والوقت/ }).click();
  };
  const calendar = page.getByRole('radiogroup', { name: 'تقويم العرض' });
  const choose = async (label: RegExp) => {
    await calendar.getByRole('radio', {name:label}).click();
    await page.getByRole('button', {name:'حفظ للجميع'}).click();
    await expect(page.getByText('حُفظت إعدادات التاريخ والوقت').first()).toBeVisible();
    await page.goto('/');
    await section();
    await expect(calendar.getByRole('radio', {name:label})).toBeChecked();
  };
  try {
    await section();
    await expect(calendar.getByRole('radio', { name: /ميلادي/ })).toBeChecked();
    await choose(/هجري/);
    const editor = await signIn(browser, 'editor@akhbar.tv', {
      timezoneId: 'Pacific/Honolulu', locale:'en-US', serviceWorkers:'block',
    });
    try {
      const input = editor.page.getByLabel('اليوم', { exact: true });
      const readback = input.locator('..').locator('bdi');
      for (const [width, height] of [[1366,768],[768,1024],[390,844],[320,720]]) {
        await editor.page.setViewportSize({width,height});
        await editor.page.goto('/bookings');
        await input.fill('2026-12-19');
        await input.blur();
        await expect(input).toHaveValue('2026-12-19');
        await expect(readback).toHaveAttribute('data-calendar-label', /1448/);
        await expect(readback).toBeVisible();
      }
      await choose(/حسب/);
      await editor.page.reload();
      await input.fill('2026-12-19');
      await input.blur();
      await expect(readback).toHaveAttribute('data-calendar-label','19/12/2026');
      await expect(input).toHaveValue('2026-12-19');
    } finally { await editor.close(); }
  } finally {
    try {
      const gregorian = calendar.getByRole('radio', { name: /ميلادي/ });
      if (await gregorian.isVisible() && !await gregorian.isChecked()) await choose(/ميلادي/);
    } finally { await admin.close(); }
  }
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

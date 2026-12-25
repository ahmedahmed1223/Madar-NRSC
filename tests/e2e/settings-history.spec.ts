import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

for (const useNativePosition of [true, false]) test('settings sections have stable routes and browser history protects unsaved edits · ' + (useNativePosition ? 'native position' : 'SPA index fallback'), async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async p => {
      if (!useNativePosition) await p.addInitScript(() => Object.defineProperty(window, 'navigation', { configurable: true, value: undefined }));
    },
  });
  try {
    await page.goto('/settings/system');
    await expect(page.getByRole('button', { name: 'حالة النظام', exact: true })).toHaveAttribute('aria-current', 'page');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await expect(page).toHaveURL(/\/settings\/preferences$/);
    await openSettingsSection(page, 'المؤسسة والفريق');
    await expect(page).toHaveURL(/\/settings\/station$/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'المؤسسة والفريق', exact: true })).toHaveAttribute('aria-current', 'page');
    const field = page.getByLabel('اسم القناة / المؤسسة الإعلامية', { exact: true });
    const original = await field.inputValue();
    await field.fill(original + ' اختبار');
    await page.goBack();
    const prompt = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'البقاء في القسم' }).click();
    await expect(page).toHaveURL(/\/settings\/station$/);
    await expect(field).toHaveValue(original + ' اختبار');
    // Cancelling must not overwrite the earlier entry; a second Back can
    // still reach exactly that tab, and Forward returns to the original tab.
    await page.goBack();
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(page).toHaveURL(/\/settings\/preferences$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/settings\/station$/);
    await expect(field).toHaveValue(original);
    await field.fill(original + ' اختبار ثانٍ');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(page).toHaveURL(/\/settings\/preferences$/);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('ticker source shortcut cannot bypass a dirty settings root when navigation is cancelled', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/settings/station');
    await expect(page.locator('#station-name-input')).toBeVisible();
    await page.goto('/settings');
    const field = page.locator('#station-name-input');
    await expect(field).toBeVisible();
    const original = await field.inputValue();
    await field.fill(original + ' مسودة');
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'إعدادات شريط المتابعة', exact: true }).click();
    await page.getByRole('button', { name: 'إدارة المصادر', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'البقاء في القسم' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(field).toHaveValue(original + ' مسودة');
    await field.fill(original);
  } finally { await close(); }
});

test('upgraded legacy history entries remain reachable after cancelling navigation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/settings/monitor');
    await page.getByRole('region', { name: 'مراقبة النظام' }).waitFor();
    // An entry written by 9.5 lacks the new SPA index.
    await page.evaluate(() => history.replaceState({ nrcsRoute: '/settings/monitor' }, '', '/settings/monitor'));
    await openSettingsSection(page, 'المؤسسة والفريق');
    await expect(page).toHaveURL(/\/settings\/station$/);
    const field = page.locator('#station-name-input');
    const original = await field.inputValue();
    await field.fill(original + ' مسودة الترقية');
    await page.goBack();
    const dialog = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'البقاء في القسم' }).click();
    await expect(page).toHaveURL(/\/settings\/station$/);
    await expect(field).toHaveValue(original + ' مسودة الترقية');
    await page.goBack();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(page).toHaveURL(/\/settings\/monitor$/);
    await expect(page.getByRole('region', { name: 'مراقبة النظام' })).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/settings\/station$/);
    await expect(field).toHaveValue(original);
  } finally { await close(); }
});

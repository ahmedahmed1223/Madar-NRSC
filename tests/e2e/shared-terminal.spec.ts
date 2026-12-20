import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

test('shared terminal keeps reporter drafts in the tab, cancels unsafe logout and leaves private copies alone', async ({ page }) => {
  await page.goto('/');
  const remember = page.getByRole('checkbox', { name: 'تذكّرني على هذا الجهاز' });
  await remember.check();
  await page.getByRole('checkbox', { name: /جهاز مشترك/ }).check();
  const strict = page.getByRole('checkbox', { name: 'جلسة متصلة فقط', exact: true });
  await strict.check();
  await expect(remember).toBeDisabled();
  await expect(remember).not.toBeChecked();
  const signIn = async () => {
    await page.locator('#login-email').fill('reporter@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    const request = page.waitForRequest(req => req.url().endsWith('/api/v1/auth/login'));
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
    expect((await request).postDataJSON().rememberMe).toBe(false);
    await enterWorkspace(page);
  };
  await page.evaluate(() => localStorage.setItem('madar:personal-note-draft:other', 'preserve-other'));
  await signIn();
  await expect(page.getByRole('button', { name: 'مساحة العمل دون اتصال' })).toHaveCount(0);
  await page.goto('/news/new?breaking=1');
  const form = page.getByRole('form', { name: 'خبر عاجل', exact: true });
  const title = form.getByLabel('العنوان', { exact: true });
  const unique = 'عنوان ميداني مؤقت ' + Date.now();
  await title.fill(unique);
  await form.getByLabel('سطر واحد', { exact: true }).fill('تجربة الاتصال فقط');
  await expect(form.getByText(/مسودة مؤقتة في هذه الصفحة/)).toBeVisible();
  expect(await page.evaluate(text => [localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(value => String(value).includes(text))), unique)).toBe(false);
  const requestLogout = async () => {
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
    await expect(page.getByText('مسودات مؤقتة في هذه الصفحة', { exact: true })).toBeVisible();
  };
  await requestLogout();
  await page.getByRole('button', { name: 'البقاء', exact: true }).click();
  await expect(title).toHaveValue(unique);
  await requestLogout();
  await page.getByRole('button', { name: 'تجاهل المسودات والخروج', exact: true }).click();
  await expect(strict).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('madar:personal-note-draft:other'))).toBe('preserve-other');
  await signIn();
  await expect(title).toHaveValue('');
});

import { test, expect } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

test('the browser can fill a login email before the form finishes rendering account options', async ({ page }) => {
  await page.goto('/');
  const email = page.locator('#login-email');
  await expect(email).toBeVisible();
  await expect(page.getByText('هذا الجهاز غير مجهّز. اتصل بالخادم لتسجيل الدخول أولًا.')).toBeVisible();
  // Some autofill implementations populate the DOM before they dispatch
  // input/change. Switching remember-me must not wipe the visible address.
  await email.evaluate((element: HTMLInputElement) => { element.value = 'editor@akhbar.tv'; });
  const remember = page.getByRole('checkbox', { name: /تذكّرني/ });
  await remember.check();
  await expect(remember).toBeChecked();
  await expect(email).toHaveValue('editor@akhbar.tv');
  await remember.uncheck();
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.locator('button[type=submit]').click();
  await enterWorkspace(page);
});

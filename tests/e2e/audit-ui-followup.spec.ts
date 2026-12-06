import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('mobile navigation opens the work log and notes stay available on mobile and desktop', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    const nav = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    const shortcut = nav.getByRole('button', { name: 'سجل العمل', exact: true });
    await expect(nav.getByRole('button', { name: 'ملاحظاتي', exact: true })).toHaveCount(0);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(shortcut).toBeVisible({ timeout: 3000 });
      const bounds = (await shortcut.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
      expect(await page.locator('#app-main').evaluate(main => main.closest('.app-scroll')!.getBoundingClientRect().bottom)).toBeLessThanOrEqual(bounds.y);
    }
    await shortcut.press('Enter');
    await expect(page).toHaveURL(/\/work-log$/);
    await expect(shortcut).toHaveAttribute('aria-current', 'page');
    const mobileNotes = page.getByRole('complementary', { name: 'ملصقاتي' }).getByRole('button', { name: /^ملاحظاتي/ });
    await mobileNotes.press('Enter');
    await expect(page.getByRole('region', { name: 'الملاحظات المثبتة' })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(mobileNotes).toBeFocused();
    await expect(mobileNotes).toHaveAttribute('aria-expanded', 'false');
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') await page.screenshot({ path: testInfo.outputPath('work-log-mobile.png') });
    await openNav(page, 'ملاحظاتي');
    await expect(page).toHaveURL(/\/personal-notes$/);
    await page.goto('/tasks');
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktopShortcut = page.getByRole('banner').getByRole('complementary', { name: 'ملصقاتي' }).getByRole('button', { name: 'ملاحظاتي', exact: true });
    await expect(desktopShortcut).toBeVisible();
    await desktopShortcut.click();
    await expect(page.getByRole('region', { name: 'الملاحظات المثبتة' })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') await page.screenshot({ path: testInfo.outputPath('notes-desktop.png') });
  } finally { await close(); }
});

test('the offline workspace keeps keyboard focus and returns it to the opener', async ({ browser }) => {
  const { page } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/');
    const opener = page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    const workspace = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال' });
    await expect(workspace).toBeVisible({ timeout: 3000 });
    await expect(workspace).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(workspace.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(workspace.getByRole('button', { name: 'العودة إلى مدار' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(workspace).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally { await page.context().close(); }
});

test('login feedback explains a rejected request and keeps a full-sized theme control in compact text', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nrcs-text-scale', 'compact'));
  await page.route('**/api/v1/auth/login', route => route.fulfill({ status: 403, body: 'Forbidden', contentType: 'text/plain' }));
  await page.goto('/');
  const toggle = page.getByRole('button', { name: /^المظهر:/ });
  await expect(toggle).toBeVisible();
  const target = (await toggle.boundingBox())!;
  expect.soft(target.width).toBeGreaterThanOrEqual(44);
  expect.soft(target.height).toBeGreaterThanOrEqual(44);
  await page.locator('#login-email').fill('reporter@akhbar.tv');
  await page.locator('#login-password').fill('example-password');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('رُفض طلب تسجيل الدخول');
});

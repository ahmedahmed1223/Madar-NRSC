import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

type BadgeWindow = Window & { fixtureBadge: number; fixtureBadgeWrites: number[]; finishOldSet?: () => void };
const badge = (page: Page) => page.evaluate(() => (window as unknown as BadgeWindow).fixtureBadge);
const login = async (page: Page, email: string) => {
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await enterWorkspace(page);
};
const logout = async (page: Page) => {
  await page.getByRole('button', { name: /^الحساب / }).click();
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  await expect(page.locator('#login-email')).toBeVisible();
};

for (const mode of ['full', 'set-only', 'unsupported'] as const) {
  test('app icon clears on logout, follows the next account and clears at zero: ' + mode, async ({ page }) => {
    await page.addInitScript(({ mode }) => {
      const probe = window as unknown as BadgeWindow;
      probe.fixtureBadge = 19; // simulate a stale badge from an app session that exited
      probe.fixtureBadgeWrites = [];
      const write = async (value: number) => { probe.fixtureBadge = value; probe.fixtureBadgeWrites.push(value); };
      Object.defineProperty(navigator, 'setAppBadge', { value: mode === 'unsupported' ? undefined : write });
      Object.defineProperty(navigator, 'clearAppBadge', { value: mode === 'full' ? () => write(0) : undefined });
    }, { mode });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    // Each browser case starts from the same unread fixture even if a previous case marked it read.
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const data = await response.json();
      for (const row of data.collections?.notifications ?? []) {
        if (row.id === 'notif-2' && row.d?.userId === 'usr-7') row.d.isRead = false;
      }
      return route.fulfill({ response, json: data });
    });
    await page.goto('/');
    await expect(page.locator('#login-email')).toBeVisible();
    if (mode !== 'unsupported') await expect.poll(() => badge(page)).toBe(0);
    await login(page, 'editor@akhbar.tv');
    await expect(page.getByRole('button', { name: /الإشعارات.*غير مقروء/ })).toBeVisible();
    if (mode !== 'unsupported') await expect.poll(() => badge(page)).toBe(1);
    await logout(page);
    if (mode !== 'unsupported') await expect.poll(() => badge(page), { message: 'No previous account count may survive logout' }).toBe(0);
    await login(page, 'media@akhbar.tv');
    const bell = page.getByRole('button', { name: /الإشعارات.*غير مقروء/ });
    await expect(bell).toBeVisible();
    if (mode !== 'unsupported') await expect.poll(() => badge(page)).toBe(1);
    await bell.click();
    await page.getByRole('button', { name: /تحديد .*كمقروء/ }).first().click();
    await expect(page.getByRole('button', { name: 'الإشعارات', exact: true })).toBeVisible();
    if (mode !== 'unsupported') await expect.poll(() => badge(page)).toBe(0);
    else expect(await page.evaluate(() => (window as unknown as BadgeWindow).fixtureBadgeWrites)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('an in-flight old account icon write cannot outlast the logout clear', async ({ page }) => {
  await page.addInitScript(() => {
    const probe = window as unknown as BadgeWindow;
    probe.fixtureBadge = 0;
    Object.defineProperty(navigator, 'setAppBadge', { value: (value: number) => new Promise<void>(resolve => {
      probe.finishOldSet = () => { probe.fixtureBadge = value; resolve(); };
    }) });
    Object.defineProperty(navigator, 'clearAppBadge', { value: async () => { probe.fixtureBadge = 0; } });
  });
  await page.goto('/');
  await login(page, 'editor@akhbar.tv');
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as BadgeWindow).finishOldSet))).toBe(true);
  await logout(page);
  await page.evaluate(() => (window as unknown as BadgeWindow).finishOldSet?.());
  await expect.poll(() => badge(page)).toBe(0);
});

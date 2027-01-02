import { expect, type Browser, type Page } from '@playwright/test';
import { stationTimeZone } from '../../src/shared/dates';
import { stationWall } from '../../src/shared/stationTime';

export async function stationDay(page: Page): Promise<string> {
  const response = await page.request.get('/api/v1/auth/station');
  expect(response.ok()).toBe(true);
  const { data } = await response.json();
  return stationWall(Date.now(), stationTimeZone(data.defaultTimezone) ?? 'UTC').date;
}

export const DEMO_PASSWORD = 'Madar@Demo2026';

/** The compact laptop and mobile rundowns hide actions until the operator expands them. */
export async function openBulletinTools(page: Page) {
  const rundown = page.getByTestId('bulletin-rundown');
  const toggle = rundown.getByRole('button', { name: /^(أدوات النشرة( والبحث.*)?|طيّ الأدوات)$/ });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(rundown.locator('#rundown-actions')).toBeVisible();
}

export async function openSettingsSection(page: Page, label: string) {
  const nav = page.getByRole('navigation', { name: 'أقسام الإعدادات' });
  await expect(nav).toBeVisible();
  const selector = nav.getByRole('combobox', { name: 'قسم الإعدادات' });
  if (await selector.isVisible()) {
    await selector.selectOption({ label });
  } else {
    await nav.getByRole('button', { name: label }).click();
  }
}

/** Signs in as a demo colleague in a fresh browser context; page errors fail the test. */
export async function signIn(browser: Browser, email: string, opts: { viewport?: { width: number; height: number }; hasTouch?: boolean; locale?: string; bypassCSP?: boolean; timezoneId?: string; serviceWorkers?: 'allow' | 'block'; beforeNavigate?: (page: Page) => Promise<void> } = {}) {
  const context = await browser.newContext({ viewport: opts.viewport, hasTouch: opts.hasTouch, ...(opts.locale && { locale: opts.locale }), bypassCSP: opts.bypassCSP, timezoneId: opts.timezoneId, serviceWorkers: opts.serviceWorkers });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Every confirmation is an in-app dialog now; a native one is a regression.
  page.on('dialog', (d) => {
    errors.push(`native ${d.type()} dialog: ${d.message()}`);
    void d.dismiss();
  });
  await opts.beforeNavigate?.(page);
  await page.goto('/');
  await page.fill('#login-email', email);
  await page.fill('#login-password', DEMO_PASSWORD);
  await page.click('button[type=submit]');
  await enterWorkspace(page);
  return { page, errors, close: async () => {
    await leaveEditors(page);
    await context.close();
  } };
}

export async function enterWorkspace(page: Page) {
  const main = page.locator('main');
  await expect(main).toBeAttached();
  const setup = page.getByRole('region', { name: 'الإعداد السريع للنظام' });
  if (await setup.isVisible()) {
    // A subsequent full navigation can abort the initial review acknowledgement.
    await waitForSetupReviewAcknowledgement(page);
    await setup.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect(setup).toBeHidden();
  }
  await expect(main).toBeVisible();
}

/** Complete the initial administrator review before an immediate browser reload. */
async function waitForSetupReviewAcknowledgement(page: Page) {
  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/auth/me');
    expect(response.ok()).toBe(true);
    return (await response.json()).setupReviewId;
  }).toBeUndefined();
}

/** Let the normal UI unmount and confirm lock release before destroying the browser context. */
export async function leaveEditors(page: Page) {
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  await expect(page.locator('.workspace-loading')).toHaveCount(0);
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]');
  for (let attempt = 0; attempt < 3; attempt++) {
    const openCount = await dialogs.count();
    if (!openCount) break;
    await page.keyboard.press('Escape');
    await expect.poll(() => dialogs.count()).toBeLessThan(openCount);
  }
  await expect(dialogs).toHaveCount(0);
  await openNav(page, 'الرئيسية');
  await expect.poll(async () => {
    const data = await (await page.request.get('/api/v1/data')).json();
    return (data.collections?.editLocks || []).filter((row: any) =>
      row.d.userId === me.user.id && Date.parse(row.d.expiresAt) > Date.now()).map((row: any) => row.id);
  }).toEqual([]);
}

/** Opens a screen from the sidebar by its label. */
export async function openNav(page: Page, label: string) {
  await clickNav(page, label);
  const transition = page.getByRole('alertdialog', { name: /الانتقال إلى وضع الهواء؟|العودة إلى التطبيق؟/ });
  if (await transition.isVisible()) {
    await transition.getByRole('button', { name: /^(فتح وضع الهواء|العودة إلى التطبيق)$/ }).click();
    await expect(transition).toBeHidden();
  }
}

/** Click only, for testing navigation confirmation and cancellation. */
export async function clickNav(page: Page, label: string) {
  if (await page.locator('#workspace-navigation').getAttribute('aria-hidden') === 'true') {
    await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
  }
  // Sections of the rail fold; open them all when the screen is in a folded one.
  // Section headers (they carry aria-expanded) can contain a screen's name, e.g. «غرفة الأخبار».
  const item = page.locator('aside nav button:not([aria-expanded])', { hasText: label }).first();
  if (!(await item.isVisible().catch(() => false))) {
    const folded = page.locator('aside nav button[aria-expanded="false"]');
    while (await folded.count()) await folded.first().click();
  }
  await item.click();
}

import { expect, test, type Locator } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

// Check the actual hit target, not just viewport containment. A floating control
// can leave an underlying button visible while intercepting every tap on it.
async function checkTargets(targets: Locator, minimumSize = 0) {
  await expect(targets.first()).toBeVisible();
  await expect.poll(() => targets.evaluateAll((nodes, minimum) => nodes.flatMap(node => {
    const rect = node.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (rect.x >= -0.5 && rect.right <= innerWidth + 0.5 && rect.y >= -0.5 && rect.bottom <= innerHeight + 0.5
      && rect.width >= minimum && rect.height >= minimum && node.contains(hit)) return [];
    return [{ control: node.getAttribute('aria-label') || node.textContent, rect: rect.toJSON(), hit: hit?.tagName }];
  }), minimumSize)).toEqual([]);
}

for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1440, 900]]) {
  test(`RTL workspace controls remain reachable at ${width} × ${height}`, async ({ browser }) => {
    test.setTimeout(65000);
    const touch = width <= 768;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, serviceWorkers: 'block' });
    try {
      await page.goto('/');
      const login = page.getByRole('main', { name: 'دخول مدار' });
      await expect(login.locator('#login-email')).toHaveAttribute('name', 'email');
      await expect(login.locator('#login-password')).toHaveAttribute('name', 'password');
      await checkTargets(login.locator('button[type=submit], summary'));
      await page.fill('#login-email', 'admin@akhbar.tv');
      await page.fill('#login-password', DEMO_PASSWORD);
      await page.click('button[type=submit]');
      await page.locator('#login-email').waitFor({ state: 'hidden' });
      await enterWorkspace(page);
      await page.goto('/news');
      const desk = page.locator('#app-main [aria-label="فرز المسؤوليات"] button:visible');
      await expect(desk.first()).toBeVisible();
      await expect(page.locator('#workspace-ai-entry .aiw-launcher')).toBeVisible();
      await expect(page.locator('h1:empty')).toHaveCount(0);
      await checkTargets(page.locator('.workspace-topbar button:visible'), touch ? 44 : 0);
      const topbar = await page.locator('.workspace-topbar').boundingBox();
      expect(topbar?.height).toBeLessThanOrEqual(width === 320 ? 60 : width === 390 ? 64 : 70);
      await checkTargets(desk, touch ? 44 : 0);
      if (width === 768) await checkTargets(page.locator('#app-main [role=tab]:visible'), 44);
      if (width < 768) {
        await checkTargets(page.locator('#app-main select:visible').first(), 44);
        await checkTargets(page.locator('.workspace-mobile-nav button:visible'));
      }
      await page.locator('.pinned-notes-dock button').first().click();
      await checkTargets(page.locator('.pinned-notes-dock section'));
      await page.keyboard.press('Escape');
      if (touch) {
        await page.getByRole('button', { name: 'فتح القائمة الرئيسية' }).click();
        await page.locator('#workspace-navigation .nav-item:visible:not(.nav-item-active)').first().click();
        await expect(page).not.toHaveURL(/\/news$/);
      } else {
        for (const path of ['news-preparation', 'work-log', 'cards', 'work-log-reports', 'work-calendar', 'roster']) {
          await page.goto('/' + path);
          const active = page.locator('#app-main :is([aria-selected=true],[aria-pressed=true],button.bg-blue-600,button.bg-slate-900):visible');
          await expect(active.first()).toBeVisible();
          await expect(active.first()).toHaveCSS('color', 'rgb(255, 255, 255)');
        }
      }
      await page.goto('/bulletins');
      await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).first().click();
      await expect(page.locator('#form-page-root h1.form-page-title')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await page.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click({ trial: true, timeout: 4000 });
    } finally {
      await page.close();
    }
  });
}

test('UX-02: field staff keep quick creation, chat, alerts and overflow actions within one phone row', async ({ browser }) => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 640 }, hasTouch: true, serviceWorkers: 'block',
  });
  try {
    await page.goto('/');
    await page.fill('#login-email', 'reporter@akhbar.tv');
    await page.fill('#login-password', DEMO_PASSWORD);
    await page.click('button[type=submit]');
    await page.locator('#login-email').waitFor({ state: 'hidden' });
    await enterWorkspace(page);
    const header = page.locator('.workspace-topbar');
    const menu = header.getByRole('group', { name: 'خيارات الحساب' });
    const account = header.locator('#workspace-account-button');
    for (const width of [320, 360, 390, 420]) {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
      await checkTargets(header.locator('button:visible'), 44);
      await expect(header.getByRole('button', { name: /^الإشعارات/ })).toBeVisible();
      expect((await header.boundingBox())!.height).toBeLessThanOrEqual(width === 320 ? 60 : 64);
      expect((await page.locator('.workspace-mobile-nav').boundingBox())!.height).toBeLessThanOrEqual(width === 320 ? 60 : 64);
      await header.getByRole('button', { name: 'إنشاء جديد', exact: true }).tap();
      await expect(header.getByRole('button', { name: 'خبر عاجل', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      if (width >= 360) await expect(header.getByRole('button', { name: /^المحادثة الداخلية/ })).toBeVisible();
      await account.tap();
      if (width === 320) await expect(menu.getByRole('button', { name: /^المحادثة الداخلية/ })).toBeVisible();
      await expect(menu.getByRole('button', { name: 'اضغط هنا للتثبيت' })).toBeVisible();
      await menu.getByRole('button', { name: /^المظهر:/ }).tap();
      await expect(menu.getByRole('menuitemradio', { name: /^نهاري/ })).toBeFocused();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(account).toBeFocused();
      await expect(page.locator('.app-body')).toHaveJSProperty('scrollTop', 0);
      await checkTargets(header.locator('button:visible'), 44);
    }
  } finally { await page.close(); }
});

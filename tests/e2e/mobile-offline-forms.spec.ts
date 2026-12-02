import { expect, test, type Locator } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

async function expectInViewport(button: Locator) {
  await expect(button).toBeVisible();
  await expect.poll(() => button.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.height >= 44 && element.contains(target);
  })).toBe(true);
}

test('mobile task stays actionable offline and the queued write reaches the server once', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 } });
  const title = 'مهمة تحرير في شبكة منقطعة';
  try {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true }).click();
    const save = page.getByRole('button', { name: 'حفظ المهمة', exact: true });
    await expectInViewport(save);
    await page.locator('#task-title-input').fill(title);
    await expect(page.locator('[data-form-save-bar]')).toContainText('مسودة محفوظة على هذا الجهاز');
    await page.context().setOffline(true);
    await save.click();
    await expect(page.getByText('سيُرسل تلقائياً عند عودة الاتصال.', { exact: false }).first()).toBeVisible();
    await page.context().setOffline(false);
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return data.collections.tasks.filter((row: { d: { title: string } }) => row.d.title === title).length;
    }).toBe(1);
    await expect(page.locator('[data-form-save-bar]')).toContainText('حُفظت المهمة على الخادم');
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});

test('work log and handover actions are visible on compact screens', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 844, height: 390 } });
  try {
    await page.goto('/work-log');
    const add = page.getByRole('button', { name: 'إضافة إنجاز', exact: true });
    await expectInViewport(add);
    await add.click();
    await expectInViewport(page.getByRole('button', { name: 'حفظ الدفعة', exact: true }));
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/roster/handover');
    await page.getByRole('button', { name: 'إنشاء تسليم' }).click();
    const save = page.getByRole('button', { name: 'حفظ المسودة', exact: true });
    await expectInViewport(save);
    await page.getByLabel('عنوان التسليم').fill('تسليم تجريبي من الجوال');
    await expect(page.locator('[data-form-save-bar]')).toContainText('مسودة محفوظة على هذا الجهاز');
    await save.click();
    await expect(page.locator('[data-form-save-bar]')).toContainText('مسودة محفوظة على الخادم');
  } finally { await close(); }
});

test('install guidance reaches a narrow screen and opens the browser install dialog on request', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 360, height: 800 } });
  try {
    await page.evaluate(() => {
      localStorage.removeItem('madar:pwa-install-notice');
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(event, {
        prompt: async () => document.body.setAttribute('data-install-prompted', 'true'),
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      window.dispatchEvent(event);
    });
    await expect(page.getByRole('button', { name: 'تثبيت مدار', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'تثبيت مدار', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'تثبيت التطبيق' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-install-prompted', 'true');
    await expect(page.getByRole('button', { name: 'تثبيت مدار', exact: true })).toHaveCount(0);
  } finally { await close(); }
});

test('a remembered employee records an achievement after reopening offline and retries without duplication', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await context.newPage();
  const secret = 'offline-test-vault-2026';
  try {
    await page.goto('/');
    await page.locator('#login-email').fill('journalist@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('checkbox', { name: 'تذكّرني على هذا الجهاز' }).check();
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    expect((await context.cookies()).some(cookie => cookie.httpOnly && cookie.expires > Date.now() / 1000)).toBe(true);
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await page.getByLabel('كلمة فتح السجل').fill(secret);
    await page.getByRole('button', { name: 'تجهيز السجل', exact: true }).click();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    const unlock = async () => {
      await page.getByRole('button', { name: 'فتح سجل العمل دون اتصال', exact: true }).click();
      await page.getByLabel('كلمة فتح السجل').fill(secret);
      await page.getByRole('button', { name: 'فتح السجل', exact: true }).click();
    };
    await unlock();
    await page.getByRole('button', { name: 'تسجيل إنجاز', exact: true }).click();
    const form = page.locator('form').last();
    await form.locator('input[required]').first().fill('المادة الميدانية');
    await page.getByLabel('ملخص الإنجاز *', { exact: true }).fill('إنجاز محفوظ أثناء انقطاع الشبكة');
    await page.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
    await expect(page.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    await page.reload();
    await unlock();
    await expect(page.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    let requests = 0;
    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await page.route('**/api/v1/work-log/entries', async route => {
      requests++;
      if (requests !== 1) return route.continue();
      const result = await route.fetch();
      expect(result.status()).toBe(201);
      await route.abort();
    });
    await context.setOffline(false);
    await expect.poll(() => requests).toBe(1);
    await expect.poll(async () => {
      const res = await page.request.get('/api/v1/work-log');
      return (await res.json()).entries.filter((row: { values: Record<string, string> }) =>
        Object.values(row.values).includes('إنجاز محفوظ أثناء انقطاع الشبكة')).length;
    }).toBe(1);
    await expect.poll(() => requests, { timeout: 25_000 }).toBe(2);
    await expect(page.getByRole('status').filter({ hasText: 'أكّد الخادم حفظ 1 من الإنجازات.' })).toBeVisible();
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز', exact: true })).toBeVisible();
    const result = await (await page.request.get('/api/v1/work-log')).json();
    expect(result.entries.filter((row: { values: Record<string, string> }) =>
      Object.values(row.values).includes('إنجاز محفوظ أثناء انقطاع الشبكة'))).toHaveLength(1);
    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await expect(page.locator('#app-main')).toBeVisible();
  } finally { await context.close(); }
});

test('mobile menu switches between simple and professional and remembers the choice', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 } });
  const open = () => page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
  const menu = page.getByRole('group', { name: 'وضع واجهة الجوال' });
  try {
    await open();
    await menu.getByRole('button', { name: 'مبسّط' }).click();
    await expect(page.locator('#workspace-navigation').getByRole('group', { name: 'عملي' })).toBeVisible();
    await expect(page.locator('#workspace-navigation').getByRole('group', { name: 'إدارة النظام' })).toHaveCount(0);
    await page.reload();
    await open();
    await expect(menu.getByRole('button', { name: 'مبسّط' })).toHaveAttribute('aria-pressed', 'true');
    await menu.getByRole('button', { name: 'احترافي' }).click();
    await expect(page.locator('#workspace-navigation').getByRole('group', { name: 'إدارة النظام' })).toBeVisible();
  } finally { await close(); }
});

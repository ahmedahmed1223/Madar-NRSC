import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

// Request failures in this suite are injected at the browser route boundary.
test.use({ serviceWorkers: 'block' });

test('login stays within the viewport on small phones and wide desks', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#login-email')).toBeVisible();
  const entry = page.getByRole('region', { name: 'الدخول إلى مدار' });
  await expect(entry.getByText('لوحة التحكم للمنصة', { exact: true })).toBeVisible();
  await expect(entry.getByRole('heading', { name: 'مدار', exact: true })).toHaveCSS('font-family', /IBM Plex Sans Arabic/);
  const logo = entry.locator('img[src="/icon-192.png"]');
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(192);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/icon-192.png');
  const health = await page.request.get('/api/health');
  expect(health.ok()).toBe(true);
  const { version } = await health.json();
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  const buildVersion = page.getByText(`الإصدار ${version}`, { exact: true });
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: 'تسجيل الدخول', exact: true })).toBeVisible();
    await expect(buildVersion).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`login-${width}.png`), fullPage: true });
  }
});

test('mobile sign-in keeps credentials after a network failure and completes logout', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.locator('#login-email').fill('admin@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.route('**/api/v1/auth/login', route => route.abort('failed'));
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('تحقق من الشبكة');
  await expect(page.locator('#login-password')).toHaveValue(DEMO_PASSWORD);
  await page.getByText('هل نسيت كلمة المرور؟', { exact: true }).click();
  await expect(page.getByText(/اطلب من مدير النظام إصدار كلمة مرور مؤقتة/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.unroute('**/api/v1/auth/login');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await enterWorkspace(page);
  await page.getByRole('button', { name: /^الحساب / }).click();
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  await expect(page.locator('#login-email')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'تم تسجيل الخروج بأمان' })).toBeVisible();
  await expect(page.locator('#login-password')).toHaveValue('');
});

test('mobile can resume an interrupted initial room load without replaying login', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let attempts = 0;
  page.on('request', request => { if (request.url().endsWith('/api/v1/auth/login')) attempts++; });
  await page.addInitScript(() => {
    const realFetch = window.fetch;
    let first = true;
    window.fetch = function(input, init) {
      if (first && input === '/api/v1/data') {
        first = false;
        return Promise.reject(new DOMException('signal is aborted without reason', 'AbortError'));
      }
      return realFetch.call(window, input, init);
    };
  });
  await page.goto('/');
  await page.locator('#login-email').fill('editor@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'انقطع الاتصال أثناء تحميل بيانات غرفة الأخبار' })).toBeVisible();
  await expect(page.getByText(/signal is aborted/i)).toHaveCount(0);
  await page.getByRole('button', { name: 'إعادة محاولة الاتصال' }).click();
  await enterWorkspace(page);
  expect(attempts).toBe(1);
});

test('session expiry while loading the initial snapshot keeps the workspace closed', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/v1/data', route => route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } }));
  await page.locator('#login-email').fill('editor@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByText(/انتهت صلاحية الجلسة/)).toBeVisible();
  await expect(page.locator('#login-email')).toBeVisible();
  await expect(page.getByRole('button', { name: /^الحساب / })).toHaveCount(0);
});

test('two-factor sign-in focuses the code and accepts Arabic and Persian digits', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/v1/auth/login', route => route.fulfill({
    status: 403, contentType: 'application/json',
    body: JSON.stringify({ code: 'TOTP_REQUIRED', error: 'رمز التحقق مطلوب' }),
  }));
  await page.locator('#login-email').fill('admin@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  const code = page.locator('#login-totp');
  await expect(code).toBeFocused();
  await code.fill('١٢٣٤٥٦');
  await expect(code).toHaveValue('123456');
  await code.fill('۱۲۳۴۵۶');
  await expect(code).toHaveValue('123456');
  await page.getByRole('button', { name: 'تبديل الحساب', exact: true }).click();
  await expect(page.locator('#login-email')).toBeFocused();
  await expect(page.locator('#login-password')).toHaveValue('');
});

test('logout failure stays visible and the operator can retry', async ({ page }) => {
    await page.goto('/');
    await page.locator('#login-email').fill('admin@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
    await enterWorkspace(page);
    await page.route('**/api/v1/auth/logout', route => route.fulfill({
      status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporarily unavailable' }),
    }));
    await page.route('**/api/v1/data', route => route.abort('internetdisconnected'));
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
    const feedback = page.getByRole('alert').filter({ hasText: 'تعذر إكمال تسجيل الخروج' });
    await expect(feedback).toBeVisible();
    await page.unroute('**/api/v1/auth/logout');
    await page.unroute('**/api/v1/data');
    await feedback.getByRole('button', { name: 'إعادة المحاولة', exact: true }).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(feedback).toHaveCount(0);
});

test('remembering this device creates an opt-in cookie that logout removes', async ({ page }) => {
  await page.goto('/');
  const remember = page.getByRole('checkbox', { name: 'تذكّرني على هذا الجهاز', exact: true });
  await expect(remember).not.toBeChecked();
  await page.locator('#login-email').fill('editor@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await remember.check();
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await enterWorkspace(page);
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'nrcs_sid');
  expect(session?.httpOnly).toBe(true);
  expect(session?.expires).toBeGreaterThan(Date.now() / 1000 + 86_400);
  await page.route('**/api/v1/auth/logout', route => route.fulfill({
    status: 200, contentType: 'text/html', body: '<html>Proxy response</html>',
  }));
  await page.getByRole('button', { name: /^الحساب / }).click();
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  const feedback = page.getByRole('alert').filter({ hasText: 'تعذر إكمال تسجيل الخروج' });
  await expect(feedback).toBeVisible();
  expect((await page.context().cookies()).some(cookie => cookie.name === 'nrcs_sid')).toBe(true);
  await page.unroute('**/api/v1/auth/logout');
  await feedback.getByRole('button', { name: 'إعادة المحاولة', exact: true }).click();
  await expect(remember).not.toBeChecked();
  expect((await page.context().cookies()).some(cookie => cookie.name === 'nrcs_sid')).toBe(false);
});

test('logout still revokes the session when local air storage is inaccessible', async ({ page }) => {
  await page.goto('/');
  await page.locator('#login-email').fill('editor@akhbar.tv');
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await enterWorkspace(page);
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, version) {
      if (name === 'madar-offline-air-v1') throw new DOMException('Blocked offline storage', 'SecurityError');
      return open.call(this, name, version);
    };
  });
  await page.getByRole('button', { name: /^الحساب / }).click();
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'تعذّر حذف نسخ الهواء المشفّرة' })).toBeVisible();
  expect((await page.context().cookies()).some(cookie => cookie.name === 'nrcs_sid')).toBe(false);
});

test('authorized management edits the account policy and unlocks a colleague on a phone', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 850 } });
  try {
    const users = await (await page.request.get('/api/v1/data')).json();
    const target = users.collections.users.find((row: { d: { email: string } }) => row.d.email === 'reporter@akhbar.tv').d;
    await page.goto('/users');
    await page.getByRole('button', { name: 'سياسة الدخول وكلمات المرور', exact: true }).click();
    const policy = page.getByRole('dialog', { name: 'سياسة الدخول وكلمات المرور' });
    await policy.getByLabel('عدد محاولات الدخول قبل القفل').fill('3');
    await policy.getByLabel('مدة قفل الحساب بالدقائق').fill('2');
    await policy.getByLabel('صلاحية كلمة المرور المؤقتة بالساعات').fill('4');
    await policy.getByLabel('الحد الأدنى لطول كلمة المرور').fill('14');
    await policy.getByLabel('الحد الأدنى لعدد الكلمات (اختياري)').fill('3');
    await policy.getByLabel('تعقيد كلمة المرور').selectOption('custom');
    await policy.getByRole('checkbox', { name: 'حرف كبير', exact: true }).check();
    await policy.getByRole('checkbox', { name: 'حرف صغير', exact: true }).check();
    await policy.getByRole('checkbox', { name: 'رمز خاص', exact: true }).check();
    await policy.getByRole('checkbox', { name: 'رقم', exact: true }).uncheck();
    await policy.getByRole('button', { name: 'حفظ السياسة', exact: true }).click();
    await expect(policy.getByRole('status')).toContainText('أكد الخادم حفظ سياسة الدخول');
    await policy.getByRole('button', { name: 'تم', exact: true }).click();
    await page.getByRole('button', { name: 'سياسة الدخول وكلمات المرور', exact: true }).click();
    await expect(policy.getByLabel('الحد الأدنى لعدد الكلمات (اختياري)')).toHaveValue('3');
    await expect(policy.getByRole('checkbox', { name: 'حرف كبير', exact: true })).toBeChecked();
    await expect(policy.getByRole('checkbox', { name: 'رقم', exact: true })).not.toBeChecked();
    await policy.getByRole('button', { name: 'تم', exact: true }).click();

    const stranger = await browser.newContext();
    try {
      for (let index = 0; index < 3; index++) {
        const attempt = await stranger.request.post('/api/v1/auth/login', { headers: { 'X-NRCS-Client': 'web' },
          data: { email: target.email, password: 'incorrect test password' } });
        expect(attempt.status()).toBe(401);
      }
    } finally { await stranger.close(); }

    await page.getByRole('button', { name: 'أمان حساب ' + target.fullName, exact: true }).click();
    const account = page.getByRole('dialog', { name: 'أمان الحساب' });
    await expect(account.getByText(/مقفول حتى/)).toBeVisible();
    await account.getByRole('button', { name: 'فك القفل وتصفير المحاولات' }).click();
    await expect(account.getByText('مفتوح', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await close(); }
});

test('a late old-account presence heartbeat cannot expire the next session', async ({ page }) => {
  let releaseOld!: () => void;
  const holdOld = new Promise<void>(resolve => { releaseOld = resolve; });
  let first = true;
  let started = false;
  let finished = false;
  let canceled = false;
  page.on('requestfailed', request => {
    if (new URL(request.url()).pathname.endsWith('/chat/presence/heartbeat')) canceled = true;
  });
  await page.route('**/api/v1/chat/presence/heartbeat', async route => {
    if (!first) return route.fulfill({ json: { ok: true } });
    first = false;
    started = true;
    await holdOld;
    try { await route.fulfill({ status: 401, json: { error: 'old session expired' } }); }
    catch { /* Aborted browser requests need no response. */ }
    finally { finished = true; }
  });
  try {
    await page.goto('/');
    await page.locator('#login-email').fill('admin@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
    await enterWorkspace(page);
    await expect.poll(() => started).toBe(true);
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await page.locator('#login-email').fill('editor@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
    await enterWorkspace(page);
    releaseOld();
    await expect.poll(() => finished).toBe(true);
    await expect.poll(() => canceled, { timeout: 2500 }).toBe(true);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('#login-email')).toHaveCount(0);
    const me = await page.request.get('/api/v1/auth/me');
    expect(me.ok()).toBe(true);
    expect((await me.json()).user.email).toBe('editor@akhbar.tv');
  } finally { releaseOld(); }
});

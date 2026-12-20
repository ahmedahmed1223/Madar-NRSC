import { expect, test, type Locator } from '@playwright/test';
import { workLogEntryTitle } from '../../src/shared/workLogEntryTitle';
import { DEMO_PASSWORD, enterWorkspace, signIn, stationDay } from './helpers';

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
    await page.evaluate(taskTitle => {
      const original = window.fetch.bind(window);
      const attempts: { body: { ops: { d?: { title?: string } }[] }; status: number }[] = [];
      Object.defineProperty(window, 'offlineTaskAttempts', { value: attempts });
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
        if (url.pathname !== '/api/v1/data/sync' || init?.method !== 'POST' || typeof init.body !== 'string') return original(input, init);
        const body = JSON.parse(init.body);
        if (!body.ops?.some((op: { d?: { title?: string } }) => op.d?.title === taskTitle)) return original(input, init);
        const response = await original(input, init);
        attempts.push({ body, status: response.status });
        if (attempts.length === 1 && response.ok) throw new TypeError('Synthetic loss after server has processed the task save');
        return response;
      };
    }, title);
    await page.context().setOffline(false);
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return data.collections.tasks.filter((row: { d: { title: string } }) => row.d.title === title).length;
    }).toBe(1);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'offlineTaskAttempts').length), { timeout: 25_000 }).toBe(2);
    await expect(page.locator('[data-form-save-bar]')).toContainText('حُفظت المهمة على الخادم');
    const [first, replay] = await page.evaluate(() => Reflect.get(window, 'offlineTaskAttempts'));
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    const opForTask = (attempt: typeof first) => attempt.body.ops.find((op: { d?: { title?: string } }) => op.d?.title === title);
    const submitted = opForTask(first);
    expect(submitted.requestId).toBeTruthy();
    expect(opForTask(replay)).toEqual(submitted);
    expect(replay.body.syncScope).toEqual(first.body.syncScope);
    const snapshot = await (await page.request.get('/api/v1/data')).json();
    const saved = snapshot.collections.tasks.filter((row: { d: { title: string } }) => row.d.title === title);
    expect(saved.map((row: { id: string; v: number }) => [row.id, row.v])).toEqual([[submitted.id, 1]]);
    const mismatch = (syncScope: object) => page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ...first.body, syncScope },
    });
    for (const wrong of [{ ...first.body.syncScope, dbId: 'old-db' }, { ...first.body.syncScope, userId: 'other-user' }]) {
      const denied = await mismatch(wrong);
      expect(denied.status()).toBe(409);
      expect((await denied.json()).code).toBe('SYNC_SCOPE_MISMATCH');
    }
    await page.goto('/tasks');
    await expect(page.locator('#app-main').getByText(title, { exact: true }).first()).toBeVisible();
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
    const setup = page.getByRole('region', { name: 'ثبّت مدار للعمل من الجوال' });
    const install = setup.getByRole('button', { name: 'اضغط هنا للتثبيت', exact: true });
    await expect(install.getByText('اضغط هنا للتثبيت', { exact: true })).toBeVisible();
    await install.click();
    await expect(page.locator('body')).toHaveAttribute('data-install-prompted', 'true');
    await expect(install).toHaveCount(0);
  } finally { await close(); }
});

test('iPhone displays manual install steps from the visible install button without claiming installation', async ({ browser }) => {
  const { page } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 320, height: 740 },
    serviceWorkers: 'block',
    beforeNavigate: async (page) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1' });
      });
    },
  });
  try {
    const setup = page.getByRole('region', { name: 'ثبّت مدار للعمل من الجوال' });
    const install = setup.getByRole('button', { name: 'اضغط هنا للتثبيت', exact: true });
    await expect(install.getByText('اضغط هنا للتثبيت', { exact: true })).toBeVisible();
    await install.click();
    const guide = page.getByRole('dialog', { name: 'تثبيت تطبيق مدار', exact: true });
    await expect(guide.getByText(/Safari.*مشاركة.*إضافة إلى الشاشة الرئيسية/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    await expect(install).toBeFocused();

    // Returning employees can still find the same action after dismissing the intro.
    await setup.getByRole('button', { name: 'عدم العرض مجددًا' }).click();
    await expect(setup).toHaveCount(0);
    await page.locator('#workspace-account-button').click();
    const fromMenu = page.getByRole('group', { name: 'خيارات الحساب' })
      .getByRole('button', { name: 'اضغط هنا للتثبيت', exact: true });
    await expect(fromMenu.getByText('اضغط هنا للتثبيت', { exact: true })).toBeVisible();
    await fromMenu.click();
    await expect(guide.getByText(/Safari.*مشاركة.*إضافة إلى الشاشة الرئيسية/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    await expect(page.locator('#workspace-account-button')).toBeFocused();
  } finally { await page.context().close(); }
});

test('a remembered employee records an achievement after reopening offline and retries without duplication', async ({ browser, request }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await context.newPage();
  const secret = 'offline-test-vault-2026';
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const manager = await request.post('/api/v1/auth/login', { headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD } });
    expect(manager.ok()).toBe(true);
    await page.goto('/');
    await page.locator('#login-email').fill('journalist@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('checkbox', { name: 'تذكّرني على هذا الجهاز' }).check();
    await page.getByRole('checkbox', { name: /جهاز مشترك/ }).check();
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    expect((await context.cookies()).some(cookie => cookie.httpOnly && cookie.expires > Date.now() / 1000)).toBe(true);
    const today = await stationDay(page);
    const api = '/api/v1/work-log';
    const { configuration } = await (await page.request.get(api + '?metadataOnly=1')).json();
    const setup = await request.put(api + '/configuration', { headers, data: { ...configuration,
      templates: configuration.templates.map((template: { fields: unknown[] }, index: number) => index ? template : {
        ...template, fields: [...template.fields, { id: 'focus', label: 'التغطية الميدانية', kind: 'reference', referenceKind: 'workFocus' }],
      }),
    } });
    expect(setup.status(), await setup.text()).toBe(200);
    const focus = await request.post('/api/v1/work-focus', { headers, data: {
      title: 'متابعة التصوير الميداني', startsOn: today, endsOn: today, priority: 'NORMAL', state: 'OPEN', stationIds: [], departmentIds: [],
    } });
    expect(focus.status(), await focus.text()).toBe(201);
    const topic = (await focus.json()).id;
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await page.getByRole('radio', { name: /عبارة مرور منفصلة/ }).check();
    await page.getByLabel('كلمة فتح السجل').fill(secret);
    await page.getByRole('button', { name: 'تجهيز السجل', exact: true }).click();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'قفل السجل', exact: true }).click();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز', exact: true })).toHaveCount(0);
    await expect(page.getByLabel('كلمة فتح السجل')).toHaveValue('');
    await page.getByLabel('كلمة فتح السجل').fill(secret);
    await page.getByRole('button', { name: 'فتح السجل', exact: true }).click();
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
    await page.getByLabel('البحث عن التغطية الميدانية', { exact: true }).fill('التصوير');
    await page.getByLabel('فترة إنشاء المحدد', { exact: true }).selectOption('7');
    await page.getByLabel('التغطية الميدانية', { exact: true }).selectOption(topic);
    await page.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
    await expect(page.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    const offlineTabs = page.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    await offlineTabs.selectOption('sync');
    const queue = page.getByRole('region', { name: 'مزامنة الإنجازات' });
    await expect(queue.getByRole('button', { name: 'مزامنة الإنجازات الآن' })).toBeDisabled();
    await expect(queue.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    await offlineTabs.selectOption('achievements');
    await page.getByRole('button', { name: 'تسجيل إنجاز', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
    const local = page.getByRole('region', { name: 'الإنجازات على الجهاز' });
    await expect(local.getByText('مسودة محلية', { exact: true })).toBeVisible();
    await local.getByRole('button', { name: 'حذف مسودة من الجهاز' }).click();
    await page.getByRole('alertdialog', { name: 'حذف المسودة المحلية' }).getByRole('button', { name: 'حذف المسودة', exact: true }).click();
    await expect(local.getByText('مسودة محلية', { exact: true })).toHaveCount(0);
    await expect(local.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    await page.reload();
    await unlock();
    await expect(page.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await page.evaluate(() => {
      const originalFetch = window.fetch.bind(window);
      let submissions = 0;
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (url.pathname !== '/api/v1/work-log/entries' || method !== 'POST') return originalFetch(input, init);
        const attempt = ++submissions;
        document.body.dataset.workLogSubmissions = String(attempt);
        if (attempt === 1) return Response.json({ message: 'راجع اختيار التغطية المرتبطة' }, { status: 422 });
        const response = await originalFetch(input, init);
        if (attempt === 2) {
          document.body.dataset.firstWorkLogStatus = String(response.status);
          throw new TypeError('Synthetic network interruption after the server saved the entry');
        }
        return response;
      };
    });
    await context.setOffline(false);
    await expect(page.locator('body')).toHaveAttribute('data-work-log-submissions', '1');
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await offlineTabs.selectOption('sync');
    await expect(queue.getByText('يحتاج إلى مراجعة', { exact: true })).toBeVisible();
    await queue.getByRole('button', { name: 'مراجعة الإنجاز' }).click();
    await expect(page.getByRole('heading', { name: 'مراجعة الإنجاز' })).toBeFocused();
    await expect(page.getByLabel('ملخص الإنجاز *', { exact: true })).toHaveValue('إنجاز محفوظ أثناء انقطاع الشبكة');
    await page.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-first-work-log-status', '201');
    await expect.poll(async () => {
      const res = await page.request.get('/api/v1/work-log');
      return (await res.json()).entries.filter((row: { values: Record<string, string> }) =>
        Object.values(row.values).includes('إنجاز محفوظ أثناء انقطاع الشبكة')).length;
    }).toBe(1);
    await expect(page.locator('body')).toHaveAttribute('data-work-log-submissions', '3', { timeout: 25_000 });
    await expect(page.getByRole('status').filter({ hasText: 'أكّد الخادم حفظ 1 من الإنجازات.' })).toBeVisible();
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز', exact: true })).toBeVisible();
    const result = await (await page.request.get('/api/v1/work-log')).json();
    const saved = result.entries.filter((row: { values: Record<string, string> }) =>
      Object.values(row.values).includes('إنجاز محفوظ أثناء انقطاع الشبكة'));
    expect(saved).toHaveLength(1);
    expect(saved[0].values.focus).toBe(topic);
    const links = await (await request.get('/api/v1/work-focus/' + topic)).json();
    expect(links.links.map((item: { recordId: string }) => item.recordId)).toEqual([saved[0].id]);
    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await expect(page.locator('#app-main')).toBeVisible();
    await page.goto('/work-log');
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    const table = page.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
    const record = table.getByRole('row').filter({ hasText: workLogEntryTitle(saved[0]) });
    await expect(record).toHaveCount(1);
    await expect(record).toBeVisible();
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

test('desktop remembers its own navigation choice and shows install help when a native prompt is unavailable', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const sidebar = page.locator('#workspace-navigation');
  const modes = sidebar.getByRole('group', { name: 'وضع قائمة سطح المكتب' });
  try {
    await modes.getByRole('button', { name: 'مبسّط', exact: true }).click();
    await expect(sidebar.getByRole('group', { name: 'إدارة النظام' })).toHaveCount(0);
    await page.reload();
    await expect(modes.getByRole('button', { name: 'مبسّط', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await modes.getByRole('button', { name: 'احترافي', exact: true }).click();
    await expect(sidebar.getByRole('group', { name: 'إدارة النظام' })).toBeVisible();
    const install = page.locator('#pwa-install-button');
    await expect(install).toHaveAccessibleName('اضغط هنا للتثبيت');
    await expect(install).toHaveAttribute('title', 'اضغط هنا للتثبيت');
    await expect(install.locator('svg')).toBeVisible();
    await install.click();
    const guide = page.getByRole('dialog', { name: 'تثبيت تطبيق مدار', exact: true });
    await expect(guide.getByText(/Vivaldi/)).toBeVisible();
    await expect(guide.getByText(/Opera/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    await expect(install).toBeFocused();
  } finally {
    await close();
  }
});

test('device-protected Work Log reopens only for its eligible browser session and retains local drafts', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 360, height: 800 } });
  const context = page.context();
  const open = () => page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
  const reopen = () => page.getByRole('button', { name: 'فتح سجل العمل دون اتصال', exact: true }).click();
  try {
    await page.goto('/work-log');
    await open();
    await expect(page.getByRole('button', { name: 'تسجيل إنجاز' })).toBeVisible();
    await expect(page.getByLabel('كلمة فتح السجل')).toHaveCount(0);
    const storedKey = await page.evaluate(() => new Promise<{ algorithm: string; extractable: boolean }>((resolve, reject) => {
      const db = indexedDB.open('madar-offline-work-log-v1', 1);
      db.onerror = () => reject(db.error);
      db.onsuccess = () => {
        const tx = db.result.transaction('encrypted', 'readonly');
        const record = tx.objectStore('encrypted').get('profile');
        tx.oncomplete = () => {
          db.result.close();
          const key = record.result.device.key as CryptoKey;
          resolve({ algorithm: key.algorithm.name, extractable: key.extractable });
        };
        tx.onabort = () => reject(tx.error);
      };
    }));
    expect(storedKey).toEqual({ algorithm: 'AES-GCM', extractable: false });
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);

    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: 'تسجيل إنجاز' }).click();
    await page.getByRole('button', { name: 'حفظ الإنجاز على الجهاز' }).click();
    await expect(page.getByText('مسودة محلية', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText('مسودة محلية', { exact: true })).toBeVisible();

    await context.clearCookies();
    await page.reload();
    await reopen();
    await expect(page.getByRole('button', { name: 'فتح السجل', exact: true })).toHaveCount(0);
    await expect(page.getByText('مسودة محلية', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'العودة إلى مدار' }).click();
    await context.setOffline(false);
    await page.reload();
    await page.locator('#login-email').fill('editor@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    await page.goto('/work-log');
    await open();
    await page.getByRole('button', { name: 'فتح السجل', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('تخص حسابًا آخر');
    await expect(page.getByText('مسودة محلية', { exact: true })).toHaveCount(0);

    // The original owner can verify a new session online without overwriting the local vault.
    await context.clearCookies();
    await page.reload();
    await page.locator('#login-email').fill('journalist@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    await page.goto('/work-log');
    await open();
    await expect(page.getByText('مسودة محلية', { exact: true })).toBeVisible();

    const logout = await page.request.post('/api/v1/auth/logout', { headers: { 'X-NRCS-Client': 'web' } });
    expect(logout.ok()).toBe(true);
    await expect(page.getByText('مسودة محلية', { exact: true })).toHaveCount(0);
    await context.setOffline(true);
    await page.reload();
    await reopen();
    await expect(page.getByRole('button', { name: 'فتح السجل', exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});

test('prepares the workspace at sign-in and opens the matching section after an offline reload', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 360, height: 800 } });
  const context = page.context();
  try {
    await page.goto('/personal-tasks');
    await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true })
      .getByRole('button', { name: 'مهمة شخصية جديدة', exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('work log retries a lost first receipt without blocking or merging a second offline achievement', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const context = page.context();
  const api = '/api/v1/work-log';
  const title = 'إنجاز ميداني مكرر عمدًا';
  const body = 'محتوى متطابق لإثبات أن التكرار يعتمد على معرّف الحفظ ' + crypto.randomUUID();
  const panel = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  const queue = panel.getByRole('region', { name: 'مزامنة الإنجازات' });
  const attempts: { localId: string; status: number; batchId: string; entryIds: string[] }[] = [];
  let releaseReplay: () => void = () => {};
  const replayGate = new Promise<void>(resolve => { releaseReplay = resolve; });
  const canonical = async () => {
    const response = await page.request.get(api);
    expect(response.ok()).toBe(true);
    return ((await response.json()).entries as { id: string; batchId: string; values: Record<string, string> }[])
      .filter(entry => Object.values(entry.values).includes(body));
  };
  try {
    await page.route('**/api/v1/work-log/entries', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const submission = route.request().postDataJSON();
      expect(submission.entries).toHaveLength(1);
      expect(Object.values(submission.entries[0].values)).toContain(body);
      const first = !attempts.length;
      if (!first) await replayGate;
      const actual = await route.fetch();
      expect(actual.ok()).toBe(true);
      const receipt = await actual.json();
      expect(receipt.entryIds).toHaveLength(1);
      attempts.push({ localId: submission.offline.id, status: actual.status(), batchId: receipt.batchId, entryIds: receipt.entryIds });
      if (first) return route.abort('connectionreset');
      return route.fulfill({ response: actual });
    });
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    const begin = panel.getByRole('button', { name: 'تسجيل إنجاز', exact: true });
    const prepare = panel.getByRole('button', { name: 'تجهيز السجل', exact: true });
    const open = panel.getByRole('button', { name: 'فتح السجل', exact: true });
    await expect(begin.or(prepare).or(open)).toBeVisible();
    if (await prepare.isVisible()) await prepare.click();
    if (await open.isVisible()) await open.click();
    await expect(begin).toBeVisible();
    const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    await tabs.selectOption('achievements');
    await context.setOffline(true);
    for (let i = 0; i < 2; i++) {
      await panel.getByRole('button', { name: 'تسجيل إنجاز', exact: true }).click();
      await panel.locator('form input[required]').first().fill(title);
      await panel.getByLabel('ملخص الإنجاز *', { exact: true }).fill(body);
      await panel.getByRole('button', { name: 'حفظ الإنجاز على الجهاز', exact: true }).click();
      await expect(panel.getByText('بانتظار المزامنة', { exact: true })).toHaveCount(i + 1);
    }
    await tabs.selectOption('sync');
    await expect(queue.getByText('بانتظار المزامنة', { exact: true })).toHaveCount(2);
    expect(attempts).toEqual([]);
    expect(await canonical()).toEqual([]);

    await context.setOffline(false);
    await expect.poll(() => attempts.length).toBe(1);
    await expect(panel.getByRole('alert')).toContainText('تعذّر الوصول إلى الخادم');
    await expect(queue.getByText('بانتظار المزامنة', { exact: true })).toHaveCount(2);
    await expect(panel.getByText(/أكّد الخادم حفظ/)).toHaveCount(0);
    const [first] = attempts;
    expect(first).toMatchObject({ status: 201, localId: expect.any(String), batchId: expect.any(String) });
    expect(await canonical()).toEqual([expect.objectContaining({ batchId: first.batchId, id: first.entryIds[0] })]);

    releaseReplay();
    const syncNow = queue.getByRole('button', { name: 'مزامنة الإنجازات الآن', exact: true });
    await expect(syncNow).toBeEnabled();
    await syncNow.click();
    await expect(panel.getByRole('status').filter({ hasText: 'أكّد الخادم حفظ 2 من الإنجازات.' })).toBeVisible({ timeout: 25_000 });
    await expect(queue.getByText('بانتظار المزامنة', { exact: true })).toHaveCount(0);
    expect(attempts).toHaveLength(3);
    expect(attempts[1]).toEqual({ ...first, status: 200 });
    const second = attempts[2];
    expect(second.status).toBe(201);
    expect(second.localId).not.toBe(first.localId);
    expect(second.batchId).not.toBe(first.batchId);
    expect(second.entryIds[0]).not.toBe(first.entryIds[0]);
    expect((await canonical()).map(entry => [entry.batchId, entry.id]).sort()).toEqual([
      [first.batchId, first.entryIds[0]], [second.batchId, second.entryIds[0]],
    ].sort());
  } finally {
    releaseReplay();
    await context.setOffline(false).catch(() => {});
    await context.close();
  }
});

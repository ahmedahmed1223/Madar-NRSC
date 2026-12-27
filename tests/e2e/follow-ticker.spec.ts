import { expect, test } from '@playwright/test';
import { signIn, stationDay } from './helpers';

test('active focus opens its details and can be muted independently', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', timezoneId: 'Asia/Riyadh' });
  try {
    const today = await stationDay(page);
    const headers = { 'X-NRCS-Client': 'web' };
    const result = await page.request.post('/api/v1/work-focus', { headers, data: {
      title: 'متابعة مناوبة الميدان', stationIds: [], departmentIds: [], startsOn: today, endsOn: today, priority: 'URGENT', state: 'OPEN',
    } });
    expect(result.status()).toBe(201);
    const { id, revision } = await result.json();
    await page.reload();
    const strip = page.getByRole('region', { name: 'شريط المتابعة' });
    const refetches = () => page.evaluate(() => {
      const original = window.fetch;
      let count = 0;
      window.fetch = (url, options) => {
        if (String(url).includes('/work-focus?view=ticker')) count++;
        return original(url, options);
      };
      try {
        for (let i = 0; i < 4; i++) document.dispatchEvent(new Event('visibilitychange'));
        return count;
      } finally { window.fetch = original; }
    });
    await strip.getByRole('button', { name: 'طي شريط المتابعة' }).click();
    await expect(strip).toHaveCount(0);
    expect(await refetches()).toBe(0);
    await page.getByRole('button', { name: 'إظهار شريط المتابعة' }).click();
    await expect(strip.getByRole('button', { name: 'متابعة مناوبة الميدان' })).toBeVisible();
    expect(await refetches()).toBe(0);
    await strip.getByRole('button', { name: 'متابعة مناوبة الميدان' }).click();
    await expect(page).toHaveURL('/work-focus/' + id);
    await expect(page.getByRole('link', { name: 'إنشاء مهمة مرتبطة' })).toBeVisible();
    await page.goto('/');
    await strip.getByRole('button', { name: 'إعدادات شريط المتابعة' }).click();
    const dialog = page.getByRole('dialog', { name: 'إعدادات شريط المتابعة' });
    await dialog.getByLabel('المحددات النشطة').uncheck();
    await dialog.getByRole('button', { name: 'حفظ التفضيلات' }).click();
    await page.reload();
    await page.getByRole('button', {name: /^الحساب /}).click();
    await page.getByRole('button', {name:'إعدادات شريط المتابعة'}).click();
    await expect(dialog.getByLabel('المحددات النشطة')).not.toBeChecked();
    expect((await page.request.patch('/api/v1/work-focus/' + id, { headers, data: { revision, state: 'CLOSED' } })).ok()).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('broadcast lock preserves the internal ticker outside graphics and on-air screens', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.collections.broadcastState = [{ c: 'broadcastState', id: 'singleton', v: 1, p: 0, d: { liveLock: true } }];
        data.collections.notifications = [];
        data.collections.news = [];
        const at = new Date(Date.now() - 60000).toISOString();
        data.collections.wires = [{ c: 'wires', id: 'wire-lock', v: 1, p: 0, d: {
          id: 'wire-lock', title: 'موجز داخلي للمحرر', sourceId: 'source-lock', sourceName: 'المصدر التجريبي',
          summary: '', publishedAt: at, fetchedAt: at,
        } }];
        await route.fulfill({ response, json: data });
      });
      await page.route('**/api/v1/announcements', route => route.fulfill({ json: { rows: [] } }));
    },
  });
  try {
    const strip = page.getByRole('region', { name: 'شريط المتابعة' });
    const lock = page.getByRole('button', { name: 'قفل البث المباشر مفعّل', pressed: true });
    await expect(lock).toBeVisible();
    await expect(strip).toContainText('موجز داخلي للمحرر');
    for (const path of ['/breaking', '/on-air', '/wires']) {
      await page.goto(path);
      await expect(lock).toBeVisible();
      if (path === '/wires') await expect(strip).toContainText('موجز داخلي للمحرر');
      else await expect(strip).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally { await page.goto('/'); await close(); }
});

test('ticker rotates five headlines per source, retains a place across an alert and respects personal visibility', async ({browser}, info) => {
  let incoming = false;
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.collections.news = [];
        data.collections.notifications = [];
        data.collections.wires = Array.from({ length: 14 }, (_, index) => {
          const id = 'wire-ticker-' + index;
          const date = new Date(Date.now() - 60000 * (index + 1)).toISOString();
          return { c: 'wires', id, v: 1, p: index, d: {
            id, sourceId: index < 11 ? 'src-a' : 'src-b', sourceName: index < 11 ? 'وكالة الساحل' : 'وكالة المدينة',
            title: 'تحديث ' + (index + 1) + ' حول استعدادات المدينة لافتتاح معرض الكتاب السنوي',
            summary: '', publishedAt: date, fetchedAt: date,
          } };
        });
        await route.fulfill({ response, json: data });
      });
      await page.route('**/api/v1/announcements', route => route.fulfill({ json: { rows: incoming ? [{
        id: 'demo-notice', title: 'موعد الاجتماع', authorId: 'other', isRecipient: true, body: 'للمراجعة',
        createdAt: new Date(Date.now() - 60000).toISOString(), priority: 'normal', requiresAcknowledgment: false,
      }] : [] } }));
    },
  });
  try {
    const strip = page.getByRole('region', { name: 'شريط المتابعة' });
    await expect(strip).toContainText('وكالة الساحل');
    const next = strip.getByRole('button', { name: 'العنوان التالي' });
    await strip.getByRole('button', { name: 'إيقاف الشريط مؤقتًا' }).click();
    for (let i = 2; i <= 5; i++) {
      await next.click();
      await expect(strip).toContainText('تحديث ' + i + ' ');
    }
    await next.click();
    await expect(strip).toContainText('تحديث 12 ');
    await expect(strip).toContainText('وكالة المدينة');
    await page.screenshot({ path: info.outputPath('ticker-desktop.png'), animations: 'disabled' });
    await page.setViewportSize({width: 360, height: 800});
    expect(await strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('ticker-mobile.png'), animations: 'disabled' });
    await strip.getByRole('button', { name: 'استئناف الشريط' }).click();
    await page.mouse.move(40, 520);
    incoming = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    // Mandatory announcement dialog retains focus until the announcement is withdrawn.
    await expect(page.locator('.follow-strip')).toContainText('موعد الاجتماع');
    incoming = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(strip).toContainText('تحديث 12 ');
    await strip.getByRole('button', { name: 'إعدادات شريط المتابعة' }).click();
    const dialog = page.getByRole('dialog', { name: 'إعدادات شريط المتابعة' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('.aiw-launcher')).toBeHidden();
    await page.screenshot({ path: info.outputPath('ticker-settings.png'), animations: 'disabled' });
    const limit = dialog.getByLabel('عدد العناوين من كل مصدر');
    await limit.selectOption('10');
    await page.reload();
    await expect(strip.locator('.follow-index')).toContainText('/ 10');
    await strip.getByRole('button', { name: 'آخر عناوين الشريط' }).click();
    const recent = page.getByRole('dialog', { name: 'آخر عناوين الشريط' });
    await expect(recent.getByRole('listitem')).toHaveCount(13);
    await expect(recent.getByRole('listitem').first()).toContainText('تحديث 1 ');
    await page.keyboard.press('Escape');
    await strip.getByRole('button', { name: 'إعدادات شريط المتابعة' }).click();
    await expect(limit).toHaveValue('10');
    await limit.selectOption('3');
    await dialog.getByRole('button', { name: 'إلغاء' }).click();
    await strip.getByRole('button', { name: 'إعدادات شريط المتابعة' }).click();
    await expect(limit).toHaveValue('10');
    await dialog.getByLabel('إظهار شريط المتابعة').uncheck();
    await dialog.getByRole('button', { name: 'حفظ التفضيلات' }).click();
    await expect(strip).toHaveCount(0);
    await page.reload();
    await page.setViewportSize({width: 1366, height: 768});
    await page.getByRole('button', {name: /^الحساب /}).click();
    await expect(strip).toHaveCount(0);
    await page.getByRole('button', {name:'إعدادات شريط المتابعة'}).click();
    await dialog.getByRole('button', {name:'استعادة الافتراضي'}).click();
    await dialog.getByRole('button', {name:'حفظ التفضيلات'}).click();
    await expect(strip).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.goto('/'); await close(); }
});

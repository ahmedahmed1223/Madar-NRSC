import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { DEMO_PASSWORD, enterWorkspace, signIn, stationDay } from './helpers';

test('an employee records several achievements in one daily batch', async ({ browser }) => {
  // Synthetic routes must reach Playwright even when WebKit would intercept them via the PWA.
  const staff = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const page = staff.page;
    await page.goto('/work-log');
    await expect(page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
    const today = await stationDay(page);
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    // The entry path below uses the real API. Add a completed task to the listing response
    // so the browser contract also covers an automatic row alongside manual entries.
    await page.route('**/api/v1/work-log/rows?*', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const data = await response.json();
      const params = new URL(route.request().url()).searchParams;
      if ((!params.has('kind') || params.get('kind') === 'task') && !params.get('q')) {
        data.items.push({
          key: 'automatic:completed-test-task', employeeId: user.id, title: 'مهمة مكتملة في الجدول', workDate: today,
          activityAt: today + 'T12:00:00Z', kind: 'task', status: 'completed',
        });
        data.pagination.total++;
      }
      await route.fulfill({ response, json: data });
    });
    await page.getByLabel('تاريخ العمل').fill(today);
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const batch = page.getByRole('group').filter({ has: page.getByLabel('ملخص الإنجاز *', { exact: true }) });
    for (const [index, summary] of ['الإنجاز التجريبي الأول', 'الإنجاز التجريبي الثاني'].entries()) {
      const item = batch.nth(index);
      const required = item.locator('input[required]');
      await required.nth(0).fill('مادة اختبار السجل');
      await item.getByLabel('ملخص الإنجاز *', { exact: true }).fill(summary);
    }
    const optionalLink = batch.nth(0).getByRole('button', { name: 'ربط بسجل في مدار (اختياري)', exact: true });
    await expect(optionalLink).toHaveAttribute('aria-expanded', 'false');
    const linkKind = batch.nth(0).getByRole('combobox', { name: 'نوع السجل', exact: true });
    const linkedRecord = batch.nth(0).getByRole('combobox', { name: 'السجل المرتبط', exact: true });
    await expect(linkKind).toHaveCount(0);
    await optionalLink.click();
    await linkKind.selectOption({ label: 'مهمة' });
    await expect(linkedRecord).toBeVisible();
    await linkKind.selectOption({ label: 'بدون مرجع' });
    await expect(linkedRecord).toHaveCount(0);
    await batch.nth(0).getByRole('button', { name: 'إزالة الإنجاز', exact: true }).click();
    const removal = page.getByRole('alertdialog', { name: 'إزالة إنجاز من المسودة' });
    await removal.getByRole('button', { name: 'متابعة الإدخال', exact: true }).click();
    await expect(batch.nth(0).getByLabel('ملخص الإنجاز *', { exact: true })).toHaveValue('الإنجاز التجريبي الأول');
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const surplus = batch.nth(2);
    await surplus.getByLabel('ملخص الإنجاز *', { exact: true }).fill('بند تجريبي للحذف من المسودة');
    await surplus.getByRole('button', { name: 'إزالة الإنجاز', exact: true }).click();
    await removal.getByRole('button', { name: 'إزالة الإنجاز', exact: true }).click();
    await expect(batch).toHaveCount(2);
    await page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت دفعة الإنجازات' })).toBeVisible();
    await expect(page.getByText('الإنجاز التجريبي الأول', { exact: true })).toBeVisible();
    await expect(page.getByText('الإنجاز التجريبي الثاني', { exact: true })).toBeVisible();
    const table = page.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
    await expect(table.getByRole('row').filter({ hasText: 'مهمة مكتملة في الجدول' })).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: 'الإنجاز التجريبي الثاني' }).getByRole('button', { name: 'التفاصيل' })).toBeVisible();
    await page.getByRole('combobox', { name: 'نوع العمل', exact: true }).selectOption('task');
    await expect(table.getByRole('row').filter({ hasText: 'مهمة مكتملة في الجدول' })).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: 'الإنجاز التجريبي الثاني' })).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.getByRole('combobox', { name: 'نوع العمل', exact: true }).selectOption('manual');
    await expect(table.getByRole('row').filter({ hasText: 'الإنجاز التجريبي الثاني' })).toBeVisible();
    expect(await table.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    const listing = page.getByRole('region', { name: 'الإنجازات السابقة' });
    const search = listing.getByLabel('البحث في سجل العمل', { exact: true });
    await search.fill('الانجاز التجريبي الثاني');
    await expect(listing.getByText('الإنجاز التجريبي الثاني', { exact: true })).toBeVisible();
    await expect(listing.getByText('الإنجاز التجريبي الأول', { exact: true })).toHaveCount(0);
    await listing.getByRole('combobox', { name: 'ترتيب السجل', exact: true }).selectOption('title');
    await listing.getByText('تصفية إضافية', { exact: true }).click();
    await listing.getByText('وقت التسجيل أو الإنجاز', { exact: true }).click();
    await listing.getByLabel('من وقت', { exact: true }).fill('00:00');
    await listing.getByLabel('إلى وقت', { exact: true }).fill('23:59');
    await expect(listing.getByRole('rowheader').getByText(/^\d{2}:\d{2}$/)).toBeVisible();
    await listing.getByRole('button', { name: 'مسح التصفية', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByRole('tab', { name: 'تقرير إنجازي', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'تقرير إنجازي', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('custom');
    await page.getByLabel('من تاريخ', { exact: true }).fill(today);
    await page.getByLabel('إلى تاريخ', { exact: true }).fill(today);
    await page.getByRole('combobox', { name: 'مصدر الإنجاز', exact: true }).selectOption('manual');
    await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    const report = page.getByRole('region', { name: 'تفاصيل الإنجازات' });
    await expect(report.getByText('الإنجاز التجريبي الأول', { exact: true })).toBeVisible();
    await expect(report.getByText('الإنجاز التجريبي الثاني', { exact: true })).toBeVisible();
    const reportSearch = page.getByLabel('بحث تقرير الإنجاز', { exact: true });
    await reportSearch.fill('الانجاز التجريبي الاول');
    await page.getByRole('combobox', { name: 'ترتيب نتائج التقرير', exact: true }).selectOption('title');
    await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    await expect(report.getByText('الإنجاز التجريبي الأول', { exact: true })).toBeVisible();
    await expect(report.getByText('الإنجاز التجريبي الثاني', { exact: true })).toHaveCount(0);
    await reportSearch.clear();
    await page.getByRole('combobox', { name: 'مصدر الإنجاز', exact: true }).selectOption('cg');
    await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click();
    await expect(report.getByText('لا توجد إنجازات تطابق الفترة والمصدر المحددين.')).toBeVisible();
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    await expect(listing.getByText('مهمة مكتملة في الجدول', { exact: true })).toBeVisible();
    await expect(listing.getByRole('checkbox', { name: 'تحديد الإنجاز: مهمة مكتملة في الجدول' })).toHaveCount(0);
    await listing.getByRole('checkbox', { name: 'تحديد إنجازات الصفحة', exact: true }).check();
    await listing.getByRole('button', { name: 'حذف المحدد (2)', exact: true }).click();
    const selectedDeletion = page.getByRole('alertdialog', { name: 'حذف الإنجازات المحددة' });
    await selectedDeletion.getByRole('button', { name: 'حذف الإنجازات', exact: true }).click();
    await expect(page.getByText('تأكّد حذف 2 من أصل 2 في سجل العمل.', { exact: true })).toBeVisible();
    await expect(listing.getByText('الإنجاز التجريبي الأول', { exact: true })).toHaveCount(0);
    await expect(listing.getByText('مهمة مكتملة في الجدول', { exact: true })).toBeVisible();
  } finally {
    await staff.close();
  }
});

for (const width of [390, 1440]) test(`a manager records and remembers a confirmed delegated achievement at ${width}px`, async ({ browser }) => {
  const mobile = width === 390 ? await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' }) : undefined;
  const manager = mobile ? { page: await mobile.newPage(), close: () => mobile.close() }
    : await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const label = 'إنجاز وثّقه مدير القسم ' + width;
  if (mobile) {
    await manager.page.goto('/');
    await manager.page.locator('#login-email').fill('admin@akhbar.tv');
    await manager.page.locator('#login-password').fill(DEMO_PASSWORD);
    await manager.page.locator('button[type=submit]').click();
    await enterWorkspace(manager.page);
  }
  const employee = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { user } = await (await employee.page.request.get('/api/v1/auth/me')).json();
    if (width === 1440) {
      const api = manager.page.request;
      const { collections } = await (await api.get('/api/v1/data')).json();
      const target = collections.users.find((row: { id: string }) => row.id === user.id);
      const fillers = Array.from({ length: 30 }, (_, index) => {
        const id = 'work-log-picker-filler-' + index;
        return { c: 'users', id, op: 'upsert', baseV: 0, p: -100 - index,
          d: { ...target.d, id, username: id, email: id + '@example.test', fullName: 'موظف تجريبي ' + index } };
      });
      const response = await api.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: fillers } });
      const { results } = await response.json();
      expect(results).toHaveLength(30);
      for (const result of results) expect(result).toMatchObject({ ok: true });
      const { rows } = await (await api.get('/api/v1/work-log/recipients')).json();
      expect(rows).toHaveLength(30);
      expect(rows.map((item: { id: string }) => item.id)).not.toContain(user.id);
    }
    await employee.page.goto('/work-log');
    await expect(employee.page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
    await expect(employee.page.getByRole('button', { name: 'إنجاز لموظف', exact: true })).toHaveCount(0);
    await manager.page.goto('/work-log');
    await manager.page.getByRole('button', { name: 'إنجاز لموظف', exact: true }).click();
    const search = manager.page.getByRole('searchbox', { name: 'بحث: الموظف', exact: true });
    const choice = manager.page.getByRole('combobox', { name: 'الموظف', exact: true });
    const recent = manager.page.getByRole('button', { name: /آخر موظف أُضيف له إنجاز/ });
    await expect(search).toBeVisible({ timeout: 2500 });
    await expect(recent).toHaveCount(0);
    await search.fill(user.fullName.split(' ')[0].slice(0, -1));
    await search.press('Enter');
    await expect(choice.getByRole('option', { name: new RegExp(user.fullName) })).toHaveCount(1);
    await choice.selectOption(user.id);
    await expect(manager.page.getByText('تُسجّل لـ ' + user.fullName, { exact: true })).toBeVisible();
    const today = await stationDay(manager.page);
    await manager.page.getByLabel('تاريخ العمل').fill(today);
    await manager.page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const row = manager.page.getByRole('group', { name: 'إنجاز 1', exact: true });
    await row.locator('input[required]').first().fill('مادة موثّقة بالنيابة');
    await row.getByLabel('ملخص الإنجاز *', { exact: true }).fill(label);
    // Searching for another employee must not submit the batch already being edited.
    await search.press('Enter');
    await expect(row.getByLabel('ملخص الإنجاز *', { exact: true })).toHaveValue(label);
    const save = manager.page.getByRole('button', { name: 'حفظ الدفعة', exact: true });
    await manager.page.route('**/api/v1/work-log/entries', route => route.fulfill({ status: 503, json: { error: 'تعذّر الحفظ للاختبار' } }));
    await save.click();
    await expect(manager.page.getByRole('alert').getByText('تعذّر الحفظ للاختبار', { exact: false })).toBeVisible();
    await expect(recent).toHaveCount(0);
    await manager.page.unroute('**/api/v1/work-log/entries');
    await save.click();
    await expect(manager.page.getByRole('status').filter({ hasText: 'حُفظت دفعة الإنجازات للموظف' })).toBeVisible();
    await manager.page.reload();
    await manager.page.getByRole('button', { name: 'إنجاز لموظف', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(recent).toContainText(user.fullName);
    await expect(choice).toHaveValue('');
    expect((await recent.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    if (!mobile) {
      const details = '**/api/v1/work-log/recipients/' + encodeURIComponent(user.id);
      await manager.page.route(details, async route => {
        const response = await route.fetch();
        const result = await response.json();
        await route.fulfill({ response, json: { ...result, recipient: { ...result.recipient, id: 'another-employee' } } });
      });
      await recent.click();
      await expect(manager.page.getByRole('alert').filter({ hasText: 'تعذّر التحقق من هوية الموظف' })).toBeVisible();
      await expect(choice).toHaveValue('');
      await manager.page.unroute(details);
    }
    if (mobile) await recent.tap();
    else { await recent.focus(); await manager.page.keyboard.press('Enter'); }
    await expect(choice).toHaveValue(user.id);
    await employee.page.reload();
    await employee.page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    await expect(employee.page.getByText(label, { exact: true })).toBeVisible();
    if (width === 1440) {
      const api = manager.page.request;
      const stored = await manager.page.evaluate(() => Object.entries(sessionStorage)
        .find(([key]) => key.startsWith('madar:work-log:last-recipient:')));
      expect(stored?.[1]).toBe(user.id);
      const { collections } = await (await api.get('/api/v1/data')).json();
      const target = collections.users.find((row: { id: string }) => row.id === user.id);
      const setActive = async (active: boolean, baseV: number) =>
        (await (await api.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
          { c: 'users', id: user.id, op: 'upsert', baseV, d: { ...target.d, isActive: active } },
        ] } })).json()).results[0];
      const revoked = await setActive(false, target.v);
      expect(revoked).toMatchObject({ ok: true });
      try {
        await manager.page.reload();
        await manager.page.getByRole('button', { name: 'إنجاز لموظف', exact: true }).click();
        await expect.poll(() => manager.page.evaluate(() => Object.keys(sessionStorage)
          .some(key => key.startsWith('madar:work-log:last-recipient:')))).toBe(false);
        await expect(recent).toHaveCount(0);
        await expect(choice).toHaveValue('');
      } finally {
        expect(await setActive(true, revoked.row.v)).toMatchObject({ ok: true });
      }
      await manager.page.getByRole('button', { name: /^الحساب / }).click();
      await manager.page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
      await expect(manager.page.locator('#login-email')).toBeVisible();
      await manager.page.evaluate(([key, id]) => sessionStorage.setItem(key, id), stored!);
      await manager.page.locator('#login-email').fill('reporter@akhbar.tv');
      await manager.page.locator('#login-password').fill(DEMO_PASSWORD);
      await manager.page.locator('button[type=submit]').click();
      await enterWorkspace(manager.page);
      await manager.page.goto('/work-log');
      await expect(manager.page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
      await expect(manager.page.getByRole('button', { name: 'إنجاز لموظف', exact: true })).toHaveCount(0);
      await expect(recent).toHaveCount(0);
    }
  } finally {
    await employee.page.context().close();
    await manager.close();
  }
});

test('work log requests real pages and keeps personal totals across page sizes', async ({ browser }) => {
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const page = staff.page;
    const filters = { headers: { 'X-NRCS-Client': 'web' } };
    const setup = await page.request.get('/api/v1/work-log?metadataOnly=1');
    expect(setup.ok()).toBe(true);
    const { configuration } = await setup.json();
    const template = configuration.templates[0];
    const title = 'اختبار ترقيم سجل العمل ' + Date.now();
    const workDate = await stationDay(page);
    const submitted = await page.request.post('/api/v1/work-log/entries', {
      ...filters, data: { workDate, entries: Array.from({ length: 26 }, (_, index) => ({
        templateId: template.id, values: { subject: title + ' ' + String(index + 1).padStart(2, '0'), result: title },
      })) },
    });
    expect(submitted.status(), await submitted.text()).toBe(201);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/work-log');
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    const listing = page.getByRole('region', { name: 'الإنجازات السابقة' });
    await listing.getByRole('searchbox', { name: 'البحث في سجل العمل' }).fill(title);
    await expect(listing.getByRole('rowheader')).toHaveCount(25);
    const nextPage = listing.getByRole('button', { name: 'الصفحة التالية' });
    await nextPage.click();
    await expect(listing.getByRole('rowheader')).toHaveCount(1);
    await expect(nextPage).toBeDisabled();
    await listing.getByRole('combobox', { name: 'نتائج في الصفحة' }).selectOption('50');
    await expect(listing.getByRole('rowheader')).toHaveCount(26);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await page.getByRole('tab', { name: 'تقرير إنجازي', exact: true }).click();
    await page.getByRole('combobox', { name: 'مصدر الإنجاز' }).selectOption('manual');
    await page.getByRole('searchbox', { name: 'بحث تقرير الإنجاز' }).fill(title);
    await page.getByRole('button', { name: 'عرض التقرير' }).click();
    const details = page.getByRole('region', { name: 'تفاصيل الإنجازات' });
    await expect(details.getByRole('listitem')).toHaveCount(25);
    await expect(details.getByRole('definition').filter({ hasText: /^(26|٢٦)$/ })).toBeVisible();
    await details.getByRole('button', { name: 'الصفحة التالية' }).click();
    await expect(details.getByRole('listitem')).toHaveCount(1);
    await expect(details.getByRole('definition').filter({ hasText: /^(26|٢٦)$/ })).toBeVisible();
  } finally {
    await staff.close();
  }
});

test('an employee edits and removes a manual achievement, with ownership and stale-version checks', async ({ browser }) => {
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  const other = await signIn(browser, 'admin@akhbar.tv');
  try {
    const { page } = staff;
    const headers = { 'X-NRCS-Client': 'web' };
    const today = await stationDay(page);
    const { configuration } = await (await page.request.get('/api/v1/work-log?metadataOnly=1')).json();
    const title = 'إنجاز يدوي قابل للتعديل ' + Date.now();
    const created = await page.request.post('/api/v1/work-log/entries', { headers, data: {
      workDate: today, entries: [{ templateId: configuration.templates[0].id, values: { subject: 'مادة للتجربة', result: title } }],
    } });
    expect(created.status(), await created.text()).toBe(201);
    const listing = await (await page.request.get('/api/v1/work-log/rows?q=' + encodeURIComponent(title))).json();
    const entry = listing.items[0].entry;
    const path = '/api/v1/work-log/entries/' + entry.id;
    expect((await other.page.request.delete(path, { headers, data: { version: entry.version } })).status()).toBe(404);
    expect((await other.page.request.patch(path, { headers, data: { version: entry.version, values: { result: 'تعديل غير مسموح' } } })).status()).toBe(404);

    await page.goto('/work-log');
    const row = page.getByRole('row').filter({ hasText: title });
    await expect(page.getByRole('heading', { name: 'تسجيل إنجاز جديد' })).toBeVisible();
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    await row.getByRole('button', { name: 'تعديل الإنجاز' }).click();
    const editor = page.getByRole('dialog', { name: 'تعديل الإنجاز' });
    const updated = 'إنجاز تم تعديله ' + Date.now();
    await editor.getByLabel('ملخص الإنجاز *', { exact: true }).fill(updated);
    await editor.getByRole('button', { name: 'حفظ التعديل' }).click();
    await expect(page.getByRole('row').filter({ hasText: updated })).toBeVisible();
    expect((await page.request.delete(path, { headers, data: { version: entry.version } })).status()).toBe(409);
    await page.getByRole('row').filter({ hasText: updated }).getByRole('button', { name: 'حذف الإنجاز' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف الإنجاز' }).click();
    await expect(page.getByRole('row').filter({ hasText: updated })).toHaveCount(0);
    const absent = await (await page.request.get('/api/v1/work-log/rows?q=' + encodeURIComponent(updated))).json();
    expect(absent.items).toEqual([]);
  } finally {
    await staff.close();
    await other.close();
  }
});

test('authorized Work Log registry and analytical filters are searchable without applying typed queries', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1280, height: 940 } });
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { page } = manager;
    const { configuration } = await (await staff.page.request.get('/api/v1/work-log?metadataOnly=1')).json();
    const template = configuration.templates[0];
    const field = template.fields[0];
    await page.goto('/work-log-reports');
    const filters = page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    const { user } = await (await staff.page.request.get('/api/v1/auth/me')).json();
    const employeeFragment = user.fullName.split(' ')[0].slice(0, -1);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileFilters = page.getByRole('button', { name: /^البحث والتصفية/ });
    await expect(mobileFilters).toHaveAttribute('aria-expanded', 'false');
    await mobileFilters.click();
    await expect(page.getByRole('button', { name: /^طي التصفية/ })).toHaveAttribute('aria-expanded', 'true');
    const additional = page.locator('details').filter({ has: page.getByText(/^تصفية إضافية/) });
    await expect(additional).toBeVisible();
    await additional.getByText('تصفية إضافية', { exact: true }).click();
    const rowEmployee = additional.getByRole('combobox', { name: 'الموظف', exact: true });
    const rowDepartmentSearch = additional.getByRole('searchbox', { name: 'بحث: القسم', exact: true });
    const rowDepartmentId = await rowDepartmentSearch.getAttribute('aria-controls');
    const rowDepartment = page.locator('select[id="' + rowDepartmentId + '"]');
    const reportRequests: URL[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/v1/work-log' || url.pathname === '/api/v1/work-log/rows') reportRequests.push(url);
    });
    const rowEmployeeSearch = additional.getByRole('searchbox', { name: 'بحث: الموظف', exact: true });
    await expect(rowEmployeeSearch).toBeVisible({ timeout: 3000 });
    await rowEmployeeSearch.fill(employeeFragment);
    await expect(rowEmployee).toHaveValue('');
    expect(reportRequests.some(url => url.searchParams.has('employeeId'))).toBe(false);
    await expect(rowEmployee.getByRole('option', { name: 'كل الموظفين', exact: true })).toHaveCount(1);
    const departmentOption = rowDepartment.locator('option[value="' + configuration.departmentId + '"]');
    await expect(departmentOption).toHaveCount(1);
    await rowDepartmentSearch.fill('—غير مطابق—');
    await expect(departmentOption).toHaveCount(0);
    await expect(rowDepartment.getByRole('option', { name: 'كل الأقسام', exact: true })).toHaveCount(1);
    await expect(rowDepartment).toHaveValue('');
    const rowFiltered = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/work-log/rows') && url.searchParams.get('employeeId') === user.id && url.searchParams.get('page') === '1';
    });
    await rowEmployee.selectOption(user.id);
    expect((await rowFiltered).ok()).toBe(true);
    await rowEmployee.selectOption('');

    await page.setViewportSize({ width: 1440, height: 940 });
    const department = filters.getByRole('combobox', { name: 'القسم', exact: true });
    const employee = filters.getByRole('combobox', { name: 'الموظف', exact: true });
    const departmentLabel = await department.locator('option[value="' + configuration.departmentId + '"]').innerText();
    const departmentSearch = filters.getByRole('searchbox', { name: 'بحث: القسم', exact: true });
    await departmentSearch.fill(departmentLabel.trim().split(/\s+/).at(-1)!.slice(0, -1));
    await departmentSearch.press('Enter');
    await expect(department).toHaveValue('');
    await expect(department.getByRole('option', { name: 'كل الأقسام المتاحة', exact: true })).toHaveCount(1);
    await department.selectOption(configuration.departmentId);
    await filters.getByRole('searchbox', { name: 'بحث: الموظف', exact: true }).fill(employeeFragment);
    await employee.selectOption(user.id);
    await filters.getByRole('combobox', { name: 'نموذج الإنجاز' }).selectOption(template.id);
    await filters.getByRole('combobox', { name: 'الحقل المخصص' }).selectOption(field.id);
    expect(reportRequests.some(url => url.pathname === '/api/v1/work-log' &&
      (url.searchParams.has('employeeId') || url.searchParams.has('departmentId')))).toBe(false);
    await department.selectOption('');
    await expect(employee).toHaveValue('');
    await expect(filters.getByRole('combobox', { name: 'نموذج الإنجاز' })).toHaveValue('');
    await expect(filters.getByRole('combobox', { name: 'الحقل المخصص' })).toHaveValue('');
    await department.selectOption(configuration.departmentId);
    await filters.getByRole('combobox', { name: 'نموذج الإنجاز' }).selectOption(template.id);
    await employee.selectOption(user.id);
    const applied = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/work-log') && url.searchParams.get('employeeId') === user.id &&
        url.searchParams.get('departmentId') === configuration.departmentId && url.searchParams.get('templateId') === template.id;
    });
    await filters.getByRole('button', { name: 'عرض التقرير' }).click();
    expect((await applied).ok()).toBe(true);
  } finally {
    // These reporting-only pages do not acquire editing locks.
    await Promise.all([manager.page.context().close(), staff.page.context().close()]);
  }
});

test('a manager builds a scoped report from department fields, exports its values and previews the printout', async ({ browser }, info) => {
  const manager = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1280, height: 940 } });
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { page } = manager;
    const headers = { 'X-NRCS-Client': 'web' };
    const { configuration } = await (await staff.page.request.get('/api/v1/work-log?metadataOnly=1')).json();
    const template = { id: 'report-test-model', title: 'تغطيات اليوم', reviewRequired: false, fields: [
      { id: 'subject', label: 'العنوان', kind: 'text', required: true },
      { id: 'coverage', label: 'نوع التغطية', kind: 'choice', options: ['ميدانية', 'استديو'], required: true },
      { id: 'clips', label: 'عدد المواد', kind: 'number' },
    ] };
    const updatedConfig = await page.request.put('/api/v1/work-log/configuration', { headers, data: {
      departmentId: configuration.departmentId, graceDays: 2, templates: [...configuration.templates, template],
    } });
    expect(updatedConfig.status(), await updatedConfig.text()).toBe(200);
    const workDate = await stationDay(page);
    const submitted = await staff.page.request.post('/api/v1/work-log/entries', { headers, data: { workDate, entries: [
      { templateId: template.id, values: { subject: 'تغطية تجريبية أولى', coverage: 'ميدانية', clips: 7 } },
      { templateId: template.id, values: { subject: 'تغطية تجريبية ثانية', coverage: 'استديو', clips: 5 } },
    ] } });
    expect(submitted.status(), await submitted.text()).toBe(201);
    const staffReport = await (await staff.page.request.get('/api/v1/work-log?includeRows=0&templateId=' + template.id)).json();
    expect(staffReport.canReport).toBe(false);
    expect(staffReport.report.customFields).toEqual([]);

    await page.goto('/work-log-reports');
    const filters = page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    await filters.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(configuration.departmentId);
    await filters.getByRole('combobox', { name: 'نموذج الإنجاز' }).selectOption(template.id);
    await filters.getByRole('button', { name: 'عرض التقرير' }).click();
    const graph = page.getByRole('combobox', { name: 'عرض الرسم البياني حسب' });
    const results = page.getByRole('region', { name: 'نتائج تقرير سجل العمل' });
    for (const [group, label] of [['departments', 'حسب القسم'], ['employees', 'حسب الموظف'], ['stations', 'حسب المحطة']]) {
      await graph.selectOption(group);
      await expect(results.getByRole('figure', { name: label }).getByRole('definition')).toHaveText(/^(2|٢)$/);
    }
    const category = graph.getByRole('option', { name: /نوع التغطية/ });
    await graph.selectOption(await category.getAttribute('value') ?? '');
    await expect(results.getByText('ميدانية', { exact: true })).toBeVisible();
    await expect(results.getByText('استديو', { exact: true })).toBeVisible();
    await results.screenshot({ path: info.outputPath('work-log-report-chart.png') });
    const numeric = graph.getByRole('option', { name: /عدد المواد/ });
    await graph.selectOption(await numeric.getAttribute('value') ?? '');
    await page.getByRole('combobox', { name: 'الحساب الرقمي' }).selectOption('average');
    await expect(results.getByRole('figure', { name: /المتوسط اليومي/ })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير CSV' }).click();
    const csv = await readFile((await (await download).path())!, 'utf8');
    expect(csv).toContain('"المتوسط","6"');
    expect(csv).toContain('"تغطيات اليوم"');
    await page.getByRole('button', { name: 'معاينة الطباعة' }).click();
    await expect(page.getByRole('dialog', { name: 'معاينة الطباعة' })).toBeVisible();
    await expect(page.frameLocator('iframe[title="معاينة المستند — تقرير سجل العمل"]').getByText('نتائج تقرير سجل العمل')).toBeVisible();
    await page.keyboard.press('Escape');
    await filters.getByRole('combobox', { name: 'الحقل المخصص' }).selectOption('coverage');
    await filters.getByRole('searchbox', { name: 'البحث في الحقل المحدد' }).fill('ميدانية');
    await filters.getByRole('button', { name: 'عرض التقرير' }).click();
    const categoryAfterFilter = graph.getByRole('option', { name: /نوع التغطية/ });
    await graph.selectOption(await categoryAfterFilter.getAttribute('value') ?? '');
    await expect(results.getByText('ميدانية', { exact: true })).toBeVisible();
    await expect(results.getByText('استديو', { exact: true })).toHaveCount(0);
  } finally {
    await manager.close();
    await staff.close();
  }
});

test('the three mobile tabs separate entry, saved achievements, and the personal report', async ({ browser }) => {
  const employee = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 320, height: 820 } });
  try {
    const { page } = employee;
    const { configuration } = await (await page.request.get('/api/v1/work-log?metadataOnly=1')).json();
    const today = await stationDay(page);
    const yesterday = addDaysIso(today, -1);
    const captions = ['إنجاز اليوم في تبويب مستقل', 'إنجاز الأمس في تبويب مستقل'];
    for (const [index, date] of [today, yesterday].entries()) {
      const response = await page.request.post('/api/v1/work-log/entries', { headers: { 'X-NRCS-Client': 'web' }, data: {
        workDate: date, entries: [{ templateId: configuration.templates[0].id, values: { subject: 'بيانات اختبار التبويبات', result: captions[index] } }],
      } });
      expect(response.status(), await response.text()).toBe(201);
    }
    await page.goto('/work-log');
    const logTabs = page.getByRole('tablist', { name: 'أقسام سجل العمل' });
    const add = logTabs.getByRole('tab', { name: 'إضافة إنجاز', exact: true });
    const history = logTabs.getByRole('tab', { name: 'الإنجازات السابقة', exact: true });
    const personal = logTabs.getByRole('tab', { name: 'تقرير إنجازي', exact: true });
    await expect(logTabs.getByRole('tab')).toHaveText(['إضافة إنجاز', 'الإنجازات السابقة', 'تقرير إنجازي']);
    for (const tab of [add, history, personal]) await expect(tab).toBeVisible();
    await expect(add).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'إضافة إنجاز', exact: true })).toBeVisible();
    await add.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(history).toBeFocused();
    const selector = page.getByRole('combobox', { name: 'عرض سجل العمل' });
    await selector.selectOption('all');
    await page.getByRole('searchbox', { name: 'البحث في سجل العمل' }).fill('في تبويب مستقل');
    await expect(page.getByText(captions[0], { exact: true })).toBeVisible();
    await expect(page.getByText(captions[1], { exact: true })).toBeVisible();
    await selector.selectOption('custom');
    await page.getByLabel('بداية الفترة', { exact: true }).fill(yesterday);
    await page.getByLabel('نهاية الفترة', { exact: true }).fill(yesterday);
    await expect(page.getByText(captions[1], { exact: true })).toBeVisible();
    await expect(page.getByText(captions[0], { exact: true })).toHaveCount(0);

    await personal.click();
    await expect(personal).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'تقرير إنجازي', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('today');
    await page.getByRole('searchbox', { name: 'بحث تقرير الإنجاز' }).fill('في تبويب مستقل');
    await page.getByRole('button', { name: 'عرض التقرير' }).click();
    await expect(page.getByText(captions[0], { exact: true })).toBeVisible();
    await expect(page.getByText(captions[1], { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally {
    await employee.close();
  }
});

test('missing work log setup points the employee and manager to their next step', async ({ browser }) => {
  for (const email of ['journalist@akhbar.tv', 'admin@akhbar.tv']) {
    const { page, close } = await signIn(browser, email, { serviceWorkers: 'block' });
    try {
      await page.route('**/api/v1/work-log?metadataOnly=1', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), configuration: null } });
      });
      await page.goto('/work-log');
      const warning = page.getByRole('status').filter({ hasText: 'التسجيل اليدوي غير مهيّأ لهذا الحساب' });
      await expect(warning).toBeVisible();
      const setup = warning.getByRole('button', { name: 'فتح إعدادات سجل العمل' });
      if (email === 'admin@akhbar.tv') {
        await setup.click();
        await expect(page).toHaveURL(/\/settings\/work-log$/);
      } else {
        await expect(setup).toHaveCount(0);
        await expect(warning).toContainText('اطلب من مدير القسم');
        await warning.getByRole('button', { name: 'عرض الإنجازات السابقة' }).click();
        await expect(page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true })).toHaveAttribute('aria-selected', 'true');
      }
    } finally {
      await close();
    }
  }
});


test('work log shows assignments and tasks with their actual statuses on a phone', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/work-log/assignments?view=personal', route => route.fulfill({ json: { data: {
      members: [{ id: 'usr-3', name: 'محرر صحفي', departmentName: 'غرفة التحرير' }],
      departments: ['غرفة التحرير'],
      items: [
        { id: 'log-task', kind: 'task', title: 'متابعة تقرير', status: 'IN_PROGRESS', assigneeId: 'usr-3', entityId: 'log-task' },
        { id: 'log-card:step', kind: 'step', title: 'تكليف تغطية', detail: 'تسليم اللقطات', status: 'BLOCKED', assigneeId: 'usr-3', entityId: 'log-card' },
      ],
    } } }));
    await page.goto('/work-log');
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    await page.getByRole('button', { name: 'المهام والتكليفات', exact: true }).click();
    const personal = page.getByRole('region', { name: 'مهامي وتكليفاتي' });
    await expect(personal).toBeVisible();
    await expect(personal.getByRole('listitem').filter({ hasText: 'متابعة تقرير' })).toContainText(/قيد التنفيذ|جار.? التنفيذ/);
    await expect(personal.getByRole('listitem').filter({ hasText: 'تكليف تغطية' })).toContainText(/متعطلة|متوقفة|متعطل/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath('work-log-assignments-phone.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(personal).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('work-log-assignments-desktop.png') });
    await personal.getByText('البحث والتصفية', { exact: true }).click();
    await personal.getByRole('searchbox', { name: 'بحث في مهامي وتكليفاتي' }).fill('تكليف تغطية');
    await expect(personal.getByRole('listitem')).toHaveCount(1);
    await expect(personal.getByRole('listitem')).toContainText('تكليف تغطية');
  } finally {
    await close();
  }
});

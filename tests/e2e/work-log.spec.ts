import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('an employee records several achievements in one daily batch', async ({ browser }) => {
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const page = staff.page;
    await page.goto('/work-log');
    await expect(page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' }).format(new Date());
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
    await page.getByRole('combobox', { name: 'عرض سجل العمل', exact: true }).selectOption('month');
    await page.getByRole('combobox', { name: 'نوع العمل', exact: true }).selectOption('manual');
    await expect(table.getByRole('row').filter({ hasText: 'الإنجاز التجريبي الثاني' })).toBeVisible();
    expect(await table.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    const listing = page.getByRole('region', { name: 'الإنجازات المسجّلة' });
    await listing.getByRole('combobox', { name: 'عرض سجل العمل', exact: true }).selectOption('custom');
    await listing.getByLabel('بداية الفترة', { exact: true }).fill(today);
    await listing.getByLabel('نهاية الفترة', { exact: true }).fill(today);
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
    await page.getByRole('button', { name: 'تقرير إنجازي', exact: true }).click();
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
  } finally {
    await staff.close();
  }
});

test('a manager records an achievement using the employee department form', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const employee = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { user } = await (await employee.page.request.get('/api/v1/auth/me')).json();
    await employee.page.goto('/work-log');
    await expect(employee.page.getByRole('heading', { name: 'سجل العمل', exact: true })).toBeVisible();
    await expect(employee.page.getByRole('button', { name: 'إنجاز لموظف', exact: true })).toHaveCount(0);
    await manager.page.goto('/work-log');
    await manager.page.getByRole('button', { name: 'إنجاز لموظف', exact: true }).click();
    await manager.page.getByRole('searchbox', { name: 'ابحث عن موظف' }).fill(user.fullName);
    await manager.page.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(user.id);
    await expect(manager.page.getByText('تُسجّل لـ ' + user.fullName, { exact: true })).toBeVisible();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' }).format(new Date());
    await manager.page.getByLabel('تاريخ العمل').fill(today);
    await manager.page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const row = manager.page.getByRole('group', { name: 'إنجاز 1', exact: true });
    await row.locator('input[required]').first().fill('مادة موثّقة بالنيابة');
    await row.getByLabel('ملخص الإنجاز *', { exact: true }).fill('إنجاز وثّقه مدير القسم');
    await manager.page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    await expect(manager.page.getByRole('status').filter({ hasText: 'حُفظت دفعة الإنجازات للموظف' })).toBeVisible();
    await employee.page.reload();
    await expect(employee.page.getByText('إنجاز وثّقه مدير القسم', { exact: true })).toBeVisible();
  } finally {
    await employee.close();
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
    const workDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' }).format(new Date());
    const submitted = await page.request.post('/api/v1/work-log/entries', {
      ...filters, data: { workDate, entries: Array.from({ length: 26 }, (_, index) => ({
        templateId: template.id, values: { subject: title + ' ' + String(index + 1).padStart(2, '0'), result: title },
      })) },
    });
    expect(submitted.status(), await submitted.text()).toBe(201);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/work-log');
    const listing = page.getByRole('region', { name: 'الإنجازات المسجّلة' });
    await listing.getByRole('searchbox', { name: 'البحث في سجل العمل' }).fill(title);
    await expect(listing.getByRole('rowheader')).toHaveCount(25);
    const nextPage = listing.getByRole('button', { name: 'الصفحة التالية' });
    await nextPage.click();
    await expect(listing.getByRole('rowheader')).toHaveCount(1);
    await expect(nextPage).toBeDisabled();
    await listing.getByRole('combobox', { name: 'نتائج في الصفحة' }).selectOption('50');
    await expect(listing.getByRole('rowheader')).toHaveCount(26);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await page.getByRole('button', { name: 'تقرير إنجازي', exact: true }).click();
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

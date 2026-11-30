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
    await page.route('**/api/v1/work-log', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const data = await response.json();
      data.completed.push({
        id: 'completed-test-task', employeeId: user.id, title: 'مهمة مكتملة في الجدول', workDate: today,
        completedAt: today + 'T12:00:00Z', source: { kind: 'task', id: 'test-task' },
      });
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

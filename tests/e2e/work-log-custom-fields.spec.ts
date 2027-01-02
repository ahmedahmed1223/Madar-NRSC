import { expect, test } from '@playwright/test';
import { stationTimeZone } from '../../src/shared/dates';
import { departmentIdOf, departmentsOf } from '../../src/shared/departments';
import { stationWall } from '../../src/shared/stationTime';
import { signIn } from './helpers';

test('desktop shortcut opens the personal entry form without submitting any records', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 1366, height: 768 } });
  try {
    const writes: string[] = [];
    const previousPage = page.url();
    page.on('request', request => {
      if (request.url().includes('/api/v1/work-log') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await launcher.getByRole('combobox', { name: /^بحث في/ }).fill('إضافة إنجاز');
    await launcher.getByRole('option').filter({ hasText: 'إنشاء سجل عمل' }).click();
    await expect(page).toHaveURL(/\/work-log$/);
    await expect(page.getByRole('tab', { name: 'إضافة إنجاز' })).toHaveAttribute('aria-selected', 'true');
    expect(writes).toEqual([]);
    await page.goBack();
    await expect(page).toHaveURL(previousPage);
    await page.goForward();
    await expect(page).toHaveURL(/\/work-log$/);
    await expect(page.getByRole('tab', { name: 'إضافة إنجاز' })).toBeVisible();
  } finally { await close(); }
});

test('staff expands a long draft, records tags and searches for a programme by its title', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const settings = collections.settings[0].d;
    const { user } = await (await staff.page.request.get('/api/v1/auth/me')).json();
    const departmentId = departmentIdOf(user, departmentsOf(settings));
    const template = {
      id: 'production-notes', title: 'متابعة إنتاج الحلقة', reviewRequired: false, titleFieldId: 'subject',
      fields: [
        { id: 'summary', label: 'تفاصيل الإنجاز', kind: 'longText', required: true },
        { id: 'subject', label: 'البرنامج', kind: 'reference', referenceKind: 'program', required: true },
        { id: 'delivery', label: 'تم التسليم لقسم', kind: 'reference', referenceKind: 'department', required: true, allowNoReference: true },
        { id: 'tags', label: 'وسوم الإنتاج', kind: 'tags', required: true },
      ],
    };
    const configuration = await admin.page.request.put('/api/v1/work-log/configuration', {
      data: { departmentId, graceDays: 2, requireApproval: false, templates: [template] }, headers: { 'X-NRCS-Client': 'web' },
    });
    expect(configuration.status()).toBe(200);

    const page = staff.page;
    const sourceResponse = await page.request.get('/api/v1/work-log/sources?kind=program');
    expect(sourceResponse.ok()).toBe(true);
    const { rows }: { rows: { id: string; title: string }[] } = await sourceResponse.json();
    expect(rows.length).toBeGreaterThan(0);
    const programme = rows[0];
    const quickEntry = async () => {
      await page.getByRole('button', { name: 'إنشاء جديد', exact: true }).click();
      await page.getByRole('group', { name: 'خيارات الإنشاء' }).getByRole('button', { name: 'إنشاء سجل عمل' }).click();
      await expect(page).toHaveURL(/\/work-log$/);
      await expect(page.getByRole('tab', { name: 'إضافة إنجاز' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByLabel('نوع الإنجاز')).toHaveCount(1);
    };
    await quickEntry();
    const draftKey = 'madar-form-draft:v1:work-log:' + user.id + ':' + user.id;
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), draftKey)).toBeNull();
    await page.getByLabel('تاريخ العمل', { exact: true }).fill(stationWall(Date.now(), stationTimeZone(settings.defaultTimezone) ?? 'UTC').date);

    const body = 'تم إعداد محاور اللقاء ومراجعة نص المقدمة مع فريق الإنتاج. '.repeat(80).trim();
    const expand = page.getByRole('button', { name: 'توسيع محرر النص' });
    await page.getByRole('textbox', { name: 'تفاصيل الإنجاز *', exact: true }).fill('مسودة أولى');
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), draftKey)).toContain('مسودة أولى');
    await page.getByRole('tab', { name: 'الإنجازات السابقة' }).click();
    await quickEntry();
    await expect(page.getByRole('textbox', { name: 'تفاصيل الإنجاز *', exact: true })).toHaveValue('مسودة أولى');
    await expand.click();
    const editor = page.getByRole('dialog', { name: 'تحرير النص الموسّع' });
    const expandedText = editor.getByRole('textbox', { name: 'تفاصيل الإنجاز *' });
    await expect(expandedText).toHaveValue('مسودة أولى');
    await expandedText.fill(body);
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(expand).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'تفاصيل الإنجاز *', exact: true })).toHaveValue(body);

    const tag = page.getByRole('textbox', { name: 'وسوم الإنتاج *' });
    await tag.fill('  إعداد  ');
    await tag.press('Enter');
    await tag.fill('مونتاج');
    await page.getByRole('button', { name: 'إضافة وسم' }).click();
    await page.getByRole('button', { name: 'إزالة الوسم مونتاج' }).click();
    await tag.fill('اعداد');
    await tag.press('Enter');
    await expect(page.getByText('هذا الوسم مضاف بالفعل.')).toBeVisible();
    await tag.clear();

    const search = page.getByRole('searchbox', { name: 'البحث عن البرنامج', exact: true });
    await search.fill(programme.title);
    const reference = page.getByRole('region', { name: 'عنوان الإنجاز' }).getByRole('combobox', { name: 'البرنامج *', exact: true });
    await expect(reference.getByRole('option', { name: programme.title })).toHaveCount(1);
    await reference.selectOption(programme.id);
    await expect(page.getByRole('link', { name: /فتح السجل/ })).toHaveAttribute('href', '/programs/' + programme.id);
    await search.fill('مرجع غير موجود في بيانات الاختبار');
    await expect(page.getByText('لا توجد سجلات مطابقة ضمن صلاحياتك.')).toBeVisible();
    await expect(reference).toHaveValue(programme.id);
    await expect(reference.getByRole('option', { name: programme.title, exact: true })).toHaveCount(1);
    const delivery = page.getByRole('combobox', { name: 'تم التسليم لقسم *', exact: true });
    await expect(delivery).toHaveValue('');
    await expect(delivery).toHaveAttribute('required', '');
    await delivery.selectOption({ label: 'بدون' });
    await page.getByRole('button', { name: 'حفظ الدفعة' }).click();
    await expect(page.getByText('حُفظت دفعة الإنجازات.')).toBeVisible();

    const row = page.getByRole('row').filter({ hasText: programme.title });
    await row.getByRole('button', { name: 'التفاصيل' }).click();
    await expect(page.getByText('إعداد', { exact: true })).toBeVisible();
    await expect(page.getByText('بدون', { exact: true })).toBeVisible();
    await expect(page.getByText(body, { exact: true })).toBeHidden();
    await page.getByText('عرض النص الكامل', { exact: true }).click();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByText(programme.id, { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(staff.errors).toEqual([]);
  } finally {
    await Promise.all([admin.close(), staff.close()]);
  }
});

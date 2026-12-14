import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { departmentIdOf, departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { stationTimeZone } from '../../src/shared/dates';
import { stationWall } from '../../src/shared/stationTime';

test('retains work-log settings drafts across scopes and saves the keyboard order', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { page } = account;
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'قسم الإعدادات', exact: true }).selectOption('workLog');
    await expect(page.getByRole('heading', { name: 'إعدادات سجل العمل' })).toBeVisible();
    const selector = page.getByLabel('اختر القسم أو قالب المؤسسة');
    await expect.poll(() => selector.getByRole('option').count()).toBeGreaterThan(2);
    const scope = await selector.getByRole('option').nth(1).getAttribute('value');
    const otherScope = await selector.getByRole('option').nth(2).getAttribute('value');
    expect(scope).toBeTruthy();
    expect(otherScope).toBeTruthy();
    await selector.selectOption(scope!);
    const policy = page.getByRole('checkbox', { name: /اشتراط اعتماد مدير القسم/ });
    await policy.check();
    await page.getByRole('button', { name: 'إضافة نموذج', exact: true }).click();
    await page.getByLabel('اسم النموذج', { exact: true }).fill('نموذج تحقق الترتيب');
    await page.getByRole('button', { name: 'إضافة حقل', exact: true }).click();
    const fields = page.getByRole('list', { name: 'حقول النموذج بالترتيب' });
    await fields.getByLabel('اسم الحقل', { exact: true }).last().fill('وصف المادة');
    const titleField = page.getByRole('combobox', { name: 'عنوان الإنجاز في السجل' });
    await titleField.selectOption({ label: 'وصف المادة' });
    const selectedField = await titleField.inputValue();
    await fields.getByRole('button', { name: 'نقل وصف المادة لأعلى', exact: true }).press('Enter');
    const templates = page.getByRole('list', { name: 'النماذج بالترتيب' });
    await templates.getByRole('button', { name: 'نقل نموذج تحقق الترتيب لأعلى', exact: true }).press('Enter');
    await selector.selectOption(otherScope!);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).not.toHaveValue('نموذج تحقق الترتيب');
    await selector.selectOption(scope!);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).toHaveValue('نموذج تحقق الترتيب');
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');
    await fields.getByRole('button', { name: 'حذف وصف المادة', exact: true }).click();
    const removal = page.getByRole('alertdialog', { name: 'حذف حقل' });
    await expect(removal).toBeVisible();
    await removal.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');

    const save = page.getByRole('button', { name: 'حفظ الإعدادات', exact: true });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(page.getByText('الإعدادات مطابقة للنسخة المحفوظة.')).toBeVisible();
    await page.reload();
    await selector.selectOption(scope!);
    await expect(policy).toBeChecked();
    await expect(titleField).toHaveValue(selectedField);
    await expect(page.getByLabel('اسم النموذج', { exact: true })).toHaveValue('نموذج تحقق الترتيب');
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});

test('a department-model editor saves a handoff field with permitted colleagues', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = account;
  try {
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'قسم الإعدادات', exact: true }).selectOption('workLog');
    const scope = page.getByLabel('اختر القسم أو قالب المؤسسة');
    await expect.poll(() => scope.getByRole('option').count()).toBeGreaterThan(2);
    const departmentId = await scope.getByRole('option').nth(1).getAttribute('value');
    expect(departmentId).toBeTruthy();
    await scope.selectOption(departmentId!);
    const snapshot = (await (await page.request.get('/api/v1/data')).json()).collections;
    const colleague = snapshot.users.find((row: { d: { email: string } }) => row.d.email === 'media@akhbar.tv');
    const settings = snapshot.settings[0].d;
    const stationId = stationsOf(settings)[0].id;
    const department = departmentsOf(settings).find(item => !item.stationIds?.length || item.stationIds.includes(stationId))!;
    const update = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'users', id: colleague.id, op: 'upsert', baseV: colleague.v, d: { ...colleague.d, stationId, departmentId: department.id } },
    ] } });
    expect((await update.json()).results[0].ok).toBe(true);
    const directoryResponse = await page.request.get('/api/v1/work-log/configuration/directory?' + new URLSearchParams({ departmentId: departmentId! }));
    const directory = await directoryResponse.json();
    const employee = directory.employees.find((row: { id: string }) => row.id === colleague.id);
    expect(employee).toMatchObject({ departmentId: department.id });
    await page.getByRole('button', { name: 'إضافة نموذج', exact: true }).click();
    await page.getByLabel('اسم النموذج', { exact: true }).fill('تسليم أصل المادة');
    const fields = page.getByRole('list', { name: 'حقول النموذج بالترتيب' });
    await fields.getByLabel('اسم الحقل', { exact: true }).first().fill('تم التسليم إلى');
    await fields.getByRole('combobox', { name: 'نوع الحقل', exact: true }).first().selectOption('reference');
    await fields.getByRole('combobox', { name: 'نوع السجل المرتبط', exact: true }).selectOption('employee');
    await fields.getByRole('combobox', { name: 'نطاق الاختيار', exact: true }).selectOption('sameStation');
    await fields.getByRole('button', { name: 'تحديد الأقسام والموظفين المسموح بهم' }).click();
    const directoryDialog = page.getByRole('dialog', { name: 'السجلات المسموح بها' });
    await directoryDialog.getByRole('group', { name: 'الأقسام', exact: true }).getByRole('checkbox', { name: department.name }).check();
    await directoryDialog.getByRole('group', { name: 'الموظفون', exact: true }).getByRole('checkbox', { name: employee.name }).check();
    await directoryDialog.getByRole('button', { name: 'العودة إلى النموذج', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الإعدادات', exact: true }).click();
    await expect(page.getByText('الإعدادات مطابقة للنسخة المحفوظة.')).toBeVisible();

    const response = await page.request.get('/api/v1/work-log');
    const configurations = (await response.json()).manageable;
    expect(configurations.find((item: { departmentId: string }) => item.departmentId === departmentId).templates)
      .toEqual(expect.arrayContaining([expect.objectContaining({
        title: 'تسليم أصل المادة',
        fields: expect.arrayContaining([expect.objectContaining({ label: 'تم التسليم إلى',
          referenceScope: 'sameStation', referenceDepartmentIds: [department.id], referenceEmployeeIds: [employee.id] })]),
      })]));
  } finally {
    await account.close();
  }
});

test('employee sees pending credit and the decision after a manager approves it', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const data = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const settings = data.settings[0].d;
    const department = departmentIdOf(data.users.find((row: { d: { email: string } }) =>
      row.d.email === 'journalist@akhbar.tv').d, departmentsOf(settings));
    const format = {
      departmentId: department, graceDays: 2, requireApproval: true,
      templates: [{ id: 'reviewed-work-log', title: 'سجل التحقق', reviewRequired: false,
        fields: [{ id: 'summary', label: 'ملخص الإنجاز', kind: 'text', required: true }] }],
    };
    const result = await admin.page.request.put('/api/v1/work-log/configuration',
      { data: format, headers: { 'X-NRCS-Client': 'web' } });
    expect(result.status()).toBe(200);
    await staff.page.goto('/work-log');
    await staff.page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const date = stationWall(Date.now(), stationTimeZone(settings.defaultTimezone) ?? 'UTC').date;
    await staff.page.getByLabel('تاريخ العمل', { exact: true }).fill(date);
    await staff.page.getByRole('textbox', { name: /ملخص الإنجاز/ }).fill('إنجاز بانتظار اعتماد القسم');
    await staff.page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    const staffRow = staff.page.getByRole('row').filter({ hasText: 'إنجاز بانتظار اعتماد القسم' });
    await expect(staffRow.getByText('بانتظار الاعتماد', { exact: true }).last()).toBeVisible();

    await admin.page.goto('/work-log-reports');
    await admin.page.getByRole('button', { name: /بانتظار اعتمادك/ }).click();
    const adminRow = admin.page.getByRole('row').filter({ hasText: 'إنجاز بانتظار اعتماد القسم' });
    await adminRow.getByRole('button', { name: 'مراجعة', exact: true }).click();
    await admin.page.getByRole('button', { name: 'اعتماد', exact: true }).click();
    await expect(admin.page.getByText('اعتمد الإنجاز.')).toBeVisible();
    await expect(staffRow.getByText('معتمد', { exact: true }).last()).toBeVisible();
    await expect(staffRow.getByRole('button', { name: 'تعديل الإنجاز' })).toHaveCount(0);
    await expect(staffRow.getByRole('button', { name: 'حذف الإنجاز' })).toHaveCount(0);
    const { collections } = await (await staff.page.request.get('/api/v1/data')).json();
    expect(collections.notifications).toEqual(expect.arrayContaining(
      [expect.objectContaining({ d: expect.objectContaining({ title: 'اعتُمد إنجازك', linkUrl: '/work-log' }) })]));
  } finally {
    await Promise.all([staff.close(), admin.close()]);
  }
});

test('reuses a saved reference and clones scoped templates with independent IDs', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { page } = account;
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'قسم الإعدادات', exact: true }).selectOption('workLog');
    const scope = page.getByLabel('اختر القسم أو قالب المؤسسة');
    await expect.poll(() => scope.getByRole('option').count()).toBeGreaterThan(2);
    const source = (await scope.getByRole('option').nth(1).getAttribute('value'))!;
    const destination = (await scope.getByRole('option').nth(2).getAttribute('value'))!;
    await scope.selectOption(source);
    await page.getByRole('button', { name: 'إضافة نموذج', exact: true }).click();
    const title = page.getByLabel('اسم النموذج', { exact: true });
    await title.fill('توثيق التغطية الميدانية');
    await page.getByRole('checkbox', { name: 'يتطلب اعتماد الإنجاز' }).check();
    const fields = page.getByRole('list', { name: 'حقول النموذج بالترتيب' });
    const rows = fields.getByRole('listitem');
    await rows.first().getByRole('combobox', { name: 'نوع الحقل', exact: true }).selectOption('longText');
    await page.getByRole('button', { name: 'إضافة حقل', exact: true }).click();
    await rows.nth(1).getByLabel('اسم الحقل', { exact: true }).fill('وسوم التغطية');
    await rows.nth(1).getByRole('combobox', { name: 'نوع الحقل', exact: true }).selectOption('tags');
    await page.getByRole('button', { name: 'إضافة حقل', exact: true }).click();
    const reference = rows.nth(2);
    await reference.getByLabel('اسم الحقل', { exact: true }).fill('الخبر المرتبط');
    await reference.getByRole('combobox', { name: 'نوع الحقل', exact: true }).selectOption('reference');
    await reference.getByRole('combobox', { name: 'نوع السجل المرتبط', exact: true }).selectOption('news');
    await reference.getByRole('checkbox', { name: 'إجابة إلزامية' }).check();
    await reference.getByRole('button', { name: 'حفظ الخبر المرتبط في مكتبة الحقول', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ الإعدادات', exact: true }).click();
    await expect(page.getByText('الإعدادات مطابقة للنسخة المحفوظة.')).toBeVisible();

    await scope.selectOption(destination);
    await page.getByRole('button', { name: 'نسخ نموذج محفوظ', exact: true }).click();
    const clone = page.getByRole('dialog', { name: 'نسخ نموذج محفوظ', exact: true });
    await clone.getByRole('combobox', { name: 'النطاق المصدر', exact: true }).selectOption(source);
    await clone.getByRole('combobox', { name: 'النموذج المصدر', exact: true }).selectOption({ label: 'توثيق التغطية الميدانية' });
    await clone.getByRole('button', { name: 'نسخ النموذج إلى النطاق', exact: true }).click();
    await expect(title).toHaveValue('توثيق التغطية الميدانية — نسخة');
    await expect(page.getByRole('checkbox', { name: 'يتطلب اعتماد الإنجاز' })).toBeChecked();
    await expect(rows.nth(0).getByRole('combobox', { name: 'نوع الحقل', exact: true })).toHaveValue('longText');
    await expect(rows.nth(1).getByRole('combobox', { name: 'نوع الحقل', exact: true })).toHaveValue('tags');

    await page.getByRole('button', { name: 'إعادة استخدام حقل', exact: true }).click();
    const reuse = page.getByRole('dialog', { name: 'إعادة استخدام حقل', exact: true });
    await reuse.getByRole('combobox', { name: 'النطاق المصدر', exact: true }).selectOption(source);
    const library = reuse.getByRole('combobox', { name: 'الحقل المصدر', exact: true });
    const savedField = await library.locator('optgroup[label="مكتبة الحقول"] > option', { hasText: 'الخبر المرتبط' }).getAttribute('value');
    await library.selectOption(savedField!);
    await reuse.getByRole('button', { name: 'إضافة نسخة من الحقل', exact: true }).click();
    await expect(rows.last().getByRole('combobox', { name: 'نوع السجل المرتبط', exact: true })).toHaveValue('news');
    await expect(rows.last().getByRole('checkbox', { name: 'إجابة إلزامية' })).toBeChecked();
    await expect(page.getByText('لديك تعديلات غير محفوظة في هذا النطاق.')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await rows.last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/work-log-settings-reuse-390.png', fullPage: true });
    await page.getByRole('button', { name: 'حفظ الإعدادات', exact: true }).click();
    await expect(page.getByText('الإعدادات مطابقة للنسخة المحفوظة.')).toBeVisible();

    const { manageable } = await (await page.request.get('/api/v1/work-log')).json();
    const sourceConfig = manageable.find((item: { departmentId: string }) => item.departmentId === source);
    const targetConfig = manageable.find((item: { departmentId: string }) => item.departmentId === destination);
    const original = sourceConfig.templates.find((item: { title: string }) => item.title === 'توثيق التغطية الميدانية');
    const copied = targetConfig.templates.find((item: { title: string }) => item.title === 'توثيق التغطية الميدانية — نسخة');
    expect(copied.id).not.toBe(original.id);
    const ids = [...original.fields, ...sourceConfig.fieldPresets, ...copied.fields].map((field: { id: string }) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(copied.fields.map((field: { kind: string }) => field.kind)).toEqual(['longText', 'tags', 'reference', 'reference']);
  } finally {
    await account.close();
  }
});

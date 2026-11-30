import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { departmentIdOf, departmentsOf } from '../../src/shared/departments';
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
    await expect(page.getByLabel('اسم النموذج', { exact: true })).toHaveValue('نموذج تحقق الترتيب');
    await expect(fields.getByLabel('اسم الحقل', { exact: true }).first()).toHaveValue('وصف المادة');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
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
    await staff.page.getByLabel(/ملخص الإنجاز/).fill('إنجاز بانتظار اعتماد القسم');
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
    const { collections } = await (await staff.page.request.get('/api/v1/data')).json();
    expect(collections.notifications).toEqual(expect.arrayContaining(
      [expect.objectContaining({ d: expect.objectContaining({ title: 'اعتُمد إنجازك', linkUrl: '/work-log' }) })]));
  } finally {
    await Promise.all([staff.close(), admin.close()]);
  }
});

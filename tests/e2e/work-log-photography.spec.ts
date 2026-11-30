import { expect, test } from '@playwright/test';
import { departmentIdOf, departmentsOf } from '../../src/shared/departments';
import { photographyWorkLogTemplate } from '../../src/shared/workLogPhotography';
import { signIn } from './helpers';

test('photography logs reuse an assignment, keep drafts and support scoped review and period views', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const page = staff.page;
    const { collections } = await (await manager.page.request.get('/api/v1/data')).json();
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const departmentId = departmentIdOf(user, departmentsOf(collections.settings[0].d));
    const template = photographyWorkLogTemplate();
    const response = await manager.page.request.put('/api/v1/work-log/configuration', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { departmentId, graceDays: 2, templates: [template] },
    });
    expect(response.status(), await response.text()).toBe(200);
    const sourceResponse = await page.request.get('/api/v1/work-log/sources?kind=task&context=photography');
    expect(sourceResponse.status(), await sourceResponse.text()).toBe(200);
    const { rows }: { rows: { id: string; title: string; prefill?: { title: string; priority?: string } }[] } = await sourceResponse.json();
    const assignment = rows.find(row => row.prefill);
    expect(assignment).toBeDefined();

    await page.goto('/work-log');
    await expect(page.getByLabel('تاريخ العمل', { exact: true })).toHaveValue(/^\d{4}-\d\d-\d\d$/);
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await page.getByRole('combobox', { name: 'ربط بمهمة أو تكليف قائم', exact: true }).selectOption('task');
    await page.getByRole('combobox', { name: 'السجل', exact: true }).selectOption(assignment!.id);
    await expect(page.getByLabel('عنوان المهمة *', { exact: true })).toHaveValue(assignment!.prefill!.title);
    await page.getByLabel('عنوان المهمة *', { exact: true }).fill('توثيق تصوير الليلة');
    await page.getByRole('combobox', { name: 'المناوبة *', exact: true }).selectOption('ليلية');
    await page.getByRole('combobox', { name: 'نوع التصوير *', exact: true }).selectOption('بث مباشر');
    await page.getByLabel('وقت بدء التصوير', { exact: true }).fill('23:40');
    await page.getByLabel('وقت انتهاء التصوير', { exact: true }).fill('00:15');
    await expect(page.getByText('35 دقيقة', { exact: true })).toBeVisible();
    await expect(page.getByLabel(/سبب تعذر الإنجاز/)).toHaveCount(0);
    await page.getByRole('combobox', { name: 'حالة التصوير *', exact: true }).selectOption('مكتمل جزئيًا');
    await page.getByRole('textbox', { name: 'سبب تعذر الإنجاز *', exact: true }).fill('تأخر وصول المادة من الموقع.');
    await page.getByRole('combobox', { name: 'حالة التسليم', exact: true }).selectOption('سُلّمت');
    await page.getByLabel('مستلم المواد *', { exact: true }).fill('رئيس المونتاج');
    const date = await page.getByLabel('تاريخ العمل', { exact: true }).inputValue();
    await page.getByLabel('تاريخ التسليم ووقته *', { exact: true }).fill(date + 'T23:50');
    await expect(page.getByRole('combobox', { name: 'تقييم الجودة', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(/استُعيدت مسودة محلية/)).toBeVisible();
    await expect(page.getByLabel('عنوان المهمة *', { exact: true })).toHaveValue('توثيق تصوير الليلة');
    await expect(page.getByText('35 دقيقة', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'حفظ الدفعة' }).click();
    await expect(page.getByText(/حُفظت الدفعة/)).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: 'توثيق تصوير الليلة' });
    await expect(row.getByText('35 دقيقة', { exact: true })).toBeVisible();
    await page.getByText('تصفية إضافية', { exact: true }).click();
    await page.getByLabel('سجل التصوير فقط').check();
    for (const period of ['day', 'week', 'month']) {
      await page.getByRole('combobox', { name: 'عرض سجل العمل', exact: true }).selectOption(period);
      await expect(row).toBeVisible();
    }

    await manager.page.goto('/work-log-reports');
    await manager.page.getByRole('button', { name: /بانتظار اعتمادك/ }).click();
    const review = manager.page.getByRole('row').filter({ hasText: 'توثيق تصوير الليلة' });
    await review.getByRole('button', { name: 'مراجعة', exact: true }).click();
    await manager.page.getByRole('combobox', { name: 'تقييم الجودة', exact: true }).selectOption('جيدة');
    await manager.page.getByRole('textbox', { name: 'ملاحظات المشرف', exact: true }).fill('تم التحقق من ملفات التصوير.');
    await manager.page.getByRole('button', { name: 'اعتماد', exact: true }).click();
    await expect(manager.page.getByText('اعتمد الإنجاز.')).toBeVisible();

    const employeeLog = await (await page.request.get('/api/v1/work-log')).json();
    const ownEntry = employeeLog.entries.find((entry: { templateId: string }) => entry.templateId === template.id);
    expect(ownEntry).toMatchObject({
      employeeId: user.id, source: { kind: 'task', id: assignment!.id }, status: 'approved',
      values: { duration: 35 },
    });
    expect(ownEntry.values).not.toHaveProperty('quality');
    expect(ownEntry.values).not.toHaveProperty('managerNotes');
    const managerLog = await (await manager.page.request.get('/api/v1/work-log')).json();
    const reviewed = managerLog.entries.find((entry: { id: string }) => entry.id === ownEntry.id);
    expect(reviewed.values).toMatchObject({ quality: 'جيدة', managerNotes: 'تم التحقق من ملفات التصوير.' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await Promise.all([manager.close(), staff.close()]);
  }
});

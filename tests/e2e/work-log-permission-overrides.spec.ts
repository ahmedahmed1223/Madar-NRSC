import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn, stationDay } from './helpers';

test('independent work-log overrides persist and limit the department head’s action buttons', async ({ browser }) => {
  test.setTimeout(90_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = admin;
  const contexts = [page.context()];
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const member = (email: string) => collections.users.find((row: { d: { email: string } }) => row.d.email === email);
    const head = member('journalist@akhbar.tv'), employee = member('reporter@akhbar.tv');
    const department = { id: 'wl-rights', name: 'اختبار صلاحيات السجل', stationIds: ['gaza'], headUserId: head.id };
    const setup = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, departments: [...departmentsOf(settings.d), department],
      } },
      ...[head, employee].map(row => ({ c: 'users', id: row.id, op: 'upsert', baseV: row.v,
        d: { ...row.d, stationId: 'gaza', departmentId: department.id, customPermissions: row.id === head.id ?
          ['news.create'] : ['workLog.view', 'workLog.approve', 'workLog.correct', 'workLog.return', 'workLog.export'] } })),
    ] } });
    expect((await setup.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const api = '/api/v1/work-log';
    const title = 'اختبار صلاحيات المراجعة';
    const template = { id: 'rights', title: 'إنجاز', reviewRequired: true, titleFieldId: 'subject',
      fields: [{ id: 'subject', label: 'العنوان', kind: 'text', required: true }] };
    expect((await page.request.put(api + '/configuration', { headers, data: {
      departmentId: department.id, graceDays: 2, templates: [template],
    } })).status()).toBe(200);
    expect((await page.request.post(api + '/entries', { headers, data: {
      employeeId: employee.id, workDate: await stationDay(page), entries: [{ templateId: template.id, values: { subject: title } }],
    } })).status()).toBe(201);
    const staff = await signIn(browser, employee.d.email);
    contexts.push(staff.page.context());
    expect(await (await staff.page.request.get(api + '?metadataOnly=1')).json()).toMatchObject({
      canReport: false, canExport: false, reportDepartments: [],
    });
    await staff.page.goto('/work-log');
    await expect(staff.page.getByRole('button', { name: 'إضافة إنجاز', exact: true })).toBeVisible();
    await expect(staff.page.getByRole('link', { name: 'متابعة سجل العمل', exact: true })).toHaveCount(0);
    const editor = page.getByRole('region', { name: 'تعديل حساب ' + head.d.fullName });
    const section = editor.getByRole('group', { name: 'صلاحيات سجل العمل' });
    const choice = (name: string) => section.getByRole('combobox', { name, exact: true });
    const open = async () => {
      await page.goto('/users');
      await page.getByRole('button', { name: 'تعديل ' + head.d.fullName, exact: true }).filter({ visible: true }).click();
      await expect(section).toBeVisible();
      expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    };
    const save = async () => {
      await editor.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
      await expect(editor).toHaveCount(0);
    };
    await open();
    await expect(section.getByRole('combobox')).toHaveCount(10);
    await expect(choice('عرض سلة إنجازات العمل')).toHaveValue('role');
    await expect(choice('استعادة إنجازات العمل')).toHaveValue('role');
    await expect(choice('عرض سلة الإنجازات المكررة')).toHaveValue('role');
    await expect(choice('استعادة الإنجازات المكررة')).toHaveValue('role');
    await expect(choice('حذف الإنجازات المكررة')).toHaveValue('role');
    await choice('حذف الإنجازات المكررة').selectOption('grant');
    await choice('الاعتماد').selectOption({ label: 'منع' });
    await choice('الإرجاع للتعديل').selectOption({ label: 'سماح' });
    await choice('التصحيح').selectOption({ label: 'منع' });
    await choice('التصدير').selectOption({ label: 'منع' });
    await save();
    await open();
    await expect(choice('العرض')).toHaveValue('role');
    await expect(choice('الاعتماد')).toHaveValue('deny');
    await expect(choice('الإرجاع للتعديل')).toHaveValue('grant');
    await expect(choice('حذف الإنجازات المكررة')).toHaveValue('grant');
    const manager = await signIn(browser, head.d.email);
    contexts.push(manager.page.context());
    const review = async () => {
      await manager.page.goto('/work-log-reports');
      const row = manager.page.getByRole('row').filter({ hasText: title });
      await row.getByRole('button', { name: 'مراجعة', exact: true }).click();
      await expect(manager.page.getByRole('heading', { name: 'نتائج تقرير سجل العمل' })).toBeVisible();
      return row;
    };
    const action = (name: string) => manager.page.getByRole('button', { name, exact: true });
    const row = await review();
    await expect(action('سلة المحذوفات')).toHaveCount(0); // delete alone does not imply recycle-bin access
    await expect(action('اعتماد')).toHaveCount(0);
    await expect(action('إرجاع')).toBeVisible();
    await expect(row.getByRole('button', { name: 'تصحيح الإنجاز' })).toHaveCount(0);
    for (const label of ['تصدير Excel', 'تصدير CSV', 'معاينة الطباعة']) await expect(action(label)).toHaveCount(0);
    await choice('الاعتماد').selectOption('role');
    await choice('الإرجاع للتعديل').selectOption('deny');
    await choice('التصحيح').selectOption('role');
    await choice('التصدير').selectOption('role');
    await choice('حذف الإنجازات المكررة').selectOption('deny');
    await save();
    const next = await review();
    await expect(action('اعتماد')).toBeVisible();
    await expect(action('إرجاع')).toHaveCount(0);
    await expect(manager.page.getByLabel('سبب الإرجاع')).toHaveCount(0);
    await expect(next.getByRole('button', { name: 'تصحيح الإنجاز' })).toBeVisible();
    await expect(action('تصدير Excel')).toBeVisible();
    await open();
    await expect(choice('حذف الإنجازات المكررة')).toHaveValue('deny');
    await choice('حذف الإنجازات المكررة').selectOption('role');
    await choice('العرض').selectOption('deny');
    await save();
    const permissions = (await (await page.request.get('/api/v1/admin/permissions')).json()).data;
    expect(permissions.users.find((user: { id: string }) => user.id === head.id).customPermissions.sort())
      .toEqual(['!workLog.return', '!workLog.view', 'news.create'].sort());
    await manager.page.goto('/work-log-reports');
    await expect(manager.page.getByRole('heading', { name: 'متابعة سجل العمل', exact: true })).toHaveCount(0);
    await manager.page.goto('/work-log');
    await expect(action('إضافة إنجاز')).toBeVisible();
    expect([...admin.errors, ...manager.errors, ...staff.errors]).toEqual([]);
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

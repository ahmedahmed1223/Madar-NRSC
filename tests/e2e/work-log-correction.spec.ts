import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationTimeZone } from '../../src/shared/dates';
import { stationWall } from '../../src/shared/stationTime';
import type { User } from '../../src/types';
import { signIn } from './helpers';

test('updates a signed-in manager after an account transfer and corrects the historical achievement on mobile', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const [settings] = collections.settings;
  const userRow = (email: string): { id: string; v: number; d: User } =>
    collections.users.find((row: { d: User }) => row.d.email === email);
  const employee = userRow('reporter@akhbar.tv');
  const former = userRow('journalist@akhbar.tv');
  const current = userRow('producer@akhbar.tv');
  const source = { id: 'correction-old', name: 'مونتاج الأخبار', stationIds: ['gaza'], headUserId: former.id };
  const target = { id: 'correction-new', name: 'مونتاج البرامج', stationIds: ['gaza'], headUserId: current.id };
  const headers = { 'X-NRCS-Client': 'web' };
  const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
    { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
      ...settings.d, departments: [...departmentsOf(settings.d), source, target],
    } },
    ...([[employee, source.id], [former, source.id], [current, target.id]] as const).map(([row, departmentId]) => ({
      c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, departmentId, stationId: 'gaza' },
    })),
  ] } });
  expect((await setup.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);

  const api = '/api/v1/work-log';
  const form = { id: 'correction-form', title: 'إنجاز مونتاج', reviewRequired: true, titleFieldId: 'subject',
    fields: [{ id: 'subject', label: 'العنوان', kind: 'text', required: true }] };
  expect((await admin.page.request.put(api + '/configuration', { headers, data: {
    departmentId: source.id, graceDays: 2, templates: [form],
  } })).status()).toBe(200);
  const workDate = stationWall(Date.now(), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date;
  const title = 'مونتاج اللقاء المسائي';
  const created = await admin.page.request.post(api + '/entries', { headers, data: {
    employeeId: employee.id, workDate, entries: [{ templateId: form.id, values: { subject: title } }],
  } });
  expect(created.status(), await created.text()).toBe(201);
  const newManager = await signIn(browser, current.d.email);
  const contexts = [admin.page.context(), newManager.page.context()];

  try {
    const report = (page: typeof admin.page) => page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    const employeeOption = (page: typeof admin.page) => report(page).getByRole('option', { name: employee.d.fullName, exact: true });
    await newManager.page.goto('/work-log-reports');
    await expect(report(newManager.page)).toBeVisible();
    await expect(employeeOption(newManager.page)).toHaveCount(0);

    await admin.page.goto('/users');
    await admin.page.getByRole('button', { name: 'تعديل ' + employee.d.fullName, exact: true }).filter({ visible: true }).click();
    const accountEditor = admin.page.getByRole('region', { name: 'تعديل حساب ' + employee.d.fullName });
    await accountEditor.getByLabel('القسم', { exact: true }).selectOption(target.id);
    await accountEditor.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(admin.page.getByText('تم حفظ بيانات المستخدم بنجاح: ' + employee.d.fullName, { exact: true })).toBeVisible();
    await admin.page.context().close();
    await expect(employeeOption(newManager.page)).toHaveCount(1);

    const formerManager = await signIn(browser, former.d.email, { viewport: { width: 360, height: 800 } });
    contexts.push(formerManager.page.context());
    await formerManager.page.goto('/work-log-reports');
    const row = (page: typeof admin.page) => page.getByRole('row').filter({ hasText: title });
    await row(formerManager.page).getByRole('button', { name: 'تصحيح الإنجاز', exact: true }).click();
    const editor = (page: typeof admin.page) => page.getByRole('dialog', { name: 'تصحيح الإنجاز' });
    await expect(editor(formerManager.page).getByText(/القسم المسجّل.*مونتاج الأخبار/)).toBeVisible();
    await expect(editor(formerManager.page).getByLabel('نقل الإنجاز إلى قسم')).toHaveCount(0);
    expect(await editor(formerManager.page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await editor(formerManager.page).getByLabel('العنوان *', { exact: true }).fill(title + ' بعد التصحيح');
    await expect(editor(formerManager.page).getByRole('button', { name: 'حفظ التصحيح', exact: true })).toBeDisabled();
    await editor(formerManager.page).getByLabel('سبب التصحيح').fill('استكمال عنوان الإنجاز');
    await editor(formerManager.page).getByRole('button', { name: 'حفظ التصحيح', exact: true }).click();
    await expect(row(formerManager.page)).toContainText(title + ' بعد التصحيح');
    await expect(row(newManager.page)).toHaveCount(0);
    await formerManager.page.context().close();

    const correctionAdmin = await signIn(browser, 'admin@akhbar.tv');
    contexts.push(correctionAdmin.page.context());
    await correctionAdmin.page.goto('/work-log-reports');
    await row(correctionAdmin.page).getByRole('button', { name: 'تصحيح الإنجاز', exact: true }).click();
    const department = editor(correctionAdmin.page).getByLabel('نقل الإنجاز إلى قسم');
    await expect(department.getByRole('option', { name: /مونتاج البرامج.*قسم الموظف الحالي/ })).toHaveCount(1);
    await department.selectOption(target.id);
    await editor(correctionAdmin.page).getByLabel('سبب التصحيح').fill('أُضيف الإنجاز تحت القسم السابق');
    await editor(correctionAdmin.page).getByRole('button', { name: 'حفظ التصحيح', exact: true }).click();
    await expect(correctionAdmin.page.getByText(/نُقل الإنجاز إلى مونتاج البرامج/)).toBeVisible();
    await expect(row(newManager.page)).toContainText(title + ' بعد التصحيح');
    await expect(row(newManager.page).getByRole('button', { name: 'مراجعة', exact: true })).toBeVisible();
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

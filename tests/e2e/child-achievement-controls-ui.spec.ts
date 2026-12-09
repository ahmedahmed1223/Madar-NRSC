import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

test('an authorized parent can open child achievements, edit safe fields, keep a failed draft and return a pending entry separately', async ({ browser }) => {
  const setup = await signIn(browser, 'admin@akhbar.tv');
  const { collections } = await (await setup.page.request.get('/api/v1/data')).json();
  const [settings] = collections.settings;
  const parent = collections.users.find((row: { d: { email: string } }) => row.d.email === 'journalist@akhbar.tv');
  const result = await setup.page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [
        ...departmentsOf(settings.d), { id: 'qa-achievements-parent', name: 'قسم المتابعة', stationIds: ['gaza'], headUserId: parent.id },
      ] } },
      { c: 'users', id: parent.id, op: 'upsert', baseV: parent.v, d: { ...parent.d, stationId: 'gaza', departmentId: 'qa-achievements-parent',
        customPermissions: ['workLog.view_child_approved', 'workLog.edit_child', 'workLog.return_child'] } },
    ] },
  });
  expect(result.ok()).toBe(true);
  await setup.page.context().close();
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const name = 'إنجازات الأقسام الفرعية المباشرة';
  const entry = { id: 'entry-ui-control', employeeName: 'موظف الفرع', departmentName: 'قسم المونتاج', workDate: '2026-12-08',
    title: 'تقرير مسائي', canApprove: true, canEdit: true };
  let current = { ...entry, version: 3, status: 'approved', canReturn: false };
  const edits: unknown[] = [];
  const reviews: unknown[] = [];
  try {
    await page.route('**/api/v1/work-log/child-achievements?*', route =>
      route.fulfill({ json: { items: [current], pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } } }));
    await page.route('**/api/v1/work-log/child-achievements/entry-ui-control/edit', async route => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { version: 3, fields: [
          { id: 'title', label: 'عنوان التقرير', kind: 'text', required: true, value: 'تقرير مسائي' },
          { id: 'summary', label: 'ملخص التقرير', kind: 'longText', required: false, value: 'القيمة الحالية' },
        ] } });
        return;
      }
      edits.push(route.request().postDataJSON());
      if (edits.length === 1) {
        await route.fulfill({ status: 400, json: { error: 'قيمة تحتاج التصحيح.' } });
        return;
      }
      current = { ...current, version: 4, status: 'pending', canReturn: true };
      await route.fulfill({ json: { success: true } });
    });
    await page.route('**/api/v1/work-log/entries/entry-ui-control/review', async route => {
      reviews.push(route.request().postDataJSON());
      await route.fulfill({ json: { success: true } });
    });
    await page.goto('/work-log');
    await page.getByRole('button', { name, exact: true }).click();
    const panel = page.getByRole('region', { name, exact: true });
    await expect(panel.getByRole('button', { name: 'اعتماد الإنجاز' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'إرجاع الإنجاز' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'تعديل الإنجاز' }).click({ timeout: 5000 });
    const edit = page.getByRole('dialog', { name: 'تعديل إنجاز القسم الفرعي' });
    await expect(edit.getByText(/بانتظار الاعتماد/)).toBeVisible();
    const save = edit.getByRole('button', { name: 'حفظ التعديل' });
    await expect(save).toBeDisabled();
    await edit.getByLabel('عنوان التقرير').fill('تقرير مصحّح');
    await expect(save).toBeDisabled();
    await edit.getByLabel('سبب التعديل').fill('غياب مدير القسم');
    await save.click();
    await expect(edit.getByRole('alert')).toContainText('قيمة تحتاج التصحيح');
    await expect(edit.getByLabel('عنوان التقرير')).toHaveValue('تقرير مصحّح');
    await save.click();
    await expect(panel.getByText('بانتظار الاعتماد', { exact: true })).toBeVisible();
    expect(edits).toEqual(Array(2).fill({ version: 3, reason: 'غياب مدير القسم', values: { title: 'تقرير مصحّح' } }));
    await panel.getByRole('button', { name: 'إرجاع الإنجاز' }).click();
    const back = page.getByRole('dialog', { name: 'إرجاع إنجاز القسم الفرعي' });
    const confirm = back.getByRole('button', { name: 'تأكيد الإرجاع' });
    await expect(confirm).toBeDisabled();
    await back.getByLabel('سبب الإرجاع').fill('يلزم إكمال التقرير');
    await confirm.click();
    await expect(panel.getByText('تم إرجاع الإنجاز.')).toBeVisible();
    expect(reviews).toEqual([{ version: 4, status: 'returned', note: 'يلزم إكمال التقرير' }]);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally { await page.context().close(); }
});

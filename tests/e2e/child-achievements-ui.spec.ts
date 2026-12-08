import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

test('an authorized parent can open child achievements, confirm approval with a reason and refresh a stale entry', async ({ browser }) => {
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
        customPermissions: ['workLog.view_child_approved', 'workLog.approve_child'] } },
    ] },
  });
  expect(result.ok()).toBe(true);
  await setup.page.context().close();
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const name = 'إنجازات الأقسام الفرعية المباشرة';
  let current = { id: 'entry-ui-001', version: 7, employeeName: 'موظف الفرع', departmentName: 'قسم المونتاج', workDate: '2026-12-08',
    title: 'مراجعة مقابلة مسائية', status: 'pending', canApprove: true };
  let listRequests = 0;
  const decisions: unknown[] = [];
  try {
    await page.route('**/api/v1/work-log/child-achievements?*', async route => {
      listRequests++;
      await route.fulfill({ json: { items: [current], pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } } });
    });
    await page.route('**/api/v1/work-log/entries/entry-ui-001/review', async route => {
      decisions.push(route.request().postDataJSON());
      if (decisions.length === 1) {
        current = { ...current, version: 8 };
        await route.fulfill({ status: 409, json: {error: 'تغيّر الإنجاز.'} });
        return;
      }
      current = { ...current, version: 9, status: 'approved', canApprove: false };
      await route.fulfill({json: { success: true }});
    });
    await page.goto('/work-log');
    const open = page.getByRole('button', { name, exact: true });
    await expect(open).toBeVisible();
    expect(listRequests).toBe(0);
    await open.click();
    const panel = page.getByRole('region', { name, exact: true });
    await expect(panel.getByText(current.title)).toBeVisible();
    const confirm = async () => {
      await panel.getByRole('button', { name: 'اعتماد الإنجاز', exact: true }).click();
      const modal = page.getByRole('dialog', { name: 'اعتماد إنجاز القسم الفرعي' });
      await expect(modal.getByRole('button', { name: 'تأكيد الاعتماد' })).toBeDisabled();
      await modal.getByLabel('سبب الاعتماد').fill('غياب مدير القسم الفرعي');
      await modal.getByRole('button', { name: 'تأكيد الاعتماد' }).click();
    };
    await confirm();
    expect(decisions).toEqual([{ status: 'approved', note: 'غياب مدير القسم الفرعي', version: 7 }]);
    await expect(panel.getByRole('alert')).toContainText('تغيّر الإنجاز');
    await expect.poll(() => listRequests).toBeGreaterThan(1);
    await confirm();
    await expect(panel.getByText('معتمد', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'اعتماد الإنجاز', exact: true })).toHaveCount(0);
    expect(decisions).toEqual([
      { status: 'approved', note: 'غياب مدير القسم الفرعي', version: 7 },
      { status: 'approved', note: 'غياب مدير القسم الفرعي', version: 8 },
    ]);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally { await page.context().close(); }
});

import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import type { User } from '../../src/types';
import { signIn, stationDay } from './helpers';

const base = '/api/v1/work-log';
const sectionName = 'إنجازات الأقسام الفرعية المباشرة';
const headers = { 'X-NRCS-Client': 'web' };
const view = 'workLog.view_child_approved';
const approve = 'workLog.approve_child';

test('an authorized parent head can approve a direct child achievement when its own head is absent', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const others: Array<Awaited<ReturnType<typeof signIn>>> = [];
  try {
    const { collections } = (await (await admin.page.request.get('/api/v1/data')).json());
    const [settings] = collections.settings;
    const rowFor = (email: string): { id: string; v: number; d: User } => collections.users.find((row: { d: User }) => row.d.email === email);
    const upper = rowFor('journalist@akhbar.tv');
    const lower = rowFor('editor@akhbar.tv');
    const employee = rowFor('reporter@akhbar.tv');
    const rows = [upper, lower, employee];
    const assigned = ['approval-parent-test', 'approval-child-test', 'approval-child-test'];
    const scope = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, departments: [
        ...departmentsOf(settings.d),
        { id: assigned[0], name: 'القسم الأعلى التجريبي', headUserId: upper.id, stationIds: ['gaza'] },
        { id: assigned[1], name: 'القسم الفرعي التجريبي', parentId: assigned[0], headUserId: lower.id, stationIds: ['gaza'] },
      ] } },
      ...rows.map((row, i) => ({
        c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: {
          ...row.d, role: i === 0 ? 'JOURNALIST' : row.d.role, departmentId: assigned[i], stationId: 'gaza',
          ...(i === 0 ? { customPermissions: [...(row.d.customPermissions ?? []), view, approve] } : {}),
          ...(i === 1 ? { isActive: false } : {}),
        },
      })),
    ] } });
    expect((await scope.json()).results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true, true, true]);
    const configured = await admin.page.request.put(base + '/configuration', { headers, data: {
      departmentId: assigned[1], graceDays: 2, templates: [{ id: 'child-approval-proof', title: 'نموذج القسم الفرعي',
        reviewRequired: true, titleFieldId: 'subject', fields: [{ id: 'subject', kind: 'text', required: true, label: 'موضوع الإنجاز' }] }],
    } });
    expect(configured.status(), await configured.text()).toBe(200);

    const staff = await signIn(browser, employee.d.email, { serviceWorkers: 'block' });
    others.push(staff);
    const manager = await signIn(browser, upper.d.email, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    others.push(manager);
    const title = 'اعتماد تجريبي عند غياب مدير الفرع';
    const workDate = await stationDay(staff.page);
    const submitted = await staff.page.request.post(base + '/entries', { headers, data: {
      workDate, entries: [{ templateId: 'child-approval-proof', values: { subject: title } }],
    } });
    expect(submitted.status(), await submitted.text()).toBe(201);
    await manager.page.goto('/work-log');
    await manager.page.getByRole('button', { name: sectionName, exact: true }).click();
    const section = manager.page.getByRole('region', { name: sectionName, exact: true });
    await expect(section.getByText(title, { exact: true })).toBeVisible();
    await section.getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: 'اعتماد الإنجاز', exact: true }).click();
    const dialog = manager.page.getByRole('dialog', { name: 'اعتماد إنجاز القسم الفرعي' });
    const reason = 'مدير القسم الفرعي في إجازة';
    await dialog.getByRole('textbox', { name: /سبب/ }).fill(reason);
    await dialog.getByRole('button', { name: 'تأكيد الاعتماد', exact: true }).click();
    await expect(section.getByText('معتمد', { exact: true })).toBeVisible();
    const report = (await (await admin.page.request.get(base + '/rows', { params: { q: title, view: 'reports' } })).json()).items;
    expect(report).toHaveLength(1);
    expect(report[0].entry).toMatchObject({ status: 'approved', reviewedBy: upper.id, note: reason, departmentId: assigned[1] });
    expect(await manager.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await manager.page.goto('/whats-new');
    await expect(manager.page.getByRole('heading', { name: 'ما الجديد' })).toBeVisible();
    await expect(manager.page.getByText(/عرض إنجازات الأقسام الفرعية المباشرة/)).toBeVisible();
    await expect(manager.page.getByText(/يُطلب سبب الاعتماد/)).toBeVisible();
  } finally {
    await Promise.all([...others, admin].map(session => session.page.context().close()));
  }
});

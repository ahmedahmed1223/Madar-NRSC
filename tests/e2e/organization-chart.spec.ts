import { expect, test, type Page } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { openSettingsSection, signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };

async function sync(page: Page, ops: object[]) {
  const result = await page.request.post('/api/v1/data/sync', { headers, data: { ops } });
  expect((await result.json()).results.every((op: { ok: boolean }) => op.ok)).toBe(true);
}

test('the unified chart links departments to sites, reveals employees on demand and opens the matching editor', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 1000 } });
  const { page } = admin;
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const [settings] = data.collections.settings;
    const pointId = 'org-unified-point';
    const pointName = 'نقطة المخطط الموحد';
    const fieldDept = 'org-unified-field';
    const otherDept = 'org-unified-other';
    const name = 'مونتاج المخطط الموحد';
    const employee = data.collections.users.find((row: { d: { email: string } }) => row.d.email === 'reporter@akhbar.tv');
    await sync(page, [{ c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: {
      ...settings.d,
      stations: [...stationsOf(settings.d), { id: pointId, name: pointName, parentStationId: 'gaza', kind: 'field' }],
      departments: [...departmentsOf(settings.d), { id: fieldDept, name, stationIds: [pointId] }, { id: otherDept, name, stationIds: ['beirut'] }],
    } }]);
    await sync(page, [{ c: 'users', op: 'upsert', id: employee.id, baseV: employee.v, d: {
      ...employee.d, stationId: pointId, departmentId: fieldDept,
    } }]);

    await page.goto('/settings');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    const chart = page.getByRole('region', { name: 'المخطط التنظيمي الموحّد' });
    await expect(chart.getByTestId('org-unit-shared-departments')).toBeVisible();
    await expect(chart.getByTestId('org-link-department:' + fieldDept)).toHaveCount(0);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') await chart.screenshot({ path: info.outputPath('unified-org-desktop.png') });
    await chart.getByRole('button', { name: 'إظهار كل الفروع', exact: true }).click();
    await expect(chart.getByTestId('org-link-department:' + fieldDept)).toHaveCount(1);
    await chart.getByRole('button', { name: 'قائمة الهيكل', exact: true }).click();
    const search = chart.getByRole('searchbox', { name: 'البحث في المخطط التنظيمي' });
    await search.fill(name);
    const items = chart.getByRole('list', { name: 'تسلسل المؤسسة والمحطات والأقسام' }).getByRole('button', { name: /مونتاج المخطط الموحد/ });
    await expect(items).toHaveCount(2);
    await expect(items.filter({ hasText: 'بيروت' })).toBeVisible();
    await items.filter({ hasText: pointName }).click();
    await expect(chart.getByText(employee.d.fullName, { exact: true })).toHaveCount(0);
    await chart.getByRole('button', { name: 'إظهار الموظفين' }).click();
    const people = chart.getByRole('region', { name: 'موظفو ' + name });
    await expect(people.getByRole('listitem')).toHaveCount(1);
    await expect(people.getByText(employee.d.fullName, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') await people.screenshot({ path: info.outputPath('unified-org-mobile-people.png') });
    await chart.getByRole('button', { name: 'إخفاء الموظفين' }).click();
    await expect(people).toHaveCount(0);

    await chart.getByRole('button', { name: 'تعديل القسم', exact: true }).click();
    await expect(page.locator('#dept-name-' + fieldDept)).toHaveValue(name);
    await page.getByRole('button', { name: 'الهيكل الكامل', exact: true }).click();
    await chart.getByRole('searchbox', { name: 'البحث في المخطط التنظيمي' }).fill(pointName);
    await chart.getByRole('list', { name: 'تسلسل المؤسسة والمحطات والأقسام' }).getByRole('button', { name: new RegExp('^' + pointName) }).click();
    await chart.getByRole('button', { name: 'إضافة قسم للموقع' }).click();

    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    const department = 'إسناد النقطة من المخطط';
    await form.locator('input[id^="dept-name-"]').fill(department);
    await form.getByRole('button', { name: 'حفظ الأقسام', exact: true }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية', { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const latest = await (await page.request.get('/api/v1/data')).json();
      return departmentsOf(latest.collections.settings[0].d).find(item => item.name === department)?.stationIds;
    }).toEqual([pointId]);
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});
